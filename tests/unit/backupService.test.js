import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unzipSync, zipSync, strToU8 } from 'fflate';
import { closeDatabase, DB_NAME } from '../../src/database/db.js';
import {
  createDocument,
  createFolder,
  getDocumentWithPages,
  listDocuments,
  listFolders,
  renameFolder
} from '../../src/database/documentRepository.js';
import { exportLocalBackupZip, restoreLocalBackupZip } from '../../src/database/backupService.js';

async function resetDb() {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/**
 * Lê o método de compressão no cabeçalho local ZIP (offset 8..9 após assinatura PK\x03\x04)
 * para uma entrada específica, comprovando que imagens JPEG usam método 0 (store-only / level: 0).
 */
function getZipEntryCompressionMethod(zipBytes, entryName) {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  let offset = 0;

  while (offset + 30 <= zipBytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(zipBytes.subarray(offset + 30, offset + 30 + nameLen));
    if (name === entryName) return method;
    offset += 30 + nameLen + extraLen + compSize;
  }
  return -1;
}

describe('backupService — exportação e restauração .zip com fflate (zero Base64, level: 0)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterEach(async () => {
    await resetDb();
  });

  it('exporta .zip com level: 0 para JPEGs e zero Base64, limpa banco e restaura íntegro com busca OCR', async () => {
    const folder = await createFolder('Saúde', '#38BDF8');
    await renameFolder(folder.id, 'Saúde Familiar');

    const imgBytes1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 10, 20, 30, 40, 50]);
    const imgBytes2 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 60, 70, 80, 90, 100, 110]);
    const blob1 = new Blob([imgBytes1], { type: 'image/jpeg' });
    const blob2 = new Blob([imgBytes2], { type: 'image/jpeg' });

    const doc = await createDocument({
      title: 'Exame Cardiológico',
      folderId: folder.id,
      pages: [
        {
          id: 'p_orig_1',
          originalBlob: blob1,
          processedBlob: blob1,
          width: 1000,
          height: 1400,
          ocrData: {
            lang: 'por',
            text: 'Avaliação Cardiológica Completa',
            editedText: 'Avaliação Cardiológica Completa',
            imageWidth: 1000,
            imageHeight: 1400,
            words: [{ text: 'Avaliação', lineIndex: 0, bbox: { x0: 10, y0: 10, x1: 180, y1: 50 } }]
          }
        },
        {
          id: 'p_orig_2',
          originalBlob: blob2,
          processedBlob: blob2,
          width: 1000,
          height: 1400
        }
      ]
    });

    const exported = await exportLocalBackupZip();
    expect(exported.blob).toBeInstanceOf(Blob);
    expect(exported.filename).toMatch(/^digitalizar-backup-\d{4}-\d{2}-\d{2}\.zip$/);
    expect(exported.stats.documentsCount).toBe(1);
    expect(exported.stats.pagesCount).toBe(2);
    expect(exported.stats.foldersCount).toBe(1);

    // Audita estrutura interna do .zip (zero Base64 e level: 0 para imagens JPEG)
    const zipBytes = new Uint8Array(await exported.blob.arrayBuffer());
    const entries = unzipSync(zipBytes);
    expect(entries['metadata.json']).toBeDefined();
    expect(entries['images/p_orig_1/original.jpg']).toBeDefined();
    expect(entries['images/p_orig_2/original.jpg']).toBeDefined();

    const metaText = new TextDecoder().decode(entries['metadata.json']);
    expect(metaText).not.toContain('data:image/');
    expect(metaText).not.toContain('base64');

    // Comprova método de compressão 0 (store-only / level: 0) nos arquivos JPEG
    expect(getZipEntryCompressionMethod(zipBytes, 'images/p_orig_1/original.jpg')).toBe(0);
    expect(getZipEntryCompressionMethod(zipBytes, 'images/p_orig_2/original.jpg')).toBe(0);

    // Limpa totalmente o IndexedDB e restaura do zero
    await resetDb();
    expect(await listDocuments()).toHaveLength(0);
    expect(await listFolders()).toHaveLength(0);

    const restored = await restoreLocalBackupZip(exported.blob);
    expect(restored.restoredDocuments).toBe(1);
    expect(restored.restoredPages).toBe(2);
    expect(restored.restoredFolders).toBe(1);

    const restoredFolders = await listFolders();
    expect(restoredFolders).toHaveLength(1);
    expect(restoredFolders[0].name).toBe('Saúde Familiar');

    // Busca local por OCR sem acento funciona imediatamente após restauração
    const searchHits = await listDocuments({ query: 'cardiologica' });
    expect(searchHits).toHaveLength(1);
    expect(searchHits[0].title).toBe('Exame Cardiológico');

    const bundle = await getDocumentWithPages(doc.id);
    expect(bundle).not.toBeNull();
    expect(bundle.pages).toHaveLength(2);
    expect(bundle.pages[0].originalBlob).toBeInstanceOf(Blob);
    expect(new Uint8Array(await bundle.pages[0].originalBlob.arrayBuffer())).toEqual(imgBytes1);
    expect(new Uint8Array(await bundle.pages[1].originalBlob.arrayBuffer())).toEqual(imgBytes2);
    expect(bundle.pages[0].ocrData.words[0].text).toBe('Avaliação');
  });

  it('realiza mesclagem segura sem colisão de IDs ao restaurar sobre dados existentes', async () => {
    const img = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])], { type: 'image/jpeg' });
    await createDocument({
      id: 'doc_fixed_id',
      title: 'Documento Original',
      pages: [{ id: 'pg_fixed_1', originalBlob: img }]
    });

    const exported = await exportLocalBackupZip();

    // Restaura o mesmo backup novamente SEM limpar o banco (colisão de IDs)
    const merged = await restoreLocalBackupZip(exported.blob);
    expect(merged.restoredDocuments).toBe(1);

    const allDocs = await listDocuments();
    expect(allDocs).toHaveLength(2);
    const ids = new Set(allDocs.map((d) => d.id));
    expect(ids.size).toBe(2);
    expect(ids.has('doc_fixed_id')).toBe(true);
  });

  it('rejeita arquivo .zip corrompido ou com imagem ausente sem alterar o IndexedDB existente', async () => {
    const img = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 9, 9])], { type: 'image/jpeg' });
    await createDocument({ title: 'Intacto', pages: [{ originalBlob: img }] });

    // Zip inválido
    await expect(restoreLocalBackupZip(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).rejects.toThrow();

    // Zip válido mas com imagem referenciada faltando
    const brokenZip = zipSync({
      'metadata.json': strToU8(
        JSON.stringify({
          schemaVersion: 1,
          folders: [],
          documents: [{ id: 'd1', title: 'Quebrado', pageOrder: ['p1'] }],
          pages: [{ id: 'p1', documentId: 'd1', originalPath: 'images/p1/missing.jpg' }]
        })
      )
    });
    await expect(restoreLocalBackupZip(brokenZip)).rejects.toThrow(/ausente ou corrompido/i);

    // Garante que os dados anteriores permaneceram intactos
    const docs = await listDocuments();
    expect(docs).toHaveLength(1);
    expect(docs[0].title).toBe('Intacto');
  });

  it('sanitiza folder.color inválido na criação/restauração e rejeita tipos inválidos no metadata.json', async () => {
    const f = await createFolder('Segura', '#ff00aa; background:url(x)');
    expect(f.color).toBe('#10B981');

    const badTypesZip = zipSync({
      'metadata.json': strToU8(
        JSON.stringify({
          schemaVersion: 1,
          folders: 'nao-array',
          documents: [],
          pages: []
        })
      )
    });
    await expect(restoreLocalBackupZip(badTypesZip)).rejects.toThrow(/não suportada|inválida/i);

    const badColorZip = zipSync({
      'metadata.json': strToU8(
        JSON.stringify({
          schemaVersion: 1,
          folders: [{ id: 'f_evil', name: 'Importada', color: 'javascript:alert(1)' }],
          documents: [{ id: 'd_ok', title: 'Doc OK', folderId: 'f_evil', pageOrder: ['p_ok'] }],
          pages: [{ id: 'p_ok', documentId: 'd_ok', originalPath: 'images/p_ok/original.jpg' }]
        })
      ),
      'images/p_ok/original.jpg': new Uint8Array([0xff, 0xd8, 0xff, 1, 2])
    });

    await restoreLocalBackupZip(badColorZip);
    const folders = await listFolders();
    const importedFolder = folders.find((item) => item.name === 'Importada');
    expect(importedFolder).toBeDefined();
    expect(importedFolder.color).toBe('#10B981');
  });
});
