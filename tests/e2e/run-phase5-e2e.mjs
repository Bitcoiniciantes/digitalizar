import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist');
const PORT = 4187;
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

async function run() {
  assert.ok(fs.existsSync(DIST_DIR), 'Build dist/ não encontrado.');

  // 1. Confirma que lazy-fflate NÃO entrou no precache inicial do sw.js (App Shell < 1 MB)
  const swContent = fs.readFileSync(path.join(DIST_DIR, 'sw.js'), 'utf8');
  assert.equal(swContent.includes('lazy-fflate'), false, 'fflate não pode entrar no precache inicial do sw.js');
  assert.equal(swContent.includes('lazy-pdflib'), false, 'pdf-lib não pode entrar no precache inicial');
  assert.equal(swContent.includes('lazy-fontkit'), false, 'fontkit não pode entrar no precache inicial');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'digitalizar-p5-'));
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

    // 2. Valida lazy loading de fflate e rodapé discreto
    assert.equal(
      localRequests.some((u) => u.includes('lazy-fflate')),
      false,
      'fflate não deve ser carregado na tela inicial'
    );
    assert.equal((await page.textContent('[data-testid="app-footer"]'))?.trim(), 'Copyright © 2026 Jhamad');

    // 3. Cria pasta e renomeia pasta via UI
    await page.click('[data-testid="nav-folders"]');
    await page.fill('[data-testid="folder-name-input"]', 'Exames');
    await page.click('[data-testid="create-folder-btn"]');
    await page.waitForSelector('[data-testid="folder-row"]');
    await page.click('[data-testid="btn-edit-folder"]');
    await page.fill('[data-testid="rename-folder-input"]', 'Exames Médicos');
    await page.click('[data-testid="btn-save-folder-name"]');
    await page.waitForFunction(() => document.body.textContent.includes('Exames Médicos'));
    await page.click('[data-testid="folders-back"]');

    // 4. Insere documento real com Blob binário e texto OCR vinculado à pasta criada
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 900;
      canvas.height = 1200;
      const c = canvas.getContext('2d');
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, 900, 1200);
      c.fillStyle = '#111111';
      c.font = 'bold 42px Arial, sans-serif';
      c.fillText('Laudo de Cardiologia', 80, 160);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.88));

      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('digitalizar-db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

      const folders = await new Promise((res) => {
        const r = db.transaction('folders', 'readonly').objectStore('folders').getAll();
        r.onsuccess = () => res(r.result);
      });
      const folderId = folders[0]?.id || null;
      const now = Date.now();
      const tx = db.transaction(['documents', 'pages'], 'readwrite');
      tx.objectStore('documents').put({
        id: 'doc_p5_1',
        title: 'Laudo Hospitalar',
        folderId,
        createdAt: now,
        updatedAt: now,
        pageOrder: ['pg_p5_1'],
        pageCount: 1,
        thumbnailBlob: blob,
        ocrFullText: 'Avaliação de Cardiologia em São Paulo',
        ocrNormalizedText: 'avaliacao de cardiologia em sao paulo'
      });
      tx.objectStore('pages').put({
        id: 'pg_p5_1',
        documentId: 'doc_p5_1',
        originalBlob: blob,
        processedBlob: blob,
        thumbnailBlob: blob,
        width: 900,
        height: 1200,
        ocrData: {
          lang: 'por',
          text: 'Avaliação de Cardiologia em São Paulo',
          editedText: 'Avaliação de Cardiologia em São Paulo',
          imageWidth: 900,
          imageHeight: 1200,
          words: [{ text: 'Cardiologia', lineIndex: 0, bbox: { x0: 80, y0: 120, x1: 350, y1: 170 } }]
        }
      });
      await new Promise((res, rej) => {
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    });

    await page.reload({ waitUntil: 'networkidle' });
    await page.click('[data-testid="doc-card"]');
    await page.waitForSelector('[data-testid="zoom-viewport-0"]');

    // Confirma ausência de rodapé no Visualizador
    assert.equal(await page.locator('[data-testid="app-footer"]').count(), 0);

    // 5. Testa Pinch-to-Zoom (duplo toque 1x -> 2.5x + touch-action none -> Reset 1x + touch-action pan-y)
    const initialZoom = await page.evaluate(() => {
      const vp = document.querySelector('[data-testid="zoom-viewport-0"]');
      return { scale: vp?.dataset.zoomScale, touchAction: vp?.style.touchAction };
    });
    assert.equal(initialZoom.scale, '1.00');
    assert.equal(initialZoom.touchAction, 'pan-y');

    await page.locator('[data-testid="zoom-viewport-0"]').dblclick();
    await page.waitForSelector('[data-testid="zoom-reset-0"]');
    const zoomedState = await page.evaluate(() => {
      const vp = document.querySelector('[data-testid="zoom-viewport-0"]');
      return { scale: vp?.dataset.zoomScale, touchAction: vp?.style.touchAction };
    });
    assert.equal(zoomedState.scale, '2.50');
    assert.equal(zoomedState.touchAction, 'none');

    await page.click('[data-testid="zoom-reset-0"]');
    const resetZoomState = await page.evaluate(() => {
      const vp = document.querySelector('[data-testid="zoom-viewport-0"]');
      return { scale: vp?.dataset.zoomScale, touchAction: vp?.style.touchAction };
    });
    assert.equal(resetZoomState.scale, '1.00');
    assert.equal(resetZoomState.touchAction, 'pan-y');

    // 6. Testa Web Share API com PDF já em memória + fallback de download
    const [initialPdfDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 25000 }),
      page.click('[data-testid="btn-export-pdf-normal"]')
    ]);
    await initialPdfDl.path();
    await page.waitForSelector('[data-testid="btn-share-last-pdf"]');

    // Caso A: Web Share API suportada -> valida chamada síncrona com File application/pdf
    await page.evaluate(() => {
      window.__shareCalls = [];
      navigator.canShare = (data) => Boolean(data?.files?.length);
      navigator.share = async (data) => {
        window.__shareCalls.push({
          title: data.title,
          fileCount: data.files?.length || 0,
          fileName: data.files?.[0]?.name,
          fileType: data.files?.[0]?.type
        });
      };
    });
    await page.click('[data-testid="btn-share-last-pdf"]');
    const shareCalls = await page.evaluate(() => window.__shareCalls);
    assert.equal(shareCalls.length, 1);
    assert.equal(shareCalls[0].fileType, 'application/pdf');

    // Caso B: Web Share indisponível -> fallback automático para download
    await page.evaluate(() => {
      navigator.canShare = () => false;
      navigator.share = undefined;
    });
    const [fallbackDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.click('[data-testid="btn-share-last-pdf"]')
    ]);
    assert.ok(fallbackDl.suggestedFilename().endsWith('.pdf'));

    // 7. Ciclo completo de Backup .zip -> Exclusão Total -> Restauração .zip -> Busca OCR restaurada!
    await page.click('[data-testid="viewer-back"]');
    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="backup-card"]');
    assert.equal((await page.textContent('[data-testid="app-footer"]'))?.trim(), 'Copyright © 2026 Jhamad');

    const [zipDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      page.click('[data-testid="btn-export-backup"]')
    ]);
    const zipPath = path.join(tmpDir, zipDownload.suggestedFilename());
    await zipDownload.saveAs(zipPath);
    const zipSize = fs.statSync(zipPath).size;
    assert.ok(zipDownload.suggestedFilename().endsWith('.zip') && zipSize > 200);

    // Exclui documento e pasta (limpeza completa)
    await page.click('[data-testid="settings-back"]');
    await page.click('[data-testid="doc-card"]');
    await page.click('[data-testid="viewer-delete"]');
    await page.waitForSelector('[data-testid="empty-docs"]');

    await page.click('[data-testid="nav-folders"]');
    await page.click('[data-delete-folder]');
    await page.click('[data-testid="folders-back"]');

    // Restaura o backup .zip em Configurações
    await page.click('[data-testid="nav-settings"]');
    await page.setInputFiles('[data-testid="restore-backup-input"]', zipPath);
    await page.waitForSelector('[data-testid="backup-status"]', { timeout: 20000 });

    // Volta à Home, recarrega e comprova documento, pasta, blob: e busca OCR restaurados!
    await page.click('[data-testid="settings-back"]');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="doc-card"]');

    const thumbSrc = await page.getAttribute('[data-testid="doc-card"] img', 'src');
    assert.ok(thumbSrc && thumbSrc.startsWith('blob:'), 'Miniatura restaurada deve ser Blob (blob: URL)');
    const homeText = await page.textContent('#app');
    assert.ok(homeText.includes('Exames Médicos'), 'Pasta renomeada deve ser restaurada');

    await page.fill('[data-testid="home-search"]', 'cardiologia');
    assert.equal(await page.locator('[data-testid="doc-card"]').count(), 1, 'Busca OCR restaurada deve encontrar o documento');

    assert.equal(externalRequests.length, 0, `Requisições externas proibidas: ${externalRequests.join(', ')}`);
    assert.equal(consoleErrors.length, 0, `Erros de console: ${consoleErrors.join(' | ')}`);

    console.log(
      `E2E FASE 5 APROVADO: backup/restauração .zip (${(zipSize / 1024).toFixed(1)} KB, fflate lazy fora do precache), busca OCR restaurada, renomeação de pasta, pinch-to-zoom 1x<->2.5x, Web Share + fallback download, rodapé "Copyright © 2026 Jhamad" e 0 requisições externas.`
    );

    await ctx.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FALHA E2E FASE 5:', err);
  process.exit(1);
});
