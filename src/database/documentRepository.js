/**
 * Repositório de documentos, páginas, pastas e configurações no IndexedDB.
 * Regra estrita: todas as imagens são armazenadas exclusivamente como Blob binário (NUNCA Base64).
 */

import { openDatabase, reqToPromise, STORES, txDone } from './db.js';
import { createId, normalizeForSearch, sanitizeFolderColor } from '../utils/fileUtils.js';
import { buildDocumentOcrText } from '../ocr/ocrLayout.js';

/**
 * Valida que um campo de imagem seja obrigatoriamente Blob binário (ou null/undefined se opcional).
 * Impede explicitamente o armazenamento acidental de strings Base64 / data URLs.
 * @param {unknown} value
 * @param {string} fieldName
 * @param {{ required?: boolean }} options
 */
export function assertBinaryBlob(value, fieldName, { required = false } = {}) {
  if (value === null || value === undefined) {
    if (required) {
      throw new TypeError(`Campo "${fieldName}" exige um Blob binário válido.`);
    }
    return;
  }

  if (typeof value === 'string') {
    throw new TypeError(
      `Armazenamento em texto/Base64 proibido para "${fieldName}". Utilize exclusivamente Blob binário.`
    );
  }

  if (!(value instanceof Blob)) {
    throw new TypeError(`Campo "${fieldName}" deve ser uma instância de Blob.`);
  }
}

/**
 * Cria um novo documento com suas páginas em uma transação atômica.
 * @param {{
 *   id?: string,
 *   title: string,
 *   folderId?: string|null,
 *   thumbnailBlob?: Blob|null,
 *   pages?: Array<{
 *     id?: string,
 *     originalBlob: Blob,
 *     processedBlob?: Blob|null,
 *     thumbnailBlob?: Blob|null,
 *     width?: number,
 *     height?: number,
 *     corners?: Array<{x:number,y:number}>|null,
 *     rotation?: number,
 *     filter?: string,
 *     adjustments?: { brightness: number, contrast: number, sharpness: number },
 *     ocrData?: { lang?: string, text?: string, editedText?: string, words?: Array<object> }|null
 *   }>
 * }} input
 */
export async function createDocument(input) {
  const db = await openDatabase();
  const now = Date.now();
  const docId = input.id || createId('doc');
  const pagesInput = Array.isArray(input.pages) ? input.pages : [];

  assertBinaryBlob(input.thumbnailBlob, 'document.thumbnailBlob', { required: false });

  const pageRecords = pagesInput.map((page, index) => {
    assertBinaryBlob(page.originalBlob, `pages[${index}].originalBlob`, { required: true });
    assertBinaryBlob(page.processedBlob, `pages[${index}].processedBlob`, { required: false });
    assertBinaryBlob(page.thumbnailBlob, `pages[${index}].thumbnailBlob`, { required: false });

    return {
      id: page.id || createId('page'),
      documentId: docId,
      originalBlob: page.originalBlob,
      processedBlob: page.processedBlob || page.originalBlob,
      thumbnailBlob: page.thumbnailBlob || page.processedBlob || page.originalBlob,
      width: page.width || 0,
      height: page.height || 0,
      corners: page.corners || null,
      rotation: page.rotation || 0,
      filter: page.filter || 'optimized',
      adjustments: page.adjustments || { brightness: 0, contrast: 0, sharpness: 0 },
      ocrData: page.ocrData || null,
      createdAt: now,
      updatedAt: now
    };
  });

  const ocrFullText = pageRecords
    .map((p) => p.ocrData?.editedText ?? p.ocrData?.text ?? '')
    .filter(Boolean)
    .join('\n\n')
    .trim();

  const docRecord = {
    id: docId,
    title: (input.title || 'Documento sem título').trim(),
    folderId: input.folderId ?? null,
    createdAt: now,
    updatedAt: now,
    pageOrder: pageRecords.map((p) => p.id),
    pageCount: pageRecords.length,
    thumbnailBlob: input.thumbnailBlob || pageRecords[0]?.thumbnailBlob || null,
    ocrFullText,
    ocrNormalizedText: normalizeForSearch(ocrFullText)
  };

  const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES], 'readwrite');
  const docStore = tx.objectStore(STORES.DOCUMENTS);
  const pageStore = tx.objectStore(STORES.PAGES);

  docStore.put(docRecord);
  for (const page of pageRecords) {
    pageStore.put(page);
  }

  await txDone(tx);
  return docRecord;
}

