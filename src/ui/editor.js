/**
 * Tela de Editor de Página (Estrutura Fase 1 — recorte com lupa, perspectiva,
 * 6 filtros e multipágina serão conectados na Fase 2).
 */

import { ICONS } from './icons.js';

/**
 * @param {{ onBack: () => void }} props
 */
export function renderEditorView({ onBack }) {
  const fragment = document.createDocumentFragment();

  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title">Editor de página</h1>
    </div>
    <span class="badge badge--accent">Fase 2</span>
  `;

  header.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) onBack();
  });

  const main = document.createElement('main');
  main.className = 'screen-body';
  main.innerHTML = `
    <div class="card">
      <h2 class="card__title">Pipeline de edição preparado</h2>
      <p class="card__desc">
        A estrutura de persistência não destrutiva já está pronta no IndexedDB (<code>originalBlob</code> + <code>processedBlob</code>).
        Na Fase 2 conectaremos aqui o ajuste de 4 cantos com lupa flutuante, correção de perspectiva e os 6 filtros obrigatórios.
      </p>
    </div>
  `;

  const dock = document.createElement('footer');
  dock.className = 'thumb-dock';
  dock.innerHTML = `
    <button type="button" class="btn btn--secondary btn--full" data-action="back">
      ${ICONS.back}
      <span>Voltar ao início</span>
    </button>
  `;

  dock.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) onBack();
  });

  fragment.append(header, main, dock);
  return fragment;
}
