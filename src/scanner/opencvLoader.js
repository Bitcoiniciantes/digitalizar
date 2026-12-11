/**
 * Carregador sob demanda (lazy loading) do OpenCV.js 4.10.0 self-hosted (/opencv/opencv.js)
 * + rastreador estrito de memória para objetos cv.Mat / cv.MatVector (try/finally .delete()).
 */

let cvInstance = null;
let loadPromise = null;

// Contadores para auditoria automatizada de vazamento de memória (cv.Mat)
const memoryStats = {
  allocated: 0,
  deleted: 0,
  peakLive: 0
};

export function getMatMemoryStats() {
  return {
    allocated: memoryStats.allocated,
    deleted: memoryStats.deleted,
    live: memoryStats.allocated - memoryStats.deleted,
    peakLive: memoryStats.peakLive
  };
}

export function resetMatMemoryStats() {
  memoryStats.allocated = 0;
  memoryStats.deleted = 0;
  memoryStats.peakLive = 0;
}

/**
 * Cria um escopo determinístico para rastrear todos os cv.Mat/cv.MatVector criados
 * em uma operação e garantir .delete() em bloco try/finally.
 */
export function createMatScope() {
  /** @type {Array<{ delete: () => void }>} */
  const tracked = [];

  return {
    /**
     * Registra um objeto OpenCV (Mat, MatVector, etc.) para liberação garantida.
     * @template T
     * @param {T} obj
     * @returns {T}
     */
    track(obj) {
      if (obj && typeof obj.delete === 'function') {
        tracked.push(obj);
        memoryStats.allocated += 1;
        const live = memoryStats.allocated - memoryStats.deleted;
        if (live > memoryStats.peakLive) memoryStats.peakLive = live;
      }
      return obj;
    },

    /**
     * Libera imediatamente um objeto específico antes do fim do escopo (reduz pico de RAM).
     * @param {{ delete?: () => void }|null|undefined} obj
     */
    release(obj) {
      if (!obj) return;
      const idx = tracked.indexOf(obj);
      if (idx !== -1) {
        tracked.splice(idx, 1);
        try {
          obj.delete();
        } finally {
          memoryStats.deleted += 1;
        }
      }
    },

    /**
     * Libera todos os objetos restantes em ordem inversa de alocação.
     * Deve ser chamado sempre dentro de finally {}.
     */
    dispose() {
      for (let i = tracked.length - 1; i >= 0; i--) {
        const item = tracked[i];
        try {
          if (item && typeof item.delete === 'function') {
            item.delete();
          }
        } finally {
          memoryStats.deleted += 1;
        }
      }
      tracked.length = 0;
    }
  };
}

/**
 * Indica se o OpenCV.js já está carregado e pronto em memória.
 */
export function isOpenCVReady() {
  return Boolean(cvInstance && typeof cvInstance.Mat === 'function');
}

/**
 * Retorna a instância já inicializada do OpenCV (ou null se ainda não carregada).
 */
export function getLoadedOpenCV() {
  return isOpenCVReady() ? cvInstance : null;
}

/**
 * Resolve o objeto window.cv gerado pelo build Emscripten do @techstark/opencv-js 4.10.0.
 * Remove explicitamente `Module.then` ao finalizar para evitar loop infinito de assimilação
 * em `async/await` (bug clássico de builds Emscripten com thenable que retorna `Module`).
 * @param {any} rawCv
 */
function resolveOpenCVModule(rawCv) {
  return new Promise((resolve, reject) => {
    if (!rawCv) {
      reject(new Error('OpenCV.js não expôs o objeto global cv.'));
      return;
    }

    const finalize = (mod) => {
      if (mod && typeof mod.then === 'function') {
        try {
          delete mod.then;
        } catch {
          mod.then = undefined;
        }
      }
      resolve(mod);
    };

    if (typeof rawCv.Mat === 'function') {
      finalize(rawCv);
      return;
    }

    const timer = setTimeout(() => {
      reject(new Error('Tempo esgotado ao inicializar OpenCV.js local.'));
    }, 20000);

    if (typeof rawCv.then === 'function') {
      rawCv.then((mod) => {
        clearTimeout(timer);
        finalize(mod || rawCv);
      });
    } else {
      const prev = rawCv.onRuntimeInitialized;
      rawCv.onRuntimeInitialized = () => {
        clearTimeout(timer);
        if (typeof prev === 'function') prev();
        finalize(rawCv);
      };
    }
  });
}

/**
 * Carrega /opencv/opencv.js sob demanda (apenas na primeira operação de scanner).
 * Nunca chamado na abertura da tela inicial.
 * @returns {Promise<any>}
 */
export async function loadOpenCV() {
  if (isOpenCVReady()) return cvInstance;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    if (typeof window === 'undefined') {
      throw new Error('loadOpenCV requer ambiente de navegador.');
    }

    if (!window.cv) {
      await new Promise((resolve, reject) => {
        const existing = document.querySelector('script[data-opencv-local="true"]');
        if (existing) {
          existing.addEventListener('load', () => resolve(), { once: true });
          existing.addEventListener('error', () => reject(new Error('Falha ao carregar /opencv/opencv.js.')), {
            once: true
          });
          return;
        }

        const script = document.createElement('script');
        script.src = '/opencv/opencv.js';
        script.async = true;
        script.dataset.opencvLocal = 'true';
        script.onload = () => resolve();
        script.onerror = () =>
          reject(
            new Error(
              'Não foi possível carregar o motor de imagem local (/opencv/opencv.js). Verifique se o app já foi carregado online ao menos uma vez.'
            )
          );
        document.head.appendChild(script);
      });
    }

    const readyCv = await resolveOpenCVModule(window.cv);
    cvInstance = readyCv;
    window.__digitalizarMatStats = getMatMemoryStats;
    return cvInstance;
  })();

  try {
    return await loadPromise;
  } catch (error) {
    loadPromise = null;
    throw error;
  }
}