/**
 * Lista documentos ordenados do mais recente para o mais antigo, com filtro opcional por pasta e busca.
 * @param {{ folderId?: string|null, query?: string }} options
 */
export async function listDocuments({ folderId = undefined, query = '' } = {}) {
  const db = await openDatabase();
  const tx = db.transaction(STORES.DOCUMENTS, 'readonly');
  const allDocs = await reqToPromise(tx.objectStore(STORES.DOCUMENTS).getAll());

  const normQuery = normalizeForSearch(query);

  return allDocs
    .filter((doc) => {
      if (folderId !== undefined && folderId !== 'ALL') {
        if (folderId === 'NONE') {
          if (doc.folderId !== null && doc.folderId !== undefined) return false;
        } else if (doc.folderId !== folderId) {
          return false;
        }
      }
      if (!normQuery) return true;
      const inTitle = normalizeForSearch(doc.title).includes(normQuery);
      const inOcr = (
        typeof doc.ocrNormalizedText === 'string' ? doc.ocrNormalizedText : normalizeForSearch(doc.ocrFullText)
      ).includes(normQuery);
      return inTitle || inOcr;
    })
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/**
 * Busca um documento e todas as suas páginas ordenadas conforme pageOrder.
 * @param {string} documentId
 */
export async function getDocumentWithPages(documentId) {
  const db = await openDatabase();
  const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES], 'readonly');
  const doc = await reqToPromise(tx.objectStore(STORES.DOCUMENTS).get(documentId));
  if (!doc) return null;

  const pageIndex = tx.objectStore(STORES.PAGES).index('documentId');
  const rawPages = await reqToPromise(pageIndex.getAll(documentId));

  const pageMap = new Map(rawPages.map((p) => [p.id, p]));
  const orderedPages = [];

  for (const pageId of doc.pageOrder || []) {
    const found = pageMap.get(pageId);
    if (found) {
      orderedPages.push(found);
      pageMap.delete(pageId);
    }
  }
  for (const remaining of pageMap.values()) {
    orderedPages.push(remaining);
  }

  return { document: doc, pages: orderedPages };
}

/**
 * Lê uma página fresca direto do IndexedDB (transação readonly limpa).
 * Usado pelo OCR página a página: no WebKit, regravar o registro invalida o handle
 * de disco do Blob lido antes da escrita, então cada página deve relê o registro atual
 * e materializar seus bytes em RAM antes de qualquer gravação seguinte.
 * @param {string} pageId
 * @returns {Promise<object|null>}
 */
export async function getPageById(pageId) {
  const db = await openDatabase();
  const tx = db.transaction(STORES.PAGES, 'readonly');
  const page = await reqToPromise(tx.objectStore(STORES.PAGES).get(pageId));
  return page || null;
}

/**
 * Atualiza metadados de um documento (ex.: título, pasta, texto OCR agregado).
 * @param {string} documentId
 * @param {object} patch
 */
