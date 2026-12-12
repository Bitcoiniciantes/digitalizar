import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { closeDatabase, DB_NAME } from '../../src/database/db.js';
import {
  createDocument,
  getDocumentWithPages,
  getSetting,
  setSetting,
  updatePageEditedOcrText
} from '../../src/database/documentRepository.js';
import {
  assertBackupWithinRestoreLimits,
  exportLocalBackupZip,
  MAX_BACKUP_ENTRIES,
  MAX_BACKUP_UNZIPPED_BYTES,
  restoreLocalBackupZip
} from '../../src/database/backupService.js';
import { isValidDocumentQuad, isValidManualQuad } from '../../src/scanner/documentDetector.js';

async function resetDb() {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function jpegBlob(seed = 1) {
  return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seed, 2, 3, 4])], { type: 'image/jpeg' });
}

describe('REG-01 — recorte manual de recibos pequenos', () => {
  const W = 1000;
  const H = 1000;
  // ~140x140 px em 1000x1000 => ~1,96% da área
  const smallReceipt = [
    { x: 100, y: 100 },
    { x: 240, y: 100 },
    { x: 240, y: 240 },
    { x: 100, y: 240 }
  ];

  it('autodetecção continua rejeitando quadrilátero de ~2% da área', () => {
    expect(isValidDocumentQuad(smallReceipt, W, H)).toBe(false);
  });

  it('modo manual aceita quadrilátero de ~2% da área', () => {
    expect(isValidManualQuad(smallReceipt, W, H)).toBe(true);
  });

  it('modo manual ainda rejeita geometria degenerada', () => {
    const crossed = [smallReceipt[0], smallReceipt[2], smallReceipt[1], smallReceipt[3]];
    expect(isValidManualQuad(crossed, W, H)).toBe(false);

    const withNaN = [{ x: NaN, y: 0 }, ...smallReceipt.slice(1)];
    expect(isValidManualQuad(withNaN, W, H)).toBe(false);

    const tiny = [
      { x: 100, y: 100 },
      { x: 110, y: 100 },
      { x: 110, y: 110 },
      { x: 100, y: 110 }
    ];
    expect(isValidManualQuad(tiny, W, H)).toBe(false);

    const concave = [
      { x: 100, y: 100 },
      { x: 400, y: 100 },
      { x: 150, y: 150 },
      { x: 100, y: 400 }
    ];
    expect(isValidManualQuad(concave, W, H)).toBe(false);
  });
});

describe('C-OCR-01 — userEdited ao salvar edição manual', () => {
  beforeEach(resetDb);
  afterEach(resetDb);

  it('grava userEdited: true mesmo com texto vazio e preserva words/bbox', async () => {
    const words = [{ text: 'Olá', lineIndex: 0, bbox: { x0: 1, y0: 2, x1: 30, y1: 40 } }];
    const doc = await createDocument({
      title: 'Doc',
      pages: [
        {
          id: 'pg1',
          originalBlob: jpegBlob(),
          processedBlob: jpegBlob(),
          width: 100,
          height: 100,
          ocrData: { lang: 'por', text: 'Olá', words, lines: [], imageWidth: 100, imageHeight: 100 }
        }
      ]
    });

    const updated = await updatePageEditedOcrText(doc.id, 'pg1', '');
    const ocr = updated.pages[0].ocrData;
    expect(ocr.userEdited).toBe(true);
    expect(ocr.editedText).toBe('');
    expect(ocr.words).toEqual(words);

    const reloaded = await getDocumentWithPages(doc.id);
    expect(reloaded.pages[0].ocrData.userEdited).toBe(true);
  });
});

describe('REG-02 / C-BKP-02 — teto no export e settings no restore', () => {
  beforeEach(resetDb);
  afterEach(resetDb);

  it('recusa exportar quando excede o número de entradas restauráveis', () => {
    const pages = Array.from({ length: MAX_BACKUP_ENTRIES + 1 }, () => ({ originalBlob: jpegBlob() }));
    expect(() => assertBackupWithinRestoreLimits({ docs: [], pages, folders: [] })).toThrow(/Não é possível exportar/);
  });

  it('recusa exportar quando o tamanho descomprimido excede o teto da restauração', () => {
    const huge = jpegBlob();
    Object.defineProperty(huge, 'size', { value: MAX_BACKUP_UNZIPPED_BYTES + 1 });
    expect(() => assertBackupWithinRestoreLimits({ docs: [], pages: [{ originalBlob: huge }], folders: [] })).toThrow(
      /limite que o app consegue restaurar/
    );
  });

  it('aceita backup dentro dos limites', () => {
    const r = assertBackupWithinRestoreLimits({ docs: [], pages: [{ originalBlob: jpegBlob() }], folders: [] });
    expect(r.entries).toBe(2);
  });

  it('exporta settings e os restaura na mesma restauração', async () => {
    await setSetting('ocrLanguage', 'por+eng');
    await setSetting('liveEdgeDetectionEnabled', true);
    await createDocument({
      title: 'A',
      pages: [{ id: 'pa', originalBlob: jpegBlob(), processedBlob: jpegBlob(), width: 10, height: 10 }]
    });

    const { blob } = await exportLocalBackupZip();
    await resetDb();
    expect(await getSetting('ocrLanguage', 'por')).toBe('por');

    const res = await restoreLocalBackupZip(blob);
    expect(res.restoredDocuments).toBe(1);
    expect(await getSetting('ocrLanguage', 'por')).toBe('por+eng');
    expect(await getSetting('liveEdgeDetectionEnabled', false)).toBe(true);
  });

  function buildZip(metadataExtra) {
    const meta = {
      app: 'Digitalizar',
      schemaVersion: 1,
      folders: [],
      documents: [{ id: 'd1', title: 'T', pageOrder: ['p1'] }],
      pages: [{ id: 'p1', documentId: 'd1', originalPath: 'images/p1/original.jpg', originalMime: 'image/jpeg' }],
      ...metadataExtra
    };
    return zipSync({
      'metadata.json': strToU8(JSON.stringify(meta)),
      'images/p1/original.jpg': new Uint8Array([0xff, 0xd8, 1, 2, 3])
    });
  }

  it('backup antigo sem settings continua restaurando e não altera settings', async () => {
    await setSetting('ocrLanguage', 'por+eng');
    const res = await restoreLocalBackupZip(buildZip({}));
    expect(res.restoredDocuments).toBe(1);
    expect(await getSetting('ocrLanguage', 'por')).toBe('por+eng');
  });

  it('ignora settings inválidos ou desconhecidos', async () => {
    await restoreLocalBackupZip(buildZip({ settings: { ocrLanguage: 'xx', liveEdgeDetectionEnabled: 'sim', hack: 1 } }));
    expect(await getSetting('ocrLanguage', 'por')).toBe('por');
    expect(await getSetting('liveEdgeDetectionEnabled', false)).toBe(false);
    expect(await getSetting('hack', null)).toBe(null);
  });
});
