import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist');
const PORT = 4181;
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

/**
 * Gera uma imagem real (JPEG) de teste contendo um documento branco sobre mesa escura
 * para testar redimensionamento (>2200px -> <=2200px), detecção de 4 cantos, warp e filtros no OpenCV real.
 */
async function createTestDocumentImage(page, filePath, width, height, titleText) {
  const base64 = await page.evaluate(
    ({ w, h, label }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');

      // Fundo escuro (mesa)
      ctx.fillStyle = '#181c22';
      ctx.fillRect(0, 0, w, h);

      // Folha branca levemente em perspectiva no centro
      ctx.fillStyle = '#f8f9fa';
      ctx.beginPath();
      ctx.moveTo(w * 0.14, h * 0.11);
      ctx.lineTo(w * 0.87, h * 0.13);
      ctx.lineTo(w * 0.84, h * 0.88);
      ctx.lineTo(w * 0.12, h * 0.86);
      ctx.closePath();
      ctx.fill();

      // Simulação de sombra suave no canto inferior direito
      const grad = ctx.createLinearGradient(w * 0.5, h * 0.5, w * 0.85, h * 0.88);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.22)');
      ctx.fillStyle = grad;
      ctx.fill();

      // Linhas de texto nítidas dentro do papel
      ctx.fillStyle = '#111827';
      ctx.font = `bold ${Math.round(w * 0.038)}px sans-serif`;
      ctx.fillText(label, w * 0.22, h * 0.26);
      ctx.fillRect(w * 0.22, h * 0.34, w * 0.52, Math.max(4, Math.round(h * 0.008)));
      ctx.fillRect(w * 0.22, h * 0.42, w * 0.46, Math.max(4, Math.round(h * 0.008)));
      ctx.fillRect(w * 0.22, h * 0.50, w * 0.50, Math.max(4, Math.round(h * 0.008)));

      // Carimbo azul colorido para testar filtro colorido
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = Math.max(4, Math.round(w * 0.006));
      ctx.strokeRect(w * 0.55, h * 0.62, w * 0.2, h * 0.12);

      return canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
    },
    { w: width, h: height, label: titleText }
  );

  fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
}

