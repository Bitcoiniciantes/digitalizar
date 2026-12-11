/**
 * Monitoramento e preparação manual do cache offline (Decisão D4).
 * Na Fase 1 monitora o App Shell (Service Worker + Cache Storage);
 * nas Fases 2, 3 e 4 integrará o pré-aquecimento seletivo de OpenCV, 1 variante WASM single-thread e modelo PT-BR.
 */

export const OFFLINE_CACHE_NAMES = {
  ENGINES: 'digitalizar-offline-engines',
  MODELS: 'digitalizar-offline-models',
  FONTS: 'digitalizar-offline-fonts'
};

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
  let hasOcrCore = false;
  let hasPorModel = false;
  let hasEngModel = false;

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
          if (path.includes('/tesseract/tesseract-core')) hasOcrCore = true;
          if (path.includes('/models/por.traineddata')) hasPorModel = true;
          if (path.includes('/models/eng.traineddata')) hasEngModel = true;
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
      ocrCore: hasOcrCore,
      porModel: hasPorModel,
      engModel: hasEngModel
    }
  };
}

/**
 * Prepara/atualiza o cache offline do aplicativo sob ação explícita do usuário.
 * @param {(info: { progress: number, message: string }) => void} [onProgress]
 */
export async function prepareOfflineUsage(onProgress) {
  const report = (progress, message) => {
    if (typeof onProgress === 'function') {
      onProgress({ progress, message });
    }
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Conecte-se à internet uma vez para preparar os arquivos offline.');
  }

  report(15, 'Verificando Service Worker local...');
  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.update().catch(() => {});
    }
  }

  report(35, 'Confirmando arquivos essenciais do aplicativo...');
  const coreUrls = ['/', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];
  if (typeof caches !== 'undefined') {
    const cache = await caches.open('digitalizar-shell-manual');
    for (const url of coreUrls) {
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (response.ok) {
          await cache.put(url, response.clone());
        }
      } catch {
        // Ignora falhas individuais em dev
      }
    }

    report(65, 'Baixando motor de imagem OpenCV 4.10 (9,9 MB)...');
    const engineCache = await caches.open(OFFLINE_CACHE_NAMES.ENGINES);
    const existingCv = await engineCache.match('/opencv/opencv.js');
    if (!existingCv) {
      try {
        const cvRes = await fetch('/opencv/opencv.js');
        if (cvRes.ok) {
          await engineCache.put('/opencv/opencv.js', cvRes.clone());
        }
      } catch {
        // Ignora se não disponível no servidor dev
      }
    }
  }

  report(100, 'App Shell e motor OpenCV prontos para uso offline.');
  return getOfflineCacheStatus();
}
