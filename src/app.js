/**
 * Ponto de entrada principal do aplicativo Digitalizar (100% mobile, 100% local).
 */

import './styles/main.css';
import { registerSW } from 'virtual:pwa-register';

import { getStorageStatus, requestPersistentStorage } from './database/db.js';
import {
  createFolder,
  deleteDocument,
  deleteFolder,
  getDocumentWithPages,
  getLocalStats,
  getPageById,
  getSetting,
  listDocuments,
  listFolders,
  renameFolder,
  savePagesOcr,
  setSetting,
  updateDocument,
  updatePageEditedOcrText
} from './database/documentRepository.js';
import { exportLocalBackupZip, restoreLocalBackupZip } from './database/backupService.js';
import { InstallController } from './pwa/installGuide.js';
import { getOfflineCacheStatus, listMissingOfflineAssets, prepareOfflineUsage, resolveOcrLanguageSelection } from './pwa/offlineAssets.js';
import { processGalleryFiles } from './camera/galleryService.js';
import { ScanSession } from './scanner/scanner.js';
import { OCR_LANGUAGES, OcrRunner } from './ocr/ocrEngine.js';
import {
  generateDocumentPdfBlob,
  hasSearchableOcrData,
  sharePdfBlobWithFallback,
  triggerBlobDownload,
  triggerPdfDownload
} from './pdf/pdfExport.js';
import { ObjectUrlRegistry, translateErrorPtBr } from './utils/fileUtils.js';

import { renderHomeView } from './ui/home.js';
import { renderCameraView } from './ui/camera.js';
import { renderEditorView } from './ui/editor.js';
import { renderDocumentViewer } from './ui/documentViewer.js';
import { renderFoldersView } from './ui/folders.js';
import { renderSettingsView } from './ui/settings.js';
import { renderPrivacyView } from './ui/privacy.js';
import { createInstallModal } from './ui/installModal.js';

const SETTING_BANNER_DISMISSED = 'pwaBannerDismissed';
const SETTING_LIVE_EDGES = 'liveEdgeDetectionEnabled';
const SETTING_OCR_LANG = 'ocrLanguage';

const rootEl = document.getElementById('app');
const urlRegistry = new ObjectUrlRegistry();
const installController = new InstallController();
const scanSession = new ScanSession();
const ocrRunner = new OcrRunner();

let activeViewCleanup = null;
let applyPendingSwUpdate = null;
let ocrStarting = false;
let pdfStarting = false;
let homeImportToken = 0;
/** Tarefa pesada (OCR/PDF) em andamento: { type, docId } */
let busyJob = null;
const BUSY_OTHER_DOC_MSG = 'OCR/PDF em andamento em outro documento';

function beginBusyJob(type, docId) {
  const job = { type, docId };
  busyJob = job;
  return job;
}

function endBusyJob(job) {
  if (busyJob !== job) return;
  busyJob = null;
  // Reabilita botões do Visualizador de outro documento
  if (state.view === 'viewer' && state.currentDocBundle && state.currentDocBundle.document.id !== job.docId) {
    render();
  }
}

function isBusyWithOtherDoc(docId) {
  return Boolean(busyJob && busyJob.docId !== docId);
}

const state = {
  view: 'home', // 'home' | 'camera' | 'editor' | 'viewer' | 'folders' | 'settings' | 'privacy'
  viewParams: {},
  updateAvailable: false,
  editorMode: 'crop', // 'crop' | 'enhance'
  editorShowSliders: false,
  liveDetectionEnabled: false,
  ocrLang: OCR_LANGUAGES.POR,
  ocrState: {
    running: false,
    percent: 0,
    statusText: '',
    error: ''
  },
  pdfState: {
    docId: null,
    generating: false,
    message: '',
    needsOcrPrompt: false,
    lastPdf: null
  },
  /** Aba ativa do Visualizador e página exibida (preservadas ao alternar entre abas). */
  viewerTab: 'pages',
  viewerPageIndex: 0,
  pdfQuality: 'high',
  homeBusyMessage: '',
  documents: [],
  folders: [],
  activeFolderId: 'ALL',
  searchQuery: '',
  currentDocBundle: null,
  /** Rascunhos não salvos dos textareas de OCR (pageId -> texto). */
  ocrDrafts: new Map(),
  bannerDismissed: false,
  installModalOpen: false,
  installModalTab: 'android',
  storageStatus: { supported: false, usage: 0, quota: 0, percent: 0, persisted: false },
  localStats: { documentsCount: 0, pagesCount: 0, foldersCount: 0, blobBytes: 0 },
  offlineStatus: {
    online: true,
    swSupported: false,
    swActive: false,
    cacheSupported: false,
    cachedEntriesCount: 0,
    appShellReady: false,
    engines: { opencv: false, ocrCore: false, porModel: false, engModel: false }
  },
  offlineBusy: false,
  offlineMessage: '',
  backupState: {
    busy: false,
    percent: 0,
    message: '',
    error: ''
  },
  toastMessage: '',
  toastTimer: null
};

