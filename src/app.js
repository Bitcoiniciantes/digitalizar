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
  getSetting,
  listDocuments,
  listFolders,
  setSetting,
  updateDocument
} from './database/documentRepository.js';
import { InstallController } from './pwa/installGuide.js';
import { getOfflineCacheStatus, prepareOfflineUsage } from './pwa/offlineAssets.js';
import { ObjectUrlRegistry } from './utils/fileUtils.js';

import { renderHomeView } from './ui/home.js';
import { renderCameraView } from './ui/camera.js';
import { renderEditorView } from './ui/editor.js';
import { renderDocumentViewer } from './ui/documentViewer.js';
import { renderFoldersView } from './ui/folders.js';
import { renderSettingsView } from './ui/settings.js';
import { renderPrivacyView } from './ui/privacy.js';
import { createInstallModal } from './ui/installModal.js';

const SETTING_BANNER_DISMISSED = 'pwaBannerDismissed';

const rootEl = document.getElementById('app');
const urlRegistry = new ObjectUrlRegistry();
const installController = new InstallController();

const state = {
  view: 'home', // 'home' | 'camera' | 'editor' | 'viewer' | 'folders' | 'settings' | 'privacy'
  viewParams: {},
  documents: [],
  folders: [],
  activeFolderId: 'ALL',
  searchQuery: '',
  currentDocBundle: null,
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
  toastMessage: '',
  toastTimer: null
};

function showToast(message) {
  state.toastMessage = message;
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
  toast.textContent = state.toastMessage;
  rootEl.appendChild(toast);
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
  state.view = view;
  state.viewParams = params;

  if (view === 'home') {
    await refreshHomeData();
  } else if (view === 'folders') {
    const [folders, docs] = await Promise.all([listFolders(), listDocuments()]);
    state.folders = folders;
    state.documents = docs;
  } else if (view === 'viewer' && params.docId) {
    const [bundle, folders] = await Promise.all([getDocumentWithPages(params.docId), listFolders()]);
    state.currentDocBundle = bundle;
    state.folders = folders;
  } else if (view === 'settings') {
    await refreshSettingsData();
  }

  render();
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
    state.offlineStatus = await prepareOfflineUsage(({ message }) => {
      state.offlineMessage = message;
    });
    showToast('Cache offline verificado com sucesso.');
  } catch (error) {
    state.offlineMessage = error.message || 'Não foi possível preparar o cache offline.';
    showToast(state.offlineMessage);
  } finally {
    state.offlineBusy = false;
    render();
  }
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
  // Limpa todas as ObjectURLs da renderização anterior para evitar vazamento de memória no iOS
  urlRegistry.revokeAll();
  rootEl.innerHTML = '';

  const installState = installController.getState();
  let viewFragment;

  switch (state.view) {
    case 'camera':
      viewFragment = renderCameraView({
        mode: state.viewParams.mode || 'camera',
        onBack: () => navigate('home'),
        onOpenEditorPreview: () => navigate('editor')
      });
      break;

    case 'editor':
      viewFragment = renderEditorView({
        onBack: () => navigate('home')
      });
      break;

    case 'viewer':
      viewFragment = renderDocumentViewer({
        docBundle: state.currentDocBundle,
        folders: state.folders,
        urlRegistry,
        onBack: () => navigate('home'),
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
        }
      });
      break;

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
        onBack: () => navigate('home'),
        onOpenInstallGuide: openInstallGuide,
        onPrepareOffline: handlePrepareOffline,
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
        urlRegistry,
        onSearchChange: async (query) => {
          state.searchQuery = query;
          state.documents = await listDocuments({
            folderId: state.activeFolderId,
            query: state.searchQuery
          });
          render();
          // Restaura foco no campo de busca sem perder digitação mobile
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
        onOpenInstallGuide: openInstallGuide,
        onTriggerNativeInstall: handleNativeInstall,
        onDismissBanner: handleDismissBanner,
        onToast: showToast
      });
      break;
  }

  rootEl.appendChild(viewFragment);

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

  renderToastOnly();
}

async function bootstrap() {
  installController.init();
  installController.subscribe(() => render());

  // Registro do Service Worker PWA (Workbox)
  if ('serviceWorker' in navigator) {
    registerSW({
      immediate: true,
      onOfflineReady() {
        showToast('Aplicativo pronto para uso offline.');
      }
    });
  }

  // Solicita persistência silenciosamente se já suportado
  requestPersistentStorage().catch(() => {});

  state.bannerDismissed = Boolean(await getSetting(SETTING_BANNER_DISMISSED, false));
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
