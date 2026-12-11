/**
 * Tela de Privacidade Local (Seção 6).
 */

import { ICONS } from './icons.js';

/**
 * @param {{ onBack: () => void, onOpenInstallGuide: () => void }} props
 */
export function renderPrivacyView({ onBack, onOpenInstallGuide }) {
  const fragment = document.createDocumentFragment();

  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar" data-testid="privacy-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title">Privacidade Local</h1>
    </div>
  `;

  header.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) onBack();
  });

  const main = document.createElement('main');
  main.className = 'screen-body';
  main.innerHTML = `
    <section class="card card--accent" data-testid="privacy-summary">
      <h2 class="card__title">${ICONS.shield} <span>100% no seu celular</span></h2>
      <p class="card__desc">
        O <strong>Digitalizar</strong> não usa servidor, banco de dados na nuvem, login, rastreamento ou anúncios.
        Todos os documentos, imagens e textos OCR ficam salvos exclusivamente no armazenamento local (IndexedDB) deste aparelho.
      </p>
    </section>

    <section class="card">
      <h2 class="card__title">O que isso significa na prática?</h2>
      <ul class="step-list">
        <li class="step-item">
          <span class="step-item__badge">${ICONS.check}</span>
          <div class="step-item__content">
            <span class="step-item__title">Isolamento total por aparelho</span>
            <span class="step-item__desc">Cada pessoa que abrir o link vê apenas os próprios documentos no seu celular.</span>
          </div>
        </li>
        <li class="step-item">
          <span class="step-item__badge">${ICONS.alert}</span>
          <div class="step-item__content">
            <span class="step-item__title">Cuidado ao limpar dados do navegador</span>
            <span class="step-item__desc">Se você limpar os dados do site ou desinstalar o app, os documentos locais serão apagados definitivamente.</span>
          </div>
        </li>
        <li class="step-item">
          <span class="step-item__badge">${ICONS.download}</span>
          <div class="step-item__content">
            <span class="step-item__title">Faça backup manual em .zip</span>
            <span class="step-item__desc">Na Fase 5 você poderá exportar e restaurar todos os seus documentos em um único arquivo .zip local.</span>
          </div>
        </li>
      </ul>
    </section>

    <section class="card card--warning">
      <h2 class="card__title">${ICONS.smartphone} <span>Recomendação para iPhone (Safari)</span></h2>
      <p class="card__desc">
        No Safari em aba comum, o iOS pode limpar dados locais após 7 dias sem acesso. Instale o Digitalizar na Tela de Início para reduzir esse risco.
      </p>
      <button type="button" class="btn btn--secondary btn--full" data-action="open-install-guide">
        <span>Abrir guia de instalação</span>
      </button>
    </section>

    <footer class="app-footer" data-testid="app-footer">Copyright © 2026 Jhamad</footer>
  `;

  main.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="open-install-guide"]')) {
      onOpenInstallGuide();
    }
  });

  fragment.append(header, main);
  return fragment;
}