async function run() {
  assert.ok(fs.existsSync(DIST_DIR), 'Build dist/ não encontrado.');

  // 1. Valida que opencv.js foi copiado em dist/opencv/opencv.js (< 25 MB) e NÃO está no precache inicial do sw.js
  const opencvDistPath = path.join(DIST_DIR, 'opencv', 'opencv.js');
  assert.ok(fs.existsSync(opencvDistPath), 'dist/opencv/opencv.js não encontrado.');
  const opencvSize = fs.statSync(opencvDistPath).size;
  assert.ok(opencvSize > 5 * 1024 * 1024 && opencvSize < MAX_CF_FILE_BYTES, `Tamanho inesperado de opencv.js: ${opencvSize}`);

  const swContent = fs.readFileSync(path.join(DIST_DIR, 'sw.js'), 'utf8');
  assert.equal(swContent.includes('opencv.js'), false, 'opencv.js NÃO pode entrar no precache inicial do sw.js!');
  assert.equal(swContent.includes('tesseract-core'), false, 'tesseract-core NÃO pode entrar no precache inicial!');
  assert.equal(swContent.includes('.traineddata'), false, 'modelos OCR NÃO podem entrar no precache inicial!');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'digitalizar-p2-'));
  const imgOversizedPath = path.join(tmpDir, 'doc-page-1-oversized.jpg');
  const imgPage2Path = path.join(tmpDir, 'doc-page-2.jpg');
  const imgNativePath = path.join(tmpDir, 'doc-native.jpg');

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

    // 2. Valida lazy loading: OpenCV.js NÃO pode ter sido carregado na tela inicial
    const loadedOpenCvOnHome = localRequests.some((u) => u.includes('/opencv/opencv.js'));
    assert.equal(loadedOpenCvOnHome, false, 'OpenCV.js não deve ser carregado na abertura da tela inicial!');

    // Gera 3 imagens reais de teste (incluindo uma > 2200px: 3000x2250)
    await createTestDocumentImage(page, imgOversizedPath, 3000, 2250, 'CONTRATO PAGINA 1');
    await createTestDocumentImage(page, imgPage2Path, 1400, 1800, 'RECIBO PAGINA 2');
    await createTestDocumentImage(page, imgNativePath, 1200, 1600, 'FOTO CAMERA NATIVA');

    // 3. Importa 2 imagens da galeria simultaneamente pela Home
    await page.setInputFiles('[data-testid="home-gallery-input"]', [imgOversizedPath, imgPage2Path]);

    // Aguarda lazy-load do OpenCV + detecção pós-captura dos 4 cantos abrir o Editor em modo recorte
    await page.waitForSelector('[data-testid="crop-workspace"]', { timeout: 30000 });

    const loadedOpenCvAfterImport = localRequests.some((u) => u.includes('/opencv/opencv.js'));
    assert.equal(loadedOpenCvAfterImport, true, 'OpenCV.js local deveria ser carregado sob demanda ao digitalizar.');

    // Verifica touch-action: none no canvas de recorte
    const touchAction = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="crop-canvas"]');
      return el ? getComputedStyle(el).touchAction : '';
    });
    assert.equal(touchAction, 'none', 'Canvas de recorte deve possuir touch-action: none');

    // Simula arraste de canto (ativa lupa flutuante) no canvas de recorte
    const canvasBox = await page.locator('[data-testid="crop-canvas"]').boundingBox();
    assert.ok(canvasBox && canvasBox.width > 200 && canvasBox.height > 200);
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.18, canvasBox.y + canvasBox.height * 0.18);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.20, canvasBox.y + canvasBox.height * 0.20, { steps: 4 });
    await page.mouse.up();

    // Aplica recorte + perspectiva
    await page.click('[data-testid="btn-apply-crop"]');
    await page.waitForSelector('[data-testid="enhance-preview-img"]', { timeout: 20000 });

    const previewSrc = await page.getAttribute('[data-testid="enhance-preview-img"]', 'src');
    assert.ok(previewSrc && previewSrc.startsWith('blob:'), 'Prévia do editor deve usar blob: URL');

    // 4. Testa todos os 6 filtros obrigatórios
    for (const filterId of ['original', 'color', 'grayscale', 'bw', 'high_contrast', 'optimized']) {
      await page.click(`[data-testid="filter-${filterId}"]`);
      await page.waitForFunction(
        (id) => document.querySelector(`[data-testid="filter-${id}"]`)?.classList.contains('chip--active'),
        filterId,
        { timeout: 15000 }
      );
    }

    // 5. Testa ajustes manuais (brilho, contraste, nitidez) e rotação 90°
    await page.click('[data-testid="btn-toggle-sliders"]');
    await page.waitForSelector('[data-testid="manual-sliders"]');
    await page.fill('#adj-brightness', '10');
    await page.dispatchEvent('#adj-brightness', 'input');
    await page.fill('#adj-contrast', '15');
    await page.dispatchEvent('#adj-contrast', 'input');
    await page.fill('#adj-sharpness', '30');
    await page.dispatchEvent('#adj-sharpness', 'input');
    const waitNotBusy = () =>
      page.waitForFunction(
        () => {
          const el = document.querySelector('[data-el="busy"]');
          return !el || getComputedStyle(el).display === 'none';
        },
        null,
        { timeout: 15000 }
      );

    await page.click('[data-testid="btn-apply-adj"]');
    await waitNotBusy();
    await page.waitForSelector('[data-testid="enhance-preview-img"]', { timeout: 15000 });

    await page.click('[data-testid="btn-rotate-page"]');
    await waitNotBusy();
    await page.waitForSelector('[data-testid="enhance-preview-img"]', { timeout: 15000 });

    // 6. Testa reedição não destrutiva (voltar ao recorte e reaplicar)
    await page.click('[data-testid="btn-recrop"]');
    await page.waitForSelector('[data-testid="crop-canvas"]');
    await page.click('[data-testid="btn-apply-crop"]');
    await page.waitForSelector('[data-testid="enhance-preview-img"]', { timeout: 15000 });

    // 7. Testa multipágina: seleciona página 2, reordena (sobe para posição 1) e salva documento
    assert.equal(await page.locator('[data-testid^="page-thumb-"]').count(), 2);
    await page.click('[data-testid="btn-move-page-left"]');
    await page.fill('[data-testid="editor-doc-title"]', 'Documento Fase 2 Multipágina');
    await page.click('[data-testid="btn-save-doc"]');
    await page.waitForSelector('[data-testid="viewer-title"]', { timeout: 25000 });
    assert.equal((await page.textContent('[data-testid="viewer-title"]')).trim(), 'Documento Fase 2 Multipágina');

    // 8. Audita IndexedDB: Blobs binários reais, zero Base64, e dimensões <= 2200px
    const dbAudit = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('digitalizar-db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['documents', 'pages'], 'readonly');
      const docs = await new Promise((res, rej) => {
        const r = tx.objectStore('documents').getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const pages = await new Promise((res, rej) => {
        const r = tx.objectStore('pages').getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      db.close();

      return {
        docsCount: docs.length,
        pagesCount: pages.length,
        allBlobsValid: pages.every(
          (p) =>
            p.originalBlob instanceof Blob &&
            p.processedBlob instanceof Blob &&
            p.thumbnailBlob instanceof Blob
        ),
        maxDimensionFound: Math.max(...pages.map((p) => Math.max(p.width || 0, p.height || 0)))
      };
    });

    assert.equal(dbAudit.docsCount, 1);
    assert.equal(dbAudit.pagesCount, 2);
    assert.equal(dbAudit.allBlobsValid, true, 'Todas as páginas devem ser armazenadas como Blob binário');
    assert.ok(
      dbAudit.maxDimensionFound > 0 && dbAudit.maxDimensionFound <= 2200,
      `Dimensão máxima armazenada excede 2200px: ${dbAudit.maxDimensionFound}`
    );

    // 9. Testa reabertura não destrutiva pelo Viewer + confirmação de descarte ao voltar
    await page.click('[data-testid="viewer-edit-pages"]');
    await page.waitForSelector('[data-testid="enhance-preview-img"]', { timeout: 15000 });
    page.once('dialog', async (dialog) => {
      assert.match(dialog.message(), /Descartar 2 página/i);
      await dialog.accept();
    });
    await page.click('[data-testid="enhance-back"]');

    // 10. Testa tela da Câmera: <video playsinline autoplay muted> + fallback de câmera nativa
    await page.click('[data-testid="btn-scan"]');
    await page.waitForSelector('[data-testid="camera-stage"]');
    const videoAttrs = await page.evaluate(() => {
      const v = document.querySelector('[data-testid="camera-video"]');
      const nativeIn = document.querySelector('[data-testid="native-camera-input"]');
      return {
        playsInline: Boolean(v?.hasAttribute('playsinline')),
        autoplay: Boolean(v?.hasAttribute('autoplay')),
        muted: Boolean(v?.hasAttribute('muted') || v?.muted),
        captureEnv: nativeIn?.getAttribute('capture')
      };
    });
    assert.equal(videoAttrs.playsInline, true);
    assert.equal(videoAttrs.autoplay, true);
    assert.equal(videoAttrs.muted, true);
    assert.equal(videoAttrs.captureEnv, 'environment');

    // Simula captura via fallback de câmera nativa
    await page.setInputFiles('[data-testid="native-camera-input"]', imgNativePath);
    await page.waitForSelector('[data-testid="crop-workspace"]', { timeout: 20000 });

    // 11. Auditoria estrita de vazamento de memória cv.Mat no OpenCV real
    const matStats = await page.evaluate(() => {
      return typeof window.__digitalizarMatStats === 'function' ? window.__digitalizarMatStats() : null;
    });
    assert.ok(matStats && matStats.allocated > 50, `Esperava alocações reais de cv.Mat, obtido: ${JSON.stringify(matStats)}`);
    assert.equal(matStats.live, 0, `VAZAMENTO DE MEMÓRIA cv.Mat DETECTADO: ${JSON.stringify(matStats)}`);

    assert.equal(externalRequests.length, 0, `Requisições externas proibidas: ${externalRequests.join(', ')}`);
    assert.equal(consoleErrors.length, 0, `Erros de console: ${consoleErrors.join(' | ')}`);

    console.log(
      `E2E FASE 2 APROVADO: lazy OpenCV 4.10 (${(opencvSize / 1024 / 1024).toFixed(2)} MB fora do precache), resize <=2200px (${dbAudit.maxDimensionFound}px), 6 filtros, ajustes manuais, multipágina, câmera nativa, 0 requisições externas e 0 vazamentos cv.Mat (${matStats.allocated} alocados / ${matStats.deleted} liberados, pico=${matStats.peakLive}).`
    );

    await ctx.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FALHA E2E FASE 2:', err);
  process.exit(1);
});
