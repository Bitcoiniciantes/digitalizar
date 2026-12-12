/**
 * Visualizador de Documento (Fases 1, 2, 3 e 1.1):
 * - Imagem da página ativa em primeiro lugar, com pinch-to-zoom, navegação e miniaturas
 * - 2 abas mobile-first: "Páginas" (visualizador + PDF) e "Texto OCR" (extração/edição)
 * - Título e pasta editáveis em bottom-sheet acionado pelo lápis do cabeçalho
 * - OCR 100% local em português (por / por+eng): progresso, cancelar, cópia e indexação local
 */

import { ICONS } from './icons.js';
import { copyToClipboard, escapeHtml, formatBytes, formatDatePtBr } from '../utils/fileUtils.js';
import { OCR_LANGUAGES } from '../ocr/ocrEngine.js';
import { PinchZoomController } from './pinchZoom.js';

/**
 * @param {{
 *   docBundle: { document: object, pages: Array<object> } | null,
 *   folders: Array<object>,
 *   ocrLang: 'por'|'por+eng',
 *   ocrState: {
 *     running: boolean,
 *     percent: number,
 *     statusText: string,
 *     error: string
 *   },
 *   pdfState: {
 *     docId?: string|null,
 *     generating: boolean,
 *     message: string,
 *     needsOcrPrompt: boolean,
 *     lastPdf: { blob: Blob, filename: string, mode: string, quality?: string, pageCount: number, size: number, docId?: string } | null
 *   },
 *   viewerTab?: 'pages'|'ocr',
 *   activePageIndex?: number,
 *   pdfQuality?: 'high'|'compact',
 *   urlRegistry: import('../utils/fileUtils.js').ObjectUrlRegistry,
 *   onBack: () => void,
 *   onEditPages: (docId: string) => Promise<void>,
 *   onRename: (docId: string, title: string) => Promise<void>,
 *   onChangeFolder: (docId: string, folderId: string|null) => Promise<void>,
 *   onDelete: (docId: string) => Promise<void>,
 *   onRunOcr: (docId: string) => Promise<void>,
 *   onCancelOcr: () => Promise<void>,
 *   onSavePageOcrText: (docId: string, pageId: string, text: string) => Promise<void>,
 *   onExportPdf: (docId: string, mode: 'normal'|'searchable', quality: 'high'|'compact') => Promise<void>,
 *   onRunOcrThenPdf: (docId: string, quality: 'high'|'compact') => Promise<void>,
 *   onShareLastPdf: () => void,
 *   onDownloadLastPdf: () => void,
 *   onOpenLastPdf: () => void,
 *   onSelectViewerTab: (tab: 'pages'|'ocr') => void,
 *   onSelectPage: (index: number) => void,
 *   onChangePdfQuality: (quality: 'high'|'compact') => void,
 *   onToast: (msg: string) => void
 * }} props
 */
