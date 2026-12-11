/**
 * Modal de Guia de Instalação PWA (Seção 4.10):
 * - Duas abas (iPhone/iOS e Android) com seleção automática conforme o aparelho
 * - Android: botão direto de 1 toque via beforeinstallprompt + fallback manual ilustrado
 * - iPhone (iOS): passo a passo ilustrado + aviso sobre política de 7 dias do Safari
 * - Detecção de navegador embutido (WhatsApp, Instagram, etc.) com botão "Copiar link"
 */

import { ICONS } from './icons.js';
import { copyToClipboard, escapeHtml } from '../utils/fileUtils.js';

/**
 * Renderiza o modal do Guia de Instalação PWA dentro do container raiz.
 * @param {{
 *   installState: ReturnType<import('../pwa/installGuide.js').InstallController['getState']>,
 *   activeTab: 'ios'|'android',
 *   onSelectTab: (tab: 'ios'|'android') => void,
 *   onTriggerNativeInstall: () => Promise<void>,
 *   onClose: () => void,
 *   onToast: (msg: string) => void
 * }} props
 * @returns {HTMLElement}
 */
export function createInstallModal(props) {
  const { installState, activeTab, onSelectTab, onTriggerNativeInstall, onClose, onToast } = props;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'install-guide-title');
  backdrop.dataset.testid = 'install-modal';

  const inAppWarningHtml = installState.isInAppBrowser
    ? `
      <div class="banner banner--warning" data-testid="inapp-warning-modal">
        <div class="banner__top">
          <div class="banner__lead">
            <span class="banner__icon">${ICONS.alert}</span>
            <div>
              <p class="banner__title">Você abriu pelo ${escapeHtml(installState.inAppName)}</p>
              <p class="banner__text">
                Navegadores internos não permitem instalar o aplicativo na tela inicial.
                Abra este link no <strong>${escapeHtml(installState.recommendedBrowser)}</strong> antes de instalar.
              </p>
            </div>
          </div>
        </div>
        <div class="banner__actions">
          <button type="button" class="btn btn--secondary" data-action="copy-url">
            ${ICONS.copy}
            <span>Copiar link para abrir no ${escapeHtml(installState.recommendedBrowser)}</span>
          </button>
        </div>
      </div>
    `
    : '';

  const installedBadgeHtml = installState.isStandalone
    ? `
      <div class="card card--accent" data-testid="already-installed-card">
        <p class="card__title">${ICONS.check} <span>Aplicativo já instalado</span></p>
        <p class="card__desc">
          O Digitalizar já está rodando em modo aplicativo (Tela Inicial), com melhor proteção para seus documentos locais.
        </p>
      </div>
    `
    : '';

  const androidContentHtml = `
    ${
      installState.canPromptNative
        ? `
          <div class="card card--accent">
            <p class="card__title">${ICONS.download} <span>Instalação rápida em 1 toque</span></p>
            <p class="card__desc">
              Seu Android permite instalar o Digitalizar diretamente agora, sem precisar da Play Store.
            </p>
            <button type="button" class="btn btn--primary btn--full" data-action="native-install" data-testid="native-install-btn">
              ${ICONS.download}
              <span>Instalar aplicativo</span>
            </button>
          </div>
        `
        : ''
    }
    <p class="section-title">${installState.canPromptNative ? 'Ou instale manualmente no Chrome' : 'Passo a passo no Android (Chrome)'}</p>
    <ol class="step-list" data-testid="android-steps">
      <li class="step-item">
        <span class="step-item__badge">${ICONS.smartphone}</span>
        <div class="step-item__content">
          <span class="step-item__title">1. Abra este link no Google Chrome</span>
          <span class="step-item__desc">Se estiver no WhatsApp ou Instagram, toque nos três pontinhos e escolha "Abrir no Chrome".</span>
        </div>
      </li>
      <li class="step-item">
        <span class="step-item__badge">${ICONS.menuVertical}</span>
        <div class="step-item__content">
          <span class="step-item__title">2. Toque no menu ⋮ no canto superior</span>
          <span class="step-item__desc">O botão de três pontos fica ao lado da barra de endereço do Chrome.</span>
        </div>
      </li>
      <li class="step-item">
        <span class="step-item__badge">${ICONS.download}</span>
        <div class="step-item__content">
          <span class="step-item__title">3. Toque em "Instalar app"</span>
          <span class="step-item__desc">Confirme em "Instalar". O ícone do Digitalizar aparecerá junto aos seus aplicativos.</span>
        </div>
      </li>
    </ol>
  `;

  const iosContentHtml = `
    <p class="section-title">Passo a passo no iPhone (Safari)</p>
    <ol class="step-list" data-testid="ios-steps">
      <li class="step-item">
        <span class="step-item__badge">${ICONS.shareIos}</span>
        <div class="step-item__content">
          <span class="step-item__title">1. Toque no botão Compartilhar</span>
          <span class="step-item__desc">No Safari, toque no ícone de quadrado com seta para cima na barra inferior da tela.</span>
        </div>
      </li>
      <li class="step-item">
        <span class="step-item__badge">${ICONS.plusSquare}</span>
        <div class="step-item__content">
          <span class="step-item__title">2. Escolha "Adicionar à Tela de Início"</span>
          <span class="step-item__desc">Role o menu para baixo até encontrar o ícone com o sinal de "+".</span>
        </div>
      </li>
      <li class="step-item">
        <span class="step-item__badge">${ICONS.check}</span>
        <div class="step-item__content">
          <span class="step-item__title">3. Toque em "Adicionar"</span>
          <span class="step-item__desc">Pronto! Abra o Digitalizar sempre pelo ícone criado na sua Tela de Início.</span>
        </div>
      </li>
    </ol>
    <div class="card card--warning" data-testid="ios-7day-note">
      <p class="card__title">${ICONS.alert} <span>Por que instalar no iPhone?</span></p>
      <p class="card__desc">
        No Safari comum, o iOS pode apagar dados locais de sites após <strong>7 dias sem uso</strong>.
        Instalar na Tela de Início aumenta a proteção dos seus documentos e libera tela cheia offline.
      </p>
    </div>
  `;

  backdrop.innerHTML = `
    <div class="sheet">
      <div class="sheet__header">
        <h2 id="install-guide-title" class="sheet__title">Instalar no celular</h2>
        <button type="button" class="icon-btn" data-action="close" aria-label="Fechar guia de instalação">
          ${ICONS.close}
        </button>
      </div>
      <div class="sheet__body">
        ${inAppWarningHtml}
        ${installedBadgeHtml}
        <div class="segmented" role="tablist" aria-label="Escolha o sistema do celular">
          <button
            type="button"
            role="tab"
            class="segmented__btn ${activeTab === 'ios' ? 'segmented__btn--active' : ''}"
            aria-selected="${activeTab === 'ios'}"
            data-tab="ios"
            data-testid="tab-ios"
          >
            iPhone (iOS)
          </button>
          <button
            type="button"
            role="tab"
            class="segmented__btn ${activeTab === 'android' ? 'segmented__btn--active' : ''}"
            aria-selected="${activeTab === 'android'}"
            data-tab="android"
            data-testid="tab-android"
          >
            Android
          </button>
        </div>
        <div role="tabpanel">
          ${activeTab === 'ios' ? iosContentHtml : androidContentHtml}
        </div>
      </div>
    </div>
  `;

  backdrop.addEventListener('click', async (event) => {
    if (event.target === backdrop) {
      onClose();
      return;
    }

    const closeBtn = event.target.closest('[data-action="close"]');
    if (closeBtn) {
      onClose();
      return;
    }

    const tabBtn = event.target.closest('[data-tab]');
    if (tabBtn) {
      const nextTab = tabBtn.dataset.tab;
      if (nextTab === 'ios' || nextTab === 'android') {
        onSelectTab(nextTab);
      }
      return;
    }

    const nativeBtn = event.target.closest('[data-action="native-install"]');
    if (nativeBtn) {
      await onTriggerNativeInstall();
      return;
    }

    const copyBtn = event.target.closest('[data-action="copy-url"]');
    if (copyBtn) {
      const ok = await copyToClipboard(window.location.href);
      onToast(ok ? 'Link copiado! Cole no navegador do celular.' : 'Copie o endereço na barra superior.');
    }
  });

  return backdrop;
}
