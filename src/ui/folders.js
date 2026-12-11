/**
 * Tela de Pastas e Categorias (gerenciamento local no IndexedDB).
 */

import { ICONS } from './icons.js';
import { escapeHtml, sanitizeFolderColor } from '../utils/fileUtils.js';

const FOLDER_COLORS = ['#10B981', '#38BDF8', '#A78BFA', '#F59E0B', '#F43F5E', '#94A3B8'];

/**
 * @param {{
 *   folders: Array<object>,
 *   documents: Array<object>,
 *   onBack: () => void,
 *   onCreateFolder: (name: string, color: string) => Promise<void>,
 *   onRenameFolder: (folderId: string, name: string) => Promise<void>,
 *   onDeleteFolder: (folderId: string) => Promise<void>,
 *   onOpenFolder: (folderId: string) => void
 * }} props
 */
export function renderFoldersView({
  folders,
  documents,
  onBack,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onOpenFolder
}) {
  const fragment = document.createDocumentFragment();
  let selectedColor = FOLDER_COLORS[0];
  let editingFolderId = null;

  const counts = new Map();
  for (const doc of documents) {
    const key = doc.folderId || 'NONE';
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar" data-testid="folders-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title">Pastas</h1>
    </div>
  `;

  header.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) onBack();
  });

  const main = document.createElement('main');
  main.className = 'screen-body';

  const swatchesHtml = FOLDER_COLORS.map(
    (hex, idx) => `
      <button
        type="button"
        class="swatch ${idx === 0 ? 'swatch--active' : ''}"
        style="background:${hex}"
        data-color="${hex}"
        aria-label="Cor ${hex}"
      ></button>
    `
  ).join('');

  const listHtml =
    folders.length === 0
      ? `<div class="card"><p class="card__desc">Você ainda não criou nenhuma pasta. Use o formulário acima para organizar seus documentos.</p></div>`
      : folders
          .map((folder) => {
            const total = counts.get(folder.id) || 0;
            return `
              <div class="list-row" style="flex-direction:column; align-items:stretch; gap:8px;" data-testid="folder-row" data-folder-card="${escapeHtml(folder.id)}">
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
                  <button type="button" class="list-row__main" style="flex:1; text-align:left; min-height:48px;" data-open-folder="${escapeHtml(folder.id)}">
                    <span class="chip__dot" style="width:12px; height:12px; background:${sanitizeFolderColor(folder.color)}"></span>
                    <div>
                      <div class="list-row__title">${escapeHtml(folder.name)}</div>
                      <div class="list-row__sub">${total} ${total === 1 ? 'documento' : 'documentos'}</div>
                    </div>
                  </button>
                  <div style="display:flex; align-items:center; gap:2px;">
                    <button type="button" class="icon-btn" data-edit-folder="${escapeHtml(folder.id)}" data-testid="btn-edit-folder" aria-label="Renomear pasta ${escapeHtml(folder.name)}">
                      ${ICONS.edit}
                    </button>
                    <button type="button" class="icon-btn icon-btn--danger" data-delete-folder="${escapeHtml(folder.id)}" aria-label="Excluir pasta ${escapeHtml(folder.name)}">
                      ${ICONS.trash}
                    </button>
                  </div>
                </div>
                <form data-rename-form="${escapeHtml(folder.id)}" style="display:none; gap:8px; align-items:center;">
                  <input type="text" class="field__input" style="min-height:48px;" value="${escapeHtml(folder.name)}" maxlength="40" required data-rename-input="${escapeHtml(folder.id)}" data-testid="rename-folder-input" aria-label="Novo nome da pasta">
                  <button type="submit" class="btn btn--primary" style="min-height:48px; padding:10px 14px;" data-testid="btn-save-folder-name" aria-label="Salvar novo nome">
                    ${ICONS.check}
                  </button>
                </form>
              </div>
            `;
          })
          .join('');

  main.innerHTML = `
    <form class="card" data-form="create-folder">
      <h2 class="card__title">${ICONS.plus} <span>Nova pasta</span></h2>
      <div class="field">
        <label class="field__label" for="new-folder-name">Nome da pasta</label>
        <input id="new-folder-name" class="field__input" type="text" placeholder="Ex.: Contas, Exames, Recibos" maxlength="40" required data-testid="folder-name-input">
      </div>
      <div class="field">
        <span class="field__label">Cor de identificação</span>
        <div class="color-swatches">${swatchesHtml}</div>
      </div>
      <button type="submit" class="btn btn--primary btn--full" data-testid="create-folder-btn">
        ${ICONS.plus}
        <span>Criar pasta</span>
      </button>
    </form>

    <div class="section-header">
      <h2 class="section-title">Suas pastas</h2>
      <span class="section-meta">${folders.length}</span>
    </div>

    ${listHtml}
  `;

  const form = main.querySelector('[data-form="create-folder"]');
  form.addEventListener('click', (event) => {
    const sw = event.target.closest('[data-color]');
    if (!sw) return;
    selectedColor = sanitizeFolderColor(sw.dataset.color);
    form.querySelectorAll('[data-color]').forEach((el) => {
      el.classList.toggle('swatch--active', el === sw);
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = form.querySelector('#new-folder-name');
    const name = input.value.trim();
    if (!name) return;
    await onCreateFolder(name, selectedColor);
  });

  main.addEventListener('click', async (event) => {
    const openBtn = event.target.closest('[data-open-folder]');
    if (openBtn) {
      onOpenFolder(openBtn.dataset.openFolder);
      return;
    }

    const editBtn = event.target.closest('[data-edit-folder]');
    if (editBtn) {
      const id = editBtn.dataset.editFolder;
      editingFolderId = editingFolderId === id ? null : id;
      main.querySelectorAll('[data-rename-form]').forEach((fEl) => {
        const match = fEl.dataset.renameForm === editingFolderId;
        fEl.style.display = match ? 'flex' : 'none';
        if (match) {
          const inp = fEl.querySelector('input');
          inp?.focus();
          inp?.select();
        }
      });
      return;
    }

    const delBtn = event.target.closest('[data-delete-folder]');
    if (delBtn) {
      await onDeleteFolder(delBtn.dataset.deleteFolder);
    }
  });

  main.addEventListener('submit', async (event) => {
    const renameForm = event.target.closest('[data-rename-form]');
    if (!renameForm) return;
    event.preventDefault();
    const id = renameForm.dataset.renameForm;
    const inp = renameForm.querySelector('input');
    const nextName = inp?.value.trim();
    if (nextName && typeof onRenameFolder === 'function') {
      await onRenameFolder(id, nextName);
    }
  });

  fragment.append(header, main);
  return fragment;
}