export async function updateDocument(documentId, patch) {
  const db = await openDatabase();
  const tx = db.transaction(STORES.DOCUMENTS, 'readwrite');
  const store = tx.objectStore(STORES.DOCUMENTS);
  const existing = await reqToPromise(store.get(documentId));
  if (!existing) {
    throw new Error(`Documento não encontrado: ${documentId}`);
  }

  if ('thumbnailBlob' in patch) {
    assertBinaryBlob(patch.thumbnailBlob, 'document.thumbnailBlob', { required: false });
  }

  const nextOcrText = 'ocrFullText' in patch ? patch.ocrFullText : existing.ocrFullText;
  const updated = {
    ...existing,
    ...patch,
    id: existing.id,
    title: patch.title !== undefined ? String(patch.title).trim() || existing.title : existing.title,
    ocrFullText: nextOcrText || '',
    ocrNormalizedText: normalizeForSearch(nextOcrText || ''),
    updatedAt: Date.now()
  };

  store.put(updated);
  await txDone(tx);
  return updated;
}

/**
 * Materializa um Blob lido do IndexedDB em um Blob NOVO em RAM a partir dos bytes.
 * Regravar em `put()` um handle de Blob vindo do IDB pode abortar a transação no
 * WebKit/Safari (handle de disco descartado): chamar SEMPRE antes de abrir a
 * transação `readwrite`, nunca dentro dela.
 * @param {Blob|null|undefined} blob
 * @returns {Promise<Blob|null>}
 */
export async function materializeBlobForStorage(blob) {
  if (!blob) return null;
  if (!(blob instanceof Blob)) return blob;
  const bytes = await blob.arrayBuffer();
  return new Blob([bytes], { type: blob.type || 'image/jpeg' });
}

/**
 * Atualiza o campo ocrData de uma ou várias páginas de um documento e reindexa
 * automaticamente `ocrFullText` e `ocrNormalizedText` no documento para busca local.
 *
 * Estrutura anti-TransactionInactiveError (Safari iOS):
 * 1. TODA a preparação (leituras readonly + materialização dos Blobs em RAM) ocorre
 *    ANTES de abrir a transação `readwrite` — zero `await` com transação aberta;
 * 2. na escrita, os handlers de conclusão são anexados e todos os `put()` são
 *    emitidos sincronamente, sem nenhum `await` entre criar a tx e gravar;
 * 3. abortos de leitura/escrita do WebKit tentam UMA vez de novo do zero.
 *
 * @param {string} documentId
 * @param {Map<string, object>|Record<string, object>} pageOcrEntries
 */
export async function savePagesOcr(documentId, pageOcrEntries) {
  const entriesMap =
    pageOcrEntries instanceof Map ? pageOcrEntries : new Map(Object.entries(pageOcrEntries || {}));

  let lastError = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = await openDatabase();

      // PREP (antes de qualquer readwrite): emite as duas leituras antes do primeiro await
      const readTx = db.transaction([STORES.DOCUMENTS, STORES.PAGES], 'readonly');
      const docPromise = reqToPromise(readTx.objectStore(STORES.DOCUMENTS).get(documentId));
      const pagesPromise = reqToPromise(
        readTx.objectStore(STORES.PAGES).index('documentId').getAll(documentId)
      );
      const [doc, rawPages] = await Promise.all([docPromise, pagesPromise]);

      if (!doc) {
        throw new Error(`Documento não encontrado: ${documentId}`);
      }

      const now = Date.now();
      const pageMap = new Map();
      const preparedPages = [];

      for (const page of rawPages) {
        const incoming = entriesMap.get(page.id);
        if (!incoming) {
          pageMap.set(page.id, page);
          continue;
        }
        // Materializa em RAM apenas os Blobs que serão regravados (página alterada)
        const ramPage = {
          ...page,
          originalBlob: await materializeBlobForStorage(page.originalBlob),
          processedBlob: await materializeBlobForStorage(page.processedBlob),
          thumbnailBlob: await materializeBlobForStorage(page.thumbnailBlob),
          ocrData: incoming,
          updatedAt: now
        };
        preparedPages.push(ramPage);
        pageMap.set(ramPage.id, ramPage);
      }

      // Ordena conforme pageOrder para manter texto agregado na ordem real das páginas
      const orderedPages = [];
      for (const pid of doc.pageOrder || []) {
        const found = pageMap.get(pid);
        if (found) {
          orderedPages.push(found);
          pageMap.delete(pid);
        }
      }
      for (const remaining of pageMap.values()) orderedPages.push(remaining);

      const ocrFullText = buildDocumentOcrText(orderedPages);
      const updatedDoc = {
        ...doc,
        thumbnailBlob: await materializeBlobForStorage(doc.thumbnailBlob),
        ocrFullText,
        ocrNormalizedText: normalizeForSearch(ocrFullText),
        updatedAt: now
      };

      // ESCRITA: handlers anexados primeiro e ZERO await entre abrir a tx e os puts
      const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES], 'readwrite');
      const done = txDone(tx);
      const docStore = tx.objectStore(STORES.DOCUMENTS);
      const pageStore = tx.objectStore(STORES.PAGES);
      docStore.put(updatedDoc);
      for (const preparedPage of preparedPages) {
        pageStore.put(preparedPage);
      }
      await done;

      return { document: updatedDoc, pages: orderedPages };
    } catch (error) {
      lastError = error;
      const name = String(error?.name || '');
      const detail = `${name} ${error?.message || ''}`;
      const isQuota =
        name === 'QuotaExceededError' || /Armazenamento cheio|QuotaExceededError/i.test(detail);
      const isRetryable =
        /TransactionInactiveError|AbortError|UnknownError|NotFoundError|Code=8|IndexedDB|transação/i.test(
          detail
        );
      if (attempt === 1 || isQuota || !isRetryable) throw error;
      // Abort da transação no WebKit: reprepara do zero (releitura + rematerialização) uma vez
    }
  }

  throw lastError || new Error('Erro ao salvar o texto reconhecido no armazenamento local.');
}

