import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  recognizeInputs: [],
  grayscaleCalls: [],
  grayscaleImpl: null
}));

vi.mock('tesseract.js', () => ({
  createWorker: async () => ({
    recognize: async (input) => {
      mocks.recognizeInputs.push(input);
      return { data: { text: 'Olá mundo', confidence: 99, blocks: [] } };
    },
    terminate: async () => {}
  }),
  OEM: { LSTM_ONLY: 1 }
}));

vi.mock('wasm-feature-detect', () => ({
  simd: async () => true,
  relaxedSimd: async () => false
}));

vi.mock('../../src/scanner/imageEnhancer.js', () => ({
  shouldUseGrayscaleForOcr: (filterId) =>
    new Set(['bw', 'high_contrast', 'high-contrast', 'optimized', 'document']).has(filterId || 'optimized'),
  renderOcrGrayscaleBlob: async (...args) => {
    mocks.grayscaleCalls.push(args);
    return mocks.grayscaleImpl(...args);
  }
}));

import { isImageReadError, OcrRunner, resolveOcrPageInput } from '../../src/ocr/ocrEngine.js';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function goodBlob(bytes = JPEG_BYTES) {
  return new Blob([bytes], { type: 'image/jpeg' });
}

/** Blob "obsoleto" do WebKit: arrayBuffer() rejeita como o FileReader do tesseract.js (Code=8). */
function staleBlob() {
  const err = new Error('File could not be read! Code=8');
  err.name = 'NotFoundError';
  err.code = 8;
  return {
    type: 'image/jpeg',
    size: 1,
    arrayBuffer: async () => {
      throw err;
    }
  };
}

/**
 * Dimensões "reais" decodificadas do ramProcessedBlob (createImageBitmap stubado):
 * é daqui — nunca de page.width/height — que o motor deve tirar imageWidth/imageHeight.
 */
const originalCreateImageBitmap = globalThis.createImageBitmap;
function stubDecodedDims(width, height) {
  globalThis.createImageBitmap = async () => ({
    width,
    height,
    close() {}
  });
}

