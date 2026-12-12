import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('tesseract.js', () => ({
  createWorker: async () => ({
    recognize: async () => ({ data: { text: 'Olá mundo', confidence: 99, blocks: [] } }),
    terminate: async () => {}
  }),
  OEM: { LSTM_ONLY: 1 }
}));

vi.mock('wasm-feature-detect', () => ({
  simd: async () => true,
  relaxedSimd: async () => false
}));

import { closeDatabase, DB_NAME, reqToPromise, txDone } from '../../src/database/db.js';
import {
  createDocument,
  getDocumentWithPages,
  materializeBlobForStorage,
  savePagesOcr,
  updatePageEditedOcrText
} from '../../src/database/documentRepository.js';
import { extractStorageErrorCode, isIndexedDbError, OcrRunner } from '../../src/ocr/ocrEngine.js';

async function resetDb() {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/** (a) db.js — preservação do erro real do WebKit */
describe('db.js — preserva name/message reais de transação/requisição abortada', () => {
  it('txDone preserva TransactionInactiveError vindo de event.target.error (tx.error nulo no Safari)', async () => {
    const tx = { error: null };
    const promise = txDone(tx);
    const real = new Error('The transaction was inactive');
    real.name = 'TransactionInactiveError';
    tx.onerror({ target: { error: real } });

    await expect(promise).rejects.toMatchObject({
      name: 'TransactionInactiveError',
      message: expect.stringContaining('TransactionInactiveError: The transaction was inactive')
    });
  });

  it('txDone onabort preserva AbortError real', async () => {
    const tx = { error: null };
    const promise = txDone(tx);
    const real = new Error('The transaction was aborted');
    real.name = 'AbortError';
    tx.onabort({ target: { error: real } });

    await expect(promise).rejects.toMatchObject({
      name: 'AbortError',
      message: expect.stringContaining('AbortError')
    });
  });

  it('reqToPromise preserva UnknownError real da requisição', async () => {
    const request = {};
    const promise = reqToPromise(request);
    const real = new Error('Unknown error');
    real.name = 'UnknownError';
    request.error = real;
    request.onerror({ target: { error: real } });

    await expect(promise).rejects.toMatchObject({
      name: 'UnknownError',
      message: expect.stringContaining('UnknownError: Unknown error')
    });
  });

  it('mantém a normalização de QuotaExceededError', async () => {
    const tx = { error: null };
    const promise = txDone(tx);
    const real = new Error('exceeded the quota');
    real.name = 'QuotaExceededError';
    tx.onerror({ target: { error: real } });

    await expect(promise).rejects.toMatchObject({
      name: 'QuotaExceededError',
      message: expect.stringContaining('Armazenamento cheio')
    });
  });
});

/** (b) savePagesOcr — materialização fora da tx readwrite, saves incrementais sucessivos */
describe('savePagesOcr — sem await dentro da transação readwrite e Blobs materializados em RAM', () => {
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(async () => {
    await resetDb();
  });

  it('materializeBlobForStorage devolve Blob novo em RAM com mesmos bytes/tipo', async () => {
    const original = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
    const ram = await materializeBlobForStorage(original);
    expect(ram).toBeInstanceOf(Blob);
    expect(ram).not.toBe(original);
    expect(ram.type).toBe('image/jpeg');
    expect(Array.from(new Uint8Array(await ram.arrayBuffer()))).toEqual([1, 2, 3]);
    await expect(materializeBlobForStorage(null)).resolves.toBeNull();
  });

  it('grava duas páginas incrementalmente (regravando Blobs lidos do IDB) sem TransactionInactiveError', async () => {
    const img1 = new Blob([new Uint8Array([1, 1, 1])], { type: 'image/jpeg' });
    const img2 = new Blob([new Uint8Array([2, 2, 2, 2])], { type: 'image/jpeg' });
    const doc = await createDocument({
      title: 'Incremental',
      pages: [
        { id: 'pg_1', originalBlob: img1, processedBlob: img1, thumbnailBlob: img1, width: 800, height: 1000 },
        { id: 'pg_2', originalBlob: img2, processedBlob: img2, thumbnailBlob: img2, width: 800, height: 1000 }
      ]
    });

    const mkOcr = (text) => ({
      lang: 'por',
      text,
      editedText: text,
      confidence: 90,
      imageWidth: 800,
      imageHeight: 1000,
      lines: [],
      words: [{ text: 'Olá', confidence: 90, lineIndex: 0, bbox: { x0: 1, y0: 1, x1: 50, y1: 20 } }]
    });

    // Espiona arrayBuffer() para comprovar a materialização prévia antes do put()
    let materializeCalls = 0;
    const originalArrayBuffer = Blob.prototype.arrayBuffer;
    let spyInstalled = false;
    try {
      Blob.prototype.arrayBuffer = async function () {
        materializeCalls += 1;
        return originalArrayBuffer.call(this);
      };
      spyInstalled = Blob.prototype.arrayBuffer !== originalArrayBuffer;
    } catch {
      spyInstalled = false;
    }

    try {
      await savePagesOcr(doc.id, new Map([['pg_1', mkOcr('Página um')]]));
      await savePagesOcr(doc.id, new Map([['pg_2', mkOcr('Página dois')]]));
      await updatePageEditedOcrText(doc.id, 'pg_1', 'Página um editada');
    } finally {
      Blob.prototype.arrayBuffer = originalArrayBuffer;
    }

    if (spyInstalled) expect(materializeCalls).toBeGreaterThan(0);

    const bundle = await getDocumentWithPages(doc.id);
    expect(bundle.pages[0].ocrData.editedText).toBe('Página um editada');
    expect(bundle.pages[0].ocrData.words[0].bbox).toEqual({ x0: 1, y0: 1, x1: 50, y1: 20 });
    expect(bundle.pages[1].ocrData.text).toBe('Página dois');
    expect(Array.from(new Uint8Array(await bundle.pages[0].originalBlob.arrayBuffer()))).toEqual([1, 1, 1]);
    expect(Array.from(new Uint8Array(await bundle.pages[1].processedBlob.arrayBuffer()))).toEqual([2, 2, 2, 2]);
  });
});

/** (c) Classificação OCR — erro de IDB nunca vira dica de modelo de idioma */
describe('ocrEngine — classificação de erro de armazenamento local', () => {
  it('isIndexedDbError/extractStorageErrorCode cobrem os nomes do WebKit', () => {
    const inactive = new Error('Erro na transação IndexedDB. (TransactionInactiveError: inactive)');
    inactive.name = 'TransactionInactiveError';
    const wrapped = new Error('Erro na transação IndexedDB. (AbortError: aborted)');
    const quota = new Error('Armazenamento cheio');
    quota.name = 'QuotaExceededError';

    expect(isIndexedDbError(inactive)).toBe(true);
    expect(extractStorageErrorCode(inactive)).toBe('TransactionInactiveError');
    expect(isIndexedDbError(wrapped)).toBe(true);
    expect(extractStorageErrorCode(wrapped)).toBe('AbortError');
    expect(isIndexedDbError(quota)).toBe(true);
    expect(extractStorageErrorCode(quota)).toBe('QuotaExceededError');
    expect(isIndexedDbError(new Error('falha qualquer do worker'))).toBe(false);
  });

  it('falha de savePagesOcr durante o OCR vira OCR_STORAGE_FAILED sem texto de modelo de idioma', async () => {
    // Dims agora vêm do Blob decodificado em RAM (createImageBitmap), nunca de page.width/height
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async () => ({ width: 800, height: 1000, close() {} });
    const runner = new OcrRunner();
    const page = {
      id: 'p1',
      processedBlob: new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }),
      originalBlob: new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }),
      width: 800,
      height: 1000,
      filter: 'original'
    };

    let caught = null;
    try {
      await runner.runSequential([page], {
        loadPageSource: async () => page,
        onPageDone: async () => {
          const err = new Error('Erro na transação IndexedDB. (TransactionInactiveError: inactive)');
          err.name = 'TransactionInactiveError';
          throw err;
        }
      });
    } catch (error) {
      caught = error;
    } finally {
      if (originalCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
      else globalThis.createImageBitmap = originalCreateImageBitmap;
    }

    expect(caught?.code).toBe('OCR_STORAGE_FAILED');
    expect(caught?.message).toContain('armazenamento local');
    expect(caught?.message).toContain('(TransactionInactiveError)');
    expect(caught?.message).toContain('Tentar novamente');
    expect(caught?.message).not.toContain('modelo de idioma');
  });
});