function showToast(message) {
  state.toastMessage = translateErrorPtBr(message, '');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  renderToastOnly();
  state.toastTimer = setTimeout(() => {
    state.toastMessage = '';
    renderToastOnly();
  }, 3000);
}

function renderToastOnly() {
  const existing = rootEl.querySelector('.toast');
  if (existing) existing.remove();
  if (!state.toastMessage) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.textContent = state.toastMessage;
  rootEl.appendChild(toast);
}

/**
 * Atualiza a barra de progresso do OCR sem destruir os campos/imagens do Visualizador.
 */
function updateOcrProgressDomOnly() {
  const statusEl = rootEl.querySelector('[data-el="ocr-status-text"]');
  const pctEl = rootEl.querySelector('[data-el="ocr-status-pct"]');
  const fillEl = rootEl.querySelector('[data-el="ocr-meter-fill"]');
  if (statusEl) statusEl.textContent = state.ocrState.statusText;
  if (pctEl) pctEl.textContent = `${state.ocrState.percent}%`;
  if (fillEl) fillEl.style.width = `${Math.max(4, state.ocrState.percent)}%`;
}

function cleanupCurrentView() {
  if (typeof activeViewCleanup === 'function') {
    try {
      activeViewCleanup();
    } catch {
      // ignora erro isolado
    }
    activeViewCleanup = null;
  }
}

async function refreshHomeData() {
  const [folders, documents] = await Promise.all([
    listFolders(),
    listDocuments({ folderId: state.activeFolderId, query: state.searchQuery })
  ]);
  state.folders = folders;
  state.documents = documents;
}

async function refreshSettingsData() {
  const [storageStatus, localStats, offlineStatus] = await Promise.all([
    getStorageStatus(),
    getLocalStats(),
    getOfflineCacheStatus()
  ]);
  state.storageStatus = storageStatus;
  state.localStats = localStats;
  state.offlineStatus = offlineStatus;
}

async function navigate(view, params = {}) {
  // Invalida importações da Home em andamento
  homeImportToken++;
  state.homeBusyMessage = '';

  // Se o usuário sair do visualizador durante um OCR ativo, encerra o worker para liberar RAM
  if (state.view === 'viewer' && view !== 'viewer' && ocrRunner.isRunning) {
    await ocrRunner.cancel();
    state.ocrState = { running: false, percent: 0, statusText: '', error: '' };
  }

  if (state.view === 'viewer' && view !== 'viewer') {
    state.pdfState = { docId: null, generating: false, message: '', needsOcrPrompt: false, lastPdf: null };
  }

  if (state.view === 'viewer' && view !== 'viewer') {
    // Libera Blobs da RAM (iOS) e descarta rascunhos ao sair do Visualizador
    state.currentDocBundle = null;
    state.ocrDrafts.clear();
  }

  cleanupCurrentView();

  if (view === 'camera' && params.resetSession !== false && state.view === 'home') {
    scanSession.reset();
    if (state.activeFolderId && state.activeFolderId !== 'ALL' && state.activeFolderId !== 'NONE') {
      scanSession.folderId = state.activeFolderId;
    }
  }

  state.view = view;
  state.viewParams = params;

  if (view === 'editor' && params.mode) {
    state.editorMode = params.mode;
    state.editorShowSliders = false;
  }

  if (view === 'home') {
    await refreshHomeData();
  } else if (view === 'folders') {
    const [folders, docs] = await Promise.all([listFolders(), listDocuments()]);
    state.folders = folders;
    state.documents = docs;
  } else if (view === 'editor') {
    state.folders = await listFolders();
  } else if (view === 'viewer' && params.docId) {
    state.ocrState = { running: false, percent: 0, statusText: '', error: '' };
    state.pdfState = { docId: params.docId, generating: false, message: '', needsOcrPrompt: false, lastPdf: null };
    state.viewerTab = 'pages';
    state.viewerPageIndex = 0;
    state.pdfQuality = 'high';
    const [bundle, folders] = await Promise.all([getDocumentWithPages(params.docId), listFolders()]);
    state.currentDocBundle = bundle;
    state.folders = folders;
  } else if (view === 'settings') {
    await refreshSettingsData();
  }

  render();
}

