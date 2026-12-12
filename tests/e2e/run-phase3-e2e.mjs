import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist');
const PORT = 4183;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MAX_CF_FILE_BYTES = 25 * 1024 * 1024;

function findChrome() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (!fs.existsSync(base)) return undefined;
  const dirs = fs
    .readdirSync(base)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const d of dirs) {
    const exe = path.join(base, d, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // aguarda
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Servidor preview não respondeu em ${url}`);
}

async function run() {
  assert.ok(fs.existsSync(DIST_DIR), 'Build dist/ não encontrado.');

  // 1. Auditoria de ativos self-hosted (Tesseract v7 + tessdata_fast) e globIgnores Workbox
  const expectedFiles = [
    'tesseract/worker.min.js',
    'tesseract/tesseract-core-lstm.wasm.js',
    'tesseract/tesseract-core-simd-lstm.wasm.js',
    'tesseract/tesseract-core-relaxedsimd-lstm.wasm.js',
    'models/v2/por.traineddata.gz',
    'models/v2/eng.traineddata.gz'
  ];

  for (const rel of expectedFiles) {
    const full = path.join(DIST_DIR, rel);
    assert.ok(fs.existsSync(full), `Ativo obrigatório ausente em dist/: ${rel}`);
    const size = fs.statSync(full).size;
    assert.ok(size > 10000 && size < MAX_CF_FILE_BYTES, `Tamanho inválido em ${rel}: ${size} B`);
  }

  const swContent = fs.readFileSync(path.join(DIST_DIR, 'sw.js'), 'utf8');
  assert.equal(swContent.includes('opencv.js'), false, 'opencv.js não pode estar no precache inicial');
  assert.equal(swContent.includes('worker.min.js'), false, 'tesseract/ não pode estar no precache inicial');
  assert.equal(swContent.includes('tesseract-core'), false, 'tesseract-core não pode estar no precache inicial');
  assert.equal(swContent.includes('traineddata'), false, 'models/ não pode estar no precache inicial');

  const viteBin = path.resolve('node_modules/vite/bin/vite.js');
  const server = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { stdio: 'pipe' }
  );

  let browser;
  try {
    await waitForServer(BASE_URL);
    const executablePath = findChrome();
    browser = await chromium.launch({ executablePath });

    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
    });

    const externalRequests = [];
    const localRequests = [];

    // Bloqueia terminantemente qualquer requisição a domínios externos
    await ctx.route('**/*', (route) => {
      const url = route.request().url();
      if (!url.startsWith(BASE_URL) && !url.startsWith('blob:') && !url.startsWith('data:')) {
        externalRequests.push(url);
        return route.abort();
      }
      localRequests.push(url);
      return route.continue();
    });

    const page = await ctx.newPage();
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    // 2. Valida lazy loading: nenhum ativo pesado carregado na Home
    assert.equal(
      localRequests.some((u) => u.includes('/tesseract/') || u.includes('/models/') || u.includes('/opencv/')),
      false,
      'Home não deve carregar OpenCV, Tesseract nem modelos OCR na abertura'
    );

    // 3. Cria documento multipágina (2 páginas com texto nítido em português acentuado) no IndexedDB
    await page.evaluate(async () => {
      async function makeDocBlob(lines) {
        const canvas = document.createElement('canvas');
        canvas.width = 1200;
        canvas.height = 700;
        const ctx2d = canvas.getContext('2d');
        ctx2d.fillStyle = '#ffffff';
        ctx2d.fillRect(0, 0, canvas.width, canvas.height);
        ctx2d.fillStyle = '#000000';
        ctx2d.font = 'bold 48px Arial, sans-serif';
        let y = 140;
        for (const line of lines) {
          ctx2d.fillText(line, 80, y);
          y += 110;
        }
        return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      }

      const blob1 = await makeDocBlob([
        'Declaração de Residência',
        'São Paulo — Atenção ao documento',
        'Informações válidas para emissão'
      ]);
      const blob2 = await makeDocBlob([
        'Recibo de Pagamento',
        'Número 42 — Comunicação oficial'
      ]);

      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('digitalizar-db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

      const now = Date.now();
      const tx = db.transaction(['documents', 'pages'], 'readwrite');
      tx.objectStore('documents').put({
        id: 'doc_ocr_e2e',
        title: 'Teste OCR Português',
        folderId: null,
        createdAt: now,
        updatedAt: now,
        pageOrder: ['pg_ocr_1', 'pg_ocr_2'],
        pageCount: 2,
        thumbnailBlob: blob1,
        ocrFullText: '',
        ocrNormalizedText: ''
      });
      tx.objectStore('pages').put({
        id: 'pg_ocr_1',
        documentId: 'doc_ocr_e2e',
        originalBlob: blob1,
        processedBlob: blob1,
        thumbnailBlob: blob1,
        width: 1200,
        height: 700,
        ocrData: null
      });
      tx.objectStore('pages').put({
        id: 'pg_ocr_2',
        documentId: 'doc_ocr_e2e',
        originalBlob: blob2,
        processedBlob: blob2,
        thumbnailBlob: blob2,
        width: 1200,
        height: 700,
        ocrData: null
      });

      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });

    await page.reload({ waitUntil: 'networkidle' });
    await page.click('[data-testid="doc-card"]');
    // v1.1: OCR fica na aba "Texto OCR" (a imagem da página abre primeiro, na aba "Páginas")
    await page.click('[data-testid="viewer-tab-ocr"]');
    await page.waitForSelector('[data-testid="btn-run-ocr"]');

    // 4. Executa OCR sequencial 100% local (rede externa bloqueada)
    await page.click('[data-testid="btn-run-ocr"]');
    await page.waitForSelector('[data-testid="ocr-progress"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="ocr-summary"]', { timeout: 60000 });

    // Verifica que apenas arquivos locais foram baixados (worker + 1 variante WASM + por.traineddata.gz)
    assert.ok(localRequests.some((u) => u.includes('/tesseract/worker.min.js')), 'worker.min.js local não foi usado');
    const wasmCoresFetched = new Set(
      localRequests.filter((u) => u.includes('/tesseract/tesseract-core') && u.endsWith('-lstm.wasm.js'))
    );
    assert.equal(wasmCoresFetched.size, 1, `Esperava apenas 1 core WASM single-thread, baixou: ${[...wasmCoresFetched].join(', ')}`);
    assert.ok(localRequests.some((u) => u.includes('/models/v2/por.traineddata.gz')), 'por.traineddata.gz local não foi usado');
    assert.equal(
      localRequests.some((u) => u.includes('/models/v2/eng.traineddata.gz')),
      false,
      'eng.traineddata.gz não deveria ser baixado quando idioma é apenas por'
    );

    const textPage1 = await page.inputValue('[data-testid="ocr-textarea-0"]');
    const textPage2 = await page.inputValue('[data-testid="ocr-textarea-1"]');

    // Valida reconhecimento real de palavras em português com acentuação
    assert.match(textPage1, /Declara[cç][aã]o/i, `Texto Pág. 1 não reconheceu "Declaração": ${textPage1}`);
    assert.match(textPage1, /S[aã]o\s+Paulo/i, `Texto Pág. 1 não reconheceu "São Paulo": ${textPage1}`);
    assert.match(textPage1, /Aten[cç][aã]o/i, `Texto Pág. 1 não reconheceu "Atenção": ${textPage1}`);
    assert.match(textPage1, /[çãõáéíóúâêô]/i, `Texto Pág. 1 deveria preservar acentos em português: ${textPage1}`);
    assert.match(textPage2, /Recibo/i, `Texto Pág. 2 não reconheceu "Recibo": ${textPage2}`);
    assert.match(textPage2, /N[uú]mero/i, `Texto Pág. 2 não reconheceu "Número": ${textPage2}`);

    // 5. Audita coordenadas bbox no IndexedDB (obrigatórias para PDF pesquisável na Fase 4)
    const ocrDbAudit = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('digitalizar-db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction('pages', 'readonly');
      const pages = await new Promise((res, rej) => {
        const r = tx.objectStore('pages').getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      db.close();

      return pages.map((p) => {
        const d = p.ocrData;
        const words = d?.words || [];
        const allValidBboxes = words.every(
          (w) =>
            w.bbox &&
            w.bbox.x0 >= 0 &&
            w.bbox.y0 >= 0 &&
            w.bbox.x1 > w.bbox.x0 &&
            w.bbox.y1 > w.bbox.y0 &&
            w.bbox.x1 <= d.imageWidth &&
            w.bbox.y1 <= d.imageHeight
        );
        return {
          id: p.id,
          lang: d?.lang,
          imageWidth: d?.imageWidth,
          imageHeight: d?.imageHeight,
          wordsCount: words.length,
          linesCount: d?.lines?.length || 0,
          allValidBboxes
        };
      });
    });

    assert.equal(ocrDbAudit.length, 2);
    for (const item of ocrDbAudit) {
      assert.equal(item.lang, 'por');
      assert.equal(item.imageWidth, 1200);
      assert.equal(item.imageHeight, 700);
      assert.ok(item.wordsCount >= 4, `Poucas palavras extraídas em ${item.id}: ${item.wordsCount}`);
      assert.ok(item.linesCount >= 2, `Poucas linhas extraídas em ${item.id}: ${item.linesCount}`);
      assert.equal(item.allValidBboxes, true, `Coordenadas bbox inválidas em ${item.id}`);
    }

    // 6. Testa edição separada do texto e busca local na Home
    await page.fill('[data-testid="ocr-textarea-0"]', `${textPage1}\nProtocoloFamília2026`);
    await page.click('[data-testid="btn-save-ocr-text-0"]');
    await page.click('[data-testid="viewer-back"]');

    await page.fill('[data-testid="home-search"]', 'protocolofamilia2026');
    assert.equal(await page.locator('[data-testid="doc-card"]').count(), 1, 'Busca local deve encontrar texto OCR editado sem acento');

    // 7. Testa seletor de idioma e preparação manual de cache offline em Configurações
    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="ocr-lang-card"]');
    await page.click('[data-testid="btn-prepare-offline"]');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="btn-prepare-offline"]')?.disabled,
      null,
      { timeout: 30000 }
    );

    const cacheAudit = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (const req of keys) urls.push(new URL(req.url).pathname);
      }
      return urls;
    });

    assert.ok(cacheAudit.includes('/opencv/opencv.js'), 'Cache offline deve conter /opencv/opencv.js');
    assert.ok(cacheAudit.includes('/tesseract/worker.min.js'), 'Cache offline deve conter /tesseract/worker.min.js');
    const cachedWasmCores = cacheAudit.filter((p) => p.startsWith('/tesseract/tesseract-core'));
    assert.equal(cachedWasmCores.length, 1, `Cache offline deve conter apenas 1 core WASM, achou: ${cachedWasmCores.join(', ')}`);
    assert.ok(cacheAudit.includes('/models/v2/por.traineddata.gz'), 'Cache offline deve conter por.traineddata.gz');
    assert.equal(cacheAudit.includes('/models/v2/eng.traineddata.gz'), false, 'Cache offline não deve baixar eng quando desativado');

    // Alterna para por+eng nas Configurações (a seleção só é aplicada após o download do modelo eng)
    await page.click('[data-testid="ocr-lang-por-eng"]');
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="ocr-lang-por-eng"]')?.getAttribute('aria-pressed') === 'true',
      null,
      { timeout: 30000 }
    );
    assert.equal(await page.getAttribute('[data-testid="ocr-lang-por-eng"]', 'aria-pressed'), 'true');

    assert.equal(externalRequests.length, 0, `Requisições externas proibidas: ${externalRequests.join(', ')}`);
    assert.equal(consoleErrors.length, 0, `Erros de console: ${consoleErrors.join(' | ')}`);

    console.log(
      `E2E FASE 3 APROVADO: OCR local PT-BR sequencial (2 págs., ${ocrDbAudit[0].wordsCount + ocrDbAudit[1].wordsCount} palavras c/ bbox válidos e acentuação íntegra), 1 único core WASM single-thread (${[...wasmCoresFetched][0].split('/').pop()}), edição separada + busca, cache offline seletivo e 0 requisições externas.`
    );

    await ctx.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

run().catch((err) => {
  console.error('FALHA E2E FASE 3:', err);
  process.exit(1);
});
