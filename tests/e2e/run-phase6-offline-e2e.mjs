import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const DIST_DIR = path.resolve('dist');
const PORT = 4189;
const BASE_URL = `http://127.0.0.1:${PORT}`;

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
      // não FlateDecode
    }
  }
  return parts.join('\n');
}

async function createPortugueseDocumentPhoto(page, filePath) {
  const base64 = await page.evaluate(() => {
    const w = 1600;
    const h = 1200;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    // Mesa escura ao redor para testar detecção OpenCV dos 4 cantos
    ctx.fillStyle = '#14181f';
    ctx.fillRect(0, 0, w, h);

    // Folha branca nítida
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(140, 100, 1320, 1000);

    // Texto grande e nítido em português com acentuação
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 58px Arial, sans-serif';
    ctx.fillText('Declaração de Residência', 220, 320);
    ctx.fillText('São Paulo — Atenção', 220, 480);
    ctx.fillText('Número 2026 — Modo Avião', 220, 640);

    return canvas.toDataURL('image/jpeg', 0.94).split(',')[1];
  });
  fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
}

async function run() {
  assert.ok(fs.existsSync(DIST_DIR), 'Build dist/ não encontrado.');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'digitalizar-p6-'));
  const testPhotoPath = path.join(tmpDir, 'doc-offline-ptbr.jpg');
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
    await ctx.route('**/*', (route) => {
      const url = route.request().url();
      if (!url.startsWith(BASE_URL) && !url.startsWith('blob:') && !url.startsWith('data:')) {
        externalRequests.push(url);
        return route.abort();
      }
      return route.continue();
    });

    const page = await ctx.newPage();
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    // =========================================================================
    // ETAPA A (ONLINE): Carrega App Shell, aguarda SW ativo e clica "Preparar uso offline"
    // =========================================================================
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    // Aguarda o Service Worker instalar e assumir controle da página
    await page.waitForFunction(
      async () => {
        if (!('serviceWorker' in navigator)) return false;
        const reg = await navigator.serviceWorker.ready;
        return Boolean(reg.active && navigator.serviceWorker.controller);
      },
      null,
      { timeout: 15000 }
    );

    // Gera foto de teste em disco (antes de entrar em modo avião)
    await createPortugueseDocumentPhoto(page, testPhotoPath);

    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="btn-prepare-offline"]');
    await page.click('[data-testid="btn-prepare-offline"]');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="btn-prepare-offline"]')?.disabled,
      null,
      { timeout: 45000 }
    );

    // Audita que TODOS os ativos e chunks dinâmicos (lazy-*) foram gravados no Cache Storage
    const cachedPaths = await page.evaluate(async () => {
      const names = await caches.keys();
      const paths = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (const req of keys) paths.push(new URL(req.url).pathname);
      }
      return paths;
    });

    assert.ok(cachedPaths.includes('/opencv/opencv.js'), 'OpenCV não está em cache');
    assert.ok(cachedPaths.includes('/tesseract/worker.min.js'), 'Tesseract worker não está em cache');
    assert.ok(cachedPaths.some((p) => p.startsWith('/tesseract/tesseract-core')), 'Core WASM single-thread não está em cache');
    assert.ok(cachedPaths.includes('/models/v2/por.traineddata.gz'), 'Modelo por.traineddata.gz não está em cache');
    assert.ok(cachedPaths.includes('/fonts/Roboto-Regular.ttf'), 'Fonte Roboto-Regular.ttf não está em cache');
    assert.ok(cachedPaths.some((p) => p.includes('/assets/lazy-pdflib')), 'Chunk lazy-pdflib não está em cache');
    assert.ok(cachedPaths.some((p) => p.includes('/assets/lazy-fontkit')), 'Chunk lazy-fontkit não está em cache');
    assert.ok(cachedPaths.some((p) => p.includes('/assets/lazy-fflate')), 'Chunk lazy-fflate não está em cache');
    assert.ok(cachedPaths.some((p) => p.includes('/assets/lazy-tesseract')), 'Chunk lazy-tesseract não está em cache');

    // =========================================================================
    // ETAPA B (MODO AVIÃO REAL): ctx.setOffline(true) + RELOAD JÁ OFFLINE!
    // =========================================================================
    await ctx.setOffline(true);
    assert.equal(await page.evaluate(() => navigator.onLine), false, 'Navegador deveria estar em modo offline');

    // 1) App Shell carregado integralmente pelo Service Worker após reload OFFLINE
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-testid="btn-scan"]', { timeout: 15000 });
    assert.equal((await page.textContent('[data-testid="app-footer"]'))?.trim(), 'Copyright © 2026 Jhamad');

    // 2) OpenCV OFFLINE: importa imagem, detecta 4 cantos, aplica warpPerspective + filtro e salva
    await page.setInputFiles('[data-testid="home-gallery-input"]', testPhotoPath);
    await page.waitForSelector('[data-testid="crop-workspace"]', { timeout: 30000 });
    await page.click('[data-testid="btn-apply-crop"]');
    await page.waitForSelector('[data-testid="enhance-preview-img"]', { timeout: 25000 });

    // Aplica filtro extra offline para exercitar processamento completo
    await page.click('[data-testid="filter-grayscale"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="filter-grayscale"]')?.classList.contains('chip--active'),
      null,
      { timeout: 15000 }
    );
    await page.click('[data-testid="filter-optimized"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="filter-optimized"]')?.classList.contains('chip--active'),
      null,
      { timeout: 15000 }
    );

    await page.fill('[data-testid="editor-doc-title"]', 'Documento Modo Avião');
    await page.click('[data-testid="btn-save-doc"]');
    await page.waitForSelector('[data-testid="viewer-title"]', { timeout: 25000 });

    // 3) + 4) OCR PT-BR em Web Worker + Geração de PDF Pesquisável 100% OFFLINE
    await page.click('[data-testid="btn-export-pdf-searchable"]');
    await page.waitForSelector('[data-testid="btn-ocr-then-pdf"]');

    const [offlinePdfDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 70000 }),
      page.click('[data-testid="btn-ocr-then-pdf"]')
    ]);

    const offlinePdfPath = path.join(tmpDir, offlinePdfDownload.suggestedFilename());
    await offlinePdfDownload.saveAs(offlinePdfPath);
    const pdfBytes = new Uint8Array(fs.readFileSync(offlinePdfPath));
    const pdfSizeKb = (pdfBytes.byteLength / 1024).toFixed(1);

    // Valida PDF gerado 100% OFFLINE com pdfjs-dist (acentuação PT-BR + 3 Tr + Tz + coordenadas)
    const pdfOps = extractPdfOperators(pdfBytes);
    assert.match(pdfOps, /\b3 Tr\b/, 'PDF offline deve usar operador 3 Tr');
    assert.match(pdfOps, /\bTz\b/, 'PDF offline deve usar escala horizontal Tz');

    const loadingTask = pdfjsLib.getDocument({
      data: pdfBytes,
      useSystemFonts: true,
      disableFontFace: true
    });
    const pdfDoc = await loadingTask.promise;
    assert.equal(pdfDoc.numPages, 1);
    const p1 = await pdfDoc.getPage(1);
    const vp1 = p1.getViewport({ scale: 1 });
    const tc1 = await p1.getTextContent();
    const extractedOffline = tc1.items.map((it) => it.str).join('');
    assert.match(extractedOffline, /Declara[cç][aã]o/i, `Texto offline sem "Declaração": ${extractedOffline}`);
    assert.match(extractedOffline, /S[aã]o\s+Paulo/i, `Texto offline sem "São Paulo": ${extractedOffline}`);
    assert.match(extractedOffline, /[çãõáéíóúâêô]/i, `PDF offline perdeu acentuação PT-BR: ${extractedOffline}`);

    for (const item of tc1.items) {
      if (!item.str.trim()) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      assert.ok(x >= 0 && x <= vp1.width, `Coord X inválida no PDF offline: ${x}`);
      assert.ok(y >= 0 && y <= vp1.height, `Coord Y inválida no PDF offline: ${y}`);
    }
    await loadingTask.destroy();

    // 5) Exportação e Restauração de Backup .zip 100% OFFLINE (lazy-fflate vindo do cache)
    await page.click('[data-testid="viewer-back"]');
    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="btn-export-backup"]');

    const [offlineZipDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      page.click('[data-testid="btn-export-backup"]')
    ]);
    const offlineZipPath = path.join(tmpDir, offlineZipDownload.suggestedFilename());
    await offlineZipDownload.saveAs(offlineZipPath);
    const zipSizeKb = (fs.statSync(offlineZipPath).size / 1024).toFixed(1);

    // Exclui documento offline e restaura do .zip offline
    await page.click('[data-testid="settings-back"]');
    await page.click('[data-testid="doc-card"]');
    await page.click('[data-testid="viewer-delete"]');
    await page.waitForSelector('[data-testid="empty-docs"]');

    await page.click('[data-testid="nav-settings"]');
    await page.setInputFiles('[data-testid="restore-backup-input"]', offlineZipPath);
    await page.waitForSelector('[data-testid="backup-status"]', { timeout: 20000 });

    // Recarrega novamente AINDA EM MODO AVIÃO e valida busca OCR no documento restaurado
    await page.click('[data-testid="settings-back"]');
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-testid="doc-card"]', { timeout: 15000 });
    await page.fill('[data-testid="home-search"]', 'sao paulo');
    assert.equal(await page.locator('[data-testid="doc-card"]').count(), 1, 'Busca OCR offline deve encontrar documento restaurado');

    // =========================================================================
    // ETAPA C: AUDITORIA FINAL DE MEMÓRIA (cv.Mat, ObjectURL e Workers OCR)
    // =========================================================================
    // Re-executa uma navegação para Configurações (0 miniaturas na tela) para auditar 0 ObjectURLs vivas
    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="offline-cache-card"]');

    // Como fizemos reload após o OCR/OpenCV, verificamos o estado de ObjectURLs (0 vazados ao sair da Home)
    const urlStatsAfterReload = await page.evaluate(() =>
      typeof window.__digitalizarUrlStats === 'function' ? window.__digitalizarUrlStats() : null
    );
    assert.ok(urlStatsAfterReload && urlStatsAfterReload.created > 0, `ObjectURL stats inválidos: ${JSON.stringify(urlStatsAfterReload)}`);
    assert.equal(urlStatsAfterReload.live, 0, `VAZAMENTO DE ObjectURL DETECTADO: ${JSON.stringify(urlStatsAfterReload)}`);

    // Re-executa uma rodada rápida de OpenCV + OCR offline sem reload para auditar cv.Mat e Worker OCR juntos
    await page.click('[data-testid="settings-back"]');
    await page.click('[data-testid="doc-card"]');
    await page.click('[data-testid="viewer-edit-pages"]');
    await page.waitForSelector('[data-testid="filter-bw"]');
    await page.click('[data-testid="filter-bw"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="filter-bw"]')?.classList.contains('chip--active'),
      null,
      { timeout: 15000 }
    );
    await page.click('[data-testid="btn-save-doc"]');
    // v1.1: botão de OCR fica na aba "Texto OCR"
    await page.click('[data-testid="viewer-tab-ocr"]');
    await page.waitForSelector('[data-testid="btn-run-ocr"]', { timeout: 20000 });
    await page.click('[data-testid="btn-run-ocr"]');
    await page.waitForSelector('[data-testid="ocr-progress"]', { timeout: 15000 });
    await page.locator('[data-testid="ocr-progress"]').waitFor({ state: 'detached', timeout: 60000 });
    await page.waitForSelector('[data-testid="ocr-summary"]', { timeout: 10000 });
    await page.click('[data-testid="viewer-back"]');
    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="storage-card"]');

    const finalAudit = await page.evaluate(() => ({
      mat: typeof window.__digitalizarMatStats === 'function' ? window.__digitalizarMatStats() : null,
      ocr: typeof window.__digitalizarOcrStats === 'function' ? window.__digitalizarOcrStats() : null,
      urls: typeof window.__digitalizarUrlStats === 'function' ? window.__digitalizarUrlStats() : null
    }));

    assert.ok(finalAudit.mat && finalAudit.mat.allocated >= 5, `Esperava alocações cv.Mat: ${JSON.stringify(finalAudit.mat)}`);
    assert.equal(finalAudit.mat.live, 0, `Vazamento cv.Mat: ${JSON.stringify(finalAudit.mat)}`);
    assert.ok(finalAudit.ocr && finalAudit.ocr.spawned >= 1, `Esperava worker OCR criado: ${JSON.stringify(finalAudit.ocr)}`);
    assert.equal(finalAudit.ocr.live, 0, `Worker OCR órfão detectado: ${JSON.stringify(finalAudit.ocr)}`);
    assert.ok(finalAudit.urls && finalAudit.urls.created > 0);
    assert.equal(finalAudit.urls.live, 0, `ObjectURL vazado: ${JSON.stringify(finalAudit.urls)}`);

    assert.equal(externalRequests.length, 0, `Requisições externas proibidas: ${externalRequests.join(', ')}`);
    assert.equal(consoleErrors.length, 0, `Erros de console: ${consoleErrors.join(' | ')}`);

    console.log(
      `E2E FASE 6 (MODO AVIÃO REAL) APROVADO: reload offline SW OK, OpenCV OK (${finalAudit.mat.allocated}/${finalAudit.mat.deleted} cv.Mat, 0 vazados), OCR PT-BR OK (${finalAudit.ocr.spawned}/${finalAudit.ocr.terminated} workers, 0 órfãos), PDF pesquisável offline (${pdfSizeKb} KB validado via pdfjs-dist), backup/restore .zip offline (${zipSizeKb} KB), ObjectURLs (${finalAudit.urls.created}/${finalAudit.urls.revoked}, 0 vazados) e 0 requisições externas.`
    );

    await ctx.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FALHA E2E FASE 6 (MODO AVIÃO):', err);
  process.exit(1);
});
