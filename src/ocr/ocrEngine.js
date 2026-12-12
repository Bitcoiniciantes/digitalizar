/**
 * Motor OCR 100% local e self-hosted (Tesseract.js 7.0.0 + tesseract.js-core 7.0.0):
 * - Zero requisições externas (workerPath, corePath e langPath sempre na mesma origem)
 * - Variante WASM single-thread LSTM-only (sem SharedArrayBuffer, COOP ou COEP)
 * - Controle estrito de RAM no iOS: fila sequencial (1 página por vez, 1 único worker)
 * - Sempre chama worker.terminate() ao concluir, cancelar, falhar ou sair do fluxo
 * - Trata minimização do app no celular (visibilitychange + watchdog) sem corromper dados
 */

import { decodeImageWithExif } from '../utils/imageUtils.js';
import { translateErrorPtBr } from '../utils/fileUtils.js';
import { normalizeTesseractResult } from './ocrLayout.js';
import { renderOcrGrayscaleBlob, shouldUseGrayscaleForOcr } from '../scanner/imageEnhancer.js';
import { simd } from 'wasm-feature-detect';

export const OCR_LANGUAGES = {
  POR: 'por',
  POR_ENG: 'por+eng'
};

const WATCHDOG_TIMEOUT_MS = 60000; // modelo tessdata_best é mais lento em celulares

const ocrWorkerStats = {
  spawned: 0,
  terminated: 0
};

export function getOcrWorkerStats() {
  return {
    spawned: ocrWorkerStats.spawned,
    terminated: ocrWorkerStats.terminated,
    live: ocrWorkerStats.spawned - ocrWorkerStats.terminated
  };
}

if (typeof window !== 'undefined') {
  window.__digitalizarOcrStats = getOcrWorkerStats;
}

/**
 * Converte status internos do Tesseract.js em mensagens amigáveis em português brasileiro.
 * @param {string} status
 * @param {number} pageNum
 * @param {number} totalPages
 */
function translateOcrStatus(status, pageNum, totalPages) {
  const suffix = totalPages > 1 ? ` (página ${pageNum} de ${totalPages})` : '';
  switch (status) {
    case 'loading tesseract core':
      return 'Carregando motor OCR local (WASM)...';
    case 'initializing tesseract':
      return 'Inicializando motor OCR...';
    case 'loading language traineddata':
      return 'Carregando modelo de idioma local...';
    case 'initializing api':
      return 'Preparando reconhecimento em português...';
    case 'recognizing text':
      return `Reconhecendo texto${suffix}...`;
    default:
      return `Processando OCR${suffix}...`;
  }
}

/**
 * Resolve URLs absolutas same-origin para worker, core WASM e modelos tessdata_best (por) e tessdata_fast (eng).
 * Impede qualquer fallback silencioso para CDNs externas.
 */
export function getLocalTesseractPaths(origin = typeof window !== 'undefined' ? window.location.origin : '') {
  const base = origin ? origin.replace(/\/$/, '') : '';
  return {
    workerPath: `${base}/tesseract/worker.min.js`,
    corePath: `${base}/tesseract`,
    langPath: `${base}/models/v2`
  };
}

/**
 * Escolhe o arquivo do core WASM (terminar em `.js` força exatamente variantes no getCore do Tesseract.js).
 * NUNCA usa o build `relaxedsimd`: com o modelo tessdata_best ele aborta com
 * "missing function: _ZN9tesseract13DotProductSSEEPKfS1_i" (verificado em Chromium).
 * Usa `simd` quando disponível (Safari 16.4+/Chrome atuais) e o core base nos demais casos.
 * @param {string} coreDir diretório same-origin dos cores (ex.: `${origin}/tesseract`)
 * @param {{ simdSupported?: boolean }} [opts]
 */
export function getTesseractCorePath(coreDir, { simdSupported = false } = {}) {
  const clean = String(coreDir || '').replace(/\/$/, '');
  return simdSupported
    ? `${clean}/tesseract-core-simd-lstm.wasm.js`
    : `${clean}/tesseract-core-lstm.wasm.js`;
}

