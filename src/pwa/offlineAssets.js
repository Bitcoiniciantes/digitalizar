/**
 * Monitoramento e preparação manual do cache offline (Decisão D4 + Fase 6):
 * - Mantém App Shell leve (< 1 MB)
 * - Detecta a única variante WASM single-thread LSTM compatível com a CPU do aparelho (3,72 MB)
 * - Garante no Cache Storage TODOS os ativos pesados E TODOS os chunks JS dinâmicos (lazy-*)
 *   (Tesseract, pdf-lib, fontkit, fflate), eliminando erro "Failed to fetch dynamically imported module" em modo avião
 */

import { simd } from 'wasm-feature-detect';

export const OFFLINE_CACHE_NAMES = {
  ENGINES: 'digitalizar-offline-engines',
  // v2: URL nova (/models/v2/) + cache novo invalidam o tessdata_fast da v1.0 preso no cache immutable.
  MODELS: 'digitalizar-models-v2',
  FONTS: 'digitalizar-offline-fonts'
};

/** Cache de modelos da v1.0 (`tessdata_fast`); deve ser apagado para não ocupar cota no Safari iOS. */
export const LEGACY_MODEL_CACHE_NAME = 'digitalizar-offline-models';

/**
 * Apaga o cache de modelos legado da v1.0, se existir (best-effort, nunca lança).
 * Chamado ao verificar e ao preparar o cache offline.
 * @returns {Promise<boolean>} true se havia cache legado removido
 */
export async function deleteLegacyModelCache() {
  if (typeof caches === 'undefined') return false;
  try {
    return await caches.delete(LEGACY_MODEL_CACHE_NAME);
  } catch {
    return false;
  }
}

/**
 * Seleciona a única variante single-thread LSTM do tesseract.js-core@7.0.0 compatível com este aparelho.
 * Espelha exatamente a escolha em runtime do ocrEngine (corePath forçado terminando em .js):
 * NUNCA o build `relaxedsimd`, que aborta com o modelo tessdata_best
 * ("missing function: DotProductSSE"). Prefere `simd`; fallback para o core base.
 * @returns {Promise<string>}
 */
export async function detectBestTesseractCoreUrl() {
  try {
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
  // Limpa o cache de modelos v1 (tessdata_fast) antes de contar: ele não conta como "pronto" na v2
  // e não deve continuar ocupando espaço no Safari iOS.
  await deleteLegacyModelCache();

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
  let hasLazyPdflib = false;
  let hasLazyFontkit = false;
  let hasLazyFflate = false;
  let hasLazyTesseract = false;

  if (cacheSupported) {
    try {
      const names = await caches.keys();
      for (const name of names) {
        const cache = await caches.open(name);
        const requests = await cache.keys();
        cachedEntriesCount += requests.length;
        for (const req of requests) {
          const pathname = new URL(req.url).pathname;
          if (pathname.includes('/opencv/opencv.js')) hasOpenCV = true;
          if (pathname.includes('/tesseract/worker.min.js')) hasOcrWorker = true;
          if (pathname.includes('/tesseract/tesseract-core')) hasOcrCore = true;
          if (pathname.includes('/models/v2/por.traineddata')) hasPorModel = true;
          if (pathname.includes('/models/v2/eng.traineddata')) hasEngModel = true;
          if (pathname.includes('/fonts/Roboto-Regular.ttf')) hasPdfFont = true;
          if (pathname.includes('/assets/lazy-pdflib')) hasLazyPdflib = true;
          if (pathname.includes('/assets/lazy-fontkit')) hasLazyFontkit = true;
          if (pathname.includes('/assets/lazy-fflate')) hasLazyFflate = true;
          if (pathname.includes('/assets/lazy-tesseract')) hasLazyTesseract = true;
        }
      }
    } catch {
      // Cache Storage indisponível
    }
  }

  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const dynamicChunksReady = hasLazyPdflib && hasLazyFontkit && hasLazyFflate && hasLazyTesseract;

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
      pdfFont: hasPdfFont,
      dynamicChunks: dynamicChunksReady
    }
  };
}

/**
 * Garante um arquivo em um cache específico se ainda não estiver presente.
 * @param {Cache} cache
 * @param {string} url
 */
