import { describe, expect, it, vi } from 'vitest';
import {
  aspectRatioMatches,
  buildOcrGrayMat,
  OcrGeometryMismatchError
} from '../../src/scanner/imageEnhancer.js';
import { createMatScope, getMatMemoryStats, resetMatMemoryStats } from '../../src/scanner/opencvLoader.js';

describe('aspectRatioMatches — blindagem de proporção do OCR', () => {
  it('rejeita paisagem × retrato (proporção trocada)', () => {
    expect(aspectRatioMatches(1600, 600, 600, 1600)).toBe(false);
    expect(aspectRatioMatches(600, 1600, 1600, 600)).toBe(false);
  });

  it('aceita mesma proporção em outro tamanho', () => {
    expect(aspectRatioMatches(1600, 600, 800, 300)).toBe(true);
    expect(aspectRatioMatches(800, 300, 1600, 600)).toBe(true);
  });

  it('aceita arredondamento JPEG (±2px)', () => {
    expect(aspectRatioMatches(1598, 601, 1600, 600)).toBe(true);
    expect(aspectRatioMatches(1600, 600, 1602, 598)).toBe(true);
  });

  it('aceita faixa fina (264px) com diferença de 1–2px', () => {
    expect(aspectRatioMatches(1472, 264, 1470, 265)).toBe(true);
    expect(aspectRatioMatches(1472, 264, 1473, 266)).toBe(true);
    expect(aspectRatioMatches(264, 1472, 266, 1470)).toBe(true);
  });

  it('rejeita dimensões zero, negativas, NaN ou infinitas em qualquer posição', () => {
    expect(aspectRatioMatches(0, 600, 800, 300)).toBe(false);
    expect(aspectRatioMatches(1600, 0, 800, 300)).toBe(false);
    expect(aspectRatioMatches(1600, 600, 0, 300)).toBe(false);
    expect(aspectRatioMatches(1600, 600, 800, 0)).toBe(false);
    expect(aspectRatioMatches(NaN, 600, 800, 300)).toBe(false);
    expect(aspectRatioMatches(1600, 600, NaN, 300)).toBe(false);
    expect(aspectRatioMatches(Infinity, 600, 800, 300)).toBe(false);
    expect(aspectRatioMatches(-1600, 600, 800, 300)).toBe(false);
  });
});

function makeFakeCv() {
  const created = [];
  class FakeMat {
    constructor(cols = 0, rows = 0) {
      this.cols = cols;
      this.rows = rows;
      this.deleted = false;
      created.push(this);
    }
    delete() {
      this.deleted = true;
    }
  }
  const resizeSpy = vi.fn((_src, dst, size) => {
    dst.cols = size.width;
    dst.rows = size.height;
  });
  const fakeCv = {
    Mat: FakeMat,
    Size: class {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
    },
    COLOR_RGBA2GRAY: 7,
    INTER_AREA: 3,
    cvtColor(src, dst) {
      dst.cols = src.cols;
      dst.rows = src.rows;
    },
    resize: resizeSpy
  };
  return { fakeCv, created, resizeSpy };
}

describe('buildOcrGrayMat — sem distorcer quando a geometria diverge do processedBlob', () => {
  it('mismatch (alvo trocado): lança OcrGeometryMismatchError, não chama cv.resize e libera o Mat', () => {
    const { fakeCv, created, resizeSpy } = makeFakeCv();
    resetMatMemoryStats();
    const scope = createMatScope();
    let caught = null;
    try {
      const warped = scope.track(new fakeCv.Mat(1600, 600));
      try {
        buildOcrGrayMat(fakeCv, warped, scope, 600, 1600);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(OcrGeometryMismatchError);
      expect(caught).toMatchObject({
        code: 'OCR_GRAYSCALE_GEOMETRY_MISMATCH',
        actualWidth: 1600,
        actualHeight: 600,
        targetWidth: 600,
        targetHeight: 1600
      });
      expect(resizeSpy).not.toHaveBeenCalled();

      // O Mat cinza criado dentro de buildOcrGrayMat já foi liberado no catch (antes do dispose)
      const grayMat = created[created.length - 1];
      expect(grayMat.deleted).toBe(true);

      scope.release(warped);
    } finally {
      scope.dispose();
    }
    const stats = getMatMemoryStats();
    expect(stats.live).toBe(0);
    expect(stats.allocated).toBe(stats.deleted);
  });

  it('proporção igual em tamanho diferente: redimensiona para o alvo como antes', () => {
    const { fakeCv, resizeSpy } = makeFakeCv();
    resetMatMemoryStats();
    const scope = createMatScope();
    try {
      const warped = scope.track(new fakeCv.Mat(1600, 600));
      const gray = buildOcrGrayMat(fakeCv, warped, scope, 800, 300);

      expect(resizeSpy).toHaveBeenCalledTimes(1);
      expect(gray.cols).toBe(800);
      expect(gray.rows).toBe(300);

      scope.release(warped);
      scope.dispose();
      expect(gray.deleted).toBe(true);
    } finally {
      scope.dispose();
    }
    expect(getMatMemoryStats().live).toBe(0);
  });

  it('faixa fina com diferença de 1–2px: redimensiona sem lançar mismatch', () => {
    const { fakeCv, resizeSpy } = makeFakeCv();
    resetMatMemoryStats();
    const scope = createMatScope();
    try {
      const warped = scope.track(new fakeCv.Mat(1472, 264));
      const gray = buildOcrGrayMat(fakeCv, warped, scope, 1470, 265);

      expect(resizeSpy).toHaveBeenCalledTimes(1);
      expect(gray.cols).toBe(1470);
      expect(gray.rows).toBe(265);

      scope.release(warped);
      scope.dispose();
    } finally {
      scope.dispose();
    }
    expect(getMatMemoryStats().live).toBe(0);
  });

  it('sem alvo (0x0): devolve o cinza no tamanho real do warp', () => {
    const { fakeCv, resizeSpy } = makeFakeCv();
    resetMatMemoryStats();
    const scope = createMatScope();
    try {
      const warped = scope.track(new fakeCv.Mat(1600, 600));
      const gray = buildOcrGrayMat(fakeCv, warped, scope, 0, 0);

      expect(resizeSpy).not.toHaveBeenCalled();
      expect(gray.cols).toBe(1600);
      expect(gray.rows).toBe(600);

      scope.release(warped);
      scope.dispose();
    } finally {
      scope.dispose();
    }
    expect(getMatMemoryStats().live).toBe(0);
  });
});
