import { describe, expect, it, vi } from 'vitest';

vi.mock('wasm-feature-detect', () => ({
  simd: async () => false,
  relaxedSimd: async () => false
}));

vi.mock('../../src/scanner/imageEnhancer.js', () => ({
  shouldUseGrayscaleForOcr: () => false,
  renderOcrGrayscaleBlob: async () => new Blob(['cinza'], { type: 'image/jpeg' })
}));

import { resolveOcrLanguageSelection } from '../../src/pwa/offlineAssets.js';
import { isOfflineCoreReady } from '../../src/ui/settings.js';

describe('C-PWA-02 — seleção de idioma por+eng só com modelo confirmado em cache', () => {
  it('(a) download falhando mantém por', async () => {
    const selection = await resolveOcrLanguageSelection({
      requestedLang: 'por+eng',
      hasEngCached: false,
      isOnline: true,
      ensureEnglish: async () => {
        throw new Error('Falha HTTP 500 ao baixar /models/v2/eng.traineddata.gz');
      }
    });

    expect(selection.lang).toBe('por');
    expect(selection.englishCached).toBe(false);
  });

  it("(b) retorno 'offline' de ensureEnglishModelCached não marca sucesso e mantém por", async () => {
    const selection = await resolveOcrLanguageSelection({
      requestedLang: 'por+eng',
      hasEngCached: false,
      isOnline: true,
      ensureEnglish: async () => 'offline'
    });

    expect(selection.lang).toBe('por');
    expect(selection.englishCached).toBe(false);
  });

  it('offline sem cache mantém por sem tentar download', async () => {
    const ensureEnglish = vi.fn(async () => 'cached');
    const selection = await resolveOcrLanguageSelection({
      requestedLang: 'por+eng',
      hasEngCached: false,
      isOnline: false,
      ensureEnglish
    });

    expect(selection.lang).toBe('por');
    expect(ensureEnglish).not.toHaveBeenCalled();
  });

  it('com eng já em cache permite por+eng mesmo offline', async () => {
    const ensureEnglish = vi.fn(async () => 'offline');
    const selection = await resolveOcrLanguageSelection({
      requestedLang: 'por+eng',
      hasEngCached: true,
      isOnline: false,
      ensureEnglish
    });

    expect(selection.lang).toBe('por+eng');
    expect(selection.englishCached).toBe(true);
    expect(ensureEnglish).not.toHaveBeenCalled();
  });

  it('com download concluído (cached) permite por+eng', async () => {
    const selection = await resolveOcrLanguageSelection({
      requestedLang: 'por+eng',
      hasEngCached: false,
      isOnline: true,
      ensureEnglish: async () => 'cached'
    });

    expect(selection.lang).toBe('por+eng');
    expect(selection.englishCached).toBe(true);
  });
});

describe('C-PWA-02 — selo "Pronto para modo avião" em settings', () => {
  const baseStatus = {
    appShellReady: true,
    engines: {
      opencv: true,
      ocrCore: true,
      porModel: true,
      engModel: false,
      pdfFont: true,
      dynamicChunks: true
    }
  };

  it('(d) allCoreReady é false quando ocrLang é por+eng e engModel é false', () => {
    expect(isOfflineCoreReady(baseStatus, 'por+eng')).toBe(false);
  });

  it('allCoreReady continua true para por sem engModel', () => {
    expect(isOfflineCoreReady(baseStatus, 'por')).toBe(true);
  });

  it('allCoreReady é true para por+eng quando engModel é true', () => {
    const status = { ...baseStatus, engines: { ...baseStatus.engines, engModel: true } };
    expect(isOfflineCoreReady(status, 'por+eng')).toBe(true);
  });
});
