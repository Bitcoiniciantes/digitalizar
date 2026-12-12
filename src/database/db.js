/**
 * Camada de acesso ao IndexedDB local do aplicativo Digitalizar.
 * Armazena documentos, páginas (exclusivamente Blobs binários), pastas e configurações.
 */

export const DB_NAME = 'digitalizar-db';
export const DB_VERSION = 1;

export const STORES = {
  DOCUMENTS: 'documents',
  PAGES: 'pages',
  FOLDERS: 'folders',
  SETTINGS: 'settings'
};

/** @type {Promise<IDBDatabase>|null} */
let dbPromise = null;

/**
 * Abre (ou reutiliza) a conexão com o IndexedDB local.
 * @returns {Promise<IDBDatabase>}
 */
export function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB não está disponível neste navegador.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains(STORES.DOCUMENTS)) {
        const docStore = db.createObjectStore(STORES.DOCUMENTS, { keyPath: 'id' });
        docStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        docStore.createIndex('folderId', 'folderId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.PAGES)) {
        const pageStore = db.createObjectStore(STORES.PAGES, { keyPath: 'id' });
        pageStore.createIndex('documentId', 'documentId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.FOLDERS)) {
        const folderStore = db.createObjectStore(STORES.FOLDERS, { keyPath: 'id' });
        folderStore.createIndex('name', 'name', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Erro ao abrir o armazenamento local (IndexedDB).'));
    };
  });

  return dbPromise;
}

/**
 * Fecha a conexão atual (útil em testes ou reinicialização limpa).
 */
export async function closeDatabase() {
  if (!dbPromise) return;
  try {
    const db = await dbPromise;
    db.close();
  } finally {
    dbPromise = null;
  }
}

function normalizeIdbError(err, fallbackMsg) {
  if (
    err &&
    (err.name === 'QuotaExceededError' ||
      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      /QuotaExceededError|exceeded the quota|quota has been exceeded/i.test(String(err.message || '')))
  ) {
    const quotaErr = new Error(
      'Armazenamento cheio no dispositivo. Exporte um backup (.zip) e exclua documentos antigos para liberar espaço.'
    );
    quotaErr.name = 'QuotaExceededError';
    return quotaErr;
  }
  if (!err) return new Error(fallbackMsg);

  // NUNCA esconder o motivo real do WebKit (ex.: TransactionInactiveError no Safari):
  // preserva name/message/code originais embutidos na mensagem exibida.
  const name = String(err.name || 'Error');
  const message = String(err.message || err || '').trim();
  if (!message) return new Error(`${fallbackMsg.replace(/\.$/, '')} (${name})`);
  const wrapped = new Error(`${fallbackMsg.replace(/\.$/, '')} (${name}: ${message})`);
  wrapped.name = name;
  if (err.code !== undefined) wrapped.code = err.code;
  return wrapped;
}

/**
 * Converte um IDBRequest em Promise.
 * @template T
 * @param {IDBRequest<T>} request
 * @returns {Promise<T>}
 */
export function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = (event) =>
      reject(normalizeIdbError(event?.target?.error || request.error, 'Erro na operação IndexedDB.'));
  });
}

/**
 * Aguarda conclusão de uma transação IndexedDB.
 * @param {IDBTransaction} tx
 * @returns {Promise<void>}
 */
export function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    // No Safari, tx.error pode vir nulo no abort: o erro real está em event.target.error
    tx.onerror = (event) =>
      reject(normalizeIdbError(event?.target?.error || tx.error, 'Erro na transação IndexedDB.'));
    tx.onabort = (event) =>
      reject(normalizeIdbError(event?.target?.error || tx.error, 'Transação IndexedDB cancelada.'));
  });
}

/**
 * Consulta uso de espaço e estado de persistência do navegador.
 */
export async function getStorageStatus() {
  const result = {
    supported: typeof navigator !== 'undefined' && Boolean(navigator.storage),
    usage: 0,
    quota: 0,
    percent: 0,
    persisted: false
  };

  if (!result.supported) return result;

  try {
    if (typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      result.usage = est.usage ?? 0;
      result.quota = est.quota ?? 0;
      result.percent = result.quota > 0 ? Math.min(100, (result.usage / result.quota) * 100) : 0;
    }
    if (typeof navigator.storage.persisted === 'function') {
      result.persisted = await navigator.storage.persisted();
    }
  } catch {
    // Alguns navegadores embutidos restringem StorageManager
  }

  return result;
}

/**
 * Solicita armazenamento persistente quando suportado pelo navegador.
 * @returns {Promise<boolean>}
 */
export async function requestPersistentStorage() {
  if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.persist !== 'function') {
    return false;
  }
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