/**
 * Identifica falha de carregamento do modelo de inglês (`eng.traineddata`) na
 * criação do worker — ex.: "Network error while fetching …/eng.traineddata.gz.
 * Response code: 404", mensagem real do tesseract.js ao baixar o idioma.
 * Erros genéricos (WASM, cancelamento, imagem, armazenamento) não casam.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isEnglishModelLoadError(error) {
  const msg = typeof error === 'string' ? error : String(error?.message || error || '');
  if (!msg) return false;
  return (
    /eng\.traineddata/i.test(msg) ||
    (/\beng\b/i.test(msg) && /(traineddata|language|model|fetching|download|load)/i.test(msg))
  );
}

/**
 * Descobre as dimensões reais de um Blob de imagem (para registrar imageWidth/imageHeight exatos junto ao bbox).
 * @param {Blob} blob
 * @param {number} fallbackW
 * @param {number} fallbackH
 */
async function resolveBlobDimensions(blob, fallbackW, fallbackH) {
  if (fallbackW > 0 && fallbackH > 0) {
    return { width: fallbackW, height: fallbackH };
  }
  const decoded = await decodeImageWithExif(blob);
  try {
    return { width: decoded.width, height: decoded.height };
  } finally {
    decoded.release();
  }
}

/**
 * `File could not be read! Code=8` (NOT_FOUND_ERR) do FileReader interno do tesseract.js:
 * leitura da imagem no aparelho, NUNCA do modelo de idioma. Também cobre o arrayBuffer()
 * de um Blob do IndexedDB cujo handle foi invalidado por regravação no WebKit/Safari.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isImageReadError(error) {
  const name = typeof error === 'object' && error !== null ? String(error.name || '') : '';
  const code = typeof error === 'object' && error !== null ? error.code : undefined;
  const msg = typeof error === 'string' ? error : String(error?.message || error || '');
  return (
    name === 'NotFoundError' ||
    code === 8 ||
    /File could not be read|Code=8|NotFoundError|could not be read/i.test(msg)
  );
}

const STORAGE_ERROR_NAMES = new Set([
  'TransactionInactiveError',
  'AbortError',
  'UnknownError',
  'QuotaExceededError',
  'NS_ERROR_DOM_QUOTA_REACHED'
]);

/**
 * Erros de IndexedDB/armazenamento local vindos do salvamento incremental do OCR
 * (ex.: `savePagesOcr`). NUNCA são falha de modelo de idioma.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isIndexedDbError(error) {
  const name = typeof error === 'object' && error !== null ? String(error.name || '') : '';
  const msg = typeof error === 'string' ? error : String(error?.message || error || '');
  return (
    STORAGE_ERROR_NAMES.has(name) ||
    /IndexedDB|TransactionInactiveError|AbortError|UnknownError|QuotaExceededError/.test(msg)
  );
}

/**
 * Extrai o código técnico curto (TransactionInactiveError, AbortError...) para exibir
 * entre parênteses na mensagem amigável, sem despejar o erro cru do WebKit.
 * @param {unknown} error
 * @returns {string}
 */
export function extractStorageErrorCode(error) {
  const name = typeof error === 'object' && error !== null ? String(error.name || '') : '';
  if (STORAGE_ERROR_NAMES.has(name)) return name;
  const msg = typeof error === 'string' ? error : String(error?.message || error || '');
  const named = msg.match(/\b(TransactionInactiveError|AbortError|UnknownError|QuotaExceededError)\b/);
  if (named) return named[1];
  const wrapped = msg.match(/\(([^:()]+):/);
  if (wrapped && /^[A-Za-z0-9_.]+$/.test(wrapped[1].trim())) return wrapped[1].trim();
  return 'IndexedDB';
}

/**
 * Materializa os bytes de um Blob em RAM. A partir daqui nada toca o Blob do
 * IndexedDB: o tesseract.js recebe Uint8Array (loadImage retorna `new Uint8Array(data)`
 * sem FileReader) e as dimensões são medidas sobre Blob criado em memória.
 * @param {Blob} blob
 * @returns {Promise<Uint8Array>}
 */
export async function materializeBlobBytes(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!bytes.byteLength) {
    const err = new Error('Imagem vazia.');
    err.name = 'NotFoundError';
    err.code = 8;
    throw err;
  }
  return bytes;
}

