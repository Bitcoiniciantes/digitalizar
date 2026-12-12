/**
 * Tela de Editor Mobile (Seções 4.2, 4.3 e 4.4):
 * - Modo RECORTE ('crop'): ajuste manual dos 4 cantos com Lupa Flutuante de Precisão (touch-action: none),
 *   detecção automática, tela cheia e rotação 90° esquerda/direita.
 * - Modo APRIMORAR ('enhance'): 6 filtros obrigatórios, ajustes manuais não destrutivos
 *   (brilho, contraste, nitidez), carrossel multipágina com reordenação (←/→), adição e exclusão,
 *   e salvamento atômico no IndexedDB em Blobs binários.
 */

import { ICONS } from './icons.js';
import { CropLoupeController } from '../scanner/cropLoupe.js';
import {
  denormalizeCorners,
  detectDocumentCorners,
  getDefaultCorners,
  isValidManualQuad
} from '../scanner/documentDetector.js';
import { DEFAULT_ADJUSTMENTS, FILTER_LIST } from '../scanner/imageEnhancer.js';
import { escapeHtml } from '../utils/fileUtils.js';

/**
 * @param {{
 *   session: import('../scanner/scanner.js').ScanSession,
 *   folders: Array<object>,
 *   mode: 'crop'|'enhance',
 *   showSliders: boolean,
 *   urlRegistry: import('../utils/fileUtils.js').ObjectUrlRegistry,
 *   onChangeMode: (mode: 'crop'|'enhance') => void,
 *   onToggleSliders: () => void,
 *   onAddMorePages: () => void,
 *   onCancel: () => void,
 *   onSaved: (documentId: string) => Promise<void>,
 *   onRerender: () => void,
 *   onToast: (msg: string) => void
 * }} props
 */
