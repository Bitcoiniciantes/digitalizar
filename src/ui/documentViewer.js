/**
 * Visualizador de Documento (Fase 1: metadados, páginas via Blob/ObjectURL,
 * renomear, mover de pasta e exclusão integral).
 * Pinch-to-zoom, OCR editável e exportação PDF serão integrados nas Fases 3, 4 e 5.
 */

import { ICONS } from './icons.js';
import { escapeHtml, formatBytes, formatDatePtBr } from '../utils/fileUtils.js';

/**
 * @param {{
 *   docBundle: { document: object, pages: Array<object> } | null,
 *   folders: Array<object>,
 *   urlRegistry: import('../utils/fileUtils.js').ObjectUrlRegistry,
 *   onBack: () => void,
 *   onEditPages: (docId: string) => Promise<void>,
 *   onRename: (docId: string, title: string) => Promise<void>,
 *   onChangeFolder: (docId: string, folderId: string|null) => Promise<void>,
 *   onDelete: (docId: string) => Promise<void>
 * }} props
 */
export function renderDocumentViewer({
  docBundle,
  folders,
  urlRegistry,
  onBack,
  onEditPages,
  onRename,
  onChangeFolder,
  onDelete
}) {
  const fragment = document.createDocumentFragment();

  const header = document.createElement('header');
  header.className = 'top-bar';

  if (!docBundle) {
    header.innerHTML = `
      <div class="top-bar__left">
        <button type="button" class="icon-btn" data-action="back" aria-label="Voltar">${ICONS.back}</button>
        <h1 class="top-bar__title">Documento</h1>
      </div>
    `;
    header.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="back"]')) onBack();
    });
    const main = document.createElement('main');
    main.className = 'screen-body';
    main.innerHTML = `
      <div class="empty-state">
        <h2 class="empty-state__title">Documento não encontrado</h2>
        <p class="empty-state__text">Ele pode ter sido excluído deste dispositivo.</p>
      </div>
    `;
    fragment.append(header, main);
    return fragment;
  }

  const { document: doc, pages } = docBundle;

  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar" data-testid="viewer-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title" data-testid="viewer-title">${escapeHtml(doc.title)}</h1>
    </div>
    <div class="top-bar__actions">
      <button type="button" class="icon-btn icon-btn--accent" data-action="edit-pages" aria-label="Editar páginas" data-testid="viewer-edit-pages">
        ${ICONS.edit}
      </button>
      <button type="button" class="icon-btn icon-btn--danger" data-action="delete" aria-label="Excluir documento" data-testid="viewer-delete">
        ${ICONS.trash}
      </button>
    </div>
  `;

  header.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      onBack();
      return;
    }
    if (event.target.closest('[data-action="edit-pages"]')) {
      await onEditPages(doc.id);
      return;
    }
    if (event.target.closest('[data-action="delete"]')) {
      await onDelete(doc.id);
    }
  });

  const main = document.createElement('main');
  main.className = 'screen-body';

  const folderOptionsHtml = [
    `<option value="" ${!doc.folderId ? 'selected' : ''}>Sem pasta</option>`,
    ...folders.map(
      (f) => `<option value="${escapeHtml(f.id)}" ${doc.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`
    )
  ].join('');

  const pagesHtml =
    pages.length === 0
      ? `<div class="card"><p class="card__desc">Este documento não possui páginas registradas.</p></div>`
      : pages
          .map((page, index) => {
            const blob = page.processedBlob || page.originalBlob;
            const imgUrl = blob ? urlRegistry.create(blob) : null;
            return `
              <figure class="page-preview-card" style="margin:0;">
                ${imgUrl ? `<img class="page-preview-card__img" src="${imgUrl}" alt="Página ${index + 1}">` : ''}
                <figcaption class="page-preview-card__caption">
                  <span>Página ${index + 1} de ${pages.length}</span>
                  <span>${blob ? escapeHtml(formatBytes(blob.size)) : ''}</span>
                </figcaption>
              </figure>
            `;
          })
          .join('');

  main.innerHTML = `
    <section class="card">
      <form class="field" data-form="rename">
        <label class="field__label" for="doc-title-input">Título do documento</label>
        <div style="display:flex; gap:8px;">
          <input id="doc-title-input" class="field__input" type="text" value="${escapeHtml(doc.title)}" required>
          <button type="submit" class="btn btn--secondary" aria-label="Salvar título">
            ${ICONS.check}
          </button>
        </div>
      </form>
      <div class="field">
        <label class="field__label" for="doc-folder-select">Pasta / Categoria</label>
        <select id="doc-folder-select" class="field__select">
          ${folderOptionsHtml}
        </select>
      </div>
      <p class="card__desc">
        Atualizado em ${escapeHtml(formatDatePtBr(doc.updatedAt || doc.createdAt))} • ${pages.length} ${pages.length === 1 ? 'página' : 'páginas'}
      </p>
    </section>

    <section class="page-stack" aria-label="Páginas do documento">
      ${pagesHtml}
    </section>

    ${
      doc.ocrFullText
        ? `
          <section class="card">
            <h2 class="card__title">Texto extraído (OCR)</h2>
            <p class="card__desc" style="white-space:pre-wrap; color: var(--text);">${escapeHtml(doc.ocrFullText)}</p>
          </section>
        `
        : ''
    }
  `;

  const renameForm = main.querySelector('[data-form="rename"]');
  if (renameForm) {
    renameForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = renameForm.querySelector('#doc-title-input');
      if (input && input.value.trim()) {
        await onRename(doc.id, input.value.trim());
      }
    });
  }

  const folderSelect = main.querySelector('#doc-folder-select');
  if (folderSelect) {
    folderSelect.addEventListener('change', async (event) => {
      const value = event.target.value || null;
      await onChangeFolder(doc.id, value);
    });
  }

  fragment.append(header, main);
  return fragment;
}
