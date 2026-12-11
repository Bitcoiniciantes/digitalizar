/**
 * Monitoramento e preparação manual do cache offline (Decisão D4):
 * - Mantém App Shell leve (< 1 MB)
 * - Detecta a única variante WASM single-thread LSTM compatível com a CPU do aparelho (3,72 MB)
 * - Pré-carrega sob demanda via botão "Preparar uso offline": OpenCV 4.10 + worker + 1 core WASM + modelo por (e eng se ativado)
 */

import { relaxedSimd, simd } from 'wasm-feature-detect';

export const OFFLINE_CACHE_NAMES = {
  ENGINES: 'digitalizar-offline-engines',
  MODELS: 'digitalizar-offline-models',
  FONTS: 'digitalizar-offline-fonts'
};

/**
 * Seleciona a única variante single-thread LSTM do tesseract.js-core@7.0.0 compatível com este aparelho.
 * Espelha exatamente a lógica do getCore.js do Tesseract.js v7.
 * @returns {Promise<string>}
 */
export async function detectBestTesseractCoreUrl() {
  try {
    if (await relaxedSimd()) {
      return '/tesseract/tesseract-core-relaxedsimd-lstm.wasm.js';
    }
    if (await simd()) {
      return '/tesseract/tesseract-core-simd-lstm.wasm.js';
    }
  } catch {
    // Fallback para versão base sem SIMD
  }
  return '/tesseract/tesseract-core-lstm.wasm.js';
}

/**
 * Consulta o estado atual do Service Worker e dos caches offline no navegador.
 */
export async function getOfflineCacheStatus() {
  const swSupported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  const cacheSupported = typeof caches !== 'undefined';

  let swActive = false;
  if (swSupported) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      swActive = Boolean(reg?.active);
    } catch {
      swActive = false;
    }
  }

  let cachedEntriesCount = 0;
  let hasOpenCV = false;
  let hasOcrWorker = false;
  let hasOcrCore = false;
  let hasPorModel = false;
  let hasEngModel = false;
  let hasPdfFont = false;

  if (cacheSupported) {
    try {
      const names = await caches.keys();
      for (const name of names) {
        const cache = await caches.open(name);
        const requests = await cache.keys();
        cachedEntriesCount += requests.length;
        for (const req of requests) {
          const path = new URL(req.url).pathname;
          if (path.includes('/opencv/opencv.js')) hasOpenCV = true;
          if (path.includes('/tesseract/worker.min.js')) hasOcrWorker = true;
          if (path.includes('/tesseract/tesseract-core')) hasOcrCore = true;
          if (path.includes('/models/por.traineddata')) hasPorModel = true;
          if (path.includes('/models/eng.traineddata')) hasEngModel = true;
          if (path.includes('/fonts/Roboto-Regular.ttf')) hasPdfFont = true;
        }
      }
    } catch {
      // Cache Storage indisponível
    }
  }

  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;

  return {
    online,
    swSupported,
    swActive,
    cacheSupported,
    cachedEntriesCount,
    appShellReady: swActive && cachedEntriesCount > 0,
    engines: {
      opencv: hasOpenCV,
      ocrCore: hasOcrWorker && hasOcrCore,
      porModel: hasPorModel,
      engModel: hasEngModel,
      pdfFont: hasPdfFont
    }
  };
}

/**
 * Garante um arquivo em um cache específico se ainda não estiver presente.
 * @param {Cache} cache
 * @param {string} url
 */
async function ensureCached(cache, url) {
  const existing = await cache.match(url);
  if (existing) return true;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Falha HTTP ${response.status} ao baixar ${url}`);
  }
  await cache.put(url, response.clone());
  return true;
}

/**
 * Prepara/atualiza o cache offline do aplicativo sob ação explícita do usuário.
 * Baixa apenas 1 variante WASM single-thread compatível com o celular + por (e eng se ativado).
 *
 * @param {{
 *   includeEnglish?: boolean,
 *   onProgress?: (info: { progress: number, message: string }) => void
 * }} [options]
 */
export async function prepareOfflineUsage(options = {}) {
  const onProgress = typeof options === 'function' ? options : options?.onProgress;
  const includeEnglish = Boolean(typeof options === 'object' && options?.includeEnglish);

  const report = (progress, message) => {
    if (typeof onProgress === 'function') {
      onProgress({ progress, message });
    }
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Conecte-se à internet uma vez para preparar os arquivos offline.');
  }

  report(10, 'Verificando Service Worker local...');
  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.update().catch(() => {});
    }
  }

  if (typeof caches !== 'undefined') {
    report(20, 'Confirmando arquivos essenciais do aplicativo...');
    const shellCache = await caches.open('digitalizar-shell-manual');
    const coreUrls = ['/', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];
    for (const url of coreUrls) {
      try {
        await ensureCached(shellCache, url);
      } catch {
        // ignora em dev
      }
    }

    const engineCache = await caches.open(OFFLINE_CACHE_NAMES.ENGINES);
    report(40, 'Baixando motor de imagem OpenCV 4.10 (9,9 MB)...');
    await ensureCached(engineCache, '/opencv/opencv.js');

    report(60, 'Baixando motor OCR WASM single-thread (3,7 MB)...');
    await ensureCached(engineCache, '/tesseract/worker.min.js');
    const bestCoreUrl = await detectBestTesseractCoreUrl();
    await ensureCached(engineCache, bestCoreUrl);

    const modelCache = await caches.open(OFFLINE_CACHE_NAMES.MODELS);
    report(80, 'Baixando modelo de idioma Português (0,95 MB)...');
    await ensureCached(modelCache, '/models/por.traineddata.gz');

    if (includeEnglish) {
      report(88, 'Baixando modelo opcional de Inglês (1,87 MB)...');
      await ensureCached(modelCache, '/models/eng.traineddata.gz');
    }

    const fontCache = await caches.open(OFFLINE_CACHE_NAMES.FONTS);
    report(92, 'Baixando fonte TTF para PDF pesquisável (0,50 MB)...');
    await ensureCached(fontCache, '/fonts/Roboto-Regular.ttf');

    // Pré-carrega os chunks lazy do gerador de PDF e backup .zip para que o Workbox CacheFirst os fixe offline
    report(97, 'Preparando motores locais de PDF e backup...');
    await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit'), import('fflate')]).catch(() => {});
  }

  report(100, 'App, OpenCV, OCR e fonte PDF prontos para modo avião!');
  return getOfflineCacheStatus();
}