/**
 * Resolve a entrada binária de uma página do OCR:
 * 1. relê a página fresca do IndexedDB via `loadPageSource` (quando disponível);
 * 2. materializa `processedBytes` em RAM e mede `dims` sobre Blob em memória;
 * 3. para grayscale suave, materializa `originalBlob` fresco em memória e gera o
 *    cinza a partir dele — qualquer falha aqui cai para `processedBytes` (nunca derruba o OCR);
 * 4. erro de leitura (Code=8/NotFoundError) tenta UMA re-leitura limpa antes de abortar.
 * @param {{ id: string, processedBlob?: Blob, originalBlob?: Blob, width?: number, height?: number, corners?: object, rotation?: number, filter?: string }} page
 * @param {{ loadPageSource?: (pageId: string) => Promise<object|null> }} [options]
 * @returns {Promise<{ sourcePage: object, bytes: Uint8Array, processedBytes: Uint8Array, dims: { width: number, height: number } }|null>}
 */
export async function resolveOcrPageInput(page, { loadPageSource } = {}) {
  let lastError = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const sourcePage = (loadPageSource ? await loadPageSource(page.id) : null) || page;
      const processedBlob = sourcePage.processedBlob || sourcePage.originalBlob;
      if (!processedBlob) return null;

      const processedBytes = await materializeBlobBytes(processedBlob);
      const ramProcessedBlob = new Blob([processedBytes], {
        type: processedBlob.type || 'image/jpeg'
      });
      // Blindagem de geometria: dims SEMPRE medidos do ramProcessedBlob real —
      // nunca confiar em page.width/height (metadados legados podem estar trocados
      // e o sanitizeBbox descartaria palavras / o resize do cinza distorceria o texto).
      const dims = await resolveBlobDimensions(ramProcessedBlob, 0, 0);

      let bytes = processedBytes;
      if (sourcePage.originalBlob && dims.width > 0 && dims.height > 0 && shouldUseGrayscaleForOcr(sourcePage.filter)) {
        try {
          const originalBytes = await materializeBlobBytes(sourcePage.originalBlob);
          const ramOriginalBlob = new Blob([originalBytes], {
            type: sourcePage.originalBlob.type || 'image/jpeg'
          });
          const grayBlob = await renderOcrGrayscaleBlob(ramOriginalBlob, {
            corners: sourcePage.corners,
            rotation: sourcePage.rotation,
            width: dims.width,
            height: dims.height
          });
          bytes = await materializeBlobBytes(grayBlob);
        } catch (error) {
          // Fallback seguro (inclusive OCR_GRAYSCALE_GEOMETRY_MISMATCH): grayscale é
          // otimização — nunca derruba o OCR nem envia imagem distorcida/girada.
          // bytes e dims continuam 1:1 com o ramProcessedBlob efetivamente enviado.
          if (import.meta.env?.DEV) {
            const warnInfo = {
              pageId: sourcePage.id || page.id,
              targetWidth: error?.targetWidth ?? dims.width,
              targetHeight: error?.targetHeight ?? dims.height
            };
            if (error?.actualWidth !== undefined) warnInfo.actualWidth = error.actualWidth;
            if (error?.actualHeight !== undefined) warnInfo.actualHeight = error.actualHeight;
            console.warn('[OCR] Cinza descartado; usando processedBlob em RAM.', warnInfo);
          }
          bytes = processedBytes;
        }
      }

      return { sourcePage, bytes, processedBytes, dims };
    } catch (error) {
      lastError = error;
      if (!isImageReadError(error) || attempt === 1) throw error;
      // Code=8/NotFoundError: uma re-leitura limpa do IndexedDB antes de abortar
    }
  }

  throw lastError || new Error('Não foi possível ler a imagem da página.');
}