export function renderEditorView({
  session,
  folders,
  mode,
  showSliders,
  urlRegistry,
  onChangeMode,
  onToggleSliders,
  onAddMorePages,
  onCancel,
  onSaved,
  onRerender,
  onToast
}) {
  const fragment = document.createDocumentFragment();
  /** @type {CropLoupeController|null} */
  let loupeController = null;
  let busyOverlayEl = null;
  let busyTextEl = null;
  let isBusy = false;

  const page = session.activePage;

  if (!page) {
    const header = document.createElement('header');
    header.className = 'top-bar';
    header.innerHTML = `
      <div class="top-bar__left">
        <button type="button" class="icon-btn" data-action="back" aria-label="Voltar">${ICONS.back}</button>
        <h1 class="top-bar__title">Editor</h1>
      </div>
    `;
    header.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="back"]')) onCancel();
    });
    const main = document.createElement('main');
    main.className = 'screen-body';
    main.innerHTML = `
      <div class="empty-state">
        <h2 class="empty-state__title">Nenhuma página na sessão</h2>
        <p class="empty-state__text">Capture uma foto ou importe da galeria para editar.</p>
      </div>
    `;
    fragment.append(header, main);
    return { fragment, mount() {}, cleanup() {} };
  }

  function setBusy(flag, text = 'Processando...') {
    isBusy = flag;
    if (busyOverlayEl) {
      busyOverlayEl.style.display = flag ? 'flex' : 'none';
      if (busyTextEl) busyTextEl.textContent = text;
    }
  }

  function confirmDiscardSession() {
    const count = session.pageCount;
    const isExisting = Boolean(session.documentId);
    if (isExisting && !session.isDirty) {
      onCancel();
      return;
    }
    if (count > 0 && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const msg = isExisting ? 'Descartar alterações?' : `Descartar ${count} página(s)?`;
      if (!window.confirm(msg)) {
        return;
      }
    }
    onCancel();
  }

  // ========================================================================
  // MODO 1: RECORTE DOS 4 CANTOS + LUPA FLUTUANTE
  // ========================================================================
  if (mode === 'crop') {
    const header = document.createElement('header');
    header.className = 'top-bar';
    header.innerHTML = `
      <div class="top-bar__left">
        <button type="button" class="icon-btn" data-action="back" aria-label="Voltar" data-testid="crop-back">
          ${ICONS.back}
        </button>
        <h1 class="top-bar__title">Recortar (Pág. ${session.activeIndex + 1}/${session.pageCount})</h1>
      </div>
      <span class="badge ${page.cornersDetected ? 'badge--accent' : ''}" data-testid="crop-detect-badge">
        ${page.cornersDetected ? 'Bordas detectadas' : 'Ajuste manual'}
      </span>
    `;

    const workspace = document.createElement('section');
    workspace.className = 'crop-workspace';
    workspace.dataset.testid = 'crop-workspace';
    workspace.innerHTML = `
      <canvas class="crop-workspace__canvas" data-testid="crop-canvas"></canvas>
      <div class="crop-hint">Arraste os 4 cantos — lupa automática ativa</div>
      <div class="busy-overlay" data-el="busy" style="display:none;">
        <div class="spinner" aria-hidden="true"></div>
        <p class="card__title" data-el="busy-text">Aplicando perspectiva...</p>
      </div>
    `;

    const toolbar = document.createElement('div');
    toolbar.className = 'editor-toolbar';
    toolbar.innerHTML = `
      <button type="button" class="tool-chip" data-action="auto-detect" data-testid="crop-auto-detect">
        ${ICONS.scanFrame}
        <span>Detectar</span>
      </button>
      <button type="button" class="tool-chip" data-action="full-frame" data-testid="crop-full-frame">
        ${ICONS.maximize}
        <span>Tela cheia</span>
      </button>
      <button type="button" class="tool-chip" data-action="rot-left" data-testid="crop-rot-left">
        ${ICONS.rotateLeft}
        <span>Girar -90°</span>
      </button>
      <button type="button" class="tool-chip" data-action="rot-right" data-testid="crop-rot-right">
        ${ICONS.rotateRight}
        <span>Girar +90°</span>
      </button>
    `;

    const dock = document.createElement('footer');
    dock.className = 'thumb-dock';
    dock.innerHTML = `
      <button type="button" class="btn btn--secondary" data-action="add-page" data-testid="crop-add-page">
        ${ICONS.plus}
        <span>+ Pág.</span>
      </button>
      <button type="button" class="btn btn--primary btn--scan" data-action="apply-crop" data-testid="btn-apply-crop">
        ${ICONS.check}
        <span>Aplicar recorte</span>
      </button>
    `;

    busyOverlayEl = workspace.querySelector('[data-el="busy"]');
    busyTextEl = workspace.querySelector('[data-el="busy-text"]');
    const cropCanvas = workspace.querySelector('[data-testid="crop-canvas"]');

    const checkInitW = page.width || 1000;
    const checkInitH = page.height || 1000;
    let lastValidCorners = (
      Array.isArray(page.corners) &&
      page.corners.length === 4 &&
      isValidManualQuad(denormalizeCorners(page.corners, checkInitW, checkInitH), checkInitW, checkInitH)
        ? page.corners
        : getDefaultCorners(0.06)
    ).map((c) => ({ ...c }));

    header.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="back"]')) {
        if (!page.dirty) {
          onChangeMode('enhance');
        } else {
          confirmDiscardSession();
        }
      }
    });

    toolbar.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-action]');
      if (!btn || isBusy) return;
      const action = btn.dataset.action;

      if (action === 'auto-detect') {
        setBusy(true, 'Detectando cantos do papel...');
        try {
          const res = await detectDocumentCorners(page.originalBlob);
          page.corners = res.corners;
          page.cornersDetected = res.detected;
          page.dirty = true;
          lastValidCorners = page.corners.map((c) => ({ ...c }));
          loupeController?.setCorners(page.corners);
          onToast(res.detected ? 'Cantos detectados automaticamente.' : 'Ajuste os 4 cantos manualmente.');
        } catch (err) {
          onToast(err?.message || 'Erro ao detectar bordas.');
        } finally {
          setBusy(false);
        }
      } else if (action === 'full-frame') {
        page.corners = getDefaultCorners(0);
        page.dirty = true;
        lastValidCorners = page.corners.map((c) => ({ ...c }));
        loupeController?.setCorners(page.corners);
      } else if (action === 'rot-left') {
        page.rotation = (page.rotation + 270) % 360;
        page.dirty = true;
        onToast(`Rotação configurada para ${page.rotation}°.`);
      } else if (action === 'rot-right') {
        page.rotation = (page.rotation + 90) % 360;
        page.dirty = true;
        onToast(`Rotação configurada para ${page.rotation}°.`);
      }
    });

    dock.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-action]');
      if (!btn || isBusy) return;
      const action = btn.dataset.action;

      if (action === 'add-page') {
        onAddMorePages();
      } else if (action === 'apply-crop') {
        const candidateCorners = loupeController ? loupeController.getCorners() : page.corners;
        const checkW = loupeController?.decoded?.width || page.width || 1000;
        const checkH = loupeController?.decoded?.height || page.height || 1000;
        const candidatePx = denormalizeCorners(candidateCorners, checkW, checkH);

        if (!isValidManualQuad(candidatePx, checkW, checkH)) {
          page.corners = lastValidCorners.map((c) => ({ ...c }));
          loupeController?.setCorners(page.corners);
          onToast('Área de recorte inválida (cantos cruzados ou área degenerada). Cantos anteriores restaurados.');
          return;
        }

        const fallbackCorners = lastValidCorners.map((c) => ({ ...c }));
        setBusy(true, 'Corrigindo perspectiva e otimizando...');
        try {
          page.corners = candidateCorners;
          await session.processPage(session.activeIndex);
          lastValidCorners = page.corners.map((c) => ({ ...c }));
          onChangeMode('enhance');
        } catch (err) {
          page.corners = fallbackCorners;
          loupeController?.setCorners(page.corners);
          setBusy(false);
          onToast(err?.message || 'Erro ao aplicar correção de perspectiva.');
        }
      }
    });

    fragment.append(header, workspace, toolbar, dock);

    return {
      fragment,
      mount() {
        loupeController = new CropLoupeController(cropCanvas, {
          corners: page.corners,
          onChange: (nextCorners) => {
            page.corners = nextCorners;
            page.dirty = true;
          }
        });
        loupeController.loadImage(page.originalBlob).catch((err) => {
          onToast(err?.message || 'Não foi possível carregar a imagem para recorte.');
        });
      },
      cleanup() {
        if (loupeController) {
          loupeController.destroy();
          loupeController = null;
        }
      }
    };
  }

  // ========================================================================
  // MODO 2: FILTROS, AJUSTES MANUAIS E GESTÃO MULTIPÁGINA
  // ========================================================================
  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="cancel" aria-label="Voltar" data-testid="enhance-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title">Página ${session.activeIndex + 1} de ${session.pageCount}</h1>
    </div>
    <div class="top-bar__actions">
      <button type="button" class="icon-btn" data-action="recrop" aria-label="Recortar novamente" data-testid="btn-recrop">
        ${ICONS.crop}
      </button>
      <button type="button" class="icon-btn" data-action="rot-right" aria-label="Girar 90 graus" data-testid="btn-rotate-page">
        ${ICONS.rotateRight}
      </button>
      <button
        type="button"
        class="icon-btn ${showSliders ? 'icon-btn--accent' : ''}"
        data-action="toggle-sliders"
        aria-label="Ajustes manuais"
        data-testid="btn-toggle-sliders"
      >
        ${ICONS.sliders}
      </button>
    </div>
  `;

  const previewUrl = urlRegistry.create(page.processedBlob || page.originalBlob);
  const stage = document.createElement('section');
  stage.className = 'enhance-stage';
  stage.innerHTML = `
    ${previewUrl ? `<img class="enhance-stage__img" src="${previewUrl}" alt="Prévia da página ${session.activeIndex + 1}" data-testid="enhance-preview-img">` : ''}
    <div class="busy-overlay" data-el="busy" style="display:none;">
      <div class="spinner" aria-hidden="true"></div>
      <p class="card__title" data-el="busy-text">Aplicando filtro...</p>
    </div>
  `;

  busyOverlayEl = stage.querySelector('[data-el="busy"]');
  busyTextEl = stage.querySelector('[data-el="busy-text"]');

  const filterChipsHtml = FILTER_LIST.map(
    (f) => `
      <button
        type="button"
        class="chip ${page.filter === f.id ? 'chip--active' : ''}"
        data-filter="${f.id}"
        data-testid="filter-${f.id}"
      >
        <span>${escapeHtml(f.label)}</span>
      </button>
    `
  ).join('');

  const pageThumbsHtml = session.pages
    .map((p, idx) => {
      const thumbUrl = urlRegistry.create(p.thumbnailBlob || p.processedBlob || p.originalBlob);
      return `
        <button
          type="button"
          class="page-thumb-item ${idx === session.activeIndex ? 'page-thumb-item--active' : ''}"
          data-page-idx="${idx}"
          data-testid="page-thumb-${idx}"
          aria-label="Selecionar página ${idx + 1}"
        >
          ${thumbUrl ? `<img src="${thumbUrl}" alt="">` : ''}
          <span class="page-thumb-item__num">${idx + 1}</span>
        </button>
      `;
    })
    .join('');

  const folderOptionsHtml = [
    `<option value="" ${!session.folderId ? 'selected' : ''}>Sem pasta</option>`,
    ...folders.map(
      (f) =>
        `<option value="${escapeHtml(f.id)}" ${session.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`
    )
  ].join('');

  const adj = page.adjustments || DEFAULT_ADJUSTMENTS;
  const slidersHtml = showSliders
    ? `
      <div class="sliders-stack" data-testid="manual-sliders">
        <div class="slider-row">
          <label class="slider-row__label" for="adj-brightness">Brilho</label>
          <input id="adj-brightness" type="range" min="-50" max="50" step="5" value="${adj.brightness}" data-adj="brightness">
          <span class="slider-row__val" data-val="brightness">${adj.brightness}</span>
        </div>
        <div class="slider-row">
          <label class="slider-row__label" for="adj-contrast">Contraste</label>
          <input id="adj-contrast" type="range" min="-50" max="50" step="5" value="${adj.contrast}" data-adj="contrast">
          <span class="slider-row__val" data-val="contrast">${adj.contrast}</span>
        </div>
        <div class="slider-row">
          <label class="slider-row__label" for="adj-sharpness">Nitidez</label>
          <input id="adj-sharpness" type="range" min="0" max="100" step="10" value="${adj.sharpness}" data-adj="sharpness">
          <span class="slider-row__val" data-val="sharpness">${adj.sharpness}</span>
        </div>
        <div style="display:flex; gap:8px; justify-content:flex-end;">
          <button type="button" class="mini-btn" data-action="reset-adj">Zerar ajustes</button>
          <button type="button" class="btn btn--primary" style="min-height:48px; padding:8px 16px;" data-action="apply-adj" data-testid="btn-apply-adj">
            Aplicar
          </button>
        </div>
      </div>
    `
    : '';

  const panel = document.createElement('section');
  panel.className = 'editor-panel';
  panel.innerHTML = `
    <div class="chips-row" role="region" aria-label="Filtros de digitalização" data-testid="filter-strip">
      ${filterChipsHtml}
    </div>

    ${slidersHtml}

    <div class="pages-strip" role="region" aria-label="Páginas da sessão" data-testid="pages-strip">
      ${pageThumbsHtml}
      <button type="button" class="mini-btn" style="height:70px; flex-shrink:0;" data-action="add-page" data-testid="strip-add-page">
        ${ICONS.plus}
      </button>
    </div>

    <div class="page-reorder-bar">
      <div class="page-reorder-bar__group">
        <button
          type="button"
          class="mini-btn"
          data-action="move-left"
          data-testid="btn-move-page-left"
          aria-label="Mover página para trás"
          ${session.activeIndex === 0 ? 'disabled' : ''}
        >
          ${ICONS.arrowLeft}
          <span>Subir</span>
        </button>
        <button
          type="button"
          class="mini-btn"
          data-action="move-right"
          data-testid="btn-move-page-right"
          aria-label="Mover página para frente"
          ${session.activeIndex >= session.pageCount - 1 ? 'disabled' : ''}
        >
          <span>Descer</span>
          ${ICONS.arrowRight}
        </button>
      </div>
      <button
        type="button"
        class="mini-btn"
        style="color:#fecaca; border-color:var(--danger-border);"
        data-action="delete-page"
        data-testid="btn-delete-page"
        aria-label="Excluir página atual"
      >
        ${ICONS.trash}
      </button>
    </div>

    <div style="display:grid; grid-template-columns: 1fr auto; gap:8px;">
      <input
        type="text"
        class="field__input"
        style="min-height:48px;"
        placeholder="Nome do documento"
        value="${escapeHtml(session.title)}"
        data-el="doc-title"
        data-testid="editor-doc-title"
        aria-label="Nome do documento"
      >
      <select class="field__select" style="min-height:48px; width:auto; max-width:136px;" data-el="doc-folder" aria-label="Pasta">
        ${folderOptionsHtml}
      </select>
    </div>
  `;

  const dock = document.createElement('footer');
  dock.className = 'thumb-dock';
  dock.innerHTML = `
    <button type="button" class="btn btn--secondary" data-action="add-page" data-testid="editor-add-page">
      ${ICONS.camera}
      <span>+ Página</span>
    </button>
    <button type="button" class="btn btn--primary btn--scan" data-action="save-doc" data-testid="btn-save-doc">
      ${ICONS.check}
      <span>Salvar (${session.pageCount})</span>
    </button>
  `;

  const titleInput = panel.querySelector('[data-el="doc-title"]');
  const folderSelect = panel.querySelector('[data-el="doc-folder"]');

  titleInput.addEventListener('input', () => {
    if (session.title !== titleInput.value) session.markModified();
    session.title = titleInput.value;
  });
  folderSelect.addEventListener('change', () => {
    if ((session.folderId ?? null) !== (folderSelect.value || null)) session.markModified();
    session.folderId = folderSelect.value || null;
  });

  header.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-action]');
    if (!btn || isBusy) return;
    const action = btn.dataset.action;

    if (action === 'cancel') {
      confirmDiscardSession();
    } else if (action === 'recrop') {
      onChangeMode('crop');
    } else if (action === 'toggle-sliders') {
      onToggleSliders();
    } else if (action === 'rot-right') {
      page.rotation = (page.rotation + 90) % 360;
      setBusy(true, 'Rotacionando página...');
      try {
        await session.processPage(session.activeIndex);
        onRerender();
      } catch (err) {
        setBusy(false);
        onToast(err?.message || 'Erro ao rotacionar.');
      }
    }
  });

  panel.addEventListener('input', (event) => {
    const range = event.target.closest('[data-adj]');
    if (!range) return;
    const key = range.dataset.adj;
    const val = Number(range.value);
    page.adjustments = { ...DEFAULT_ADJUSTMENTS, ...page.adjustments, [key]: val };
    const valEl = panel.querySelector(`[data-val="${key}"]`);
    if (valEl) valEl.textContent = String(val);
  });

  panel.addEventListener('click', async (event) => {
    if (isBusy) return;

    const filterBtn = event.target.closest('[data-filter]');
    if (filterBtn) {
      const nextFilter = filterBtn.dataset.filter;
      if (nextFilter === page.filter && !page.dirty) return;
      page.filter = nextFilter;
      setBusy(true, `Aplicando filtro ${filterBtn.textContent.trim()}...`);
      try {
        await session.processPage(session.activeIndex);
        onRerender();
      } catch (err) {
        setBusy(false);
        onToast(err?.message || 'Erro ao aplicar filtro.');
      }
      return;
    }

    const thumbBtn = event.target.closest('[data-page-idx]');
    if (thumbBtn) {
      const idx = Number(thumbBtn.dataset.pageIdx);
      if (Number.isInteger(idx) && idx >= 0 && idx < session.pageCount) {
        session.activeIndex = idx;
        if (session.activePage?.dirty) {
          setBusy(true, `Processando página ${idx + 1}...`);
          try {
            await session.processPage(idx);
          } finally {
            setBusy(false);
          }
        }
        onRerender();
      }
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    if (action === 'add-page') {
      onAddMorePages();
    } else if (action === 'move-left') {
      session.movePage(session.activeIndex, session.activeIndex - 1);
      onRerender();
    } else if (action === 'move-right') {
      session.movePage(session.activeIndex, session.activeIndex + 1);
      onRerender();
    } else if (action === 'delete-page') {
      session.removePage(session.activeIndex);
      if (session.pageCount === 0) {
        onToast('Todas as páginas foram removidas.');
        onCancel();
      } else {
        onToast('Página excluída.');
        onRerender();
      }
    } else if (action === 'reset-adj') {
      page.adjustments = { ...DEFAULT_ADJUSTMENTS };
      setBusy(true, 'Restaurando ajustes...');
      try {
        await session.processPage(session.activeIndex);
        onRerender();
      } catch (err) {
        setBusy(false);
        onToast(err?.message || 'Erro ao restaurar ajustes.');
      }
    } else if (action === 'apply-adj') {
      setBusy(true, 'Aplicando ajustes manuais...');
      try {
        await session.processPage(session.activeIndex);
        onRerender();
      } catch (err) {
        setBusy(false);
        onToast(err?.message || 'Erro ao aplicar ajustes.');
      }
    }
  });

  dock.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-action]');
    if (!btn || isBusy) return;
    const action = btn.dataset.action;

    if (action === 'add-page') {
      onAddMorePages();
    } else if (action === 'save-doc') {
      setBusy(true, 'Salvando documento localmente...');
      try {
        const saved = await session.save(
          { title: titleInput.value, folderId: folderSelect.value || null },
          ({ current, total }) => {
            if (busyTextEl) busyTextEl.textContent = `Otimizando página ${current} de ${total}...`;
          }
        );
        await onSaved(saved.id);
      } catch (err) {
        setBusy(false);
        onToast(err?.message || 'Erro ao salvar documento.');
      }
    }
  });

  fragment.append(header, stage, panel, dock);

  return {
    fragment,
    mount() {},
    cleanup() {}
  };
}
