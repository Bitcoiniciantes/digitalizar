/**
 * Tela de Configurações:
 * - Acesso permanente ao Guia de Instalação PWA (Seção 4.10)
 * - Aviso explícito para Safari iOS sobre política de 7 dias
 * - Idioma do OCR local (Português obrigatório / Português + Inglês opcional)
 * - Status real do Cache Offline + botão manual "Preparar uso offline" (Decisão D4)
 * - Medidor de armazenamento local (navigator.storage.estimate) + persistência (navigator.storage.persist)
 * - Acesso à tela de Privacidade Local
 */

import { ICONS } from './icons.js';
import { escapeHtml, formatBytes } from '../utils/fileUtils.js';
import { OCR_LANGUAGES } from '../ocr/ocrEngine.js';

/**
 * @param {{
 *   installState: object,
 *   storageStatus: object,
 *   localStats: object,
 *   offlineStatus: object,
 *   offlineBusy: boolean,
 *   offlineMessage: string,
 *   ocrLang: 'por'|'por+eng',
 *   onBack: () => void,
 *   onOpenInstallGuide: () => void,
 *   onChangeOcrLang: (lang: 'por'|'por+eng') => Promise<void>,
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
  ocrLang,
  onBack,
  onOpenInstallGuide,
  onChangeOcrLang,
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

  const eng = offlineStatus.engines || {};
  const allCoreReady = Boolean(offlineStatus.appShellReady && eng.opencv && eng.ocrCore && eng.porModel && eng.pdfFont);
  const offlineBadgeText = allCoreReady
    ? 'Pronto para modo avião'
    : offlineStatus.appShellReady
      ? 'App Shell em cache'
      : offlineStatus.swActive
        ? 'Service Worker ativo'
        : 'Sob demanda';

  main.innerHTML = `
    ${iosSevenDayAlertHtml}

    <section class="card" data-testid="ocr-lang-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.doc} <span>Idioma do OCR local</span></h2>
        <span class="badge badge--accent">${ocrLang === OCR_LANGUAGES.POR_ENG ? 'por+eng' : 'por'}</span>
      </div>
      <p class="card__desc">
        Escolha quais modelos locais (<code>tessdata_fast</code>) usar ao extrair texto de documentos.
      </p>
      <div class="segmented" role="radiogroup" aria-label="Idioma do OCR">
        <button
          type="button"
          class="segmented__btn ${ocrLang === OCR_LANGUAGES.POR ? 'segmented__btn--active' : ''}"
          aria-pressed="${ocrLang === OCR_LANGUAGES.POR}"
          data-ocr-lang="por"
          data-testid="ocr-lang-por"
        >
          Português (0,95 MB)
        </button>
        <button
          type="button"
          class="segmented__btn ${ocrLang === OCR_LANGUAGES.POR_ENG ? 'segmented__btn--active' : ''}"
          aria-pressed="${ocrLang === OCR_LANGUAGES.POR_ENG}"
          data-ocr-lang="por+eng"
          data-testid="ocr-lang-por-eng"
        >
          PT + Inglês (+1,87 MB)
        </button>
      </div>
    </section>

    <section class="card" data-testid="offline-cache-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.wifiOff} <span>Uso offline (Modo Avião)</span></h2>
        <span class="badge ${allCoreReady || offlineStatus.appShellReady ? 'badge--accent' : ''}">${escapeHtml(offlineBadgeText)}</span>
      </div>
      <div class="engine-status-grid">
        <div class="engine-pill">
          <span class="engine-pill__name">OpenCV 4.10</span>
          <span class="engine-pill__state ${eng.opencv ? 'engine-pill__state--ok' : ''}">${eng.opencv ? 'Em cache' : 'Sob demanda'}</span>
        </div>
        <div class="engine-pill">
          <span class="engine-pill__name">OCR WASM (1-thread)</span>
          <span class="engine-pill__state ${eng.ocrCore ? 'engine-pill__state--ok' : ''}">${eng.ocrCore ? 'Em cache' : 'Sob demanda'}</span>
        </div>
        <div class="engine-pill">
          <span class="engine-pill__name">Modelo Português</span>
          <span class="engine-pill__state ${eng.porModel ? 'engine-pill__state--ok' : ''}">${eng.porModel ? 'Em cache' : 'Sob demanda'}</span>
        </div>
        <div class="engine-pill">
          <span class="engine-pill__name">Modelo Inglês (opc.)</span>
          <span class="engine-pill__state ${eng.engModel ? 'engine-pill__state--ok' : ''}">${eng.engModel ? 'Em cache' : ocrLang === OCR_LANGUAGES.POR_ENG ? 'A baixar' : 'Desativado'}</span>
        </div>
        <div class="engine-pill" style="grid-column: 1 / -1;">
          <span class="engine-pill__name">Fonte PDF Pesquisável (Roboto TTF — 0,50 MB)</span>
          <span class="engine-pill__state ${eng.pdfFont ? 'engine-pill__state--ok' : ''}">${eng.pdfFont ? 'Em cache' : 'Sob demanda'}</span>
        </div>
      </div>
      <p class="card__desc">
        Baixa somente a única variante WASM single-thread compatível com seu celular (sem SharedArrayBuffer).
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

    <footer class="app-footer" data-testid="app-footer">Copyright © Jhamad</footer>
  `;

  main.addEventListener('click', async (event) => {
    const langBtn = event.target.closest('[data-ocr-lang]');
    if (langBtn) {
      const nextLang = langBtn.dataset.ocrLang === OCR_LANGUAGES.POR_ENG ? OCR_LANGUAGES.POR_ENG : OCR_LANGUAGES.POR;
      await onChangeOcrLang(nextLang);
      return;
    }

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
