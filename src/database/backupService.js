/**
 * Serviço de Backup e Restauração Local em .zip (Seção 4.8):
 * - Carrega `fflate` sob demanda (lazy chunk fora do precache inicial)
 * - Estrutura: `metadata.json` + arquivos binários de imagem em `images/` (ZERO Base64)
 * - Usa `level: 0` (store-only) para imagens JPEG/WebP já comprimidas (economiza CPU e RAM mobile)
 * - Restauração com validação prévia de integridade antes de gravar no IndexedDB
 * - Mesclagem segura sem colisão de IDs (preserva documentos já existentes no aparelho)
 */

import { openDatabase, reqToPromise, STORES, txDone } from './db.js';
import { assertBinaryBlob, createDocument, listDocuments, listFolders } from './documentRepository.js';
import { createId } from '../utils/fileUtils.js';

export const BACKUP_SCHEMA_VERSION = 1;
const SAFE_SETTINGS_KEYS = ['ocrLanguage', 'liveEdgeDetectionEnabled'];

function mimeToExt(mime) {
  if (!mime) return 'jpg';
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  return 'jpg';
}

function extToMime(filePath, fallbackMime) {
  if (fallbackMime && fallbackMime.startsWith('image/')) return fallbackMime;
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

/**
 * Gera nome padrão datado para o backup local.
 */
export function buildBackupFilename(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `digitalizar-backup-${yyyy}-${mm}-${dd}.zip`;
}

/**
 * Converte um Blob para Uint8Array binário.
 * @param {Blob} blob
 * @returns {Promise<Uint8Array>}
 */
async function blobToUint8Array(blob) {
  assertBinaryBlob(blob, 'backup.blob', { required: true });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Executa fflate.zip de forma assíncrona em Promise.
 * @param {any} fflate
 * @param {Record<string, any>} entries
 * @returns {Promise<Uint8Array>}
 */
function zipAsync(fflate, entries) {
  return new Promise((resolve, reject) => {
    fflate.zip(entries, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

/**
 * Executa fflate.unzip de forma assíncrona em Promise.
 * @param {any} fflate
 * @param {Uint8Array} bytes
 * @returns {Promise<Record<string, Uint8Array>>}
 */
function unzipAsync(fflate, bytes) {
  return new Promise((resolve, reject) => {
    fflate.unzip(bytes, (err, unzipped) => {
      if (err) reject(err);
      else resolve(unzipped);
    });
  });
}

/**
 * Exporta todos os documentos, páginas (blobs binários), pastas e configurações úteis
 * em um único arquivo `.zip` local.
 *
 * @param {{ onProgress?: (info: { percent: number, message: string }) => void }} [options]
 * @returns {Promise<{ blob: Blob, filename: string, stats: { documentsCount: number, pagesCount: number, foldersCount: number, size: number } }>}
 */
export async function exportLocalBackupZip({ onProgress } = {}) {
  const report = (percent, message) => {
    if (typeof onProgress === 'function') onProgress({ percent, message });
  };

  report(5, 'Lendo documentos locais...');
  const db = await openDatabase();
  const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES, STORES.FOLDERS, STORES.SETTINGS], 'readonly');
  const [docs, pages, folders, rawSettings] = await Promise.all([
    reqToPromise(tx.objectStore(STORES.DOCUMENTS).getAll()),
    reqToPromise(tx.objectStore(STORES.PAGES).getAll()),
    reqToPromise(tx.objectStore(STORES.FOLDERS).getAll()),
    reqToPromise(tx.objectStore(STORES.SETTINGS).getAll())
  ]);

  report(15, 'Carregando compactador local (.zip)...');
  const fflate = await import('fflate');

  /** @type {Record<string, any>} */
  const zipEntries = {};
  const pagesMeta = [];

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pct = 20 + Math.round(((i + 1) / Math.max(1, pages.length)) * 55);
    report(pct, `Empacotando página ${i + 1} de ${pages.length}...`);

    const origExt = mimeToExt(p.originalBlob?.type);
    const originalPath = `images/${p.id}/original.${origExt}`;
    const originalBytes = await blobToUint8Array(p.originalBlob);
    // level: 0 (store-only) para imagens já comprimidas — economiza CPU e RAM no celular
    zipEntries[originalPath] = [originalBytes, { level: 0 }];

    let processedPath = originalPath;
    let processedMime = p.originalBlob.type || 'image/jpeg';
    if (p.processedBlob instanceof Blob && p.processedBlob !== p.originalBlob) {
      const procExt = mimeToExt(p.processedBlob.type);
      processedPath = `images/${p.id}/processed.${procExt}`;
      processedMime = p.processedBlob.type || 'image/jpeg';
      zipEntries[processedPath] = [await blobToUint8Array(p.processedBlob), { level: 0 }];
    }

    let thumbnailPath = processedPath;
    let thumbnailMime = processedMime;
    if (
      p.thumbnailBlob instanceof Blob &&
      p.thumbnailBlob !== p.processedBlob &&
      p.thumbnailBlob !== p.originalBlob
    ) {
      const thumbExt = mimeToExt(p.thumbnailBlob.type);
      thumbnailPath = `images/${p.id}/thumb.${thumbExt}`;
      thumbnailMime = p.thumbnailBlob.type || 'image/jpeg';
      zipEntries[thumbnailPath] = [await blobToUint8Array(p.thumbnailBlob), { level: 0 }];
    }

    pagesMeta.push({
      id: p.id,
      documentId: p.documentId,
      originalPath,
      originalMime: p.originalBlob.type || 'image/jpeg',
      processedPath,
      processedMime,
      thumbnailPath,
      thumbnailMime,
      width: p.width || 0,
      height: p.height || 0,
      corners: p.corners || null,
      rotation: p.rotation || 0,
      filter: p.filter || 'optimized',
      adjustments: p.adjustments || { brightness: 0, contrast: 0, sharpness: 0 },
      ocrData: p.ocrData || null,
      createdAt: p.createdAt || Date.now(),
      updatedAt: p.updatedAt || Date.now()
    });
  }

  const docsMeta = docs.map((d) => ({
    id: d.id,
    title: d.title,
    folderId: d.folderId ?? null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    pageOrder: Array.isArray(d.pageOrder) ? d.pageOrder : [],
    ocrFullText: d.ocrFullText || ''
  }));

  const foldersMeta = folders.map((f) => ({
    id: f.id,
    name: f.name,
    color: f.color || '#10B981',
    createdAt: f.createdAt || Date.now()
  }));

  const settingsMeta = {};
  for (const s of rawSettings) {
    if (SAFE_SETTINGS_KEYS.includes(s.key)) {
      settingsMeta[s.key] = s.value;
    }
  }

  const metadata = {
    app: 'Digitalizar',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    folders: foldersMeta,
    documents: docsMeta,
    pages: pagesMeta,
    settings: settingsMeta
  };

  // metadata.json é texto puro — compressão padrão nível 6 reduz bastante sem custo de RAM
  zipEntries['metadata.json'] = [fflate.strToU8(JSON.stringify(metadata, null, 2)), { level: 6 }];

  report(85, 'Finalizando arquivo .zip...');
  const zipBytes = await zipAsync(fflate, zipEntries);
  const blob = new Blob([zipBytes], { type: 'application/zip' });
  const filename = buildBackupFilename();

  report(100, 'Backup concluído!');
  return {
    blob,
    filename,
    stats: {
      documentsCount: docsMeta.length,
      pagesCount: pagesMeta.length,
      foldersCount: foldersMeta.length,
      size: blob.size
    }
  };
}

/**
 * Valida a integridade completa do arquivo .zip antes de gravar qualquer registro no IndexedDB.
 * @param {Record<string, Uint8Array>} unzipped
 * @param {any} fflate
 */
function validateBackupArchive(unzipped, fflate) {
  if (!unzipped || typeof unzipped !== 'object') {
    throw new Error('Arquivo .zip inválido ou corrompido.');
  }

  const metaEntry = unzipped['metadata.json'];
  if (!metaEntry || metaEntry.byteLength === 0) {
    throw new Error('Este arquivo .zip não é um backup válido do Digitalizar (metadata.json ausente).');
  }

  let metadata;
  try {
    metadata = JSON.parse(fflate.strFromU8(metaEntry));
  } catch {
    throw new Error('O arquivo metadata.json dentro do backup está corrompido.');
  }

  if (metadata.schemaVersion !== BACKUP_SCHEMA_VERSION || !Array.isArray(metadata.documents) || !Array.isArray(metadata.pages)) {
    throw new Error('Versão ou estrutura do arquivo de backup não suportada.');
  }

  // Confirma que todas as imagens binárias referenciadas existem e não estão vazias
  for (const page of metadata.pages) {
    for (const field of ['originalPath', 'processedPath', 'thumbnailPath']) {
      const refPath = page[field];
      if (!refPath) {
        if (field === 'originalPath') {
          throw new Error(`Página ${page.id || '?'} no backup está sem referência de imagem original.`);
        }
        continue;
      }
      const entry = unzipped[refPath];
      if (!entry || entry.byteLength === 0) {
        throw new Error(`Arquivo de imagem ausente ou corrompido no backup: ${refPath}`);
      }
    }
  }

  return metadata;
}

/**
 * Restaura um backup `.zip` com validação prévia de integridade e mesclagem segura sem colisão de IDs.
 *
 * @param {Blob|Uint8Array|ArrayBuffer} zipInput
 * @param {{ onProgress?: (info: { percent: number, message: string }) => void }} [options]
 * @returns {Promise<{ restoredDocuments: number, restoredPages: number, restoredFolders: number }>}
 */
export async function restoreLocalBackupZip(zipInput, { onProgress } = {}) {
  const report = (percent, message) => {
    if (typeof onProgress === 'function') onProgress({ percent, message });
  };

  report(10, 'Lendo arquivo de backup (.zip)...');
  let zipBytes;
  if (zipInput instanceof Uint8Array) {
    zipBytes = zipInput;
  } else if (zipInput instanceof ArrayBuffer) {
    zipBytes = new Uint8Array(zipInput);
  } else if (zipInput instanceof Blob) {
    zipBytes = new Uint8Array(await zipInput.arrayBuffer());
  } else {
    throw new TypeError('Arquivo de backup inválido.');
  }

  if (zipBytes.byteLength < 22) {
    throw new Error('Arquivo muito pequeno para ser um .zip válido.');
  }

  const fflate = await import('fflate');
  report(25, 'Verificando integridade do backup...');

  let unzipped;
  try {
    unzipped = await unzipAsync(fflate, zipBytes);
  } catch {
    throw new Error('Não foi possível abrir o arquivo .zip. Verifique se o arquivo não está corrompido.');
  }

  // Validação completa ANTES de tocar no IndexedDB
  const metadata = validateBackupArchive(unzipped, fflate);

  report(40, 'Preparando mesclagem segura com seus documentos atuais...');
  const [existingFolders, existingDocs] = await Promise.all([listFolders(), listDocuments()]);

  const existingFolderById = new Map(existingFolders.map((f) => [f.id, f]));
  const existingFolderByName = new Map(existingFolders.map((f) => [f.name.trim().toLowerCase(), f]));
  const existingDocIds = new Set(existingDocs.map((d) => d.id));

  // 1. Mescla pastas sem colisão (reutiliza pasta existente de mesmo nome, ou cria novo ID se conflitar)
  const folderIdMap = new Map();
  let restoredFolders = 0;

  if (Array.isArray(metadata.folders) && metadata.folders.length > 0) {
    const db = await openDatabase();
    const tx = db.transaction(STORES.FOLDERS, 'readwrite');
    const folderStore = tx.objectStore(STORES.FOLDERS);

    for (const f of metadata.folders) {
      const cleanName = String(f.name || '').trim();
      if (!cleanName) continue;

      const byName = existingFolderByName.get(cleanName.toLowerCase());
      if (byName) {
        folderIdMap.set(f.id, byName.id);
        continue;
      }

      const targetId = existingFolderById.has(f.id) ? createId('folder') : f.id || createId('folder');
      const newFolder = {
        id: targetId,
        name: cleanName,
        color: f.color || '#10B981',
        createdAt: f.createdAt || Date.now()
      };
      folderStore.put(newFolder);
      folderIdMap.set(f.id, targetId);
      existingFolderById.set(targetId, newFolder);
      existingFolderByName.set(cleanName.toLowerCase(), newFolder);
      restoredFolders += 1;
    }

    await txDone(tx);
  }

  // Indexa páginas do backup por documentId
  const pagesByDocId = new Map();
  for (const p of metadata.pages) {
    if (!pagesByDocId.has(p.documentId)) pagesByDocId.set(p.documentId, []);
    pagesByDocId.get(p.documentId).push(p);
  }

  // 2. Restaura documentos e páginas com remapeamento de IDs quando houver colisão
  let restoredDocuments = 0;
  let restoredPages = 0;
  const totalDocs = metadata.documents.length;

  for (let i = 0; i < totalDocs; i++) {
    const docMeta = metadata.documents[i];
    const pct = 50 + Math.round(((i + 1) / Math.max(1, totalDocs)) * 45);
    report(pct, `Restaurando documento ${i + 1} de ${totalDocs}...`);

    const collides = existingDocIds.has(docMeta.id);
    const targetDocId = collides ? createId('doc') : docMeta.id || createId('doc');
    existingDocIds.add(targetDocId);

    const rawDocPages = pagesByDocId.get(docMeta.id) || [];
    const byOldPageId = new Map(rawDocPages.map((p) => [p.id, p]));
    const orderedPagesMeta = [];
    for (const oldPid of docMeta.pageOrder || []) {
      const found = byOldPageId.get(oldPid);
      if (found) {
        orderedPagesMeta.push(found);
        byOldPageId.delete(oldPid);
      }
    }
    for (const rem of byOldPageId.values()) orderedPagesMeta.push(rem);

    const reconstructedPages = orderedPagesMeta.map((pm) => {
      const origBytes = unzipped[pm.originalPath];
      const origBlob = new Blob([origBytes], { type: extToMime(pm.originalPath, pm.originalMime) });

      const procBlob =
        pm.processedPath && pm.processedPath !== pm.originalPath
          ? new Blob([unzipped[pm.processedPath]], { type: extToMime(pm.processedPath, pm.processedMime) })
          : origBlob;

      const thumbBlob =
        pm.thumbnailPath && pm.thumbnailPath !== pm.processedPath && pm.thumbnailPath !== pm.originalPath
          ? new Blob([unzipped[pm.thumbnailPath]], { type: extToMime(pm.thumbnailPath, pm.thumbnailMime) })
          : procBlob;

      return {
        id: collides ? createId('page') : pm.id || createId('page'),
        originalBlob: origBlob,
        processedBlob: procBlob,
        thumbnailBlob: thumbBlob,
        width: pm.width || 0,
        height: pm.height || 0,
        corners: pm.corners || null,
        rotation: pm.rotation || 0,
        filter: pm.filter || 'optimized',
        adjustments: pm.adjustments || { brightness: 0, contrast: 0, sharpness: 0 },
        ocrData: pm.ocrData || null
      };
    });

    const mappedFolderId = docMeta.folderId ? folderIdMap.get(docMeta.folderId) ?? null : null;

    await createDocument({
      id: targetDocId,
      title: docMeta.title || 'Documento restaurado',
      folderId: mappedFolderId,
      pages: reconstructedPages
    });

    restoredDocuments += 1;
    restoredPages += reconstructedPages.length;
  }

  report(100, 'Backup restaurado com sucesso!');
  return {
    restoredDocuments,
    restoredPages,
    restoredFolders
  };
}
