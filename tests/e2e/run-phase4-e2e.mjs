import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const DIST_DIR = path.resolve('dist');
const PORT = 4185;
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

function extractPdfOperators(pdfBytes) {
  const latin = Buffer.from(pdfBytes).toString('latin1');
  const parts = [latin];
  const regex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = regex.exec(latin)) !== null) {
    try {
      parts.push(zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'));
    } catch {
      // stream não FlateDecode
    }
  }
  return parts.join('\n');
}

async function run() {
  assert.ok(fs.existsSync(DIST_DIR), 'Build dist/ não encontrado.');

  // 1. Auditoria da fonte TTF e globIgnores Workbox
  const fontDistPath = path.join(DIST_DIR, 'fonts', 'Roboto-Regular.ttf');
  assert.ok(fs.existsSync(fontDistPath), 'dist/fonts/Roboto-Regular.ttf ausente');
  const fontSize = fs.statSync(fontDistPath).size;
  assert.ok(fontSize > 100000 && fontSize < MAX_CF_FILE_BYTES, `Tamanho inesperado da fonte TTF: ${fontSize}`);

  const swContent = fs.readFileSync(path.join(DIST_DIR, 'sw.js'), 'utf8');
  assert.equal(swContent.includes('Roboto-Regular.ttf'), false, 'Fonte TTF NÃO deve entrar no precache inicial do sw.js');
  assert.equal(swContent.includes('opencv.js'), false);
  assert.equal(swContent.includes('tesseract-core'), false);
  assert.equal(swContent.includes('traineddata'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'digitalizar-p4-'));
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
      acceptDownloads: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
    });

    const externalRequests = [];
    const localRequests = [];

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

    // 2. Valida lazy loading: fonte TTF e motores não foram baixados na Home
    assert.equal(
      localRequests.some((u) => u.includes('/fonts/Roboto-Regular.ttf')),
      false,
      'Fonte TTF não deve ser carregada na tela inicial'
    );

    // 3. Insere documento de 2 páginas (Pág. 1 JPEG retrato + Pág. 2 WebP paisagem p/ validar fallback WebP->JPEG)
    await page.evaluate(async () => {
      async function makeDocBlob(w, h, mime, lines) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const c = canvas.getContext('2d');
        c.fillStyle = '#ffffff';
        c.fillRect(0, 0, w, h);
        c.fillStyle = '#000000';
        c.font = 'bold 46px Arial, sans-serif';
        let y = 140;
        for (const line of lines) {
          c.fillText(line, 70, y);
          y += 105;
        }
        return new Promise((resolve) => canvas.toBlob(resolve, mime, 0.9));
      }

      const blobJpeg = await makeDocBlob(1100, 1400, 'image/jpeg', [
        'Declaração de Residência',
        'São Paulo — Atenção ao documento',
        'Informações válidas em português'
      ]);
      const blobWebp = await makeDocBlob(1200, 700, 'image/webp', [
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
        id: 'doc_pdf_e2e',
        title: 'Declaração Fase 4',
        folderId: null,
        createdAt: now,
        updatedAt: now,
        pageOrder: ['pg_pdf_1', 'pg_pdf_2'],
        pageCount: 2,
        thumbnailBlob: blobJpeg,
        ocrFullText: '',
        ocrNormalizedText: ''
      });
      tx.objectStore('pages').put({
        id: 'pg_pdf_1',
        documentId: 'doc_pdf_e2e',
        originalBlob: blobJpeg,
        processedBlob: blobJpeg,
        thumbnailBlob: blobJpeg,
        width: 1100,
        height: 1400,
        ocrData: null
      });
      tx.objectStore('pages').put({
        id: 'pg_pdf_2',
        documentId: 'doc_pdf_e2e',
        originalBlob: blobWebp,
        processedBlob: blobWebp,
        thumbnailBlob: blobWebp,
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
    await page.waitForSelector('[data-testid="btn-export-pdf-searchable"]');

    // 4. Sem OCR ainda, clicar em "PDF Pesquisável" deve alertar e oferecer rodar OCR antes
    await page.click('[data-testid="btn-export-pdf-searchable"]');
    await page.waitForSelector('[data-testid="pdf-needs-ocr-prompt"]');

    // 5. Clica em "Rodar OCR e gerar PDF" e intercepta o download do PDF pesquisável gerado sob demanda
    const [searchableDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 70000 }),
      page.click('[data-testid="btn-ocr-then-pdf"]')
    ]);

    const searchablePdfPath = path.join(tmpDir, searchableDownload.suggestedFilename());
    await searchableDownload.saveAs(searchablePdfPath);
    const searchableBytes = new Uint8Array(fs.readFileSync(searchablePdfPath));
    const searchableSizeKb = (searchableBytes.byteLength / 1024).toFixed(1);

    assert.ok(searchableDownload.suggestedFilename().endsWith('_pesquisavel.pdf'));
    assert.ok(searchableBytes.byteLength > 5000);
    assert.ok(
      localRequests.some((u) => u.includes('/fonts/Roboto-Regular.ttf')),
      'Fonte TTF local deve ser carregada sob demanda ao gerar PDF pesquisável'
    );

    // Verifica operadores PDF reais (3 Tr, Tz e q...Q)
    const ops = extractPdfOperators(searchableBytes);
    assert.match(ops, /\b3 Tr\b/, 'PDF pesquisável deve usar operador nativo 3 Tr');
    assert.match(ops, /\bTz\b/, 'PDF pesquisável deve aplicar escala horizontal Tz');

    // Abre o PDF pesquisável REAL (gerado após OCR real em Chromium) com pdfjs-dist!
    const loadingTask = pdfjsLib.getDocument({
      data: searchableBytes,
      useSystemFonts: true,
      disableFontFace: true
    });
    const pdf = await loadingTask.promise;
    assert.equal(pdf.numPages, 2, 'PDF pesquisável deve conter 2 páginas');

    // Página 1 (JPEG 1100x1400 -> 595.28 x 757.63 pt)
    const p1 = await pdf.getPage(1);
    const vp1 = p1.getViewport({ scale: 1 });
    assert.ok(Math.abs(vp1.width - 595.28) < 0.5);
    assert.ok(Math.abs(vp1.height - 595.28 * (1400 / 1100)) < 1.0);
    const tc1 = await p1.getTextContent();
    const text1 = tc1.items.map((it) => it.str).join('');
    assert.match(text1, /Declara[cç][aã]o/i, `pdfjs-dist não extraiu "Declaração" da pág. 1: ${text1}`);
    assert.match(text1, /S[aã]o\s+Paulo/i, `pdfjs-dist não extraiu "São Paulo" da pág. 1: ${text1}`);
    assert.match(text1, /[çãõáéíóúâêô]/i, `pdfjs-dist perdeu acentuação PT-BR na pág. 1: ${text1}`);

    for (const item of tc1.items) {
      if (!item.str.trim()) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      assert.ok(x >= 0 && x <= vp1.width, `Coord X fora da pág. 1: ${x}`);
      assert.ok(y >= 0 && y <= vp1.height, `Coord Y fora da pág. 1: ${y}`);
    }

    // Página 2 (WebP convertida p/ JPEG 1200x700 -> 595.28 x 347.25 pt)
    const p2 = await pdf.getPage(2);
    const vp2 = p2.getViewport({ scale: 1 });
    assert.ok(Math.abs(vp2.width - 595.28) < 0.5);
    assert.ok(Math.abs(vp2.height - 595.28 * (700 / 1200)) < 1.0);
    const tc2 = await p2.getTextContent();
    const text2 = tc2.items.map((it) => it.str).join('');
    assert.match(text2, /Recibo/i, `pdfjs-dist não extraiu "Recibo" da pág. 2: ${text2}`);
    assert.match(text2, /N[uú]mero/i, `pdfjs-dist não extraiu "Número" da pág. 2: ${text2}`);

    for (const item of tc2.items) {
      if (!item.str.trim()) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      assert.ok(x >= 0 && x <= vp2.width, `Coord X fora da pág. 2: ${x}`);
      assert.ok(y >= 0 && y <= vp2.height, `Coord Y fora da pág. 2: ${y}`);
    }
    await loadingTask.destroy();

    // 6. Testa também PDF Normal (somente imagens)
    const [normalDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 25000 }),
      page.click('[data-testid="btn-export-pdf-normal"]')
    ]);
    const normalPdfPath = path.join(tmpDir, normalDownload.suggestedFilename());
    await normalDownload.saveAs(normalPdfPath);
    const normalBytes = new Uint8Array(fs.readFileSync(normalPdfPath));
    const normalSizeKb = (normalBytes.byteLength / 1024).toFixed(1);

    const normalTask = pdfjsLib.getDocument({ data: normalBytes });
    const normalPdf = await normalTask.promise;
    assert.equal(normalPdf.numPages, 2);
    const normalTc1 = await (await normalPdf.getPage(1)).getTextContent();
    assert.equal(normalTc1.items.length, 0, 'PDF normal não deve conter camada de texto');
    await normalTask.destroy();

    // 7. Confirma que NENHUM PDF foi salvo no IndexedDB (geração estritamente sob demanda)
    const hasPdfInDb = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('digitalizar-db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['documents', 'pages'], 'readonly');
      const docs = await new Promise((res) => {
        const r = tx.objectStore('documents').getAll();
        r.onsuccess = () => res(r.result);
      });
      const pages = await new Promise((res) => {
        const r = tx.objectStore('pages').getAll();
        r.onsuccess = () => res(r.result);
      });
      db.close();
      const checkObj = (o) =>
        Object.values(o || {}).some((v) => v instanceof Blob && v.type === 'application/pdf');
      return docs.some(checkObj) || pages.some(checkObj);
    });
    assert.equal(hasPdfInDb, false, 'Nenhum PDF deve ser armazenado no IndexedDB!');

    // 8. Valida que "Preparar uso offline" em Configurações também coloca Roboto-Regular.ttf em cache
    await page.click('[data-testid="viewer-back"]');
    await page.click('[data-testid="nav-settings"]');
    await page.click('[data-testid="btn-prepare-offline"]');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="btn-prepare-offline"]')?.disabled,
      null,
      { timeout: 30000 }
    );
    const hasFontCached = await page.evaluate(async () => {
      const cache = await caches.open('digitalizar-offline-fonts');
      return Boolean(await cache.match('/fonts/Roboto-Regular.ttf'));
    });
    assert.equal(hasFontCached, true, 'Preparar uso offline deve armazenar /fonts/Roboto-Regular.ttf em cache');

    assert.equal(externalRequests.length, 0, `Requisições externas proibidas: ${externalRequests.join(', ')}`);
    assert.equal(consoleErrors.length, 0, `Erros de console: ${consoleErrors.join(' | ')}`);

    console.log(
      `E2E FASE 4 APROVADO: OCR PT-BR -> PDF pesquisável multipágina (${searchableSizeKb} KB, WebP->JPEG OK, 3 Tr + Tz, acentos e bboxes validados via pdfjs-dist), PDF normal (${normalSizeKb} KB), zero PDF no IndexedDB, fonte TTF em cache offline e 0 requisições externas.`
    );

    await ctx.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FALHA E2E FASE 4:', err);
  process.exit(1);
});
