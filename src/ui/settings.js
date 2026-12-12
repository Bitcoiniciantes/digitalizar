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
 * Núcleo offline realmente pronto: quando o idioma salvo é `por+eng`, o modelo
 * de inglês também precisa estar em cache para o selo "Pronto para modo avião".
 * @param {object} offlineStatus
 * @param {'por'|'por+eng'} ocrLang
 * @returns {boolean}
 */
export function isOfflineCoreReady(offlineStatus, ocrLang) {
  const eng = offlineStatus?.engines || {};
  return Boolean(
    offlineStatus?.appShellReady &&
      eng.opencv &&
      eng.ocrCore &&
      eng.porModel &&
      eng.pdfFont &&
      eng.dynamicChunks &&
      (ocrLang !== OCR_LANGUAGES.POR_ENG || eng.engModel)
  );
}

/**
 * @param {{
 *   installState: object,
 *   storageStatus: object,
 *   localStats: object,
 *   offlineStatus: object,
 *   offlineBusy: boolean,
 *   offlineMessage: string,
 *   backupState: { busy: boolean, percent: number, message: string, error: string },
 *   ocrLang: 'por'|'por+eng',
 *   onBack: () => void,
 *   onOpenInstallGuide: () => void,
 *   onChangeOcrLang: (lang: 'por'|'por+eng') => Promise<void>,
 *   onPrepareOffline: () => Promise<void>,
 *   onExportBackup: () => Promise<void>,
 *   onRestoreBackup: (file: File) => Promise<void>,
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
  backupState,
  ocrLang,
  onBack,
  onOpenInstallGuide,
  onChangeOcrLang,
  onPrepareOffline,
  onExportBackup,
  onRestoreBackup,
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
  const allCoreReady = isOfflineCoreReady(offlineStatus, ocrLang);
  const offlineBadgeText = allCoreReady
    ? 'Pronto para modo avião'
    : offlineStatus.appShellReady
      ? 'App Shell em cache'
      : offlineStatus.swActive
        ? 'Service Worker ativo'
        : 'Sob demanda';

  const safeBackup = backupState || { busy: false, percent: 0, message: '', error: '' };

  main.innerHTML = `
    ${iosSevenDayAlertHtml}

    <section class="card card--accent" data-testid="backup-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.download} <span>Backup manual (.zip)</span></h2>
        <span class="badge badge--accent">100% local</span>
      </div>
      <p class="card__desc">
        Exporte todos os seus documentos, pastas e textos OCR em um único arquivo <code>.zip</code> para guardar com segurança ou restaurar em outro aparelho.
      </p>
      ${
        safeBackup.busy
          ? `
            <div class="ocr-progress" data-testid="backup-progress">
              <div class="ocr-progress__top">
                <span>${escapeHtml(safeBackup.message || 'Processando backup...')}</span>
                <span class="ocr-progress__pct">${safeBackup.percent}%</span>
              </div>
              <div class="meter" aria-hidden="true">
                <div class="meter__fill" style="width:${Math.max(4, safeBackup.percent)}%"></div>
              </div>
            </div>
          `
          : ''
      }
      ${
        !safeBackup.busy && safeBackup.message
          ? `<p class="card__desc" style="color: var(--accent-strong);" data-testid="backup-status">${escapeHtml(safeBackup.message)}</p>`
          : ''
      }
      ${
        !safeBackup.busy && safeBackup.error
          ? `<p class="card__desc" style="color: #fecaca;" data-testid="backup-error">${escapeHtml(safeBackup.error)}</p>`
          : ''
      }
      <input type="file" accept=".zip,application/zip" class="sr-only" id="restore-backup-input" data-testid="restore-backup-input">
      <div class="ocr-actions-row">
        <button
          type="button"
          class="btn btn--primary"
          data-action="export-backup"
          data-testid="btn-export-backup"
          ${safeBackup.busy ? 'disabled' : ''}
        >
          ${ICONS.download}
          <span>Exportar .zip</span>
        </button>
        <button
          type="button"
          class="btn btn--secondary"
          data-action="restore-backup"
          data-testid="btn-restore-backup"
          ${safeBackup.busy ? 'disabled' : ''}
        >
          ${ICONS.folder}
          <span>Restaurar .zip</span>
        </button>
      </div>
    </section>

    <section class="card" data-testid="ocr-lang-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.doc} <span>Idioma do OCR local</span></h2>
        <span class="badge badge--accent">${ocrLang === OCR_LANGUAGES.POR_ENG ? 'por+eng' : 'por'}</span>
      </div>
      <p class="card__desc">
        Escolha quais modelos locais usar ao extrair texto de documentos (<code>tessdata_best</code> em português para máxima precisão em acentos e cedilha; <code>tessdata_fast</code> no inglês opcional).
      </p>
      <div class="segmented" role="radiogroup" aria-label="Idioma do OCR">
        <button
          type="button"
          class="segmented__btn ${ocrLang === OCR_LANGUAGES.POR ? 'segmented__btn--active' : ''}"
          aria-pressed="${ocrLang === OCR_LANGUAGES.POR}"
          data-ocr-lang="por"
          data-testid="ocr-lang-por"
        >
          Português (6,6 MB)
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
        <div class="engine-pill">
          <span class="engine-pill__name">Fonte PDF (Roboto TTF)</span>
          <span class="engine-pill__state ${eng.pdfFont ? 'engine-pill__state--ok' : ''}">${eng.pdfFont ? 'Em cache' : 'Sob demanda'}</span>
        </div>
        <div class="engine-pill">
          <span class="engine-pill__name">Módulos PDF / .zip / OCR</span>
          <span class="engine-pill__state ${eng.dynamicChunks ? 'engine-pill__state--ok' : ''}">${eng.dynamicChunks ? 'Em cache' : 'Sob demanda'}</span>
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

    <footer class="app-footer" data-testid="app-footer">Copyright © 2026 Jhamad</footer>
  `;

  const restoreInput = main.querySelector('#restore-backup-input');
  if (restoreInput) {
    restoreInput.addEventListener('change', async () => {
      const file = restoreInput.files?.[0];
      restoreInput.value = '';
      if (file && typeof onRestoreBackup === 'function') {
        await onRestoreBackup(file);
      }
    });
  }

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
    } else if (action === 'export-backup') {
      await onExportBackup();
    } else if (action === 'restore-backup') {
      restoreInput?.click();
    } else if (action === 'request-persist') {
      await onRequestPersistence();
    } else if (action === 'open-privacy') {
      onOpenPrivacy();
    }
  });

  fragment.append(header, main);
  return fragment;
}
