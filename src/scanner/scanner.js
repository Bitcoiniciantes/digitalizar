/**
 * Orquestrador da sessão de digitalização multipágina (Seções 4.2, 4.3, 4.4):
 * - Captura/importação sequencial de várias páginas
 * - Detecção automática pós-captura dos 4 cantos
 * - Edição não destrutiva (preserva originalBlob normalizado <= 2200px)
 * - Reordenação, adição e exclusão de páginas
 * - Persistência atômica no IndexedDB (somente Blobs binários)
 */

import { createId } from '../utils/fileUtils.js';
import { detectDocumentCorners, getDefaultCorners } from './documentDetector.js';
import { DEFAULT_ADJUSTMENTS, enhanceDocumentPage } from './imageEnhancer.js';
import { openDatabase, reqToPromise, STORES, txDone } from '../database/db.js';
import { assertBinaryBlob, createDocument, getDocumentWithPages } from '../database/documentRepository.js';

function defaultDocumentTitle() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `Digitalização ${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

export class ScanSession {
  constructor() {
    this.reset();
  }

  reset() {
    /** @type {string|null} */
    this.documentId = null;
    this.title = defaultDocumentTitle();
    /** @type {string|null} */
    this.folderId = null;
    /** @type {Array<object>} */
    this.pages = [];
    this.activeIndex = 0;
  }

  get activePage() {
    return this.pages[this.activeIndex] || null;
  }

  get pageCount() {
    return this.pages.length;
  }

  /**
   * Carrega um documento já salvo no IndexedDB para reedição não destrutiva.
   * @param {string} documentId
   */
  async loadFromDocument(documentId) {
    const bundle = await getDocumentWithPages(documentId);
    if (!bundle) throw new Error('Documento não encontrado para edição.');

    this.documentId = bundle.document.id;
    this.title = bundle.document.title;
    this.folderId = bundle.document.folderId ?? null;
    this.pages = bundle.pages.map((p) => ({
      id: p.id,
      originalBlob: p.originalBlob,
      processedBlob: p.processedBlob || p.originalBlob,
      thumbnailBlob: p.thumbnailBlob || p.processedBlob || p.originalBlob,
      width: p.width || 0,
      height: p.height || 0,
      corners: Array.isArray(p.corners) && p.corners.length === 4 ? p.corners : getDefaultCorners(0),
      rotation: p.rotation || 0,
      filter: p.filter || 'optimized',
      adjustments: { ...DEFAULT_ADJUSTMENTS, ...(p.adjustments || {}) },
      ocrData: p.ocrData || null,
      cornersDetected: Boolean(p.corners),
      dirty: false
    }));
    this.activeIndex = 0;
  }

  /**
   * Adiciona uma página capturada/importada (já normalizada <= 2200px) e executa detecção pós-captura dos 4 cantos.
   * @param {{ blob: Blob, thumbnailBlob: Blob, width: number, height: number }} captured
   * @param {{ autoProcess?: boolean }} [options]
   */
  async addPage(captured, { autoProcess = false } = {}) {
    assertBinaryBlob(captured.blob, 'captured.blob', { required: true });

    let corners = getDefaultCorners(0.06);
    let cornersDetected = false;
    try {
      const detection = await detectDocumentCorners(captured.blob);
      corners = detection.corners;
      cornersDetected = detection.detected;
    } catch {
      corners = getDefaultCorners(0.06);
      cornersDetected = false;
    }

    const page = {
      id: createId('page'),
      originalBlob: captured.blob,
      processedBlob: captured.blob,
      thumbnailBlob: captured.thumbnailBlob || captured.blob,
      width: captured.width,
      height: captured.height,
      corners,
      rotation: 0,
      filter: 'optimized',
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      ocrData: null,
      cornersDetected,
      dirty: true
    };

    this.pages.push(page);
    this.activeIndex = this.pages.length - 1;

    if (autoProcess) {
      await this.processPage(this.activeIndex);
    }

    return page;
  }

  /**
   * Reprocessa uma página de forma não destrutiva a partir do originalBlob.
   * @param {number} index
   */
  async processPage(index = this.activeIndex) {
    const page = this.pages[index];
    if (!page) return null;

    const result = await enhanceDocumentPage(page.originalBlob, {
      corners: page.corners,
      rotation: page.rotation,
      filter: page.filter,
      adjustments: page.adjustments
    });

    page.processedBlob = result.processedBlob;
    page.thumbnailBlob = result.thumbnailBlob;
    page.width = result.width;
    page.height = result.height;
    page.dirty = false;
    return page;
  }

  /**
   * Garante que todas as páginas pendentes (dirty) estejam processadas antes de salvar.
   * @param {(info: { current: number, total: number }) => void} [onProgress]
   */
  async processAllDirtyPages(onProgress) {
    const dirtyIndexes = [];
    for (let i = 0; i < this.pages.length; i++) {
      if (this.pages[i].dirty) dirtyIndexes.push(i);
    }
    for (let k = 0; k < dirtyIndexes.length; k++) {
      if (typeof onProgress === 'function') {
        onProgress({ current: k + 1, total: dirtyIndexes.length });
      }
      await this.processPage(dirtyIndexes[k]);
    }
  }

  /**
   * Reordena páginas movendo da posição fromIndex para toIndex.
   */
  movePage(fromIndex, toIndex) {
    if (
      fromIndex < 0 ||
      fromIndex >= this.pages.length ||
      toIndex < 0 ||
      toIndex >= this.pages.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = this.pages.splice(fromIndex, 1);
    this.pages.splice(toIndex, 0, moved);
    this.activeIndex = toIndex;
  }

  /**
   * Remove uma página da sessão.
   */
  removePage(index) {
    if (index < 0 || index >= this.pages.length) return;
    this.pages.splice(index, 1);
    if (this.activeIndex >= this.pages.length) {
      this.activeIndex = Math.max(0, this.pages.length - 1);
    }
  }

  /**
   * Salva toda a sessão multipágina no IndexedDB (criação ou atualização atômica).
   */
  async save({ title, folderId } = {}, onProgress) {
    if (this.pages.length === 0) {
      throw new Error('Adicione ao menos uma página antes de salvar.');
    }

    await this.processAllDirtyPages(onProgress);

    const finalTitle = (title ?? this.title ?? defaultDocumentTitle()).trim() || defaultDocumentTitle();
    const finalFolderId = folderId !== undefined ? folderId : this.folderId;

    if (!this.documentId) {
      const created = await createDocument({
        title: finalTitle,
        folderId: finalFolderId,
        thumbnailBlob: this.pages[0].thumbnailBlob,
        pages: this.pages.map((p) => ({
          id: p.id,
          originalBlob: p.originalBlob,
          processedBlob: p.processedBlob,
          thumbnailBlob: p.thumbnailBlob,
          width: p.width,
          height: p.height,
          corners: p.corners,
          rotation: p.rotation,
          filter: p.filter,
          adjustments: p.adjustments,
          ocrData: p.ocrData
        }))
      });
      this.documentId = created.id;
      return created;
    }

    // Atualização atômica de documento existente (substitui páginas removidas e preserva ordem)
    const db = await openDatabase();
    const now = Date.now();
    const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES], 'readwrite');
    const docStore = tx.objectStore(STORES.DOCUMENTS);
    const pageStore = tx.objectStore(STORES.PAGES);
    const pageIndex = pageStore.index('documentId');

    const existingDoc = await reqToPromise(docStore.get(this.documentId));
    const existingPageKeys = await reqToPromise(pageIndex.getAllKeys(this.documentId));
    const keepIds = new Set(this.pages.map((p) => p.id));

    for (const oldKey of existingPageKeys) {
      if (!keepIds.has(oldKey)) {
        pageStore.delete(oldKey);
      }
    }

    for (const p of this.pages) {
      assertBinaryBlob(p.originalBlob, 'page.originalBlob', { required: true });
      assertBinaryBlob(p.processedBlob, 'page.processedBlob', { required: true });
      assertBinaryBlob(p.thumbnailBlob, 'page.thumbnailBlob', { required: true });

      pageStore.put({
        id: p.id,
        documentId: this.documentId,
        originalBlob: p.originalBlob,
        processedBlob: p.processedBlob,
        thumbnailBlob: p.thumbnailBlob,
        width: p.width,
        height: p.height,
        corners: p.corners,
        rotation: p.rotation,
        filter: p.filter,
        adjustments: p.adjustments,
        ocrData: p.ocrData,
        createdAt: existingDoc?.createdAt || now,
        updatedAt: now
      });
    }

    const ocrFullText = this.pages
      .map((p) => p.ocrData?.editedText ?? p.ocrData?.text ?? '')
      .filter(Boolean)
      .join('\n\n')
      .trim();

    const updatedDoc = {
      ...(existingDoc || { id: this.documentId, createdAt: now }),
      id: this.documentId,
      title: finalTitle,
      folderId: finalFolderId,
      updatedAt: now,
      pageOrder: this.pages.map((p) => p.id),
      pageCount: this.pages.length,
      thumbnailBlob: this.pages[0].thumbnailBlob,
      ocrFullText
    };

    docStore.put(updatedDoc);
    await txDone(tx);
    return updatedDoc;
  }
}