async function ensureCached(cache, url) {
  const existing = await cache.match(url, { ignoreVary: true });
  if (existing) return true;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Falha HTTP ${response.status} ao baixar ${url}`);
  }
  await cache.put(url, response.clone());
  return true;
}

/**
 * Aguarda brevemente o Service Worker estar pronto para garantir que a navegação offline funcione.
 */
async function waitForServiceWorkerReady(timeoutMs = 4000) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(resolve, timeoutMs))
    ]);
  } catch {
    // ignora
  }
}

/**
 * Prepara/atualiza o cache offline completo sob ação explícita do usuário:
 * - App Shell + manifest
 * - OpenCV 4.10 (9,90 MB)
 * - Tesseract Worker + apenas 1 variante WASM single-thread compatível com o celular (3,72 MB)
 * - Modelo Português (6,6 MB, tessdata_best) e opcionalmente Inglês (1,87 MB)
 * - Fonte Roboto-Regular.ttf (0,50 MB)
 * - Todos os chunks JS dinâmicos (lazy-tesseract, lazy-pdflib, lazy-fontkit, lazy-fflate) fixados
 *   diretamente no cache `digitalizar-offline-engines` para zero falha em Modo Avião real.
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

  report(8, 'Verificando Service Worker local...');
  await waitForServiceWorkerReady(4000);

  if (typeof caches !== 'undefined') {
    report(16, 'Confirmando arquivos essenciais do aplicativo...');
    const shellCache = await caches.open('digitalizar-shell-manual');
    const coreUrls = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];
    for (const url of coreUrls) {
      try {
        await ensureCached(shellCache, url);
      } catch {
        // ignora em dev
      }
    }

    const engineCache = await caches.open(OFFLINE_CACHE_NAMES.ENGINES);
    report(34, 'Baixando motor de imagem OpenCV 4.10 (9,9 MB)...');
    await ensureCached(engineCache, '/opencv/opencv.js');

    report(54, 'Baixando motor OCR WASM single-thread (3,7 MB)...');
    await ensureCached(engineCache, '/tesseract/worker.min.js');
    const bestCoreUrl = await detectBestTesseractCoreUrl();
    await ensureCached(engineCache, bestCoreUrl);

    const modelCache = await caches.open(OFFLINE_CACHE_NAMES.MODELS);
    // Apaga o cache legado da v1.0 (tessdata_fast) para liberar cota, principalmente no Safari iOS
    await deleteLegacyModelCache();
    report(70, 'Baixando modelo de idioma Português tessdata_best (6,6 MB)...');
    await ensureCached(modelCache, '/models/v2/por.traineddata.gz');

    if (includeEnglish) {
      report(78, 'Baixando modelo opcional de Inglês (1,87 MB)...');
      await ensureCached(modelCache, '/models/v2/eng.traineddata.gz');
    }

    const fontCache = await caches.open(OFFLINE_CACHE_NAMES.FONTS);
    report(84, 'Baixando fonte TTF para PDF pesquisável (0,50 MB)...');
    await ensureCached(fontCache, '/fonts/Roboto-Regular.ttf');

    // Descobre TODOS os chunks lazy-* de forma determinística via manifesto gerado no build
    // (não depende de os módulos terem sido carregados nesta sessão).
    report(92, 'Fixando módulos dinâmicos de OCR, PDF e backup .zip...');
    const lazyUrls = new Set();
    try {
      const res = await fetch('/lazy-chunks.json', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        for (const f of Array.isArray(data?.files) ? data.files : []) {
          if (typeof f === 'string' && f.startsWith('/assets/lazy-')) lazyUrls.add(f);
        }
      }
    } catch {
      // manifesto ausente (ex.: dev) — segue com fallback abaixo
    }

    await Promise.all([
      import('tesseract.js'),
      import('pdf-lib'),
      import('@pdf-lib/fontkit'),
      import('fflate')
    ]).catch(() => {});

    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const resources = performance.getEntriesByType('resource');
      for (const entry of resources) {
        if (!entry?.name) continue;
        try {
          const parsed = new URL(entry.name);
          if ((!origin || parsed.origin === origin) && parsed.pathname.startsWith('/assets/lazy-')) {
            lazyUrls.add(parsed.pathname);
          }
        } catch {
          // ignora URL inválida
        }
      }
    }
    for (const lazyPath of lazyUrls) {
      await ensureCached(engineCache, lazyPath);
    }
  }

  report(100, 'Verificando arquivos em cache...');
  return getOfflineCacheStatus();
}

/**
 * Lista (em PT-BR) o que ainda falta no cache offline segundo o status informado.
 * @param {Awaited<ReturnType<typeof getOfflineCacheStatus>>} status
 * @param {{ includeEnglish?: boolean }} [options]
 * @returns {string[]}
 */
export function listMissingOfflineAssets(status, { includeEnglish = false } = {}) {
  const missing = [];
  if (!status?.cacheSupported) return ['Cache Storage indisponível neste navegador'];
  const e = status.engines || {};
  if (!e.porModel) missing.push('modelo OCR em português');
  if (includeEnglish && !e.engModel) missing.push('modelo OCR em inglês');
  if (!e.opencv) missing.push('OpenCV');
  if (!e.ocrCore) missing.push('motor OCR (worker/WASM)');
  if (!e.pdfFont) missing.push('fonte do PDF');
  if (!e.dynamicChunks) missing.push('módulos dinâmicos (OCR/PDF/backup)');
  return missing;
}

/**
 * Baixa e fixa no cache o modelo de inglês (para o modo por+eng offline).
 * @returns {Promise<'cached'|'offline'>}
 */
export async function ensureEnglishModelCached() {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
  if (typeof caches === 'undefined') return 'offline';
  const modelCache = await caches.open(OFFLINE_CACHE_NAMES.MODELS);
  await deleteLegacyModelCache();
  await ensureCached(modelCache, '/models/v2/eng.traineddata.gz');
  return 'cached';
}

/**
 * Resolve a troca para o idioma `por+eng` sem nunca aprovar a seleção sem o
 * modelo de inglês confirmado em cache: já em cache vale mesmo offline; caso
 * contrário só um download com retorno `'cached'` aprova. Qualquer outro
 * desfecho (offline, sem Cache Storage ou falha de download) mantém `'por'`.
 * @param {{
 *   requestedLang?: string,
 *   hasEngCached?: boolean,
 *   isOnline?: boolean,
 *   ensureEnglish?: () => Promise<'cached'|'offline'>
 * }} [options]
 * @returns {Promise<{ lang: 'por'|'por+eng', englishCached: boolean }>}
 */
export async function resolveOcrLanguageSelection({
  requestedLang,
  hasEngCached = false,
  isOnline = true,
  ensureEnglish = ensureEnglishModelCached
} = {}) {
  if (requestedLang !== 'por+eng') {
    return { lang: 'por', englishCached: false };
  }
  if (hasEngCached) {
    return { lang: 'por+eng', englishCached: true };
  }
  if (!isOnline) {
    return { lang: 'por', englishCached: false };
  }
  try {
    const result = await ensureEnglish();
    return result === 'cached'
      ? { lang: 'por+eng', englishCached: true }
      : { lang: 'por', englishCached: false };
  } catch {
    return { lang: 'por', englishCached: false };
  }
}