async function handleRunOcr(docId, { replaceEdited = false } = {}) {
  if (isBusyWithOtherDoc(docId)) {
    showToast(BUSY_OTHER_DOC_MSG);
    return;
  }
  if (ocrStarting || pdfStarting || ocrRunner.isRunning || state.ocrState.running) return;
  ocrStarting = true;
  const job = beginBusyJob('ocr', docId);

  try {
    const bundle = await getDocumentWithPages(docId);
    if (!bundle || bundle.pages.length === 0) {
      showToast('Nenhuma página encontrada para executar OCR.');
      return;
    }
    if (state.view !== 'viewer' || (state.currentDocBundle && state.currentDocBundle.document.id !== docId)) {
      return;
    }

    state.currentDocBundle = bundle;
    state.ocrState = {
      running: true,
      percent: 2,
      statusText: 'Iniciando motor OCR local...',
      error: ''
    };
    render();

    let ocrOutcome = null;
    // Fallback por+eng → por sinalizado pelo runner: toast uma única vez nesta execução
    let ocrLanguageFallback = false;
    try {
      await ocrRunner.runSequential(bundle.pages, {
        lang: state.ocrLang,
        onLanguageFallback: () => {
          ocrLanguageFallback = true;
        },
        // Leitura fresca direto do IndexedDB a cada página: regravar o registro após
        // cada página invalida no WebKit os Blobs retidos em `bundle` (FileReader Code=8)
        loadPageSource: (pageId) => getPageById(pageId),
        onProgress: ({ percent, statusText }) => {
          if (state.view !== 'viewer' || state.currentDocBundle?.document?.id !== docId) return;
          state.ocrState.percent = percent;
          state.ocrState.statusText = statusText;
          updateOcrProgressDomOnly();
        },
        onPageDone: async (pageId, ocrData) => {
          const prevPage =
            state.currentDocBundle?.pages?.find((p) => p.id === pageId) ||
            bundle.pages.find((p) => p.id === pageId);
          const prevOcr = prevPage?.ocrData;
          const hasCustomEdit =
            !replaceEdited &&
            prevOcr &&
            typeof prevOcr.editedText === 'string' &&
            (prevOcr.userEdited === true ||
              (prevOcr.editedText.trim().length > 0 && prevOcr.editedText !== prevOcr.text));
          const nextOcrData = hasCustomEdit ? { ...ocrData, editedText: prevOcr.editedText, userEdited: true } : ocrData;
          if (!hasCustomEdit) state.ocrDrafts.delete(pageId);
          // Salva incrementalmente página a página para não perder progresso se o celular minimizar o app.
          // Não adotar `updated` em state: seus Blobs foram lidos dentro da transação de escrita
          // (handle frágil no WebKit). Merge apenas do ocrData em memória; Blobs são recarregados
          // no finally, em transação readonly limpa.
          await savePagesOcr(docId, new Map([[pageId, nextOcrData]]));
          if (state.view === 'viewer' && state.currentDocBundle?.document?.id === docId) {
            const currentPage = state.currentDocBundle.pages?.find((p) => p.id === pageId);
            if (currentPage) currentPage.ocrData = nextOcrData;
          }
        }
      });

      ocrOutcome = 'success';
      state.ocrState = { running: false, percent: 100, statusText: '', error: '' };
    } catch (error) {
      const isCancelled = error?.code === 'OCR_CANCELLED';
      ocrOutcome = isCancelled ? 'cancelled' : 'error';
      state.ocrState = {
        running: false,
        percent: 0,
        statusText: '',
        // Storage/leitura já vêm classificados do runner — nunca exibir dica de modelo de idioma nesses casos
        error:
          isCancelled
            ? ''
            : error?.code === 'OCR_STORAGE_FAILED' || error?.code === 'OCR_IMAGE_READ_FAILED'
              ? error.message
              : translateErrorPtBr(error, 'Erro ao executar OCR local.')
      };
    } finally {
      // Sucesso, erro ou cancelamento: recarrega o bundle do IndexedDB (readonly limpo)
      // se o mesmo documento ainda estiver aberto — nunca manter Blobs de handle obsoleto
      // ao voltar para a aba "Páginas" ou gerar o PDF.
      if (state.view === 'viewer' && state.currentDocBundle?.document?.id === docId) {
        try {
          const fresh = await getDocumentWithPages(docId);
          if (fresh && state.view === 'viewer' && state.currentDocBundle?.document?.id === docId) {
            state.currentDocBundle = fresh;
          }
        } catch {
          // Mantém o bundle em memória se a recarga falhar
        }
        if (state.view === 'viewer' && state.currentDocBundle?.document?.id === docId) {
          showToast(
            ocrOutcome === 'success'
              ? ocrLanguageFallback
                ? 'Modelo de inglês indisponível: reconhecimento feito só em português.'
                : 'Texto reconhecido e salvo localmente!'
              : ocrOutcome === 'cancelled'
                ? 'OCR cancelado.'
                : 'OCR interrompido.'
          );
          render();
        }
      }
    }
  } finally {
    ocrStarting = false;
    endBusyJob(job);
  }
}

async function handleCancelOcr() {
  if (!ocrRunner.isRunning) return;
  await ocrRunner.cancel();
}

