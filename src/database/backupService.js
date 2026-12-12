/**
 * Serviço de Backup e Restauração Local em .zip (Seção 4.8):
 * - Carrega `fflate` sob demanda (lazy chunk fora do precache inicial)
 * - Estrutura: `metadata.json` + arquivos binários de imagem em `images/` (ZERO Base64)
 * - Usa `level: 0` (store-only) para imagens JPEG/WebP já comprimidas (economiza CPU e RAM mobile)
 * - Restauração com validação prévia de integridade antes de gravar no IndexedDB
 * - Mesclagem segura sem colisão de IDs (preserva documentos já existentes no aparelho)
 */

import { openDatabase, reqToPromise, STORES, txDone } from './db.js';
import { assertBinaryBlob, listDocuments, listFolders } from './documentRepository.js';
import { createId, normalizeForSearch, sanitizeFolderColor, translateErrorPtBr } from '../utils/fileUtils.js';
import { buildDocumentOcrText } from '../ocr/ocrLayout.js';

export const BACKUP_SCHEMA_VERSION = 1;
export const MAX_BACKUP_ZIP_BYTES = 512 * 1024 * 1024; // 512 MB comprimido
export const MAX_BACKUP_UNZIPPED_BYTES = 700 * 1024 * 1024; // 700 MB descomprimido
export const MAX_BACKUP_ENTRIES = 5000;
export const MAX_METADATA_JSON_BYTES = 25 * 1024 * 1024; // 25 MB metadata.json
const SAFE_SETTINGS_KEYS = ['ocrLanguage', 'liveEdgeDetectionEnabled'];
const VALID_OCR_LANGUAGES = ['por', 'por+eng'];

/**
 * Retorna apenas settings válidos e conhecidos (ignora chaves/valores inesperados).
 * @param {unknown} raw
 * @returns {Record<string, string|boolean>}
 */
export function sanitizeBackupSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  if (typeof raw.ocrLanguage === 'string' && VALID_OCR_LANGUAGES.includes(raw.ocrLanguage)) {
    out.ocrLanguage = raw.ocrLanguage;
  }
  if (typeof raw.liveEdgeDetectionEnabled === 'boolean') {
    out.liveEdgeDetectionEnabled = raw.liveEdgeDetectionEnabled;
  }
  return out;
}

const EXPORT_LIMIT_MSG =
  'Não é possível exportar: o backup excederia o limite que o app consegue restaurar';

/**
 * Verifica, ANTES de montar o .zip, os mesmos tetos aplicados na restauração.
 * @param {{ docs: any[], pages: any[], folders: any[] }} data
 */
export function assertBackupWithinRestoreLimits({ docs, pages, folders }) {
  if (docs.length > MAX_BACKUP_ENTRIES || pages.length > MAX_BACKUP_ENTRIES || folders.length > MAX_BACKUP_ENTRIES) {
    throw new Error(`${EXPORT_LIMIT_MSG} (máximo de ${MAX_BACKUP_ENTRIES} itens por tipo). Exclua alguns documentos e tente novamente.`);
  }
  let entries = 1; // metadata.json
  let bytes = 0;
  for (const p of pages) {
    const orig = p.originalBlob;
    entries += 1;
    bytes += orig?.size || 0;
    const proc = p.processedBlob;
    if (proc instanceof Blob && proc !== orig) {
      entries += 1;
      bytes += proc.size;
    }
    const th = p.thumbnailBlob;
    if (th instanceof Blob && th !== proc && th !== orig) {
      entries += 1;
      bytes += th.size;
    }
  }
  if (entries > MAX_BACKUP_ENTRIES) {
    throw new Error(`${EXPORT_LIMIT_MSG} (${entries} arquivos; máximo ${MAX_BACKUP_ENTRIES}). Exclua alguns documentos e tente novamente.`);
  }
  if (bytes > MAX_BACKUP_UNZIPPED_BYTES) {
    const mb = Math.round(bytes / (1024 * 1024));
    throw new Error(`${EXPORT_LIMIT_MSG} (${mb} MB de imagens; máximo ${Math.round(MAX_BACKUP_UNZIPPED_BYTES / (1024 * 1024))} MB). Exclua alguns documentos e tente novamente.`);
  }
  return { entries, bytes };
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isSafeArchivePath(p) {
  if (typeof p !== 'string') return false;
  const trimmed = p.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.includes('..') || trimmed.includes('\0')) {
    return false;
  }
  return true;
}

