/**
 * Tela de Câmera / Captura (Estrutura Fase 1 — implementação completa de WebRTC,
 * fallback nativo, galeria e OpenCV programada para a Fase 2).
 */

import { ICONS } from './icons.js';

/**
 * @param {{
 *   mode?: 'camera'|'gallery',
 *   onBack: () => void,
 *   onOpenEditorPreview: () => void
 * }} props
 */
export function renderCameraView({ mode = 'camera', onBack, onOpenEditorPreview }) {
  const fragment = document.createDocumentFragment();
  const isGallery = mode === 'gallery';

  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar para início" data-testid="camera-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title">${isGallery ? 'Importar da galeria' : 'Câmera'}</h1>
    </div>
    <span class="badge badge--accent">Fase 2</span>
  `;

  header.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) onBack();
  });

  const main = document.createElement('main');
  main.className = 'screen-body';
  main.innerHTML = `
    <section class="camera-stage" data-testid="camera-stage">
      <div class="camera-reticle">
        ${isGallery ? ICONS.gallery : ICONS.camera}
      </div>
      <h2 class="empty-state__title">
        ${isGallery ? 'Importação múltipla da galeria' : 'Captura de documento 100% local'}
      </h2>
      <p class="empty-state__text">
        Na <strong>Fase 2</strong> esta tela ativará a câmera traseira (WebRTC + canvas), botão de câmera nativa do aparelho,
        redimensionamento preventivo até 2200px e recorte com OpenCV 4.10 local + lupa de toque.
      </p>
      <div class="badge">Nenhum dado sai do celular</div>
    </section>
  `;

  const dock = document.createElement('footer');
  dock.className = 'thumb-dock';
  dock.innerHTML = `
    <button type="button" class="btn btn--secondary" data-action="back">
      ${ICONS.back}
      <span>Voltar</span>
    </button>
    <button type="button" class="btn btn--primary btn--scan" data-action="editor">
      <span>Ver fluxo do editor</span>
    </button>
  `;

  dock.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) onBack();
    if (event.target.closest('[data-action="editor"]')) onOpenEditorPreview();
  });

  fragment.append(header, main, dock);
  return fragment;
}