async function handleExportPdf(docId, mode, quality = state.pdfQuality) {
  if (isBusyWithOtherDoc(docId)) {
    showToast(BUSY_OTHER_DOC_MSG);
    return;
  }
  if (pdfStarting || ocrStarting || state.pdfState.generating || ocrRunner.isRunning || state.ocrState.running) return;
  pdfStarting = true;
  const job = beginBusyJob('pdf', docId);

  try {
    const safeQuality = quality === 'compact' ? 'compact' : 'high';
    const bundle = await getDocumentWithPages(docId);
    if (!bundle || bundle.pages.length === 0) {
      showToast('Nenhuma página disponível para gerar PDF.');
      return;
    }
    if (state.view !== 'viewer' || state.currentDocBundle?.document?.id !== docId) {
      return;
    }

    // Se o usuário pediu PDF pesquisável mas o documento ainda não passou pelo OCR, orienta claramente
    if (mode === 'searchable' && !hasSearchableOcrData(bundle)) {
      state.pdfState = {
        ...state.pdfState,
        docId,
        needsOcrPrompt: true
      };
      render();
      return;
    }

    state.pdfState = {
      docId,
      generating: true,
      message:
        (mode === 'searchable' ? 'Gerando PDF pesquisável...' : 'Gerando PDF normal...') +
        (safeQuality === 'compact' ? ' (modo compacto)' : ''),
      needsOcrPrompt: false,
      lastPdf: null
    };
    render();

    try {
      const generated = await generateDocumentPdfBlob(bundle, {
        mode,
        quality: safeQuality,
        onProgress: ({ message }) => {
          if (state.view === 'viewer' && state.currentDocBundle?.document?.id === docId && state.pdfState.docId === docId) {
            state.pdfState.message = message;
          }
        }
      });

      // Descarta o resultado se o usuário já saiu do visualizador ou trocou de documento
      if (state.view !== 'viewer' || state.currentDocBundle?.document?.id !== docId || state.pdfState.docId !== docId) {
        return;
      }

      state.pdfState = {
        docId,
        generating: false,
        message: '',
        needsOcrPrompt: false,
        lastPdf: { ...generated, docId }
      };
      triggerPdfDownload(generated.blob, generated.filename);
      showToast(
        mode === 'searchable'
          ? generated.totalWordsEmbedded > 0
            ? `PDF pesquisável gerado (${generated.totalWordsEmbedded} palavras)!`
            : 'PDF gerado sem camada de texto (nenhuma palavra incorporada).'
          : 'PDF normal gerado com sucesso!'
      );
      render();
    } catch (error) {
      if (state.view !== 'viewer' || state.currentDocBundle?.document?.id !== docId || state.pdfState.docId !== docId) {
        return;
      }
      state.pdfState = {
        docId,
        generating: false,
        message: '',
        needsOcrPrompt: false,
        lastPdf: null
      };
      showToast(translateErrorPtBr(error, 'Erro ao gerar arquivo PDF.'));
      render();
    }
  } finally {
    pdfStarting = false;
    endBusyJob(job);
  }
}

async function handleRunOcrThenPdf(docId, quality = state.pdfQuality) {
  if (ocrStarting || pdfStarting || ocrRunner.isRunning || state.ocrState.running || state.pdfState.generating) return;
  state.pdfState.needsOcrPrompt = false;
  await handleRunOcr(docId);
  if (state.view === 'viewer' && state.currentDocBundle?.document?.id === docId) {
    if (hasSearchableOcrData(state.currentDocBundle)) {
      await handleExportPdf(docId, 'searchable', quality);
    } else if (!state.ocrState.error) {
      showToast('OCR concluído sem palavras detectadas. Gerando PDF normal.');
      await handleExportPdf(docId, 'normal', quality);
    }
  }
}

function getValidCurrentDocLastPdf() {
  const currentDocId = state.currentDocBundle?.document?.id;
  const last = state.pdfState.lastPdf;
  if (!currentDocId || !last) return null;
  if (state.pdfState.docId && state.pdfState.docId !== currentDocId) return null;
  if (last.docId && last.docId !== currentDocId) return null;
  return last;
}

function handleShareLastPdf() {
  const last = getValidCurrentDocLastPdf();
  if (!last) return;
  const title = state.currentDocBundle?.document?.title || 'Documento Digitalizado';
  // Chamada síncrona direta (sem await prévio) — preserva ativação de gesto no Safari iOS
  sharePdfBlobWithFallback(last.blob, last.filename, title).then((res) => {
    if (res.status === 'shared') {
      showToast('PDF compartilhado!');
    } else if (res.status === 'fallback_download') {
      showToast('Compartilhamento indisponível neste navegador — PDF baixado diretamente.');
    }
  });
}

function handleDownloadLastPdf() {
  const last = getValidCurrentDocLastPdf();
  if (!last) return;
  triggerPdfDownload(last.blob, last.filename);
}

function handleOpenLastPdf() {
  const last = getValidCurrentDocLastPdf();
  if (!last) return;
  const pdfUrl = urlRegistry.create(last.blob);
  if (pdfUrl) {
    window.open(pdfUrl, '_blank', 'noopener');
  }
}