/**
 * Controlador de execução OCR sequencial com cancelamento e proteção contra minimização mobile.
 */
export class OcrRunner {
  constructor() {
    this.activeWorker = null;
    this.isRunning = false;
    this.cancelled = false;
    this._abortReject = null;
    this._watchdogTimer = null;
    this._visibilityHandler = null;
    this._wasHiddenDuringRun = false;
  }

  /**
   * Cancela o OCR imediatamente e encerra o Web Worker para liberar memória.
   */
  async cancel() {
    this.cancelled = true;
    this._clearGuards();
    if (this._abortReject) {
      const rejectFn = this._abortReject;
      this._abortReject = null;
      rejectFn(new Error('OCR_CANCELLED'));
    }
    await this._terminateWorker();
  }

  async _terminateWorker() {
    const worker = this.activeWorker;
    this.activeWorker = null;
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // Ignora erro caso worker já tenha sido encerrado
      } finally {
        ocrWorkerStats.terminated += 1;
      }
    }
  }

  _clearGuards() {
    if (this._watchdogTimer) {
      clearTimeout(this._watchdogTimer);
      this._watchdogTimer = null;
    }
    if (this._visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._visibilityHandler);
      this._visibilityHandler = null;
    }
  }

  _bumpWatchdog() {
    if (this._watchdogTimer) clearTimeout(this._watchdogTimer);
    this._watchdogTimer = setTimeout(() => {
      if (!this.isRunning) return;
      const errCode = this._wasHiddenDuringRun ? 'OCR_BACKGROUND_INTERRUPTED' : 'OCR_TIMEOUT';
      if (this._abortReject) {
        const rejectFn = this._abortReject;
        this._abortReject = null;
        rejectFn(new Error(errCode));
      }
      this._terminateWorker();
    }, WATCHDOG_TIMEOUT_MS);
  }

  /**
   * Executa OCR localmente em uma lista de páginas em fila sequencial estrita (1 página por vez).
   *
   * @param {Array<{ id: string, processedBlob?: Blob, originalBlob?: Blob, width?: number, height?: number }>} pages
   * @param {{
   *   lang?: 'por'|'por+eng',
   *   onProgress?: (info: { percent: number, statusText: string, currentPage: number, totalPages: number }) => void,
   *   onPageDone?: (pageId: string, ocrData: object, pageIndex: number) => Promise<void>|void,
   *   loadPageSource?: (pageId: string) => Promise<object|null>,
   *   onLanguageFallback?: (info: { fromLang: string, toLang: string }) => void
   * }} [options]
   * @returns {Promise<Map<string, object>>} Mapa pageId -> ocrData estruturado (com words/lines/bbox)
   */
  async runSequential(
    pages,
    { lang = OCR_LANGUAGES.POR, onProgress, onPageDone, loadPageSource, onLanguageFallback } = {}
  ) {
    if (this.isRunning) {
      throw new Error('Já existe um reconhecimento de texto em andamento.');
    }
    if (!Array.isArray(pages) || pages.length === 0) {
      throw new Error('Nenhuma página disponível para reconhecimento de texto.');
    }

    const safeLang = lang === OCR_LANGUAGES.POR_ENG ? OCR_LANGUAGES.POR_ENG : OCR_LANGUAGES.POR;
    const totalPages = pages.length;

    this.isRunning = true;
    this.cancelled = false;
    this._wasHiddenDuringRun = false;

    const results = new Map();
    let currentPageIndex = 0;
    let runFinalized = false;

    const report = (percent, statusText) => {
      if (typeof onProgress === 'function') {
        onProgress({
          percent: Math.max(0, Math.min(100, Math.round(percent))),
          statusText,
          currentPage: currentPageIndex + 1,
          totalPages
        });
      }
    };

    const abortPromise = new Promise((_, reject) => {
      this._abortReject = reject;
    });

    if (typeof document !== 'undefined') {
      this._visibilityHandler = () => {
        if (document.visibilityState === 'hidden' && this.isRunning) {
          this._wasHiddenDuringRun = true;
        } else if (document.visibilityState === 'visible' && this.isRunning && this._wasHiddenDuringRun) {
          // Dá janela curta para o worker retomar após voltar do background; se travado, o watchdog recupera
          this._bumpWatchdog();
        }
      };
      document.addEventListener('visibilitychange', this._visibilityHandler);
    }

    try {
      report(3, 'Carregando motor OCR local...');
      this._bumpWatchdog();

      // Carregamento sob demanda (lazy import) — nunca entra na abertura da tela inicial
      const { createWorker, OEM } = await import('tesseract.js');
      if (this.cancelled) throw new Error('OCR_CANCELLED');

      const paths = getLocalTesseractPaths();
      // Força core simd/base (nunca relaxedsimd, incompatível com tessdata_best) via caminho terminado em .js
      let simdSupported = false;
      try {
        simdSupported = await simd();
      } catch {
        simdSupported = false;
      }
      paths.corePath = getTesseractCorePath(paths.corePath, { simdSupported });
      if (this.cancelled) throw new Error('OCR_CANCELLED');

      const spawnWorker = async (workerLang) => {
        let workerInitError = null;

        const workerPromise = createWorker(workerLang, OEM.LSTM_ONLY, {
          workerPath: paths.workerPath,
          corePath: paths.corePath,
          langPath: paths.langPath,
          workerBlobURL: false,
          gzip: true,
          cacheMethod: 'none', // Cache unificado via Workbox Cache Storage (evita duplicação no IndexedDB)
          logger: (msg) => {
            if (this.cancelled || !msg) return;
            this._bumpWatchdog();
            const p = Number(msg.progress) || 0;
            const statusText = translateOcrStatus(msg.status, currentPageIndex + 1, totalPages);

            if (msg.status === 'recognizing text') {
              // 20% reservado para inicialização + 80% distribuído entre as páginas sequenciais
              const base = 20 + (currentPageIndex / totalPages) * 80;
              const span = (1 / totalPages) * 80;
              report(base + p * span, statusText);
            } else {
              report(5 + p * 15, statusText);
            }
          },
          errorHandler: (err) => {
            workerInitError = err;
          }
        });

        ocrWorkerStats.spawned += 1;
        workerPromise.then(
          (w) => {
            if (this.cancelled || runFinalized) {
              Promise.resolve(w.terminate())
                .catch(() => {})
                .finally(() => {
                  ocrWorkerStats.terminated += 1;
                });
            } else {
              this.activeWorker = w;
            }
          },
          () => {
            ocrWorkerStats.terminated += 1;
          }
        );

        const spawnedWorker = await Promise.race([workerPromise, abortPromise]);

        if (this.cancelled) throw new Error('OCR_CANCELLED');
        if (workerInitError) throw new Error(String(workerInitError));
        return spawnedWorker;
      };

      let effectiveLang = safeLang;
      let worker;
      try {
        worker = await spawnWorker(safeLang);
      } catch (firstError) {
        // Só a falha de carregamento do modelo `eng` cai uma vez para `por`;
        // cancelamento e qualquer outro erro propagam sem fallback.
        if (
          this.cancelled ||
          firstError?.message === 'OCR_CANCELLED' ||
          safeLang !== OCR_LANGUAGES.POR_ENG ||
          !isEnglishModelLoadError(firstError)
        ) {
          throw firstError;
        }
        await this._terminateWorker();
        effectiveLang = OCR_LANGUAGES.POR;
        if (typeof onLanguageFallback === 'function') {
          onLanguageFallback({ fromLang: safeLang, toLang: effectiveLang });
        }
        worker = await spawnWorker(effectiveLang);
      }

      // Fila sequencial estrita: 1 página por vez para proteger RAM no iPhone/Android
      for (let i = 0; i < totalPages; i++) {
        if (this.cancelled) throw new Error('OCR_CANCELLED');
        currentPageIndex = i;
        this._bumpWatchdog();

        const page = pages[i];
        if (!page.processedBlob && !page.originalBlob) continue;

        report(
          20 + (i / totalPages) * 80,
          totalPages > 1 ? `Reconhecendo página ${i + 1} de ${totalPages}...` : 'Reconhecendo texto...'
        );

        // Leitura fresca do IndexedDB + materialização em RAM (Uint8Array):
        // nunca passar ao tesseract.js um Blob retido de before gravações (WebKit invalida
        // o handle após put() e o FileReader interno aborta com Code=8). O grayscale suave
        // (mesmas dimensões do processedBlob => bbox 1:1) e seu fallback vivem em
        // resolveOcrPageInput; aqui só entra byte[] pronto.
        const resolved = await resolveOcrPageInput(page, { loadPageSource });
        if (!resolved) continue;
        const { bytes: ocrInputBytes, dims } = resolved;

        // API Tesseract.js v7: solicitar explicitamente { text: true, blocks: true } para obter palavras, linhas e bbox!
        const recognizePromise = worker.recognize(ocrInputBytes, {}, { text: true, blocks: true });
        const { data } = await Promise.race([recognizePromise, abortPromise]);

        if (this.cancelled) throw new Error('OCR_CANCELLED');

        const ocrData = normalizeTesseractResult(data, {
          lang: effectiveLang,
          imageWidth: dims.width,
          imageHeight: dims.height
        });

        results.set(page.id, ocrData);

        if (typeof onPageDone === 'function') {
          await onPageDone(page.id, ocrData, i);
        }
      }

      report(100, 'Texto reconhecido com sucesso!');
      return results;
    } catch (error) {
      const msg = error?.message || String(error);
      if (msg === 'OCR_CANCELLED') {
        const cancelledErr = new Error('Reconhecimento de texto cancelado.');
        cancelledErr.code = 'OCR_CANCELLED';
        throw cancelledErr;
      }
      if (msg === 'OCR_BACKGROUND_INTERRUPTED') {
        const bgErr = new Error(
          'O reconhecimento foi interrompido porque o aplicativo foi minimizado. Toque em "Tentar novamente".'
        );
        bgErr.code = 'OCR_BACKGROUND_INTERRUPTED';
        throw bgErr;
      }
      if (msg === 'OCR_TIMEOUT') {
        const toErr = new Error(
          'O reconhecimento demorou mais que o esperado no dispositivo. Toque em "Tentar novamente".'
        );
        toErr.code = 'OCR_TIMEOUT';
        throw toErr;
      }
      if (isImageReadError(error)) {
        const readErr = new Error(
          'Não foi possível ler a imagem desta página no aparelho. Toque em "Tentar novamente".'
        );
        readErr.code = 'OCR_IMAGE_READ_FAILED';
        throw readErr;
      }
      const translated = translateErrorPtBr(error, '');
      if (translated.startsWith('Recursos offline ausentes') || translated.startsWith('Armazenamento cheio')) {
        throw new Error(translated);
      }
      if (isIndexedDbError(error)) {
        // Falha ao salvar/ler no armazenamento local — nunca culpar o modelo de idioma
        const storageErr = new Error(
          `Falha ao salvar ou ler o documento no armazenamento local (${extractStorageErrorCode(error)}). Toque em "Tentar novamente".`
        );
        storageErr.code = 'OCR_STORAGE_FAILED';
        throw storageErr;
      }
      throw new Error(
        `Não foi possível concluir o OCR local (${msg}). Verifique se o modelo de idioma já está em cache.`
      );
    } finally {
      runFinalized = true;
      this._clearGuards();
      this._abortReject = null;
      this.isRunning = false;
      // Regra obrigatória: SEMPRE encerrar o worker para liberar memória WASM no iOS
      await this._terminateWorker();
    }
  }
}