export function renderDocumentViewer({
  docBundle,
  folders,
  ocrLang,
  ocrState,
  pdfState,
  viewerTab = 'pages',
  activePageIndex = 0,
  pdfQuality = 'high',
  urlRegistry,
  onBack,
  onEditPages,
  onRename,
  onChangeFolder,
  onDelete,
  onRunOcr,
  ocrDrafts,
  busyElsewhere = false,
  onCancelOcr,
  onSavePageOcrText,
  onExportPdf,
  onRunOcrThenPdf,
  onShareLastPdf,
  onDownloadLastPdf,
  onOpenLastPdf,
  onSelectViewerTab,
  onSelectPage,
  onChangePdfQuality,
  onToast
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
    return { fragment, mount() {}, cleanup() {} };
  }

  const drafts = ocrDrafts instanceof Map ? ocrDrafts : new Map();
  const { document: doc, pages } = docBundle;
  const hasAnyOcr = pages.some((p) => p.ocrData && (p.ocrData.editedText || p.ocrData.text || p.ocrData.words?.length));
  const totalWords = pages.reduce((acc, p) => acc + (p.ocrData?.words?.length || 0), 0);
  const ocrPagesCount = pages.filter((p) => Boolean(p.ocrData)).length;
  const langLabel = ocrLang === OCR_LANGUAGES.POR_ENG ? 'Português + Inglês' : 'Português';
  const safeTab = viewerTab === 'ocr' ? 'ocr' : 'pages';
  const safeQuality = pdfQuality === 'compact' ? 'compact' : 'high';
  const safePageIndex = Math.max(0, Math.min(Number(activePageIndex) || 0, Math.max(0, pages.length - 1)));

  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar" data-testid="viewer-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title" data-testid="viewer-title">${escapeHtml(doc.title)}</h1>
    </div>
    <div class="top-bar__actions">
      <button type="button" class="icon-btn icon-btn--accent" data-action="edit-meta" aria-label="Editar título e pasta" data-testid="viewer-edit-meta" ${ocrState.running ? 'disabled' : ''}>
        ${ICONS.edit}
      </button>
      <button type="button" class="icon-btn icon-btn--accent" data-action="edit-pages" aria-label="Editar páginas" data-testid="viewer-edit-pages" ${ocrState.running ? 'disabled' : ''}>
        ${ICONS.gallery}
      </button>
      <button type="button" class="icon-btn icon-btn--danger" data-action="delete" aria-label="Excluir documento" data-testid="viewer-delete" ${ocrState.running ? 'disabled' : ''}>
        ${ICONS.trash}
      </button>
    </div>
  `;

  header.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      onBack();
      return;
    }
    if (event.target.closest('[data-action="edit-meta"]')) {
      openMetaModal();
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
  main.className = 'screen-body screen-body--viewer';

  const folderOptionsHtml = [
    `<option value="" ${!doc.folderId ? 'selected' : ''}>Sem pasta</option>`,
    ...folders.map(
      (f) => `<option value="${escapeHtml(f.id)}" ${doc.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`
    )
  ].join('');

  const ocrProgressHtml = ocrState.running
    ? `
      <div class="ocr-progress" data-testid="ocr-progress">
        <div class="ocr-progress__top">
          <span data-el="ocr-status-text">${escapeHtml(ocrState.statusText || 'Reconhecendo texto...')}</span>
          <span class="ocr-progress__pct" data-el="ocr-status-pct">${ocrState.percent}%</span>
        </div>
        <div class="meter" aria-hidden="true">
          <div class="meter__fill" data-el="ocr-meter-fill" style="width:${Math.max(4, ocrState.percent)}%"></div>
        </div>
        <button type="button" class="btn btn--danger btn--full" data-action="cancel-ocr" data-testid="btn-cancel-ocr">
          ${ICONS.close}
          <span>Cancelar OCR</span>
        </button>
      </div>
    `
    : '';

  const ocrErrorHtml =
    !ocrState.running && ocrState.error
      ? `
        <div class="card card--warning" data-testid="ocr-error-banner">
          <p class="card__title">${ICONS.alert} <span>OCR interrompido</span></p>
          <p class="card__desc">${escapeHtml(ocrState.error)}</p>
        </div>
      `
      : '';

  // Páginas já OCRizadas (ocrData existe) exibem os blocos mesmo com 0 palavras —
  // é nelas que o aviso de "nenhum texto reconhecido" precisa aparecer.
  const hasAnyOcrData = pages.some((p) => Boolean(p.ocrData));

  const ocrTextBlocksHtml = hasAnyOcrData
    ? `
      <div class="ocr-actions-row">
        <button type="button" class="btn btn--secondary" data-action="copy-all-ocr" data-testid="btn-copy-ocr">
          ${ICONS.copy}
          <span>Copiar texto</span>
        </button>
      </div>
      <p class="card__desc">
        A edição manual atualiza o texto para cópia e busca local no app (o PDF pesquisável mantém as posições originais do OCR).
      </p>
      ${pages
        .map((page, index) => {
          const currentText = drafts.has(page.id)
            ? drafts.get(page.id)
            : (page.ocrData?.editedText ?? page.ocrData?.text ?? '');
          const wordsCount = page.ocrData?.words?.length || 0;
          const conf = page.ocrData?.confidence ?? 0;
          const validWordsCount = (page.ocrData?.words || []).filter(
            (w) => typeof w?.text === 'string' && w.text.trim().length > 0
          ).length;
          const zeroWordsWarning =
            Boolean(page.ocrData) &&
            validWordsCount === 0 &&
            !(typeof page.ocrData.editedText === 'string' && page.ocrData.editedText.trim().length > 0)
              ? `<p class="card__desc" data-testid="ocr-zero-words-warning-${index}" role="status">${escapeHtml(
                  'Nenhum texto reconhecido nesta página. Se o texto estiver deitado, gire a página e refaça o OCR.'
                )}</p>`
              : '';
          return `
            <div class="ocr-page-block" data-ocr-page-id="${escapeHtml(page.id)}">
              <div class="section-header" style="margin-top:0;">
                <label class="field__label" for="ocr-text-${index}">
                  Página ${index + 1} — texto para cópia e busca local (${wordsCount} palavras${conf > 0 ? ` • ${conf}% conf.` : ''})
                </label>
              </div>
              ${zeroWordsWarning}
              <textarea
                id="ocr-text-${index}"
                class="ocr-textarea"
                data-ocr-input="${escapeHtml(page.id)}"
                data-testid="ocr-textarea-${index}"
                placeholder="Nenhum texto detectado nesta página. Você pode digitar manualmente."
                ${ocrState.running ? 'disabled' : ''}
              >${escapeHtml(currentText)}</textarea>
              <button
                type="button"
                class="btn btn--ghost"
                data-action="save-page-ocr"
                data-page-id="${escapeHtml(page.id)}"
                data-testid="btn-save-ocr-text-${index}"
                ${ocrState.running ? 'disabled' : ''}
              >
                ${ICONS.check}
                <span>Salvar texto p/ cópia e busca (Pág. ${index + 1})</span>
              </button>
            </div>
          `;
        })
        .join('')}
    `
    : `<p class="card__desc">Extraia o texto impresso 100% no seu celular para copiar, editar, pesquisar e gerar PDF pesquisável.</p>`;

  const ocrPanelHtml = `
    <section class="card card--accent" data-testid="ocr-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.doc} <span>Texto OCR (100% Local)</span></h2>
        <span class="badge badge--accent">${escapeHtml(langLabel)}</span>
      </div>

      ${
        hasAnyOcr && !ocrState.running
          ? `<p class="card__desc" data-testid="ocr-summary">${ocrPagesCount}/${pages.length} pág. processadas • ${totalWords} palavras com coordenadas (bbox) salvas.</p>`
          : ''
      }

      ${ocrProgressHtml}
      ${ocrErrorHtml}

      ${
        !ocrState.running
          ? `
            <button
              type="button"
              class="btn btn--primary btn--full"
              data-action="run-ocr"
              data-testid="btn-run-ocr"
              ${pages.length === 0 || busyElsewhere ? 'disabled' : ''}
              ${busyElsewhere ? 'title="OCR/PDF em andamento em outro documento"' : ''}
            >
              ${ICONS.doc}
              <span>${hasAnyOcr ? 'Refazer OCR nas páginas' : 'Reconhecer texto (OCR)'}</span>
            </button>
          `
          : ''
      }

      ${ocrTextBlocksHtml}
    </section>
  `;

  const activePage = pages[safePageIndex] || null;
  const activeBlob = activePage ? activePage.processedBlob || activePage.originalBlob : null;
  const activeImgUrl = activeBlob ? urlRegistry.create(activeBlob) : null;

  const thumbnailsHtml = pages
    .map((page, index) => {
      const thumbBlob = page.thumbnailBlob || page.processedBlob || page.originalBlob;
      const thumbUrl = thumbBlob ? urlRegistry.create(thumbBlob) : null;
      return `
        <button
          type="button"
          class="page-thumbs__btn ${index === safePageIndex ? 'page-thumbs__btn--active' : ''}"
          data-action="select-page"
          data-page-index="${index}"
          data-testid="page-thumb-${index}"
          aria-label="Abrir página ${index + 1}"
          aria-current="${index === safePageIndex ? 'true' : 'false'}"
        >
          ${thumbUrl ? `<img class="page-thumbs__img" src="${thumbUrl}" alt="" loading="lazy">` : ''}
          <span class="page-thumbs__num">${index + 1}</span>
        </button>
      `;
    })
    .join('');

  const pageViewerHtml =
    pages.length === 0
      ? `<div class="card"><p class="card__desc">Este documento não possui páginas registradas.</p></div>`
      : `
        <section class="page-viewer-card" data-testid="pages-card">
          <div class="page-viewer__nav">
            <button
              type="button"
              class="icon-btn"
              data-action="prev-page"
              aria-label="Página anterior"
              data-testid="page-prev"
              ${safePageIndex === 0 ? 'disabled' : ''}
            >
              ${ICONS.back}
            </button>
            <span class="page-viewer__counter" data-testid="page-counter">Página ${safePageIndex + 1} de ${pages.length}</span>
            <button
              type="button"
              class="icon-btn"
              data-action="next-page"
              aria-label="Próxima página"
              data-testid="page-next"
              ${safePageIndex >= pages.length - 1 ? 'disabled' : ''}
            >
              ${ICONS.chevronRight}
            </button>
          </div>

          <figure class="page-preview-card" style="margin:0;">
            <div class="zoom-viewport" data-zoom-viewport="${safePageIndex}" data-testid="zoom-viewport-${safePageIndex}">
              ${
                activeImgUrl
                  ? `<img class="zoom-viewport__img" src="${activeImgUrl}" alt="Página ${safePageIndex + 1}" data-zoom-img="${safePageIndex}">`
                  : ''
              }
              <button
                type="button"
                class="zoom-reset-btn"
                data-zoom-reset="${safePageIndex}"
                data-testid="zoom-reset-${safePageIndex}"
                style="display:none;"
                aria-label="Restaurar zoom da página ${safePageIndex + 1}"
              >
                <span data-zoom-label="${safePageIndex}">2,5×</span> • Resetar
              </button>
            </div>
            <figcaption class="page-preview-card__caption">
              <span>Página ${safePageIndex + 1} de ${pages.length}</span>
              <span class="zoom-hint-badge">Pinça ou 2× toque p/ zoom • ${activeBlob ? escapeHtml(formatBytes(activeBlob.size)) : ''}</span>
            </figcaption>
          </figure>

          ${
            pages.length > 1
              ? `<div class="page-thumbs" role="tablist" aria-label="Miniaturas das páginas">${thumbnailsHtml}</div>`
              : ''
          }
        </section>
      `;

  const safePdfState = pdfState || { docId: null, generating: false, message: '', needsOcrPrompt: false, lastPdf: null };
  const pdfMatchesDoc = !safePdfState.docId || safePdfState.docId === doc.id;
  const pdfDisabled = ocrState.running || busyElsewhere || (safePdfState.generating && pdfMatchesDoc) || pages.length === 0;

  const pdfNeedsOcrHtml = safePdfState.needsOcrPrompt && pdfMatchesDoc
    ? `
      <div class="card card--warning" data-testid="pdf-needs-ocr-prompt">
        <p class="card__title">${ICONS.alert} <span>OCR necessário para PDF pesquisável</span></p>
        <p class="card__desc">
          Este documento ainda não passou pelo reconhecimento de texto local. Sem o OCR, o PDF não terá camada de texto selecionável.
        </p>
        <div class="ocr-actions-row">
          <button type="button" class="btn btn--primary" data-action="ocr-then-pdf" data-testid="btn-ocr-then-pdf" ${pdfDisabled ? 'disabled' : ''}>
            ${ICONS.doc}
            <span>Rodar OCR e gerar PDF</span>
          </button>
          <button type="button" class="btn btn--secondary" data-action="export-pdf-normal" ${pdfDisabled ? 'disabled' : ''}>
            <span>Gerar PDF normal</span>
          </button>
        </div>
      </div>
    `
    : '';

  const pdfReadyHtml = safePdfState.lastPdf && pdfMatchesDoc && (!safePdfState.lastPdf.docId || safePdfState.lastPdf.docId === doc.id)
    ? `
      <div class="card card--accent" data-testid="pdf-ready-banner">
        <p class="card__title">${ICONS.check} <span>${safePdfState.lastPdf.mode === 'searchable' ? 'PDF Pesquisável' : 'PDF Normal'}${safePdfState.lastPdf.quality === 'compact' ? ' (Compacto)' : ''} pronto</span></p>
        <p class="card__desc">
          ${escapeHtml(safePdfState.lastPdf.filename)} • ${safePdfState.lastPdf.pageCount} ${safePdfState.lastPdf.pageCount === 1 ? 'página' : 'páginas'} • ${escapeHtml(formatBytes(safePdfState.lastPdf.size))}
        </p>
        <div class="ocr-actions-row">
          <button type="button" class="btn btn--primary" data-action="share-last-pdf" data-testid="btn-share-last-pdf">
            ${ICONS.shareIos}
            <span>Compartilhar PDF</span>
          </button>
          <button type="button" class="btn btn--secondary" data-action="download-last-pdf" data-testid="btn-download-last-pdf">
            ${ICONS.download}
            <span>Baixar</span>
          </button>
          <button type="button" class="btn btn--secondary" data-action="open-last-pdf" data-testid="btn-open-last-pdf">
            ${ICONS.doc}
            <span>Abrir</span>
          </button>
        </div>
      </div>
    `
    : '';

  const pdfCardHtml = `
    <section class="card" data-testid="pdf-export-card">
      <div class="card__header">
        <h2 class="card__title">${ICONS.download} <span>Gerar PDF (Sob demanda)</span></h2>
        <span class="badge">Zero duplicação</span>
      </div>
      <p class="card__desc">
        ${
          safePdfState.generating
            ? escapeHtml(safePdfState.message || 'Gerando arquivo PDF localmente...')
            : 'Os PDFs são montados na hora no seu celular, sem ocupar espaço duplicado no armazenamento.'
        }
      </p>

      <div class="field">
        <span class="field__label" id="pdf-quality-label">Qualidade / compressão</span>
        <div class="segmented pdf-quality" role="radiogroup" aria-labelledby="pdf-quality-label">
          <button
            type="button"
            class="segmented__btn ${safeQuality === 'high' ? 'segmented__btn--active' : ''}"
            data-action="pdf-quality"
            data-quality="high"
            aria-pressed="${safeQuality === 'high'}"
            data-testid="pdf-quality-high"
          >
            Alta qualidade
          </button>
          <button
            type="button"
            class="segmented__btn ${safeQuality === 'compact' ? 'segmented__btn--active' : ''}"
            data-action="pdf-quality"
            data-quality="compact"
            aria-pressed="${safeQuality === 'compact'}"
            data-testid="pdf-quality-compact"
          >
            Compacto (WhatsApp)
          </button>
        </div>
        <p class="card__desc">
          ${
            safeQuality === 'compact'
              ? 'Compacto: imagem reduzida para até 1400px no maior lado e JPEG 0,68 — ideal para WhatsApp e portais.'
              : 'Alta qualidade: mantém a imagem original para máxima nitidez ao imprimir ou arquivar.'
          }
        </p>
      </div>

      <div class="ocr-actions-row">
        <button
          type="button"
          class="btn btn--secondary"
          data-action="export-pdf-normal"
          data-testid="btn-export-pdf-normal"
          ${pdfDisabled ? 'disabled' : ''}
        >
          ${ICONS.download}
          <span>PDF Normal</span>
        </button>
        <button
          type="button"
          class="btn btn--primary"
          data-action="export-pdf-searchable"
          data-testid="btn-export-pdf-searchable"
          ${pdfDisabled ? 'disabled' : ''}
        >
          ${ICONS.doc}
          <span>PDF Pesquisável</span>
        </button>
      </div>
      ${pdfNeedsOcrHtml}
      ${pdfReadyHtml}
    </section>
  `;

  const pagesPanelHtml = `${pageViewerHtml}${pdfCardHtml}`;

  main.innerHTML = `
    <div class="viewer-tabs">
      <div class="segmented" role="tablist" aria-label="Seções do documento">
        <button
          type="button"
          role="tab"
          id="viewer-tab-pages"
          class="segmented__btn ${safeTab === 'pages' ? 'segmented__btn--active' : ''}"
          data-action="select-tab"
          data-tab="pages"
          aria-selected="${safeTab === 'pages'}"
          aria-controls="viewer-panel-pages"
          data-testid="viewer-tab-pages"
        >
          Páginas
        </button>
        <button
          type="button"
          role="tab"
          id="viewer-tab-ocr"
          class="segmented__btn ${safeTab === 'ocr' ? 'segmented__btn--active' : ''}"
          data-action="select-tab"
          data-tab="ocr"
          aria-selected="${safeTab === 'ocr'}"
          aria-controls="viewer-panel-ocr"
          data-testid="viewer-tab-ocr"
        >
          Texto OCR
        </button>
      </div>
    </div>

    <div id="viewer-panel-pages" class="viewer-panel" role="tabpanel" aria-labelledby="viewer-tab-pages" ${safeTab === 'pages' ? '' : 'hidden'}>
      ${pagesPanelHtml}
    </div>
    <div id="viewer-panel-ocr" class="viewer-panel" role="tabpanel" aria-labelledby="viewer-tab-ocr" ${safeTab === 'ocr' ? '' : 'hidden'}>
      ${ocrPanelHtml}
    </div>
  `;

  const metaModal = document.createElement('div');
  metaModal.className = 'modal-backdrop';
  metaModal.hidden = true;
  metaModal.dataset.el = 'viewer-meta';
  metaModal.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="viewer-meta-title" data-testid="viewer-meta-sheet">
      <div class="sheet__header">
        <h2 class="sheet__title" id="viewer-meta-title">Editar documento</h2>
        <button type="button" class="icon-btn" data-action="close-meta" aria-label="Fechar" data-testid="viewer-meta-close">
          ${ICONS.close}
        </button>
      </div>
      <div class="sheet__body">
        <form class="field" data-form="rename" data-testid="viewer-meta-form">
          <label class="field__label" for="doc-title-input">Título do documento</label>
          <input
            id="doc-title-input"
            class="field__input"
            type="text"
            value="${escapeHtml(doc.title)}"
            required
            data-testid="doc-title-input"
          >
          <button type="submit" class="btn btn--primary btn--full" data-testid="viewer-meta-save">
            ${ICONS.check}
            <span>Salvar título</span>
          </button>
        </form>
        <div class="field">
          <label class="field__label" for="doc-folder-select">Pasta / Categoria</label>
          <select id="doc-folder-select" class="field__select" data-testid="doc-folder-select">
            ${folderOptionsHtml}
          </select>
        </div>
        <p class="card__desc">
          Atualizado em ${escapeHtml(formatDatePtBr(doc.updatedAt || doc.createdAt))} • ${pages.length} ${pages.length === 1 ? 'página' : 'páginas'}
        </p>
      </div>
    </div>
  `;

  function openMetaModal() {
    metaModal.hidden = false;
    const input = metaModal.querySelector('#doc-title-input');
    if (input) {
      setTimeout(() => {
        input.focus();
        input.select();
      }, 40);
    }
  }

  function closeMetaModal() {
    metaModal.hidden = true;
  }

  metaModal.addEventListener('click', (event) => {
    if (event.target === metaModal || event.target.closest('[data-action="close-meta"]')) {
      closeMetaModal();
    }
  });

  const renameForm = metaModal.querySelector('[data-form="rename"]');
  if (renameForm) {
    renameForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = renameForm.querySelector('#doc-title-input');
      if (input && input.value.trim()) {
        closeMetaModal();
        await onRename(doc.id, input.value.trim());
      }
    });
  }

  const folderSelect = metaModal.querySelector('#doc-folder-select');
  if (folderSelect) {
    folderSelect.addEventListener('change', async (event) => {
      const value = event.target.value || null;
      closeMetaModal();
      await onChangeFolder(doc.id, value);
    });
  }

  main.addEventListener('input', (event) => {
    const ta = event.target.closest?.('[data-ocr-input]');
    if (!ta) return;
    drafts.set(ta.getAttribute('data-ocr-input'), ta.value);
  });

  main.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    if (action === 'select-tab') {
      onSelectViewerTab(actionEl.dataset.tab === 'ocr' ? 'ocr' : 'pages');
    } else if (action === 'select-page') {
      onSelectPage(Number(actionEl.dataset.pageIndex) || 0);
    } else if (action === 'prev-page') {
      onSelectPage(Math.max(0, safePageIndex - 1));
    } else if (action === 'next-page') {
      onSelectPage(Math.min(pages.length - 1, safePageIndex + 1));
    } else if (action === 'pdf-quality') {
      onChangePdfQuality(actionEl.dataset.quality === 'compact' ? 'compact' : 'high');
    } else if (action === 'run-ocr') {
      const hasManualEdit = pages.some((p) => {
        const o = p.ocrData;
        return (
          o &&
          (o.userEdited === true ||
            (typeof o.editedText === 'string' && o.editedText.trim().length > 0 && o.editedText !== o.text))
        );
      });
      let replaceEdited = false;
      if (hasManualEdit) {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('Este documento tem texto editado manualmente. Substituir o texto editado pelo novo OCR?')) {
            return;
          }
        }
        replaceEdited = true;
      }
      await onRunOcr(doc.id, { replaceEdited });
    } else if (action === 'cancel-ocr') {
      await onCancelOcr();
    } else if (action === 'export-pdf-normal') {
      await onExportPdf(doc.id, 'normal', safeQuality);
    } else if (action === 'export-pdf-searchable') {
      await onExportPdf(doc.id, 'searchable', safeQuality);
    } else if (action === 'ocr-then-pdf') {
      await onRunOcrThenPdf(doc.id, safeQuality);
    } else if (action === 'share-last-pdf') {
      // Chamada síncrona direta no clique (sem await antes) para preservar gesto no Safari iOS
      onShareLastPdf();
    } else if (action === 'download-last-pdf') {
      onDownloadLastPdf();
    } else if (action === 'open-last-pdf') {
      onOpenLastPdf();
    } else if (action === 'copy-all-ocr') {
      const allText = Array.from(main.querySelectorAll('[data-ocr-input]'))
        .map((el) => el.value.trim())
        .filter(Boolean)
        .join('\n\n');
      if (!allText) {
        onToast('Não há texto reconhecido para copiar.');
        return;
      }
      const ok = await copyToClipboard(allText);
      onToast(ok ? 'Texto copiado com sucesso!' : 'Não foi possível copiar automaticamente.');
    } else if (action === 'save-page-ocr') {
      if (ocrState.running) return;
      const pageId = actionEl.dataset.pageId;
      const textarea = main.querySelector(`[data-ocr-input="${CSS.escape(pageId)}"]`);
      if (textarea) {
        await onSavePageOcrText(doc.id, pageId, textarea.value);
      }
    }
  });

  /** @type {Array<PinchZoomController>} */
  const zoomControllers = [];

  fragment.append(header, main, metaModal);
  return {
    fragment,
    mount() {
      const viewports = main.querySelectorAll('[data-zoom-viewport]');
      viewports.forEach((vp) => {
        const idx = vp.dataset.zoomViewport;
        const img = vp.querySelector(`[data-zoom-img="${idx}"]`);
        const resetBtn = vp.querySelector(`[data-zoom-reset="${idx}"]`);
        const labelEl = vp.querySelector(`[data-zoom-label="${idx}"]`);
        if (!img) return;

        const ctrl = new PinchZoomController(vp, img, {
          onScaleChange: (scale) => {
            if (!resetBtn) return;
            const zoomed = scale > 1.05;
            resetBtn.style.display = zoomed ? 'inline-flex' : 'none';
            if (labelEl && zoomed) {
              labelEl.textContent = `${scale.toFixed(1).replace('.', ',')}×`;
            }
          }
        });

        if (resetBtn) {
          resetBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            ctrl.reset();
          });
        }

        zoomControllers.push(ctrl);
      });
    },
    cleanup() {
      for (const ctrl of zoomControllers) {
        ctrl.destroy();
      }
      zoomControllers.length = 0;
    }
  };
}
