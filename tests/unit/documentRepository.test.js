import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, DB_NAME, openDatabase, reqToPromise, STORES } from '../../src/database/db.js';
import {
  assertBinaryBlob,
  createDocument,
  createFolder,
  deleteDocument,
  deleteFolder,
  getDocumentWithPages,
  getLocalStats,
  getSetting,
  listDocuments,
  listFolders,
  setSetting,
  updateDocument
} from '../../src/database/documentRepository.js';

async function resetDb() {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

describe('IndexedDB documentRepository (Blobs binários, zero Base64)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterEach(async () => {
    await resetDb();
  });

  it('rejeita explicitamente strings Base64/dataURL em campos de imagem', async () => {
    expect(() =>
      assertBinaryBlob('data:image/jpeg;base64,/9j/4AAQSkZJRg==', 'originalBlob', { required: true })
    ).toThrow(/Base64 proibido/i);

    await expect(
      createDocument({
        title: 'Teste inválido',
        pages: [{ originalBlob: 'data:image/png;base64,iVBORw0KGgo=' }]
      })
    ).rejects.toThrow(/Base64 proibido/i);
  });

  it('salva e recupera documento multipágina com Blobs binários na ordem correta', async () => {
    const blob1 = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: 'image/jpeg' });
    const blob2 = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6, 7])], { type: 'image/jpeg' });

    const created = await createDocument({
      title: 'Comprovante de Residência',
      pages: [
        {
          id: 'p1',
          originalBlob: blob1,
          processedBlob: blob1,
          width: 1200,
          height: 1600,
          ocrData: { lang: 'por', text: 'Declaração de Residência em São Paulo' }
        },
        {
          id: 'p2',
          originalBlob: blob2,
          processedBlob: blob2,
          width: 1200,
          height: 1600,
          ocrData: { lang: 'por', text: 'Segunda página com autenticação' }
        }
      ]
    });

    expect(created.pageCount).toBe(2);
    expect(created.pageOrder).toEqual(['p1', 'p2']);

    const bundle = await getDocumentWithPages(created.id);
    expect(bundle).not.toBeNull();
    expect(bundle.pages).toHaveLength(2);
    expect(bundle.pages[0].id).toBe('p1');
    expect(bundle.pages[0].originalBlob).toBeInstanceOf(Blob);
    expect(bundle.pages[0].originalBlob.size).toBe(7);
    expect(bundle.pages[1].originalBlob).toBeInstanceOf(Blob);
    expect(bundle.pages[1].originalBlob.size).toBe(8);
  });

  it('pesquisa por título e por texto OCR ignorando acentuação em português', async () => {
    const img = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' });
    await createDocument({
      title: 'Recibo Médico',
      pages: [
        {
          originalBlob: img,
          ocrData: { text: 'Clínica São José — Consulta Oftalmológica nº 42' }
        }
      ]
    });

    const byTitle = await listDocuments({ query: 'medico' });
    expect(byTitle).toHaveLength(1);

    const byOcr = await listDocuments({ query: 'oftalmologica' });
    expect(byOcr).toHaveLength(1);
    expect(byOcr[0].title).toBe('Recibo Médico');

    const miss = await listDocuments({ query: 'inexistente' });
    expect(miss).toHaveLength(0);
  });

  it('gerencia pastas e ao excluir pasta mantém documentos sem pasta', async () => {
    const folder = await createFolder('Exames', '#38BDF8');
    const img = new Blob([new Uint8Array([9, 8, 7])], { type: 'image/jpeg' });
    const doc = await createDocument({
      title: 'Hemograma',
      folderId: folder.id,
      pages: [{ originalBlob: img }]
    });

    const folders = await listFolders();
    expect(folders).toHaveLength(1);
    expect(folders[0].name).toBe('Exames');

    const inFolder = await listDocuments({ folderId: folder.id });
    expect(inFolder).toHaveLength(1);

    await deleteFolder(folder.id);
    const updated = await getDocumentWithPages(doc.id);
    expect(updated.document.folderId).toBeNull();
  });

  it('exclui documento removendo completamente todos os blobs e páginas sem órfãos', async () => {
    const img = new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'image/jpeg' });
    const doc = await createDocument({
      title: 'Contrato Temporário',
      pages: [{ originalBlob: img }, { originalBlob: img }]
    });

    const res = await deleteDocument(doc.id);
    expect(res.deletedPagesCount).toBe(2);

    const after = await getDocumentWithPages(doc.id);
    expect(after).toBeNull();

    const db = await openDatabase();
    const tx = db.transaction([STORES.DOCUMENTS, STORES.PAGES], 'readonly');
    const remainingDocs = await reqToPromise(tx.objectStore(STORES.DOCUMENTS).getAll());
    const remainingPages = await reqToPromise(tx.objectStore(STORES.PAGES).getAll());
    expect(remainingDocs).toHaveLength(0);
    expect(remainingPages).toHaveLength(0);
  });

  it('atualiza documento, salva configurações e calcula estatísticas locais', async () => {
    const img = new Blob([new Uint8Array(100)], { type: 'image/jpeg' });
    const doc = await createDocument({ title: 'Nota 1', pages: [{ originalBlob: img }] });

    await updateDocument(doc.id, { title: 'Nota Fiscal 2026' });
    const bundle = await getDocumentWithPages(doc.id);
    expect(bundle.document.title).toBe('Nota Fiscal 2026');

    await setSetting('pwaBannerDismissed', true);
    expect(await getSetting('pwaBannerDismissed', false)).toBe(true);

    const stats = await getLocalStats();
    expect(stats.documentsCount).toBe(1);
    expect(stats.pagesCount).toBe(1);
    expect(stats.blobBytes).toBe(100);
  });
});