async function handleImportFromHomeGallery(files) {
  const fileList = Array.from(files || []);
  if (fileList.length === 0) return;

  const token = ++homeImportToken;
  const isStale = () => token !== homeImportToken || state.view !== 'home';
  // Sessão isolada: páginas em voo nunca contaminam a sessão global se o usuário navegar.
  const importSession = new ScanSession();
  if (state.activeFolderId && state.activeFolderId !== 'ALL' && state.activeFolderId !== 'NONE') {
    importSession.folderId = state.activeFolderId;
  }

  state.homeBusyMessage = `Importando ${fileList.length} ${fileList.length === 1 ? 'foto' : 'fotos'}...`;
  render();

  try {
    const normalizedList = await processGalleryFiles(fileList, ({ current, total }) => {
      if (isStale()) return;
      state.homeBusyMessage = `Otimizando foto ${current} de ${total} (EXIF ≤ 2200px)...`;
      renderHomeBusyOnly();
    });

    for (let i = 0; i < normalizedList.length; i++) {
      if (isStale()) break;
      state.homeBusyMessage = `Detectando bordas (${i + 1}/${normalizedList.length})...`;
      renderHomeBusyOnly();
      await importSession.addPage(normalizedList[i], { autoProcess: false });
    }

    if (isStale()) {
      // Descarta páginas em voo; não toca no estado da nova tela.
      importSession.reset();
      if (token === homeImportToken) state.homeBusyMessage = '';
      return;
    }
    state.homeBusyMessage = '';
    scanSession.reset();
    scanSession.folderId = importSession.folderId;
    scanSession.pages = importSession.pages;
    scanSession.activeIndex = Math.max(0, importSession.pages.length - 1);
    scanSession.modified = true;
    if (scanSession.pageCount > 0) {
      await navigate('editor', { mode: 'crop' });
      if (normalizedList.skippedCount > 0) {
        const n = normalizedList.skippedCount;
        showToast(
          n === 1
            ? '1 foto corrompida ou incompatível foi ignorada.'
            : `${n} fotos corrompidas ou incompatíveis foram ignoradas.`
        );
      }
    } else {
      render();
    }
  } catch (error) {
    if (token !== homeImportToken) return;
    state.homeBusyMessage = '';
    render();
    showToast(translateErrorPtBr(error, 'Erro ao importar imagens da galeria.'));
  }
}

function renderHomeBusyOnly() {
  const existing = rootEl.querySelector('[data-el="home-busy"]');
  if (!state.homeBusyMessage) {
    if (existing) existing.remove();
    return;
  }
  if (existing) {
    const textEl = existing.querySelector('[data-el="home-busy-text"]');
    if (textEl) textEl.textContent = state.homeBusyMessage;
    return;
  }
  const overlay = document.createElement('div');
  overlay.className = 'busy-overlay';
  overlay.dataset.el = 'home-busy';
  overlay.innerHTML = `
    <div class="spinner" aria-hidden="true"></div>
    <p class="card__title" data-el="home-busy-text"></p>
  `;
  overlay.querySelector('[data-el="home-busy-text"]').textContent = state.homeBusyMessage;
  rootEl.appendChild(overlay);
}

function openInstallGuide() {
  state.installModalTab = installController.getState().defaultTab;
  state.installModalOpen = true;
  render();
}

function closeInstallGuide() {
  state.installModalOpen = false;
  render();
}

async function handleNativeInstall() {
  const result = await installController.promptNativeInstall();
  if (result.outcome === 'accepted') {
    state.installModalOpen = false;
    showToast('Digitalizar instalado na tela inicial!');
  } else if (result.outcome === 'unavailable') {
    openInstallGuide();
  }
  render();
}

async function handleDismissBanner() {
  state.bannerDismissed = true;
  render();
  await setSetting(SETTING_BANNER_DISMISSED, true);
}

async function handlePrepareOffline() {
  if (state.offlineBusy) return;
  state.offlineBusy = true;
  state.offlineMessage = 'Verificando cache local...';
  render();
  try {
    const includeEnglish = state.ocrLang === OCR_LANGUAGES.POR_ENG;
    state.offlineStatus = await prepareOfflineUsage({
      includeEnglish,
      onProgress: ({ message }) => {
        state.offlineMessage = message;
        if (state.view === 'settings') render();
      }
    });
    const missing = listMissingOfflineAssets(state.offlineStatus, { includeEnglish });
    if (missing.length === 0) {
      state.offlineMessage = '';
      showToast('Cache offline preparado com sucesso!');
    } else {
      state.offlineMessage = `Cache offline incompleto. Faltou: ${missing.join(', ')}.`;
      showToast(state.offlineMessage);
    }
  } catch (error) {
    state.offlineMessage = translateErrorPtBr(error, 'Não foi possível preparar o cache offline.');
    showToast(state.offlineMessage);
  } finally {
    state.offlineBusy = false;
    render();
  }
}