describe('OCR resiliente a Blob obsoleto do Safari iOS (Code=8)', () => {
  beforeEach(() => {
    mocks.recognizeInputs.length = 0;
    mocks.grayscaleCalls.length = 0;
    mocks.grayscaleImpl = async () => goodBlob(new Uint8Array([9, 9, 9]));
    stubDecodedDims(800, 1000);
  });

  afterEach(() => {
    if (originalCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = originalCreateImageBitmap;
  });

  it('isImageReadError classifica NotFoundError/Code=8 e rejeita erros genéricos', () => {
    const byMessage = new Error('File could not be read! Code=8');
    const byName = new Error('leitura falhou');
    byName.name = 'NotFoundError';
    const byCode = new Error('leitura falhou');
    byCode.code = 8;

    expect(isImageReadError(byMessage)).toBe(true);
    expect(isImageReadError(byName)).toBe(true);
    expect(isImageReadError(byCode)).toBe(true);
    expect(isImageReadError(new Error('Armazenamento cheio'))).toBe(false);
    expect(isImageReadError(new Error('OCR_TIMEOUT'))).toBe(false);
    expect(isImageReadError(null)).toBe(false);
  });

  it('runSequential envia Uint8Array materializado (sem Blob/FileReader) ao tesseract.js', async () => {
    const runner = new OcrRunner();
    const snapshotPage = {
      id: 'p1',
      processedBlob: staleBlob(), // snapshot obsoleto: nunca pode ser lido
      originalBlob: staleBlob(),
      width: 1,
      height: 1,
      filter: 'original'
    };
    const freshPage = {
      id: 'p1',
      processedBlob: goodBlob(),
      originalBlob: goodBlob(),
      width: 800,
      height: 1000,
      filter: 'original'
    };

    const results = await runner.runSequential([snapshotPage], {
      loadPageSource: async () => freshPage
    });

    expect(results.get('p1').text).toContain('Olá mundo');
    expect(mocks.recognizeInputs).toHaveLength(1);
    const input = mocks.recognizeInputs[0];
    expect(input).toBeInstanceOf(Uint8Array);
    expect(input).not.toBeInstanceOf(Blob);
    expect(Array.from(input)).toEqual(Array.from(JPEG_BYTES));
    // dims vêm do Blob decodificado em RAM (800x1000), não dos metadados do snapshot
    expect(results.get('p1').imageWidth).toBe(800);
    expect(results.get('p1').imageHeight).toBe(1000);
  });

  it('retry: arrayBuffer() com Code=8 relê a página limpa uma vez e conclui', async () => {
    let calls = 0;
    const stalePage = { id: 'p1', processedBlob: staleBlob(), originalBlob: staleBlob(), width: 800, height: 1000, filter: 'original' };
    const freshPage = { id: 'p1', processedBlob: goodBlob(), originalBlob: goodBlob(), width: 800, height: 1000, filter: 'original' };

    const resolved = await resolveOcrPageInput(stalePage, {
      loadPageSource: async () => {
        calls += 1;
        return calls === 1 ? stalePage : freshPage;
      }
    });

    expect(calls).toBe(2);
    expect(Array.from(resolved.bytes)).toEqual(Array.from(JPEG_BYTES));
    expect(resolved.dims).toEqual({ width: 800, height: 1000 });
  });

  it('retry esgotado vira OCR_IMAGE_READ_FAILED, sem mensagem de modelo de idioma', async () => {
    const runner = new OcrRunner();
    const stalePage = { id: 'p1', processedBlob: staleBlob(), originalBlob: staleBlob(), width: 800, height: 1000 };

    await expect(
      runner.runSequential([stalePage], { loadPageSource: async () => stalePage })
    ).rejects.toMatchObject({
      code: 'OCR_IMAGE_READ_FAILED',
      message: expect.stringContaining('Tentar novamente')
    });
    let caught = null;
    try {
      await runner.runSequential([stalePage], { loadPageSource: async () => stalePage });
    } catch (error) {
      caught = error;
    }
    expect(caught?.code).toBe('OCR_IMAGE_READ_FAILED');
    expect(caught?.message).not.toContain('modelo de idioma');
    expect(mocks.recognizeInputs).toHaveLength(0);
  });

  it('grayscale usa Blob em RAM do original fresco e materializa o resultado', async () => {
    const originalBytes = new Uint8Array([5, 5, 5, 5]);
    const page = {
      id: 'p1',
      processedBlob: goodBlob(),
      originalBlob: goodBlob(originalBytes),
      width: 800,
      height: 1000,
      filter: 'bw',
      corners: null,
      rotation: 0
    };

    const resolved = await resolveOcrPageInput(page, { loadPageSource: async () => page });

    expect(mocks.grayscaleCalls).toHaveLength(1);
    const ramOriginal = mocks.grayscaleCalls[0][0];
    expect(ramOriginal).toBeInstanceOf(Blob);
    expect(Array.from(new Uint8Array(await ramOriginal.arrayBuffer()))).toEqual(Array.from(originalBytes));
    expect(Array.from(resolved.bytes)).toEqual([9, 9, 9]);
    expect(Array.from(resolved.processedBytes)).toEqual(Array.from(JPEG_BYTES));
  });

  it('falha do grayscale faz fallback para processedBytes sem derrubar a página', async () => {
    mocks.grayscaleImpl = async () => {
      const err = new Error('File could not be read! Code=8');
      err.name = 'NotFoundError';
      err.code = 8;
      throw err;
    };
    const page = {
      id: 'p1',
      processedBlob: goodBlob(),
      originalBlob: staleBlob(),
      width: 800,
      height: 1000,
      filter: 'bw'
    };

    const resolved = await resolveOcrPageInput(page, { loadPageSource: async () => page });

    expect(Array.from(resolved.bytes)).toEqual(Array.from(resolved.processedBytes));
    expect(Array.from(resolved.bytes)).toEqual(Array.from(JPEG_BYTES));
    expect(resolved.dims).toEqual({ width: 800, height: 1000 });
  });

  it('mismatch de geometria do cinza cai para processedBytes com dims do ramProcessedBlob (nunca page.width/height trocados)', async () => {
    // processedBlob real é paisagem 1600x600; metadados legados estão trocados (600x1600)
    stubDecodedDims(1600, 600);
    mocks.grayscaleImpl = async () => {
      const err = new Error('Geometria incompatível para o OCR: imagem 1600x600, alvo 600x1600.');
      err.name = 'OcrGeometryMismatchError';
      err.code = 'OCR_GRAYSCALE_GEOMETRY_MISMATCH';
      err.actualWidth = 1600;
      err.actualHeight = 600;
      err.targetWidth = 600;
      err.targetHeight = 1600;
      throw err;
    };
    const page = {
      id: 'p1',
      processedBlob: goodBlob(),
      originalBlob: goodBlob(),
      width: 600, // trocado de propósito: NÃO pode ser usado como dims
      height: 1600,
      filter: 'bw',
      corners: null,
      rotation: 0
    };

    const runner = new OcrRunner();
    const results = await runner.runSequential([page], { loadPageSource: async () => page });

    // Página não quebra, OCR roda sobre os bytes do processed e dims são os reais decodificados
    expect(results.get('p1').text).toContain('Olá mundo');
    expect(results.get('p1').imageWidth).toBe(1600);
    expect(results.get('p1').imageHeight).toBe(600);
    expect(mocks.recognizeInputs).toHaveLength(1);
    expect(mocks.recognizeInputs[0]).toBeInstanceOf(Uint8Array);
    expect(mocks.recognizeInputs[0]).not.toBeInstanceOf(Blob);
    expect(Array.from(mocks.recognizeInputs[0])).toEqual(Array.from(JPEG_BYTES));
  });
});