async function loadFflate() {
  try {
    return await import('fflate');
  } catch (err) {
    throw new Error(translateErrorPtBr(err, 'Não foi possível carregar o módulo de backup local.'));
  }
}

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
function unzipAsync(fflate, bytes, opts = {}) {
  return new Promise((resolve, reject) => {
    fflate.unzip(bytes, opts, (err, unzipped) => {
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

  assertBackupWithinRestoreLimits({ docs, pages, folders });

  report(15, 'Carregando compactador local (.zip)...');
  const fflate = await loadFflate();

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
    color: sanitizeFolderColor(f.color),
    createdAt: f.createdAt || Date.now()
  }));

  const settingsMeta = sanitizeBackupSettings(
    Object.fromEntries(rawSettings.filter((s) => SAFE_SETTINGS_KEYS.includes(s.key)).map((s) => [s.key, s.value]))
  );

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
  const metadataBytes = fflate.strToU8(JSON.stringify(metadata, null, 2));
  if (metadataBytes.byteLength > MAX_METADATA_JSON_BYTES) {
    throw new Error(`${EXPORT_LIMIT_MSG} (metadata.json acima de ${Math.round(MAX_METADATA_JSON_BYTES / (1024 * 1024))} MB).`);
  }
  zipEntries['metadata.json'] = [metadataBytes, { level: 6 }];

  report(85, 'Finalizando arquivo .zip...');
  const zipBytes = await zipAsync(fflate, zipEntries);
  if (zipBytes.byteLength > MAX_BACKUP_ZIP_BYTES) {
    throw new Error(`${EXPORT_LIMIT_MSG} (arquivo .zip acima de ${Math.round(MAX_BACKUP_ZIP_BYTES / (1024 * 1024))} MB).`);
  }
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
  if (!isPlainObject(unzipped)) {
    throw new Error('Arquivo .zip inválido ou corrompido.');
  }

  const entryKeys = Object.keys(unzipped);
  if (entryKeys.length > MAX_BACKUP_ENTRIES) {
    throw new Error(`O arquivo de backup excede o limite de entradas permitidas (${MAX_BACKUP_ENTRIES}).`);
  }

  let totalUnzippedBytes = 0;
  for (const key of entryKeys) {
    const data = unzipped[key];
    totalUnzippedBytes += data?.byteLength || 0;
    if (totalUnzippedBytes > MAX_BACKUP_UNZIPPED_BYTES) {
      throw new Error('O conteúdo do backup excede o limite máximo de tamanho permitido.');
    }
  }

  const metaEntry = unzipped['metadata.json'];
  if (!metaEntry || metaEntry.byteLength === 0) {
    throw new Error('Este arquivo .zip não é um backup válido do Digitalizar (metadata.json ausente).');
  }
  if (metaEntry.byteLength > MAX_METADATA_JSON_BYTES) {
    throw new Error('O arquivo metadata.json do backup excede o limite de segurança.');
  }

  let metadata;
  try {
    metadata = JSON.parse(fflate.strFromU8(metaEntry));
  } catch {
    throw new Error('O arquivo metadata.json dentro do backup está corrompido.');
  }

  if (
    !isPlainObject(metadata) ||
    metadata.schemaVersion !== BACKUP_SCHEMA_VERSION ||
    !Array.isArray(metadata.documents) ||
    !Array.isArray(metadata.pages) ||
    (metadata.folders !== undefined && !Array.isArray(metadata.folders))
  ) {
    throw new Error('Versão ou estrutura do arquivo de backup não suportada.');
  }

  const foldersList = metadata.folders || [];
  if (
    metadata.documents.length > MAX_BACKUP_ENTRIES ||
    metadata.pages.length > MAX_BACKUP_ENTRIES ||
    foldersList.length > MAX_BACKUP_ENTRIES
  ) {
    throw new Error('Quantidade de itens no backup excede o limite permitido.');
  }

  for (const folder of foldersList) {
    if (
      !isPlainObject(folder) ||
      (folder.id !== undefined && typeof folder.id !== 'string') ||
      typeof folder.name !== 'string' ||
      (folder.color !== undefined && folder.color !== null && typeof folder.color !== 'string')
    ) {
      throw new Error('Estrutura de pastas inválida no metadata.json do backup.');
    }
  }

  for (const doc of metadata.documents) {
    if (
      !isPlainObject(doc) ||
      (doc.id !== undefined && (typeof doc.id !== 'string' || !doc.id.trim())) ||
      (doc.title !== undefined && typeof doc.title !== 'string') ||
      (doc.folderId !== undefined && doc.folderId !== null && typeof doc.folderId !== 'string') ||
      (doc.pageOrder !== undefined &&
        (!Array.isArray(doc.pageOrder) || !doc.pageOrder.every((pid) => typeof pid === 'string'))) ||
      (doc.ocrFullText !== undefined && typeof doc.ocrFullText !== 'string')
    ) {
      throw new Error('Estrutura de documentos inválida no metadata.json do backup.');
    }
  }

  // Confirma tipos de cada página e que todas as imagens binárias referenciadas existem e não estão vazias
  for (const page of metadata.pages) {
    if (
      !isPlainObject(page) ||
      (page.id !== undefined && (typeof page.id !== 'string' || !page.id.trim())) ||
      typeof page.documentId !== 'string' ||
      !page.documentId.trim() ||
      (page.ocrData !== undefined && page.ocrData !== null && !isPlainObject(page.ocrData))
    ) {
      throw new Error('Estrutura de páginas inválida no metadata.json do backup.');
    }

    for (const field of ['originalPath', 'processedPath', 'thumbnailPath']) {
      const refPath = page[field];
      if (refPath === undefined || refPath === null || refPath === '') {
        if (field === 'originalPath') {
          throw new Error(`Página ${page.id || '?'} no backup está sem referência de imagem original.`);
        }
        continue;
      }
      if (!isSafeArchivePath(refPath)) {
        throw new Error(`Caminho de imagem inválido no backup: ${String(refPath)}`);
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
 * Restaura um backup `.zip` com validação prévia de integridade, limites de segurança
 * e gravação atômica em transação única no IndexedDB (rollback integral em caso de erro).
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
    if (zipInput.byteLength > MAX_BACKUP_ZIP_BYTES) {
      throw new Error('O arquivo de backup excede o limite máximo permitido (512 MB).');
    }
    zipBytes = zipInput;
  } else if (zipInput instanceof ArrayBuffer) {
    if (zipInput.byteLength > MAX_BACKUP_ZIP_BYTES) {
      throw new Error('O arquivo de backup excede o limite máximo permitido (512 MB).');
    }
    zipBytes = new Uint8Array(zipInput);
  } else if (zipInput instanceof Blob) {
    if (zipInput.size > MAX_BACKUP_ZIP_BYTES) {
      throw new Error('O arquivo de backup excede o limite máximo permitido (512 MB).');
    }
    zipBytes = new Uint8Array(await zipInput.arrayBuffer());
  } else {
    throw new TypeError('Arquivo de backup inválido.');
  }

  if (zipBytes.byteLength < 22) {
    throw new Error('Arquivo muito pequeno para ser um .zip válido.');
  }

  const fflate = await loadFflate();
  report(25, 'Verificando integridade do backup...');

  let seenEntries = 0;
  let seenUnzippedBytes = 0;
  let unzipped;
  try {
    unzipped = await unzipAsync(fflate, zipBytes, {
      filter(file) {
        seenEntries += 1;
        if (seenEntries > MAX_BACKUP_ENTRIES) {
          throw new Error('BACKUP_LIMIT_ENTRIES');
        }
        seenUnzippedBytes += Number(file?.originalSize) || 0;
        if (seenUnzippedBytes > MAX_BACKUP_UNZIPPED_BYTES) {
          throw new Error('BACKUP_LIMIT_SIZE');
        }
        return true;
      }
    });
  } catch (err) {
    if (err?.message === 'BACKUP_LIMIT_ENTRIES') {
      throw new Error(`O arquivo de backup excede o limite de entradas permitidas (${MAX_BACKUP_ENTRIES}).`);
    }
    if (err?.message === 'BACKUP_LIMIT_SIZE') {
      throw new Error('O conteúdo descomprimido do backup excede o limite máximo permitido.');
    }
    throw new Error('Não foi possível abrir o arquivo .zip. Verifique se o arquivo não está corrompido.');
  }

  // Validação completa de schema e integridade ANTES de tocar no IndexedDB
  const metadata = validateBackupArchive(unzipped, fflate);

  report(40, 'Preparando mesclagem segura com seus documentos atuais...');
  const db = await openDatabase();
  const readTx = db.transaction([STORES.FOLDERS, STORES.DOCUMENTS, STORES.PAGES], 'readonly');
  const [existingFolders, existingDocs, existingPageKeys] = await Promise.all([
    reqToPromise(readTx.objectStore(STORES.FOLDERS).getAll()),
    reqToPromise(readTx.objectStore(STORES.DOCUMENTS).getAll()),
    reqToPromise(readTx.objectStore(STORES.PAGES).getAllKeys())
  ]);

  const existingFolderById = new Map(existingFolders.map((f) => [f.id, f]));
  const existingFolderByName = new Map(existingFolders.map((f) => [String(f.name || '').trim().toLowerCase(), f]));
  const usedDocIds = new Set(existingDocs.map((d) => d.id));
  const usedPageIds = new Set(existingPageKeys);

  // 1. Prepara pastas em memória sem colisão
  const folderIdMap = new Map();
  const foldersToWrite = [];

  if (Array.isArray(metadata.folders)) {
    for (const f of metadata.folders) {
      const cleanName = String(f.name || '').trim();
      if (!cleanName) continue;

      const byName = existingFolderByName.get(cleanName.toLowerCase());
      if (byName) {
        if (f.id) folderIdMap.set(f.id, byName.id);
        continue;
      }

      const targetId = f.id && !existingFolderById.has(f.id) ? f.id : createId('folder');
      const newFolder = {
        id: targetId,
        name: cleanName,
        color: sanitizeFolderColor(f.color),
        createdAt: Number.isFinite(Number(f.createdAt)) && Number(f.createdAt) > 0 ? Number(f.createdAt) : Date.now()
      };
      foldersToWrite.push(newFolder);
      if (f.id) folderIdMap.set(f.id, targetId);
      existingFolderById.set(targetId, newFolder);
      existingFolderByName.set(cleanName.toLowerCase(), newFolder);
    }
  }

  // Indexa páginas do backup por documentId
  const pagesByDocId = new Map();
  for (const p of metadata.pages) {
    if (!pagesByDocId.has(p.documentId)) pagesByDocId.set(p.documentId, []);
    pagesByDocId.get(p.documentId).push(p);
  }

  // 2. Prepara todos os documentos e páginas em memória antes de abrir a transação readwrite
  const docsToWrite = [];
  const pagesToWrite = [];
  const totalDocs = metadata.documents.length;
  const baseNow = Date.now();

  for (let i = 0; i < totalDocs; i++) {
    const docMeta = metadata.documents[i];
    const pct = 50 + Math.round(((i + 1) / Math.max(1, totalDocs)) * 35);
    report(pct, `Preparando documento ${i + 1} de ${totalDocs}...`);

    const collides = !docMeta.id || usedDocIds.has(docMeta.id);
    const targetDocId = collides ? createId('doc') : docMeta.id;
    usedDocIds.add(targetDocId);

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

    const docNow = baseNow + i;
    const docPageRecords = orderedPagesMeta.map((pm, idx) => {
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

      assertBinaryBlob(origBlob, `pages[${idx}].originalBlob`, { required: true });
      assertBinaryBlob(procBlob, `pages[${idx}].processedBlob`, { required: true });
      assertBinaryBlob(thumbBlob, `pages[${idx}].thumbnailBlob`, { required: true });

      const pageCollides = collides || !pm.id || usedPageIds.has(pm.id);
      const targetPageId = pageCollides ? createId('page') : pm.id;
      usedPageIds.add(targetPageId);

      return {
        id: targetPageId,
        documentId: targetDocId,
        originalBlob: origBlob,
        processedBlob: procBlob,
        thumbnailBlob: thumbBlob,
        width: Number.isFinite(Number(pm.width)) ? Number(pm.width) : 0,
        height: Number.isFinite(Number(pm.height)) ? Number(pm.height) : 0,
        corners: Array.isArray(pm.corners) && pm.corners.length === 4 ? pm.corners : null,
        rotation: Number.isFinite(Number(pm.rotation)) ? Number(pm.rotation) : 0,
        filter: typeof pm.filter === 'string' && pm.filter ? pm.filter : 'optimized',
        adjustments: isPlainObject(pm.adjustments)
          ? {
              brightness: Number(pm.adjustments.brightness) || 0,
              contrast: Number(pm.adjustments.contrast) || 0,
              sharpness: Number(pm.adjustments.sharpness) || 0
            }
          : { brightness: 0, contrast: 0, sharpness: 0 },
        ocrData: isPlainObject(pm.ocrData) ? pm.ocrData : null,
        createdAt: Number.isFinite(Number(pm.createdAt)) && Number(pm.createdAt) > 0 ? Number(pm.createdAt) : docNow,
        updatedAt: Number.isFinite(Number(pm.updatedAt)) && Number(pm.updatedAt) > 0 ? Number(pm.updatedAt) : docNow
      };
    });

    const ocrFullText = buildDocumentOcrText(docPageRecords) || (typeof docMeta.ocrFullText === 'string' ? docMeta.ocrFullText.trim() : '');
    const mappedFolderId = docMeta.folderId ? folderIdMap.get(docMeta.folderId) ?? null : null;
    const cleanTitle = String(docMeta.title || 'Documento restaurado').trim() || 'Documento restaurado';

    const docRecord = {
      id: targetDocId,
      title: cleanTitle,
      folderId: mappedFolderId,
      createdAt: Number.isFinite(Number(docMeta.createdAt)) && Number(docMeta.createdAt) > 0 ? Number(docMeta.createdAt) : docNow,
      updatedAt: Number.isFinite(Number(docMeta.updatedAt)) && Number(docMeta.updatedAt) > 0 ? Number(docMeta.updatedAt) : docNow,
      pageOrder: docPageRecords.map((p) => p.id),
      pageCount: docPageRecords.length,
      thumbnailBlob: docPageRecords[0]?.thumbnailBlob || null,
      ocrFullText,
      ocrNormalizedText: normalizeForSearch(ocrFullText)
    };

    docsToWrite.push(docRecord);
    pagesToWrite.push(...docPageRecords);
  }

  // 3. Gravação ATÔMICA em transação única (rollback integral automático se qualquer escrita falhar)
  report(90, 'Gravando backup no armazenamento local...');
  const writeTx = db.transaction([STORES.FOLDERS, STORES.DOCUMENTS, STORES.PAGES, STORES.SETTINGS], 'readwrite');
  const folderStore = writeTx.objectStore(STORES.FOLDERS);
  const docStore = writeTx.objectStore(STORES.DOCUMENTS);
  const pageStore = writeTx.objectStore(STORES.PAGES);
  const settingsStore = writeTx.objectStore(STORES.SETTINGS);
  const settingsToWrite = sanitizeBackupSettings(metadata.settings);

  try {
    for (const folder of foldersToWrite) {
      folderStore.put(folder);
    }
    for (const doc of docsToWrite) {
      docStore.put(doc);
    }
    for (const page of pagesToWrite) {
      pageStore.put(page);
    }
    for (const [key, value] of Object.entries(settingsToWrite)) {
      settingsStore.put({ key, value, updatedAt: Date.now() });
    }
  } catch (err) {
    try {
      writeTx.abort();
    } catch {
      // transação já abortada
    }
    throw new Error(translateErrorPtBr(err, 'Erro ao gravar dados restaurados no armazenamento local.'));
  }

  await txDone(writeTx);

  report(100, 'Backup restaurado com sucesso!');
  return {
    restoredDocuments: docsToWrite.length,
    restoredPages: pagesToWrite.length,
    restoredFolders: foldersToWrite.length,
    restoredSettings: settingsToWrite
  };
}