async function handleExportBackup() {
  if (state.backupState.busy) return;
  state.backupState = { busy: true, percent: 5, message: 'Preparando backup .zip...', error: '' };
  render();
  try {
    const result = await exportLocalBackupZip({
      onProgress: ({ percent, message }) => {
        state.backupState.percent = percent;
        state.backupState.message = message;
      }
    });
    triggerBlobDownload(result.blob, result.filename);
    state.backupState = {
      busy: false,
      percent: 100,
      message: `Backup exportado: ${result.stats.documentsCount} docs, ${result.stats.pagesCount} págs. (${result.filename}).`,
      error: ''
    };
    showToast('Backup .zip exportado!');
  } catch (error) {
    state.backupState = {
      busy: false,
      percent: 0,
      message: '',
      error: translateErrorPtBr(error, 'Erro ao exportar backup local.')
    };
    showToast(state.backupState.error);
  }
  if (state.view === 'settings') render();
}

async function handleRestoreBackup(file) {
  if (state.backupState.busy || !file) return;
  state.backupState = { busy: true, percent: 10, message: 'Validando arquivo .zip...', error: '' };
  render();
  try {
    const res = await restoreLocalBackupZip(file, {
      onProgress: ({ percent, message }) => {
        state.backupState.percent = percent;
        state.backupState.message = message;
      }
    });
    await refreshSettingsData();
    await refreshHomeData();
    if (res.restoredSettings?.ocrLanguage) {
      state.ocrLang = res.restoredSettings.ocrLanguage === OCR_LANGUAGES.POR_ENG ? OCR_LANGUAGES.POR_ENG : OCR_LANGUAGES.POR;
    }
    if (typeof res.restoredSettings?.liveEdgeDetectionEnabled === 'boolean') {
      state.liveDetectionEnabled = res.restoredSettings.liveEdgeDetectionEnabled;
    }
    state.backupState = {
      busy: false,
      percent: 100,
      message: `Restaurado com segurança: ${res.restoredDocuments} docs, ${res.restoredPages} págs. e ${res.restoredFolders} pastas.`,
      error: ''
    };
    showToast('Backup restaurado com sucesso!');
  } catch (error) {
    state.backupState = {
      busy: false,
      percent: 0,
      message: '',
      error: translateErrorPtBr(error, 'Erro ao restaurar arquivo de backup.')
    };
    showToast(state.backupState.error);
  }
  if (state.view === 'settings') render();
}

async function handleRequestPersistence() {
  const granted = await requestPersistentStorage();
  await refreshSettingsData();
  showToast(
    granted
      ? 'Armazenamento persistente ativado!'
      : 'O navegador manteve o modo padrão. Instale o app na Tela Inicial para maior proteção.'
  );
  render();
}

