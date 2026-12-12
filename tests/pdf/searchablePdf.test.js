import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  A4_WIDTH_PT,
  buildPdfBytes,
  COMPACT_JPEG_QUALITY,
  COMPACT_MAX_DIMENSION,
  computeDynamicPageSize,
  computeHorizontalScalePercent,
  detectImageFormat,
  mapWordBboxToPdf,
  PDF_QUALITY
} from '../../src/pdf/searchablePdf.js';
import { sanitizePdfFilename } from '../../src/pdf/pdfExport.js';

/**
 * Gera um PNG válido mínimo (RGB sólido) em Node puro para testes determinísticos sem canvas.
 */
function createSolidPng(width, height, r = 250, g = 250, b = 250) {
  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const compressed = zlib.deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', compressed),
      chunk('IEND', Buffer.alloc(0))
    ])
  );
}

/**
 * PNG com ruído determinístico (praticamente incompressível) para provar redução de tamanho no modo Compacto.
 */
function createNoisyPng(width, height) {
  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  let seed = 123456789;
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      raw[px] = seed >>> 24;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      raw[px + 1] = seed >>> 24;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      raw[px + 2] = seed >>> 24;
    }
  }
  const compressed = zlib.deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', compressed),
      chunk('IEND', Buffer.alloc(0))
    ])
  );
}

/**
 * Descomprime streams FlateDecode de um PDF para inspecionar operadores nativos (3 Tr, Tz, q/Q).
 */
function extractPdfOperatorText(pdfBytes) {
  const raw = Buffer.from(pdfBytes);
  const latin = raw.toString('latin1');
  const pieces = [latin];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRegex.exec(latin)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1');
      pieces.push(inflated);
    } catch {
      // Nem todo stream é FlateDecode (ex.: imagem ou fonte)
    }
  }
  return pieces.join('\n');
}

const FONT_PATH = path.resolve('public/fonts/Roboto-Regular.ttf');
const ROBOTO_BYTES = new Uint8Array(fs.readFileSync(FONT_PATH));

