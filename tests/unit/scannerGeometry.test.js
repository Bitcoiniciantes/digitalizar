import { describe, expect, it, vi } from 'vitest';
import { computeBoundedSize, MAX_SCAN_DIMENSION, readJpegExifOrientation } from '../../src/utils/imageUtils.js';
import {
  denormalizeCorners,
  getDefaultCorners,
  isValidDocumentQuad,
  normalizeCorners,
  orderCorners,
  quadArea
} from '../../src/scanner/documentDetector.js';
import { computeWarpDimensions, warpAndRotateMat } from '../../src/scanner/perspective.js';
import { createMatScope, getMatMemoryStats, resetMatMemoryStats } from '../../src/scanner/opencvLoader.js';

/**
 * Monta um cabeçalho JPEG mínimo válido contendo APP1/EXIF com tag Orientation (0x0112).
 */
function buildSyntheticJpegWithExifOrientation(orientation, littleEndian = false) {
  const buf = new ArrayBuffer(64);
  const view = new DataView(buf);
  view.setUint16(0, 0xffd8, false); // SOI
  view.setUint16(2, 0xffe1, false); // APP1
  view.setUint16(4, 38, false); // tamanho APP1
  view.setUint32(6, 0x45786966, false); // "Exif"
  view.setUint16(10, 0x0000, false); // "\0\0"

  const tiff = 12;
  view.setUint16(tiff, littleEndian ? 0x4949 : 0x4d4d, false);
  view.setUint16(tiff + 2, 42, littleEndian);
  view.setUint32(tiff + 4, 8, littleEndian); // offset IFD0

  const ifd = tiff + 8;
  view.setUint16(ifd, 1, littleEndian); // 1 entrada
  view.setUint16(ifd + 2, 0x0112, littleEndian); // Tag Orientation
  view.setUint16(ifd + 4, 3, littleEndian); // SHORT
  view.setUint32(ifd + 6, 1, littleEndian); // count
  view.setUint16(ifd + 10, orientation, littleEndian);
  return buf;
}

describe('imageUtils — EXIF Orientation e redimensionamento preventivo <= 2200px', () => {
  it('lê corretamente orientações EXIF Big-Endian e Little-Endian (1, 3, 6, 8)', () => {
    expect(readJpegExifOrientation(buildSyntheticJpegWithExifOrientation(6, false))).toBe(6);
    expect(readJpegExifOrientation(buildSyntheticJpegWithExifOrientation(8, true))).toBe(8);
    expect(readJpegExifOrientation(buildSyntheticJpegWithExifOrientation(3, true))).toBe(3);
    expect(readJpegExifOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)).toBe(1);
  });

  it('limita imagens de 12MP–48MP ao máximo de 2200px preservando proporção', () => {
    const landscape = computeBoundedSize(4032, 3024, MAX_SCAN_DIMENSION);
    expect(landscape.width).toBe(2200);
    expect(landscape.height).toBe(1650);

    const portrait = computeBoundedSize(3000, 4000, MAX_SCAN_DIMENSION);
    expect(portrait.height).toBe(2200);
    expect(portrait.width).toBe(1650);

    const small = computeBoundedSize(1024, 768, MAX_SCAN_DIMENSION);
    expect(small.width).toBe(1024);
    expect(small.height).toBe(768);
  });
});

describe('scanner geometry — ordenação de cantos, validação e dimensões warp', () => {
  it('ordena 4 pontos embaralhados para [TL, TR, BR, BL]', () => {
    const shuffled = [
      { x: 500, y: 800 }, // BR
      { x: 100, y: 120 }, // TL
      { x: 110, y: 790 }, // BL
      { x: 490, y: 100 } // TR
    ];
    const ordered = orderCorners(shuffled);
    expect(ordered[0]).toEqual({ x: 100, y: 120 });
    expect(ordered[1]).toEqual({ x: 490, y: 100 });
    expect(ordered[2]).toEqual({ x: 500, y: 800 });
    expect(ordered[3]).toEqual({ x: 110, y: 790 });

    expect(quadArea(ordered)).toBeGreaterThan(200000);
    expect(isValidDocumentQuad(ordered, 600, 900)).toBe(true);
  });

  it('rejeita quadriláteros minúsculos, côncavos ou com cruzamento (gravata-borboleta) e aceita tela cheia', () => {
    const tiny = [
      { x: 10, y: 10 },
      { x: 30, y: 10 },
      { x: 30, y: 30 },
      { x: 10, y: 30 }
    ];
    expect(isValidDocumentQuad(tiny, 600, 900)).toBe(false);

    const crossed = [
      { x: 500, y: 100 },
      { x: 100, y: 100 },
      { x: 500, y: 800 },
      { x: 100, y: 800 }
    ];
    expect(isValidDocumentQuad(crossed, 600, 900)).toBe(false);

    const concave = [
      { x: 50, y: 50 },
      { x: 550, y: 50 },
      { x: 280, y: 220 },
      { x: 50, y: 850 }
    ];
    expect(isValidDocumentQuad(concave, 600, 900)).toBe(false);

    // Tela cheia (getDefaultCorners(0)) deve ser válida para warp manual
    const fullPx = denormalizeCorners(getDefaultCorners(0), 600, 900);
    expect(isValidDocumentQuad(fullPx, 600, 900)).toBe(true);

    // warpAndRotateMat barra cantos cruzados em PT-BR antes de chamar warpPerspective
    const warpSpy = vi.fn();
    const fakeCv = { warpPerspective: warpSpy };
    const scope = createMatScope();
    expect(() =>
      warpAndRotateMat(
        fakeCv,
        { cols: 600, rows: 900 },
        [
          { x: 0.9, y: 0.1 },
          { x: 0.1, y: 0.1 },
          { x: 0.9, y: 0.9 },
          { x: 0.1, y: 0.9 }
        ],
        0,
        scope
      )
    ).toThrow(/recorte inválida/i);
    expect(warpSpy).not.toHaveBeenCalled();
  });

  it('normaliza/desnormaliza cantos e calcula dimensões warp limitadas a 2200px', () => {
    const px = [
      { x: 100, y: 100 },
      { x: 3100, y: 100 },
      { x: 3100, y: 4100 },
      { x: 100, y: 4100 }
    ];
    const norm = normalizeCorners(px, 3200, 4200);
    const back = denormalizeCorners(norm, 3200, 4200);
    expect(Math.round(back[2].x)).toBe(3100);

    const dims = computeWarpDimensions(px, MAX_SCAN_DIMENSION);
    expect(Math.max(dims.width, dims.height)).toBe(2200);
    expect(dims.width).toBe(1650);
    expect(dims.height).toBe(2200);
  });
});

describe('opencvLoader — createMatScope garante zero vazamento em try/finally', () => {
  it('libera todos os objetos rastreados mesmo quando ocorre exceção', () => {
    resetMatMemoryStats();
    let deletedCount = 0;
    const makeFakeMat = () => ({
      delete() {
        deletedCount += 1;
      }
    });

    const scope = createMatScope();
    try {
      const m1 = scope.track(makeFakeMat());
      scope.track(makeFakeMat());
      scope.track(makeFakeMat());
      scope.release(m1);
      throw new Error('erro simulado');
    } catch {
      // esperado
    } finally {
      scope.dispose();
    }

    const stats = getMatMemoryStats();
    expect(deletedCount).toBe(3);
    expect(stats.allocated).toBe(3);
    expect(stats.deleted).toBe(3);
    expect(stats.live).toBe(0);
  });
});