function render() {
  cleanupCurrentView();
  // Limpa todas as ObjectURLs da renderização anterior para evitar vazamento de memória no iOS
  urlRegistry.revokeAll();
  rootEl.innerHTML = '';

  const installState = installController.getState();
  let viewFragment;
  let mountFn = null;

  switch (state.view) {
    case 'camera': {
      const cam = renderCameraView({
        session: scanSession,
        urlRegistry,
        liveDetectionEnabled: state.liveDetectionEnabled,
        onToggleLiveDetection: async (enabled) => {
          state.liveDetectionEnabled = enabled;
          await setSetting(SETTING_LIVE_EDGES, enabled);
        },
        onBack: () => {
          if (scanSession.pageCount > 0 && state.viewParams.returnToEditor) {
            navigate('editor', { mode: 'enhance' });
          } else {
            navigate('home');
          }
        },
        onGoToEditor: (mode = 'crop') => navigate('editor', { mode }),
        onToast: showToast
      });
      viewFragment = cam.fragment;
      mountFn = cam.mount;
      activeViewCleanup = cam.cleanup;
      break;
    }

    case 'editor': {
      const ed = renderEditorView({
        session: scanSession,
        folders: state.folders,
        mode: state.editorMode,
        showSliders: state.editorShowSliders,
        urlRegistry,
        onChangeMode: (nextMode) => {
          state.editorMode = nextMode;
          state.editorShowSliders = false;
          render();
        },
        onToggleSliders: () => {
          state.editorShowSliders = !state.editorShowSliders;
          render();
        },
        onAddMorePages: () => navigate('camera', { resetSession: false, returnToEditor: true }),
        onCancel: () => {
          scanSession.reset();
          navigate('home');
        },
        onSaved: async (docId) => {
          showToast('Documento salvo localmente!');
          await navigate('viewer', { docId });
        },
        onRerender: () => render(),
        onToast: showToast
      });
      viewFragment = ed.fragment;
      mountFn = ed.mount;
      activeViewCleanup = ed.cleanup;
      break;
    }

    case 'viewer': {
      const vw = renderDocumentViewer({
        docBundle: state.currentDocBundle,
        folders: state.folders,
        ocrLang: state.ocrLang,
        ocrState: state.ocrState,
        pdfState: state.pdfState,
        viewerTab: state.viewerTab,
        activePageIndex: state.viewerPageIndex,
        pdfQuality: state.pdfQuality,
        urlRegistry,
        onBack: () => navigate('home'),
        onEditPages: async (docId) => {
          try {
            await scanSession.loadFromDocument(docId);
            await navigate('editor', { mode: 'enhance' });
          } catch (err) {
            showToast(err?.message || 'Erro ao abrir documento para edição.');
          }
        },
        onRename: async (docId, title) => {
          await updateDocument(docId, { title });
          state.currentDocBundle = await getDocumentWithPages(docId);
          showToast('Título atualizado.');
          render();
        },
        onChangeFolder: async (docId, folderId) => {
          await updateDocument(docId, { folderId });
          state.currentDocBundle = await getDocumentWithPages(docId);
          showToast('Pasta atualizada.');
          render();
        },
        onDelete: async (docId) => {
          await deleteDocument(docId);
          state.currentDocBundle = null;
          showToast('Documento excluído permanentemente.');
          await navigate('home');
        },
        onRunOcr: handleRunOcr,
        ocrDrafts: state.ocrDrafts,
        busyElsewhere: isBusyWithOtherDoc(state.currentDocBundle?.document?.id),
        onCancelOcr: handleCancelOcr,
        onSavePageOcrText: async (docId, pageId, editedText) => {
          if (ocrStarting || ocrRunner.isRunning || state.ocrState.running) return;
          await updatePageEditedOcrText(docId, pageId, editedText);
          if (state.view !== 'viewer' || state.currentDocBundle?.document?.id !== docId) return;
          state.ocrDrafts.delete(pageId);
          // Recarga readonly limpa: não adotar Blobs lidos dentro da transação de escrita (WebKit)
          state.currentDocBundle = await getDocumentWithPages(docId);
          showToast('Texto salvo para cópia e busca local no app!');
          render();
        },
        onExportPdf: handleExportPdf,
        onRunOcrThenPdf: handleRunOcrThenPdf,
        onSelectViewerTab: (tab) => {
          state.viewerTab = tab === 'ocr' ? 'ocr' : 'pages';
          render();
        },
        onSelectPage: (index) => {
          state.viewerPageIndex = Math.max(0, Number(index) || 0);
          render();
        },
        onChangePdfQuality: (quality) => {
          state.pdfQuality = quality === 'compact' ? 'compact' : 'high';
          render();
        },
        onShareLastPdf: handleShareLastPdf,
        onDownloadLastPdf: handleDownloadLastPdf,
        onOpenLastPdf: handleOpenLastPdf,
        onToast: showToast
      });
      viewFragment = vw.fragment;
      mountFn = vw.mount;
      activeViewCleanup = vw.cleanup;
      break;
    }

    case 'folders':
      viewFragment = renderFoldersView({
        folders: state.folders,
        documents: state.documents,
        onBack: () => navigate('home'),
        onCreateFolder: async (name, color) => {
          await createFolder(name, color);
          showToast(`Pasta "${name}" criada.`);
          await navigate('folders');
        },
        onRenameFolder: async (folderId, name) => {
          await renameFolder(folderId, name);
          showToast(`Pasta renomeada para "${name}".`);
          await navigate('folders');
        },
        onDeleteFolder: async (folderId) => {
          await deleteFolder(folderId);
          if (state.activeFolderId === folderId) state.activeFolderId = 'ALL';
          showToast('Pasta excluída.');
          await navigate('folders');
        },
        onOpenFolder: async (folderId) => {
          state.activeFolderId = folderId;
          await navigate('home');
        }
      });
      break;

    case 'settings':
      viewFragment = renderSettingsView({
        installState,
        storageStatus: state.storageStatus,
        localStats: state.localStats,
        offlineStatus: state.offlineStatus,
        offlineBusy: state.offlineBusy,
        offlineMessage: state.offlineMessage,
        backupState: state.backupState,
        ocrLang: state.ocrLang,
        onBack: () => navigate('home'),
        onOpenInstallGuide: openInstallGuide,
        onChangeOcrLang: async (lang) => {
          if (lang !== OCR_LANGUAGES.POR_ENG) {
            state.ocrLang = OCR_LANGUAGES.POR;
            showToast('OCR definido para Português.');
            render();
            await setSetting(SETTING_OCR_LANG, OCR_LANGUAGES.POR);
            return;
          }

          // `por+eng` só é aplicado e gravado com o modelo `eng` confirmado em
          // cache (já presente vale mesmo offline); sem isso, mantém `por`.
          const currentStatus = await getOfflineCacheStatus();
          state.offlineStatus = currentStatus;
          const hasEngCached = Boolean(currentStatus.engines?.engModel);
          const online = typeof navigator === 'undefined' || navigator.onLine;
          if (!hasEngCached && online) {
            showToast('Baixando modelo de inglês para uso offline...');
          }
          const selection = await resolveOcrLanguageSelection({
            requestedLang: lang,
            hasEngCached,
            isOnline: online
          });

          if (selection.lang !== OCR_LANGUAGES.POR_ENG || !selection.englishCached) {
            state.ocrLang = OCR_LANGUAGES.POR;
            showToast('Não foi possível baixar o modelo de inglês. Conecte-se à internet e tente de novo.');
            render();
            await setSetting(SETTING_OCR_LANG, OCR_LANGUAGES.POR);
            return;
          }

          state.ocrLang = OCR_LANGUAGES.POR_ENG;
          showToast(hasEngCached ? 'OCR definido para Português + Inglês.' : 'Modelo de inglês salvo para uso offline.');
          if (!hasEngCached) {
            state.offlineStatus = await getOfflineCacheStatus();
          }
          render();
          await setSetting(SETTING_OCR_LANG, OCR_LANGUAGES.POR_ENG);
        },
        onPrepareOffline: handlePrepareOffline,
        onExportBackup: handleExportBackup,
        onRestoreBackup: handleRestoreBackup,
        onRequestPersistence: handleRequestPersistence,
        onOpenPrivacy: () => navigate('privacy')
      });
      break;

    case 'privacy':
      viewFragment = renderPrivacyView({
        onBack: () => navigate('home'),
        onOpenInstallGuide: openInstallGuide
      });
      break;

    case 'home':
    default:
      viewFragment = renderHomeView({
        documents: state.documents,
        folders: state.folders,
        activeFolderId: state.activeFolderId,
        searchQuery: state.searchQuery,
        installState,
        bannerDismissed: state.bannerDismissed,
        updateAvailable: state.updateAvailable,
        urlRegistry,
        onApplyUpdate: () => {
          if (typeof applyPendingSwUpdate === 'function') {
            applyPendingSwUpdate(true);
          }
        },
        onSearchChange: async (query) => {
          state.searchQuery = query;
          state.documents = await listDocuments({
            folderId: state.activeFolderId,
            query: state.searchQuery
          });
          render();
          const input = rootEl.querySelector('#home-search-input');
          if (input) {
            input.focus();
            input.setSelectionRange(query.length, query.length);
          }
        },
        onSelectFolder: async (folderId) => {
          state.activeFolderId = folderId;
          state.documents = await listDocuments({
            folderId: state.activeFolderId,
            query: state.searchQuery
          });
          render();
        },
        onOpenDocument: (docId) => navigate('viewer', { docId }),
        onNavigate: (view, params) => navigate(view, params),
        onImportGalleryFiles: handleImportFromHomeGallery,
        onOpenInstallGuide: openInstallGuide,
        onTriggerNativeInstall: handleNativeInstall,
        onDismissBanner: handleDismissBanner,
        onToast: showToast
      });
      break;
  }

  rootEl.appendChild(viewFragment);

  if (typeof mountFn === 'function') {
    mountFn();
  }

  if (state.installModalOpen) {
    const modal = createInstallModal({
      installState,
      activeTab: state.installModalTab,
      onSelectTab: (tab) => {
        state.installModalTab = tab;
        render();
      },
      onTriggerNativeInstall: handleNativeInstall,
      onClose: closeInstallGuide,
      onToast: showToast
    });
    rootEl.appendChild(modal);
  }

  renderHomeBusyOnly();
  renderToastOnly();
}