describe('searchablePdf — geometria dinâmica D3, coordenadas e sanitização', () => {
  it('calcula altura dinâmica proporcional ancorada na largura A4 (595.28 pt)', () => {
    const a4Portrait = computeDynamicPageSize(1000, 1414);
    expect(a4Portrait.widthPt).toBe(A4_WIDTH_PT);
    expect(a4Portrait.heightPt).toBeCloseTo(841.73, 1);

    const receiptTall = computeDynamicPageSize(600, 1800);
    expect(receiptTall.widthPt).toBe(A4_WIDTH_PT);
    expect(receiptTall.heightPt).toBeCloseTo(1785.84, 1);

    const wideSlip = computeDynamicPageSize(1200, 600);
    expect(wideSlip.widthPt).toBe(A4_WIDTH_PT);
    expect(wideSlip.heightPt).toBeCloseTo(297.64, 1);
  });

  it('converte bbox Tesseract (topo-esquerdo px) para PDF (base-esquerda pt) usando altura dinâmica', () => {
    const mappedTop = mapWordBboxToPdf({
      bbox: { x0: 100, y0: 50, x1: 300, y1: 110 },
      imageWidth: 1000,
      imageHeight: 1400,
      pageWidthPt: 595.28,
      pageHeightPt: 833.39,
      unitFullHeight: 1.17,
      unitAscentHeight: 0.93
    });

    const mappedBottom = mapWordBboxToPdf({
      bbox: { x0: 100, y0: 1100, x1: 300, y1: 1160 },
      imageWidth: 1000,
      imageHeight: 1400,
      pageWidthPt: 595.28,
      pageHeightPt: 833.39,
      unitFullHeight: 1.17,
      unitAscentHeight: 0.93
    });

    expect(mappedTop.xPdf).toBeCloseTo(59.53, 1);
    expect(mappedTop.yBaselinePdf).toBeGreaterThan(mappedBottom.yBaselinePdf);
    expect(mappedTop.yBaselinePdf).toBeLessThan(833.39);
    expect(mappedBottom.yBaselinePdf).toBeGreaterThan(0);

    expect(computeHorizontalScalePercent(120, 100)).toBe(120);
    expect(computeHorizontalScalePercent(10, 100)).toBe(35);
    expect(computeHorizontalScalePercent(500, 100)).toBe(300);
  });

  it('detecta magic bytes JPEG/PNG e sanitiza nomes de arquivo PDF', () => {
    expect(detectImageFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(detectImageFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe('png');
    expect(detectImageFormat(new Uint8Array([0x52, 0x49, 0x46, 0x46]))).toBe('other');
    expect(sanitizePdfFilename('Declaração de Residência #01', '_pesquisavel')).toBe(
      'Declaracao_de_Residencia_01_pesquisavel.pdf'
    );
  });
});

describe('searchablePdf — validação obrigatória via pdfjs-dist (Trava D5 + 3 Tr + Tz + multipágina)', () => {
  it('gera PDF pesquisável multipágina com acentuação PT-BR íntegra, operador 3 Tr, Tz e coordenadas válidas', async () => {
    const pngPage1 = createSolidPng(1000, 1400);
    const pngPage2 = createSolidPng(1200, 600); // segunda página com proporção diferente (altura dinâmica!)

    const docBundle = {
      document: { title: 'Declaração Oficial PT-BR' },
      pages: [
        {
          processedBlob: pngPage1,
          width: 1000,
          height: 1400,
          ocrData: {
            imageWidth: 1000,
            imageHeight: 1400,
            words: [
              { text: 'Declaração', lineIndex: 0, bbox: { x0: 80, y0: 100, x1: 320, y1: 148 } },
              { text: 'de', lineIndex: 0, bbox: { x0: 335, y0: 104, x1: 385, y1: 146 } },
              { text: 'Residência', lineIndex: 0, bbox: { x0: 400, y0: 100, x1: 640, y1: 148 } },
              { text: 'São', lineIndex: 1, bbox: { x0: 80, y0: 220, x1: 170, y1: 268 } },
              { text: 'Paulo', lineIndex: 1, bbox: { x0: 185, y0: 220, x1: 310, y1: 268 } },
              { text: 'Atenção:', lineIndex: 1, bbox: { x0: 330, y0: 220, x1: 520, y1: 268 } },
              { text: 'Órgão', lineIndex: 2, bbox: { x0: 80, y0: 360, x1: 220, y1: 408 } },
              { text: 'Público', lineIndex: 2, bbox: { x0: 235, y0: 360, x1: 390, y1: 408 } },
              { text: 'Único', lineIndex: 2, bbox: { x0: 405, y0: 360, x1: 530, y1: 408 } },
              { text: 'Ônibus', lineIndex: 3, bbox: { x0: 80, y0: 500, x1: 240, y1: 548 } },
              { text: 'Índices', lineIndex: 3, bbox: { x0: 255, y0: 500, x1: 410, y1: 548 } },
              { text: 'Água', lineIndex: 3, bbox: { x0: 425, y0: 500, x1: 540, y1: 548 } },
              { text: 'Ética', lineIndex: 3, bbox: { x0: 555, y0: 500, x1: 660, y1: 548 } },
              { text: 'Êxito', lineIndex: 3, bbox: { x0: 675, y0: 500, x1: 780, y1: 548 } }
            ]
          }
        },
        {
          processedBlob: pngPage2,
          width: 1200,
          height: 600,
          ocrData: {
            imageWidth: 1200,
            imageHeight: 600,
            words: [
              { text: 'Recibo', lineIndex: 0, bbox: { x0: 90, y0: 80, x1: 280, y1: 130 } },
              { text: 'Número', lineIndex: 0, bbox: { x0: 300, y0: 80, x1: 520, y1: 130 } },
              { text: 'Informações', lineIndex: 1, bbox: { x0: 90, y0: 380, x1: 420, y1: 430 } },
              { text: 'Õmega', lineIndex: 1, bbox: { x0: 440, y0: 380, x1: 620, y1: 430 } }
            ]
          }
        }
      ]
    };

    const result = await buildPdfBytes(docBundle, {
      mode: 'searchable',
      fontBytes: ROBOTO_BYTES
    });

    expect(result.pageCount).toBe(2);
    expect(result.searchablePagesCount).toBe(2);
    expect(result.totalWordsEmbedded).toBe(18);

    // 1. Confirma operadores PDF nativos no stream (3 Tr, Tz e isolamento q...Q)
    const opsText = extractPdfOperatorText(result.bytes);
    expect(opsText).toMatch(/\b3 Tr\b/);
    expect(opsText).toMatch(/\bTz\b/);
    expect(opsText).toMatch(/\bq\b[\s\S]*\bBT\b[\s\S]*\b3 Tr\b[\s\S]*\bET\b[\s\S]*\bQ\b/);

    // 2. Abre com pdfjs-dist e valida extração exata de texto acentuado PT-BR e coordenadas válidas
    const loadingTask = pdfjsLib.getDocument({
      data: result.bytes,
      useSystemFonts: true,
      disableFontFace: true
    });
    const pdf = await loadingTask.promise;
    expect(pdf.numPages).toBe(2);

    // Página 1 (retrato 1000x1400 -> 595.28 x 833.39 pt)
    const p1 = await pdf.getPage(1);
    const vp1 = p1.getViewport({ scale: 1 });
    expect(vp1.width).toBeCloseTo(595.28, 1);
    expect(vp1.height).toBeCloseTo(833.39, 1);

    const tc1 = await p1.getTextContent();
    const joined1 = tc1.items.map((it) => it.str).join('');

    for (const expectedWord of [
      'Declaração',
      'Residência',
      'São',
      'Paulo',
      'Atenção:',
      'Órgão',
      'Público',
      'Único',
      'Ônibus',
      'Índices',
      'Água',
      'Ética',
      'Êxito'
    ]) {
      expect(joined1).toContain(expectedWord);
    }

    // Valida coordenadas de todos os itens dentro da página 1 e ordem vertical (linha 0 acima da linha 3)
    let yDeclaracao = null;
    let yOnibus = null;
    for (const item of tc1.items) {
      if (!item.str.trim()) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(vp1.width);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(vp1.height);
      if (item.str.includes('Declaração')) yDeclaracao = y;
      if (item.str.includes('Ônibus')) yOnibus = y;
    }
    expect(yDeclaracao).not.toBeNull();
    expect(yOnibus).not.toBeNull();
    expect(yDeclaracao).toBeGreaterThan(yOnibus);

    // Página 2 (paisagem 1200x600 -> 595.28 x 297.64 pt)
    const p2 = await pdf.getPage(2);
    const vp2 = p2.getViewport({ scale: 1 });
    expect(vp2.width).toBeCloseTo(595.28, 1);
    expect(vp2.height).toBeCloseTo(297.64, 1);

    const tc2 = await p2.getTextContent();
    const joined2 = tc2.items.map((it) => it.str).join('');
    expect(joined2).toContain('Recibo');
    expect(joined2).toContain('Número');
    expect(joined2).toContain('Informações');
    expect(joined2).toContain('Õmega');

    let yRecibo = null;
    let yInformacoes = null;
    for (const item of tc2.items) {
      if (!item.str.trim()) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(vp2.width);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(vp2.height);
      if (item.str.includes('Recibo')) yRecibo = y;
      if (item.str.includes('Informações')) yInformacoes = y;
    }
    expect(yRecibo).toBeGreaterThan(yInformacoes);

    await loadingTask.destroy();
  });

  it('gera PDF normal (somente imagens) multipágina sem camada de texto', async () => {
    const png1 = createSolidPng(800, 1000);
    const png2 = createSolidPng(800, 1000);

    const normal = await buildPdfBytes(
      {
        document: { title: 'Somente Imagens' },
        pages: [{ processedBlob: png1 }, { processedBlob: png2 }]
      },
      { mode: 'normal' }
    );

    expect(normal.pageCount).toBe(2);
    expect(normal.searchablePagesCount).toBe(0);
    expect(normal.totalWordsEmbedded).toBe(0);

    const loadingTask2 = pdfjsLib.getDocument({ data: normal.bytes });
    const pdf = await loadingTask2.promise;
    expect(pdf.numPages).toBe(2);
    const tc1 = await (await pdf.getPage(1)).getTextContent();
    expect(tc1.items.length).toBe(0);
    await loadingTask2.destroy();
  });

  it('retorna totalWordsEmbedded === 0 e searchablePagesCount === 0 sem camada vazia quando nenhuma palavra é codificável', async () => {
    const png1 = createSolidPng(800, 1000);
    const res = await buildPdfBytes(
      {
        document: { title: 'Sem Palavras Codificáveis' },
        pages: [
          {
            processedBlob: png1,
            width: 800,
            height: 1000,
            ocrData: {
              imageWidth: 800,
              imageHeight: 1000,
              words: [{ text: '   ', lineIndex: 0, bbox: { x0: 10, y0: 10, x1: 50, y1: 30 } }]
            }
          }
        ]
      },
      { mode: 'searchable', fontBytes: ROBOTO_BYTES }
    );

    expect(res.pageCount).toBe(1);
    expect(res.totalWordsEmbedded).toBe(0);
    expect(res.searchablePagesCount).toBe(0);
  });

  it('modo Compacto: imagem reduzida (máx. 1400px), PDF menor, acentuação PT-BR e camada 3 Tr/Tz alinhada proporcionalmente', async () => {
    expect(PDF_QUALITY).toEqual({ HIGH: 'high', COMPACT: 'compact' });
    expect(COMPACT_MAX_DIMENSION).toBe(1400);
    expect(COMPACT_JPEG_QUALITY).toBe(0.68);

    // Página "original" 2000x2800 (proporção 1:1.4); PNG ruidoso torna o PDF de alta qualidade grande.
    const noisyPng = createNoisyPng(800, 1120);
    const docBundle = {
      document: { title: 'Declaração Compacta' },
      pages: [
        {
          processedBlob: noisyPng,
          width: 2000,
          height: 2800,
          ocrData: {
            imageWidth: 2000,
            imageHeight: 2800,
            words: [
              { text: 'Declaração', lineIndex: 0, bbox: { x0: 160, y0: 200, x1: 640, y1: 296 } },
              { text: 'São', lineIndex: 1, bbox: { x0: 160, y0: 440, x1: 340, y1: 536 } },
              { text: 'Paulo', lineIndex: 1, bbox: { x0: 370, y0: 440, x1: 650, y1: 536 } },
              { text: 'Atenção:', lineIndex: 2, bbox: { x0: 160, y0: 720, x1: 540, y1: 816 } }
            ]
          }
        }
      ]
    };

    const highRes = await buildPdfBytes(docBundle, { mode: 'searchable', fontBytes: ROBOTO_BYTES });

    // Compressor injetado simula compactPdfImage em Node (sem canvas): reduz p/ 1000x1400 (dentro do teto de 1400px)
    // mantendo sourceWidth/sourceHeight originais para o layout proporcional da página.
    const compressorCalls = [];
    const compactRes = await buildPdfBytes(docBundle, {
      mode: 'searchable',
      quality: 'compact',
      fontBytes: ROBOTO_BYTES,
      imageCompressor: async (input) => {
        compressorCalls.push(input);
        return {
          bytes: createSolidPng(1000, 1400),
          format: 'png',
          width: 1000,
          height: 1400,
          sourceWidth: 2000,
          sourceHeight: 2800
        };
      }
    });

    expect(compressorCalls).toHaveLength(1);
    expect(compressorCalls[0]).toBe(noisyPng);
    expect(compactRes.pageCount).toBe(1);
    expect(compactRes.searchablePagesCount).toBe(1);
    expect(compactRes.totalWordsEmbedded).toBe(4);

    // Tamanho reduzido em relação ao modo Alta qualidade com a mesma página
    expect(compactRes.bytes.byteLength).toBeLessThan(highRes.bytes.byteLength);

    const ops = extractPdfOperatorText(compactRes.bytes);
    expect(ops).toMatch(/\b3 Tr\b/);
    expect(ops).toMatch(/\bTz\b/);

    const loadingTask = pdfjsLib.getDocument({
      data: compactRes.bytes,
      useSystemFonts: true,
      disableFontFace: true
    });
    const pdf = await loadingTask.promise;
    expect(pdf.numPages).toBe(1);
    const p1 = await pdf.getPage(1);
    const vp = p1.getViewport({ scale: 1 });

    // Página deriva das dimensões ORIGINAIS (2000x2800 -> 595.28 x 833.39 pt), não da imagem reduzida 1000x1400px embutida
    expect(vp.width).toBeCloseTo(595.28, 1);
    expect(vp.height).toBeCloseTo(833.39, 1);

    const tc = await p1.getTextContent();
    const joined = tc.items.map((it) => it.str).join('');
    expect(joined).toContain('Declaração');
    expect(joined).toContain('São');
    expect(joined).toContain('Paulo');
    expect(joined).toContain('Atenção:');

    // Coordenadas válidas dentro da página e X proporcional a ocrData.imageWidth (160/2000 * 595.28 ≈ 47,6 pt)
    let xDeclaracao = null;
    for (const item of tc.items) {
      if (!item.str.trim()) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(vp.width);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(vp.height);
      if (item.str.includes('Declaração')) xDeclaracao = x;
    }
    expect(xDeclaracao).not.toBeNull();
    expect(Math.abs(xDeclaracao - (160 / 2000) * 595.28)).toBeLessThan(3);

    await loadingTask.destroy();
  });
});
