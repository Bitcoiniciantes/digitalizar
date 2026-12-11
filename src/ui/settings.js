/**
 * Tela de Configurações:
 * - Acesso permanente ao Guia de Instalação PWA (Seção 4.10)
 * - Aviso explícito para Safari iOS sobre política de 7 dias
 * - Status real do Cache Offline + botão manual "Preparar uso offline" (Decisão D4)
 * - Medidor de armazenamento local (navigator.storage.estimate) + persistência (navigator.storage.persist)
 * - Acesso à tela de Privacidade Local
 */

import { ICONS } from './icons.js';
import { escapeHtml, formatBytes } from '../utils/fileUtils.js';

/**
 * @param {{
 *   installState: object,
 *   storageStatus: object,
 *   localStats: object,
 *   offlineStatus: object,
 *   offlineBusy: boolean,
 *   offlineMessage: string,
 *   onBack: () => void,
 *   onOpenInstallGuide: () => void,
 *   onPrepareOffline: () => Promise<void>,
 *   onRequestPersistence: () => Promise<void>,
 *   onOpenPrivacy: () => void
 * }} props
 */
export function renderSettingsView({
  installState,
  storageStatus,
  localStats,
  offlineStatus,
  offlineBusy,
  offlineMessage,
  onBack,
  onOpenInstallGuide,
  onPrepareOffline,
  onRequestPersistence,
  onOpenPrivacy
}) {
  const fragment = document.createDocumentFragment();

  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar" data-testid="settings-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title">Configurações</h1>
    </div>
  `;

  header.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) onBack();
  });

  const main = document.createElement('main');
  main.className = 'screen-body';

  const modeLabel = installState.isStandalone
    ? 'Instalado na Tela Inicial'
    : installState.isInAppBrowser
      ? `Navegador interno (${installState.inAppName})`
      : 'Aberto no navegador';

  const iosSevenDayAlertHtml =
    installState.isIOS && !installState.isStandalone
      ? `
        <section class="card card--warning" data-testid="settings-ios-warning">
          <h2 class="card__title">${ICONS.alert} <span>Importante para iPhone (Safari)</span></h2>
          <p class="card__desc">
            No Safari fora da Tela Inicial, a Apple pode apagar dados locais após <strong>7 dias sem acesso</strong>.
            Instale o Digitalizar na Tela de Início para proteger melhor seus documentos.
          </p>
          <button type="button" class="btn btn--secondary btn--full" data-action="open-install-guide">
            <span>Ver passo a passo para iPhone</span>
          </button>
        </section>
      `
      : '';

  const usageText = storageStatus.supported
    ? `${formatBytes(storageStatus.usage)} usados${storageStatus.quota ? ` de ${formatBytes(storageStatus.quota)}` : ''}`
    : 'Estimativa não suportada neste navegador';

  const offlineBadgeText = offlineStatus.appShellReady
    ? 'App Shell em cache'
    : offlineStatus.swActive
      ? 'Service Worker ativo'
      : 'Aguardando cache';

  main.innerHTML = `
    ${iosSevenDayAlertHtml}

    <section class="card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.smartphone} <span>Instalar no celular</span></h2>
        <span class="badge ${installState.isStandalone ? 'badge--accent' : ''}">${escapeHtml(modeLabel)}</span>
      </div>
      <p class="card__desc">
        Veja como instalar o Digitalizar na tela inicial do iPhone (iOS) ou Android sem loja de aplicativos.
      </p>
      <button type="button" class="btn btn--secondary btn--full" data-action="open-install-guide" data-testid="settings-open-install-guide">
        ${ICONS.download}
        <span>Abrir guia de instalação (iOS e Android)</span>
      </button>
    </section>

    <section class="card" data-testid="offline-cache-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.wifiOff} <span>Uso offline (Modo Avião)</span></h2>
        <span class="badge ${offlineStatus.appShellReady ? 'badge--accent' : ''}">${escapeHtml(offlineBadgeText)}</span>
      </div>
      <p class="card__desc">
        Arquivos em cache local: <strong>${offlineStatus.cachedEntriesCount}</strong> •
        OpenCV 4.10: <strong>${offlineStatus.engines?.opencv ? 'Em cache' : 'Sob demanda (9,9 MB)'}</strong>.
        O motor OCR WASM single-thread PT-BR entra na Fase 3 (sem dependência de SharedArrayBuffer).
      </p>
      ${offlineMessage ? `<p class="card__desc" style="color: var(--accent-strong);">${escapeHtml(offlineMessage)}</p>` : ''}
      <button
        type="button"
        class="btn btn--primary btn--full"
        data-action="prepare-offline"
        data-testid="btn-prepare-offline"
        ${offlineBusy ? 'disabled' : ''}
      >
        ${ICONS.download}
        <span>${offlineBusy ? 'Preparando arquivos offline...' : 'Preparar uso offline'}</span>
      </button>
    </section>

    <section class="card" data-testid="storage-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.folder} <span>Armazenamento local</span></h2>
        <span class="badge ${storageStatus.persisted ? 'badge--accent' : ''}">
          ${storageStatus.persisted ? 'Persistente' : 'Padrão'}
        </span>
      </div>
      <p class="card__desc">${escapeHtml(usageText)}</p>
      <div class="meter" aria-hidden="true">
        <div class="meter__fill" style="width:${Math.max(2, Math.round(storageStatus.percent))}%"></div>
      </div>
      <div class="status-grid">
        <div class="stat-box">
          <span class="stat-box__label">Documentos</span>
          <span class="stat-box__value">${localStats.documentsCount}</span>
        </div>
        <div class="stat-box">
          <span class="stat-box__label">Páginas (Blobs)</span>
          <span class="stat-box__value">${localStats.pagesCount} (${escapeHtml(formatBytes(localStats.blobBytes))})</span>
        </div>
      </div>
      ${
        !storageStatus.persisted
          ? `
            <button type="button" class="btn btn--secondary btn--full" data-action="request-persist" data-testid="btn-request-persist">
              ${ICONS.shield}
              <span>Solicitar armazenamento persistente</span>
            </button>
          `
          : ''
      }
    </section>

    <button type="button" class="list-row" data-action="open-privacy" data-testid="settings-privacy-btn">
      <span class="list-row__main">
        <span class="banner__icon">${ICONS.shield}</span>
        <span>
          <div class="list-row__title">Privacidade e dados locais</div>
          <div class="list-row__sub">Entenda como seus arquivos são guardados no celular</div>
        </span>
      </span>
      <span class="privacy-strip__right">${ICONS.chevronRight}</span>
    </button>
  `;

  main.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    if (action === 'open-install-guide') {
      onOpenInstallGuide();
    } else if (action === 'prepare-offline') {
      await onPrepareOffline();
    } else if (action === 'request-persist') {
      await onRequestPersistence();
    } else if (action === 'open-privacy') {
      onOpenPrivacy();
    }
  });

  fragment.append(header, main);
  return fragment;
}
