import 'fake-indexeddb/auto';
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import {
  buildDocumentOcrText,
  joinHyphenatedLines,
  normalizeTesseractResult,
  sanitizeBbox
} from '../../src/ocr/ocrLayout.js';
import { buildOcrGrayMat, shouldUseGrayscaleForOcr } from '../../src/scanner/imageEnhancer.js';
import { createMatScope, getMatMemoryStats, resetMatMemoryStats } from '../../src/scanner/opencvLoader.js';
import { getLocalTesseractPaths, getOcrWorkerStats, getTesseractCorePath, OcrRunner } from '../../src/ocr/ocrEngine.js';
import {
  deleteLegacyModelCache,
  LEGACY_MODEL_CACHE_NAME,
  OFFLINE_CACHE_NAMES
} from '../../src/pwa/offlineAssets.js';
import { ScanSession } from '../../src/scanner/scanner.js';
import { CameraService } from '../../src/camera/cameraService.js';
import { closeDatabase, DB_NAME } from '../../src/database/db.js';
import {
  createDocument,
  getDocumentWithPages,
  listDocuments,
  savePagesOcr,
  updatePageEditedOcrText
} from '../../src/database/documentRepository.js';

async function resetDb() {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

describe('ocrLayout — normalização da árvore blocks v7 e validação de bbox', () => {
  it('limita bboxes às dimensões da imagem e rejeita caixas degeneradas', () => {
    expect(sanitizeBbox({ x0: -10, y0: 5, x1: 1200, y1: 80 }, 1000, 1400)).toEqual({
      x0: 0,
      y0: 5,
      x1: 1000,
      y1: 80
    });
    expect(sanitizeBbox({ x0: 50, y0: 50, x1: 50, y1: 80 }, 1000, 1400)).toBeNull();
    expect(sanitizeBbox(null, 1000, 1400)).toBeNull();
  });

  it('extrai palavras, linhas, acentuação PT-BR e coordenadas da estrutura blocks do Tesseract.js v7', () => {
    const mockV7Data = {
      text: 'Declaração de Residência\nSão Paulo\n',
      confidence: 91.4,
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  text: 'Declaração de Residência\n',
                  confidence: 92,
                  bbox: { x0: 40, y0: 60, x1: 520, y1: 100 },
                  words: [
                    { text: 'Declaração', confidence: 94, bbox: { x0: 40, y0: 60, x1: 240, y1: 100 } },
                    { text: 'de', confidence: 90, bbox: { x0: 255, y0: 64, x1: 295, y1: 98 } },
                    { text: 'Residência', confidence: 92, bbox: { x0: 310, y0: 60, x1: 520, y1: 100 } }
                  ]
                },
                {
                  text: 'São Paulo\n',
                  confidence: 90,
                  bbox: { x0: 40, y0: 120, x1: 260, y1: 160 },
                  words: [
                    { text: 'São', confidence: 91, bbox: { x0: 40, y0: 120, x1: 120, y1: 160 } },
                    { text: 'Paulo', confidence: 89, bbox: { x0: 135, y0: 120, x1: 260, y1: 160 } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    };

    const normalized = normalizeTesseractResult(mockV7Data, {
      lang: 'por',
      imageWidth: 1000,
      imageHeight: 1400
    });

    expect(normalized.lang).toBe('por');
    expect(normalized.imageWidth).toBe(1000);
    expect(normalized.imageHeight).toBe(1400);
    expect(normalized.confidence).toBe(91);
    expect(normalized.lines).toHaveLength(2);
    expect(normalized.words).toHaveLength(5);
    expect(normalized.words[0].text).toBe('Declaração');
    expect(normalized.words[0].bbox).toEqual({ x0: 40, y0: 60, x1: 240, y1: 100 });
    expect(normalized.words[3].text).toBe('São');
    expect(normalized.editedText).toBe(normalized.text);
  });

  it('monta caminhos 100% locais same-origin sem CDNs externas', () => {
    const paths = getLocalTesseractPaths('https://digitalizar.pages.dev/');
    expect(paths.workerPath).toBe('https://digitalizar.pages.dev/tesseract/worker.min.js');
    expect(paths.corePath).toBe('https://digitalizar.pages.dev/tesseract');
    expect(paths.langPath).toBe('https://digitalizar.pages.dev/models/v2');
  });

  it('força core simd/base (nunca relaxedsimd, que aborta com tessdata_best: DotProductSSE ausente)', () => {
    expect(getTesseractCorePath('https://app.test/tesseract', { simdSupported: true })).toBe(
      'https://app.test/tesseract/tesseract-core-simd-lstm.wasm.js'
    );
    expect(getTesseractCorePath('https://app.test/tesseract', { simdSupported: false })).toBe(
      'https://app.test/tesseract/tesseract-core-lstm.wasm.js'
    );
    expect(getTesseractCorePath('https://app.test/tesseract')).toBe(
      'https://app.test/tesseract/tesseract-core-lstm.wasm.js'
    );
    expect(getTesseractCorePath('https://app.test/tesseract', { simdSupported: true })).not.toContain('relaxed');
  });

  it('usa cache de modelos v2 e apaga o cache legado v1 (tessdata_fast) via deleteLegacyModelCache()', async () => {
    expect(OFFLINE_CACHE_NAMES.MODELS).toBe('digitalizar-models-v2');
    expect(LEGACY_MODEL_CACHE_NAME).toBe('digitalizar-offline-models');

    const deletedNames = [];
    const originalCaches = globalThis.caches;
    globalThis.caches = {
      delete: vi.fn(async (name) => {
        deletedNames.push(name);
        return name === LEGACY_MODEL_CACHE_NAME;
      })
    };
    try {
      const removed = await deleteLegacyModelCache();
      expect(removed).toBe(true);
      expect(deletedNames).toEqual(['digitalizar-offline-models']);
      expect(globalThis.caches.delete).toHaveBeenCalledWith('digitalizar-offline-models');
    } finally {
      if (originalCaches === undefined) delete globalThis.caches;
      else globalThis.caches = originalCaches;
    }

    // Sem Cache Storage disponível, deve falhar suavemente (false, sem lançar)
    delete globalThis.caches;
    await expect(deleteLegacyModelCache()).resolves.toBe(false);
  });

  it('prefere editedText ao montar texto consolidado multipágina', () => {
    const text = buildDocumentOcrText([
      { ocrData: { text: 'Original 1', editedText: 'Corrigido 1' } },
      { ocrData: { text: 'Original 2' } }
    ]);
    expect(text).toBe('Corrigido 1\n\nOriginal 2');
  });

  it('une palavras hifenizadas no fim da linha (tropi-\\ncal -> tropical) sem alterar words/bbox', () => {
    expect(joinHyphenatedLines('A região tropi-\ncal é quente')).toBe('A região tropical é quente');
    expect(joinHyphenatedLines('infor-\r\nmações úteis')).toBe('informações úteis');
    // Maiúscula após a quebra não é junção de palavra (ex.: nome próprio no início da linha)
    expect(joinHyphenatedLines('bem-\nEstar')).toBe('bem-\nEstar');

    const data = {
      text: 'A região tropi-\ncal e São Pau-\nlo são quentes\n',
      confidence: 88,
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  text: 'A região tropi-\n',
                  confidence: 90,
                  bbox: { x0: 10, y0: 10, x1: 400, y1: 50 },
                  words: [
                    { text: 'A', confidence: 95, bbox: { x0: 10, y0: 10, x1: 40, y1: 50 } },
                    { text: 'região', confidence: 94, bbox: { x0: 50, y0: 10, x1: 160, y1: 50 } },
                    { text: 'tropi-', confidence: 80, bbox: { x0: 170, y0: 10, x1: 300, y1: 50 } }
                  ]
                },
                {
                  text: 'cal e São Pau-\n',
                  confidence: 89,
                  bbox: { x0: 10, y0: 70, x1: 400, y1: 110 },
                  words: [
                    { text: 'cal', confidence: 85, bbox: { x0: 10, y0: 70, x1: 90, y1: 110 } },
                    { text: 'e', confidence: 99, bbox: { x0: 100, y0: 70, x1: 130, y1: 110 } },
                    { text: 'São', confidence: 93, bbox: { x0: 140, y0: 70, x1: 220, y1: 110 } },
                    { text: 'Pau-', confidence: 82, bbox: { x0: 230, y0: 70, x1: 330, y1: 110 } }
                  ]
                },
                {
                  text: 'lo são quentes\n',
                  confidence: 91,
                  bbox: { x0: 10, y0: 130, x1: 400, y1: 170 },
                  words: [
                    { text: 'lo', confidence: 84, bbox: { x0: 10, y0: 130, x1: 80, y1: 170 } },
                    { text: 'são', confidence: 96, bbox: { x0: 90, y0: 130, x1: 170, y1: 170 } },
                    { text: 'quentes', confidence: 95, bbox: { x0: 180, y0: 130, x1: 340, y1: 170 } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    };

    const normalized = normalizeTesseractResult(data, { lang: 'por', imageWidth: 1000, imageHeight: 1400 });

    // Texto corrido (cópia/busca): hifenização removida
    expect(normalized.text).toContain('tropical');
    expect(normalized.text).toContain('São Paulo');
    expect(normalized.text).not.toContain('tropi-\ncal');
    expect(normalized.editedText).toBe(normalized.text);

    // Camada do PDF pesquisável INALTERADA: palavras e bboxes originais preservados
    expect(normalized.words.map((w) => w.text)).toEqual([
      'A',
      'região',
      'tropi-',
      'cal',
      'e',
      'São',
      'Pau-',
      'lo',
      'são',
      'quentes'
    ]);
    expect(normalized.words[2].bbox).toEqual({ x0: 170, y0: 10, x1: 300, y1: 50 });
    expect(normalized.words[3].bbox).toEqual({ x0: 10, y0: 70, x1: 90, y1: 110 });
  });
});

describe('OCR grayscale suave — mapeamento de filtros e zero vazamento de cv.Mat', () => {
  it('aplica grayscale suave apenas nos filtros agressivos (bw/high_contrast/document/optimized)', () => {
    expect(shouldUseGrayscaleForOcr('bw')).toBe(true);
    expect(shouldUseGrayscaleForOcr('high_contrast')).toBe(true);
    expect(shouldUseGrayscaleForOcr('high-contrast')).toBe(true); // alias literal da especificação
    expect(shouldUseGrayscaleForOcr('document')).toBe(true);
    expect(shouldUseGrayscaleForOcr('optimized')).toBe(true);
    expect(shouldUseGrayscaleForOcr('original')).toBe(false);
    expect(shouldUseGrayscaleForOcr('color')).toBe(false);
    expect(shouldUseGrayscaleForOcr('grayscale')).toBe(false);
  });

  it('buildOcrGrayMat libera todos os cv.Mat (redimensiona p/ dims exatas do processedBlob) com 0 vivos', () => {
    class FakeMat {
      constructor(cols = 0, rows = 0) {
        this.cols = cols;
        this.rows = rows;
        this.deleted = false;
      }
      delete() {
        this.deleted = true;
      }
    }
    class FakeSize {
      constructor(w, h) {
        this.width = w;
        this.height = h;
      }
    }
    const fakeCv = {
      Mat: FakeMat,
      Size: FakeSize,
      COLOR_RGBA2GRAY: 7,
      INTER_AREA: 3,
      cvtColor(src, dst) {
        dst.cols = src.cols;
        dst.rows = src.rows;
      },
      resize(_src, dst, size) {
        dst.cols = size.width;
        dst.rows = size.height;
      }
    };

    resetMatMemoryStats();
    const scope = createMatScope();
    try {
      const warped = scope.track(new FakeMat(1000, 1400));
      const gray = buildOcrGrayMat(fakeCv, warped, scope, 500, 700);

      // Exatamente as dimensões alvo do processedBlob (alinhamento 1:1 do bbox)
      expect(gray.cols).toBe(500);
      expect(gray.rows).toBe(700);

      scope.release(warped);
      scope.dispose();

      expect(gray.deleted).toBe(true);
      const stats = getMatMemoryStats();
      expect(stats.allocated).toBe(stats.deleted);
      expect(stats.live).toBe(0);
    } finally {
      scope.dispose();
    }
    expect(getMatMemoryStats().live).toBe(0);
  });

  it('buildOcrGrayMat sem resize também libera tudo ao fim do scope (0 cv.Mat vivos)', () => {
    class FakeMat {
      constructor(cols = 0, rows = 0) {
        this.cols = cols;
        this.rows = rows;
        this.deleted = false;
      }
      delete() {
        this.deleted = true;
      }
    }
    const fakeCv = {
      Mat: FakeMat,
      Size: class {
        constructor(w, h) {
          this.width = w;
          this.height = h;
        }
      },
      COLOR_RGBA2GRAY: 7,
      INTER_AREA: 3,
      cvtColor(src, dst) {
        dst.cols = src.cols;
        dst.rows = src.rows;
      },
      resize(_src, dst, size) {
        dst.cols = size.width;
        dst.rows = size.height;
      }
    };

    resetMatMemoryStats();
    const scope = createMatScope();
    try {
      const warped = scope.track(new FakeMat(800, 1000));
      const gray = buildOcrGrayMat(fakeCv, warped, scope, 800, 1000);
      expect(gray.cols).toBe(800);
      expect(gray.rows).toBe(1000);
      scope.release(warped);
      scope.dispose();
      expect(gray.deleted).toBe(true);
    } finally {
      scope.dispose();
    }
    const stats = getMatMemoryStats();
    expect(stats.live).toBe(0);
    expect(stats.allocated).toBe(stats.deleted);
  });
});

describe('documentRepository — persistência OCR, edição separada e busca local', () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterEach(async () => {
    await resetDb();
  });

  it('salva OCR por página, preserva bboxes ao editar texto e indexa busca sem acento', async () => {
    const img = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' });
    const doc = await createDocument({
      title: 'Comprovante',
      pages: [{ id: 'pg_1', originalBlob: img, width: 1000, height: 1400 }]
    });

    const ocrData = {
      lang: 'por',
      text: 'Declaração de Residência',
      editedText: 'Declaração de Residência',
      confidence: 93,
      imageWidth: 1000,
      imageHeight: 1400,
      lines: [{ text: 'Declaração de Residência', confidence: 93, bbox: { x0: 10, y0: 10, x1: 400, y1: 50 } }],
      words: [{ text: 'Declaração', confidence: 95, lineIndex: 0, bbox: { x0: 10, y0: 10, x1: 180, y1: 50 } }]
    };

    await savePagesOcr(doc.id, new Map([['pg_1', ocrData]]));

    // Edita texto separadamente da imagem
    await updatePageEditedOcrText(doc.id, 'pg_1', 'Declaração de Residência — Atenção Especial');

    const bundle = await getDocumentWithPages(doc.id);
    expect(bundle.pages[0].ocrData.editedText).toBe('Declaração de Residência — Atenção Especial');
    // Bboxes originais permanecem preservados para o PDF pesquisável da Fase 4
    expect(bundle.pages[0].ocrData.words).toHaveLength(1);
    expect(bundle.pages[0].ocrData.words[0].bbox).toEqual({ x0: 10, y0: 10, x1: 180, y1: 50 });

    const found = await listDocuments({ query: 'atencao especial' });
    expect(found).toHaveLength(1);
    expect(found[0].id).toBe(doc.id);
  });

  it('ScanSession limpa ocrData.words/lines/dimensões ao rotacionar/re-recortar e recalcula ocrNormalizedText ao excluir página', async () => {
    const img1 = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' });
    const img2 = new Blob([new Uint8Array([5, 6, 7, 8])], { type: 'image/jpeg' });

    const doc = await createDocument({
      title: 'Doc Editável',
      pages: [
        {
          id: 'p1',
          originalBlob: img1,
          processedBlob: img1,
          thumbnailBlob: img1,
          width: 800,
          height: 1000,
          corners: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
            { x: 0, y: 1 }
          ],
          rotation: 0,
          ocrData: {
            lang: 'por',
            text: 'Página Um Mantida',
            editedText: 'Página Um Mantida',
            imageWidth: 800,
            imageHeight: 1000,
            lines: [{ text: 'Página Um Mantida', bbox: { x0: 10, y0: 10, x1: 200, y1: 40 } }],
            words: [{ text: 'Página', lineIndex: 0, bbox: { x0: 10, y0: 10, x1: 100, y1: 40 } }]
          }
        },
        {
          id: 'p2',
          originalBlob: img2,
          processedBlob: img2,
          thumbnailBlob: img2,
          width: 800,
          height: 1000,
          ocrData: {
            lang: 'por',
            text: 'SegredoFantasmaExcluido',
            editedText: 'SegredoFantasmaExcluido',
            imageWidth: 800,
            imageHeight: 1000,
            lines: [],
            words: []
          }
        }
      ]
    });

    expect(await listDocuments({ query: 'segredofantasmaexcluido' })).toHaveLength(1);

    const session = new ScanSession();
    await session.loadFromDocument(doc.id);

    // Rotaciona página 1 e exclui página 2
    session.pages[0].rotation = 90;
    session.removePage(1);
    await session.save();

    // Busca fantasma não pode mais encontrar texto da página excluída
    expect(await listDocuments({ query: 'segredofantasmaexcluido' })).toHaveLength(0);
    expect(await listDocuments({ query: 'pagina um mantida' })).toHaveLength(1);

    // Palavras/linhas/dimensões antigas da página rotacionada foram limpas, mantendo texto para busca/cópia
    const updated = await getDocumentWithPages(doc.id);
    expect(updated.pages).toHaveLength(1);
    expect(updated.pages[0].ocrData.words).toEqual([]);
    expect(updated.pages[0].ocrData.lines).toEqual([]);
    expect(updated.pages[0].ocrData.imageWidth).toBe(0);
    expect(updated.pages[0].ocrData.imageHeight).toBe(0);
    expect(updated.pages[0].ocrData.editedText).toBe('Página Um Mantida');
  });
});

describe('OcrRunner e CameraService — proteção contra vazamento de recursos em cancelamento/erro', () => {
  it('encerra worker tardio se cancel() ocorrer durante createWorker()', async () => {
    let resolveWorkerCreation;
    const terminateSpy = vi.fn(async () => {});

    vi.doMock('tesseract.js', () => ({
      OEM: { LSTM_ONLY: 1 },
      createWorker: () =>
        new Promise((resolve) => {
          resolveWorkerCreation = resolve;
        })
    }));

    try {
      const statsBefore = getOcrWorkerStats();
      const runner = new OcrRunner();
      const pageBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
      const runPromise = runner.runSequential([{ id: 'p1', processedBlob: pageBlob, width: 100, height: 100 }]);

      // Aguarda entrar em createWorker()
      await vi.waitFor(() => {
        expect(typeof resolveWorkerCreation).toBe('function');
      });

      // Cancela ANTES de createWorker resolver
      await runner.cancel();
      await expect(runPromise).rejects.toMatchObject({ code: 'OCR_CANCELLED' });

      // Quando createWorker finalmente resolve depois do cancel(), terminate() deve ser chamado imediatamente
      resolveWorkerCreation({ terminate: terminateSpy, recognize: vi.fn() });
      await vi.waitFor(() => {
        expect(terminateSpy).toHaveBeenCalledTimes(1);
      });

      const statsAfter = getOcrWorkerStats();
      expect(statsAfter.live).toBe(statsBefore.live);
    } finally {
      vi.doUnmock('tesseract.js');
      vi.resetModules();
    }
  });

  it('CameraService.start() chama stop() e encerra tracks se o vídeo emitir erro em loadedmetadata', async () => {
    const stopTrackSpy = vi.fn();
    const origNavigator = globalThis.navigator;
    const origDocument = globalThis.document;

    const listeners = new Map();
    const fakeVideoEl = {
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
      srcObject: null,
      setAttribute: vi.fn(),
      pause: vi.fn(),
      addEventListener: (evt, fn) => listeners.set(evt, fn),
      removeEventListener: (evt) => listeners.delete(evt)
    };

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: vi.fn(async () => ({
            getTracks: () => [{ stop: stopTrackSpy }]
          }))
        }
      }
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }
    });

    try {
      const cam = new CameraService();
      const startPromise = cam.start(fakeVideoEl);
      await vi.waitFor(() => {
        expect(listeners.has('error')).toBe(true);
      });
      listeners.get('error')();

      await expect(startPromise).rejects.toThrow(/vídeo da câmera/i);
      expect(stopTrackSpy).toHaveBeenCalledTimes(1);
      expect(cam.stream).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNavigator });
      Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument });
    }
  });
});