/**
 * Atualiza somente o texto editado pelo usuário de uma página específica (separado da imagem),
 * preservando integralmente palavras e bboxes originais para o PDF pesquisável.
 *
 * @param {string} documentId
 * @param {string} pageId
 * @param {string} editedText
 */
export async function updatePageEditedOcrText(documentId, pageId, editedText) {
  const bundle = await getDocumentWithPages(documentId);
  if (!bundle) throw new Error(`Documento não encontrado: ${documentId}`);

  const page = bundle.pages.find((p) => p.id === pageId);
  if (!page) throw new Error(`Página não encontrada: ${pageId}`);

  const nextOcrData = {
    ...(page.ocrData || {
      lang: 'por',
      text: '',
      confidence: 0,
      imageWidth: page.width || 0,
      imageHeight: page.height || 0,
      lines: [],
      words: []
    }),
    editedText: String(editedText ?? ''),
    userEdited: true,
    updatedAt: Date.now()
  };

  return savePagesOcr(documentId, new Map([[pageId, nextOcrData]]));
}

/**
 * Exclui completamente um documento e todos os seus blobs/páginas/índices OCR associados.
 * @param {string} documentId
 */
export async function deleteDocument(documentId) {
  const db = await openDatabase();
  const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES], 'readwrite');
  const docStore = tx.objectStore(STORES.DOCUMENTS);
  const pageStore = tx.objectStore(STORES.PAGES);
  const pageIndex = pageStore.index('documentId');

  const pageKeys = await reqToPromise(pageIndex.getAllKeys(documentId));
  for (const key of pageKeys) {
    pageStore.delete(key);
  }
  docStore.delete(documentId);

  await txDone(tx);
  return { deletedDocumentId: documentId, deletedPagesCount: pageKeys.length };
}

/**
 * Lista todas as pastas/categorias ordenadas alfabeticamente.
 */