async function bootstrap() {
  installController.init();
  installController.subscribe(() => {
    if (state.view === 'home' || state.view === 'settings' || state.installModalOpen) {
      render();
    }
  });

  if ('serviceWorker' in navigator) {
    applyPendingSwUpdate = registerSW({
      immediate: true,
      onNeedRefresh() {
        // Atualização segura: nunca interrompe câmera, editor, OCR, PDF ou backup em andamento
        state.updateAvailable = true;
        const busy =
          state.view === 'camera' ||
          state.view === 'editor' ||
          ocrRunner.isRunning ||
          state.pdfState.generating ||
          state.backupState.busy;
        if (!busy && (state.view === 'home' || state.view === 'settings')) {
          render();
        }
      },
      onOfflineReady() {
        showToast('Aplicativo pronto para uso offline.');
      }
    });
  }

  requestPersistentStorage().catch(() => {});

  const [dismissed, liveEdges, savedLang] = await Promise.all([
    getSetting(SETTING_BANNER_DISMISSED, false),
    getSetting(SETTING_LIVE_EDGES, false),
    getSetting(SETTING_OCR_LANG, OCR_LANGUAGES.POR)
  ]);
  state.bannerDismissed = Boolean(dismissed);
  state.liveDetectionEnabled = Boolean(liveEdges);
  state.ocrLang = savedLang === OCR_LANGUAGES.POR_ENG ? OCR_LANGUAGES.POR_ENG : OCR_LANGUAGES.POR;

  await refreshHomeData();
  render();
}

bootstrap().catch((err) => {
  console.error('Erro ao iniciar Digitalizar:', err);
  rootEl.innerHTML = `
    <div class="noscript-card">
      <h1>Erro ao abrir o Digitalizar</h1>
      <p>Não foi possível acessar o armazenamento local do navegador. Verifique se o modo anônimo restrito está desativado.</p>
    </div>
  `;
});
