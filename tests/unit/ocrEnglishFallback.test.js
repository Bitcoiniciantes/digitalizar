import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createWorkerLangs: [],
  createWorkerImpl: null
}));

vi.mock('tesseract.js', () => ({
  createWorker: async (lang) => {
    mocks.createWorkerLangs.push(lang);
    return mocks.createWorkerImpl(lang);
  },
  OEM: { LSTM_ONLY: 1 }
}));

vi.mock('wasm-feature-detect', () => ({
  simd: async () => false,
  relaxedSimd: async () => false
}));

vi.mock('../../src/scanner/imageEnhancer.js', () => ({
  shouldUseGrayscaleForOcr: () => false,
  renderOcrGrayscaleBlob: async () => new Blob(['cinza'], { type: 'image/jpeg' })
}));

import { isEnglishModelLoadError, OcrRunner } from '../../src/ocr/ocrEngine.js';

function fakeWorker() {
  return {
    recognize: async () => ({ data: { text: 'Olá mundo', confidence: 99, blocks: [] } }),
    terminate: async () => {}
  };
}

const originalCreateImageBitmap = globalThis.createImageBitmap;

beforeEach(() => {
  mocks.createWorkerLangs.length = 0;
  mocks.createWorkerImpl = async () => fakeWorker();
  globalThis.createImageBitmap = async () => ({
    width: 800,
    height: 1000,
    close() {}
  });
});

afterEach(() => {
  if (originalCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
  else globalThis.createImageBitmap = originalCreateImageBitmap;
});

const page = () => ({
  id: 'p1',
  processedBlob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1])], { type: 'image/jpeg' }),
  width: 800,
  height: 1000,
  filter: 'original'
});

describe('C-PWA-02 — fallback por+eng → por quando o modelo eng falha ao carregar', () => {
  it('(c) eng ausente cai uma vez para por, sinaliza o fallback e não quebra a página', async () => {
    mocks.createWorkerImpl = async (lang) => {
      if (lang === 'por+eng') {
        throw new Error(
          'Network error while fetching http://localhost/models/v2/eng.traineddata.gz. Response code: 404'
        );
      }
      return fakeWorker();
    };

    const onLanguageFallback = vi.fn();
    const runner = new OcrRunner();
    const results = await runner.runSequential([page()], {
      lang: 'por+eng',
      loadPageSource: async (pageId) => page(),
      onLanguageFallback
    });

    expect(mocks.createWorkerLangs).toEqual(['por+eng', 'por']);
    expect(onLanguageFallback).toHaveBeenCalledTimes(1);
    expect(onLanguageFallback).toHaveBeenCalledWith(
      expect.objectContaining({ fromLang: 'por+eng', toLang: 'por' })
    );
    expect(results.get('p1').text).toContain('Olá mundo');
    expect(results.get('p1').lang).toBe('por');
  });

  it('erro genérico de createWorker não faz fallback', async () => {
    mocks.createWorkerImpl = async () => {
      throw new Error('Erro inesperado do motor WASM');
    };

    const onLanguageFallback = vi.fn();
    const runner = new OcrRunner();
    await expect(
      runner.runSequential([page()], {
        lang: 'por+eng',
        loadPageSource: async () => page(),
        onLanguageFallback
      })
    ).rejects.toThrow(/Erro inesperado do motor WASM/);

    expect(mocks.createWorkerLangs).toEqual(['por+eng']);
    expect(onLanguageFallback).not.toHaveBeenCalled();
  });

  it('isEnglishModelLoadError só classifica falha de carregamento do modelo eng', () => {
    expect(
      isEnglishModelLoadError(
        new Error('Network error while fetching http://localhost/models/v2/eng.traineddata.gz. Response code: 404')
      )
    ).toBe(true);
    expect(isEnglishModelLoadError(new Error('Failed to load language eng.traineddata'))).toBe(true);
    expect(isEnglishModelLoadError(new Error('Erro inesperado do motor WASM'))).toBe(false);
    expect(
      isEnglishModelLoadError(new Error('Network error while fetching http://localhost/models/v2/por.traineddata.gz'))
    ).toBe(false);
    expect(isEnglishModelLoadError(null)).toBe(false);
  });
});