export async function listFolders() {
  const db = await openDatabase();
  const tx = db.transaction(STORES.FOLDERS, 'readonly');
  const folders = await reqToPromise(tx.objectStore(STORES.FOLDERS).getAll());
  return folders.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Cria uma pasta/categoria.
 * @param {string} name
 * @param {string} color
 */
export async function createFolder(name, color = '#10B981') {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Informe um nome válido para a pasta.');
  }

  const db = await openDatabase();
  const folder = {
    id: createId('folder'),
    name: cleanName,
    color: sanitizeFolderColor(color),
    createdAt: Date.now()
  };

  const tx = db.transaction(STORES.FOLDERS, 'readwrite');
  tx.objectStore(STORES.FOLDERS).put(folder);
  await txDone(tx);
  return folder;
}

/**
 * Renomeia uma pasta/categoria existente.
 * @param {string} folderId
 * @param {string} newName
 */
export async function renameFolder(folderId, newName) {
  const cleanName = String(newName || '').trim();
  if (!cleanName) {
    throw new Error('Informe um nome válido para a pasta.');
  }

  const db = await openDatabase();
  const tx = db.transaction(STORES.FOLDERS, 'readwrite');
  const store = tx.objectStore(STORES.FOLDERS);
  const existing = await reqToPromise(store.get(folderId));
  if (!existing) {
    throw new Error(`Pasta não encontrada: ${folderId}`);
  }

  const updated = { ...existing, name: cleanName };
  store.put(updated);
  await txDone(tx);
  return updated;
}

/**
 * Exclui uma pasta e desvincula documentos associados (move para Sem pasta).
 * @param {string} folderId
 */
export async function deleteFolder(folderId) {
  const db = await openDatabase();
  const tx = db.transaction([STORES.FOLDERS, STORES.DOCUMENTS], 'readwrite');
  const folderStore = tx.objectStore(STORES.FOLDERS);
  const docStore = tx.objectStore(STORES.DOCUMENTS);
  const folderIdx = docStore.index('folderId');

  const docs = await reqToPromise(folderIdx.getAll(folderId));
  for (const doc of docs) {
    docStore.put({ ...doc, folderId: null, updatedAt: Date.now() });
  }
  folderStore.delete(folderId);

  await txDone(tx);
}

/**
 * Lê uma configuração persistida no IndexedDB.
 * @template T
 * @param {string} key
 * @param {T} defaultValue
 * @returns {Promise<T>}
 */
export async function getSetting(key, defaultValue = null) {
  const db = await openDatabase();
  const tx = db.transaction(STORES.SETTINGS, 'readonly');
  const record = await reqToPromise(tx.objectStore(STORES.SETTINGS).get(key));
  return record ? record.value : defaultValue;
}

/**
 * Salva uma configuração no IndexedDB.
 * @param {string} key
 * @param {unknown} value
 */
export async function setSetting(key, value) {
  const db = await openDatabase();
  const tx = db.transaction(STORES.SETTINGS, 'readwrite');
  tx.objectStore(STORES.SETTINGS).put({ key, value, updatedAt: Date.now() });
  await txDone(tx);
}

/**
 * Retorna estatísticas reais de documentos, páginas e tamanho total dos Blobs armazenados.
 */
export async function getLocalStats() {
  const db = await openDatabase();
  const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES, STORES.FOLDERS], 'readonly');
  const [docs, pages, folders] = await Promise.all([
    reqToPromise(tx.objectStore(STORES.DOCUMENTS).getAll()),
    reqToPromise(tx.objectStore(STORES.PAGES).getAll()),
    reqToPromise(tx.objectStore(STORES.FOLDERS).getAll())
  ]);

  let blobBytes = 0;
  for (const page of pages) {
    if (page.originalBlob instanceof Blob) blobBytes += page.originalBlob.size;
    if (page.processedBlob instanceof Blob && page.processedBlob !== page.originalBlob) {
      blobBytes += page.processedBlob.size;
    }
    if (page.thumbnailBlob instanceof Blob && page.thumbnailBlob !== page.processedBlob) {
      blobBytes += page.thumbnailBlob.size;
    }
  }

  return {
    documentsCount: docs.length,
    pagesCount: pages.length,
    foldersCount: folders.length,
    blobBytes
  };
}
