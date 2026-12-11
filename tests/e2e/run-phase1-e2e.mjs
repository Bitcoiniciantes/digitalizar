import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist');
const PORT = 4179;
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

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // aguarda servidor subir
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Servidor preview não respondeu em ${url}`);
}

async function run() {
  assert.ok(fs.existsSync(DIST_DIR), 'Build dist/ não encontrado. Execute npm run build antes.');

  // 1. Auditoria de artefatos do build PWA e limite de 25 MB/arquivo do Cloudflare Pages
  const distFiles = walkFiles(DIST_DIR);
  const manifestPath = path.join(DIST_DIR, 'manifest.webmanifest');
  const swPath = path.join(DIST_DIR, 'sw.js');
  assert.ok(fs.existsSync(manifestPath), 'manifest.webmanifest não gerado em dist/');
  assert.ok(fs.existsSync(swPath), 'Service Worker sw.js não gerado em dist/');

  for (const file of distFiles) {
    const stat = fs.statSync(file);
    assert.ok(
      stat.size < MAX_CF_FILE_BYTES,
      `Arquivo ${file} excede 25 MB (${stat.size} bytes)`
    );
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, 'Digitalizar');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.length >= 3, 'Manifest deve conter ícones 192, 512 e maskable');

  // 2. Inicia vite preview diretamente via Node (sem shell: true)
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

    // ------------------------------------------------------------------
    // CENÁRIO A: Android Chrome Mobile (390x844) — fluxo completo + zero tráfego externo + IndexedDB Blob
    // ------------------------------------------------------------------
    const androidCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
    });

    const externalRequests = [];
    await androidCtx.route('**/*', (route) => {
      const url = route.request().url();
      if (!url.startsWith(BASE_URL) && !url.startsWith('blob:') && !url.startsWith('data:')) {
        externalRequests.push(url);
        return route.abort();
      }
      return route.continue();
    });

    const page = await androidCtx.newPage();
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    // Ergonomia mobile: sem overflow horizontal e botões >= 48px
    const layoutMetrics = await page.evaluate(() => {
      const scanBtn = document.querySelector('[data-testid="btn-scan"]');
      const galleryBtn = document.querySelector('[data-testid="btn-gallery"]');
      const settingsBtn = document.querySelector('[data-testid="nav-settings"]');
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        scanHeight: scanBtn?.getBoundingClientRect().height || 0,
        galleryHeight: galleryBtn?.getBoundingClientRect().height || 0,
        settingsWidth: settingsBtn?.getBoundingClientRect().width || 0,
        settingsHeight: settingsBtn?.getBoundingClientRect().height || 0
      };
    });

    assert.equal(layoutMetrics.overflowX, false, 'Layout mobile não pode ter overflow horizontal');
    assert.ok(layoutMetrics.scanHeight >= 48, `Botão DIGITALIZAR deve ter >=48px (teve ${layoutMetrics.scanHeight})`);
    assert.ok(layoutMetrics.galleryHeight >= 48, `Botão Galeria deve ter >=48px (teve ${layoutMetrics.galleryHeight})`);
    assert.ok(layoutMetrics.settingsWidth >= 48 && layoutMetrics.settingsHeight >= 48, 'Alvos de ícone devem ter >=48x48px');

    // Banner PWA visível no Android normal e modal abre na aba Android
    await page.waitForSelector('[data-testid="home-install-banner"]');
    await page.click('[data-testid="banner-install-cta"]');
    await page.waitForSelector('[data-testid="install-modal"]');
    const androidTabSelected = await page.getAttribute('[data-testid="tab-android"]', 'aria-selected');
    assert.equal(androidTabSelected, 'true', 'Aba Android deve vir selecionada automaticamente no Android');
    await page.waitForSelector('[data-testid="android-steps"]');

    // Alterna para aba iOS manualmente
    await page.click('[data-testid="tab-ios"]');
    await page.waitForSelector('[data-testid="ios-steps"]');
    await page.waitForSelector('[data-testid="ios-7day-note"]');
    await page.click('[data-action="close"]');

    // Dispensa banner e valida persistência após reload
    await page.click('[data-testid="dismiss-install-banner"]');
    await page.locator('[data-testid="home-install-banner"]').waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-testid="home-install-banner"]').count(), 0);

    // Cria uma pasta via UI
    await page.click('[data-testid="nav-folders"]');
    await page.fill('[data-testid="folder-name-input"]', 'Recibos');
    await page.click('[data-testid="create-folder-btn"]');
    await page.waitForSelector('[data-testid="folder-row"]');
    await page.click('[data-testid="folders-back"]');

    // Rodapé discreto presente na Home com texto exato e sem overflow horizontal
    const homeFooterText = (await page.textContent('[data-testid="app-footer"]'))?.trim();
    assert.equal(homeFooterText, 'Copyright © 2026 Jhamad', 'Rodapé da Home deve exibir "Copyright © 2026 Jhamad"');

    // Navega para Câmera -> Home -> Configurações -> Privacidade
    await page.click('[data-testid="btn-scan"]');
    await page.waitForSelector('[data-testid="camera-stage"]');
    assert.equal(await page.locator('[data-testid="app-footer"]').count(), 0, 'Rodapé não deve aparecer na Câmera');
    await page.click('[data-testid="camera-back"]');

    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="offline-cache-card"]');
    await page.waitForSelector('[data-testid="storage-card"]');
    assert.equal(
      (await page.textContent('[data-testid="app-footer"]'))?.trim(),
      'Copyright © 2026 Jhamad',
      'Rodapé deve aparecer em Configurações'
    );
    await page.click('[data-testid="settings-privacy-btn"]');
    await page.waitForSelector('[data-testid="privacy-summary"]');
    assert.equal(
      (await page.textContent('[data-testid="app-footer"]'))?.trim(),
      'Copyright © 2026 Jhamad',
      'Rodapé deve aparecer em Privacidade'
    );
    await page.click('[data-testid="privacy-back"]');

    // Insere um documento com Blob binário real no IndexedDB do Chromium e testa fluxo Home -> Busca -> Viewer -> Exclusão
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 120;
      canvas.height = 160;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 120, 160);
      ctx.fillStyle = '#111111';
      ctx.fillRect(16, 24, 88, 12);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));

      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('digitalizar-db', 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

      const now = Date.now();
      const tx = db.transaction(['documents', 'pages'], 'readwrite');
      tx.objectStore('documents').put({
        id: 'doc_e2e_1',
        title: 'Declaração Escolar',
        folderId: null,
        createdAt: now,
        updatedAt: now,
        pageOrder: ['page_e2e_1'],
        pageCount: 1,
        thumbnailBlob: blob,
        ocrFullText: 'Certificado de matrícula em São Paulo',
        ocrNormalizedText: 'certificado de matricula em sao paulo'
      });
      tx.objectStore('pages').put({
        id: 'page_e2e_1',
        documentId: 'doc_e2e_1',
        originalBlob: blob,
        processedBlob: blob,
        thumbnailBlob: blob,
        width: 120,
        height: 160
      });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });

    await page.reload({ waitUntil: 'networkidle' });

    // Confirma que banner continua dispensado após reload e documento aparece na lista
    assert.equal(await page.locator('[data-testid="home-install-banner"]').count(), 0);
    await page.waitForSelector('[data-testid="doc-card"]');

    // Confirma que a miniatura usa blob: URL (nunca data:image Base64)
    const thumbSrc = await page.getAttribute('[data-testid="doc-card"] img', 'src');
    assert.ok(thumbSrc && thumbSrc.startsWith('blob:'), `Miniatura deve usar blob: URL (recebeu ${thumbSrc})`);

    // Busca por texto OCR sem acento ("matricula")
    await page.fill('[data-testid="home-search"]', 'matricula');
    assert.equal(await page.locator('[data-testid="doc-card"]').count(), 1);

    // Abre Viewer e exclui documento (confirmando ausência do rodapé no Visualizador)
    await page.click('[data-testid="doc-card"]');
    await page.waitForSelector('[data-testid="viewer-title"]');
    assert.equal(await page.locator('[data-testid="app-footer"]').count(), 0, 'Rodapé não deve aparecer no Visualizador');
    await page.click('[data-testid="viewer-delete"]');
    await page.waitForSelector('[data-testid="empty-docs"]');

    assert.equal(externalRequests.length, 0, `Detectadas requisições externas proibidas: ${externalRequests.join(', ')}`);
    assert.equal(consoleErrors.length, 0, `Erros de console detectados: ${consoleErrors.join(' | ')}`);
    await androidCtx.close();

    // ------------------------------------------------------------------
    // CENÁRIO B: iPhone Safari — aba iOS automática + aviso 7 dias em Configurações
    // ------------------------------------------------------------------
    const iosCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
    });
    const iosPage = await iosCtx.newPage();
    await iosPage.goto(BASE_URL, { waitUntil: 'networkidle' });
    await iosPage.click('[data-testid="banner-install-cta"]');
    assert.equal(await iosPage.getAttribute('[data-testid="tab-ios"]', 'aria-selected'), 'true');
    await iosPage.click('[data-action="close"]');
    await iosPage.click('[data-testid="nav-settings"]');
    await iosPage.waitForSelector('[data-testid="settings-ios-warning"]');
    await iosCtx.close();

    // ------------------------------------------------------------------
    // CENÁRIO C: Navegador embutido (WhatsApp iOS) — exibe alerta claro
    // ------------------------------------------------------------------
    const whatsappCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.24.10'
    });
    const waPage = await whatsappCtx.newPage();
    await waPage.goto(BASE_URL, { waitUntil: 'networkidle' });
    await waPage.waitForSelector('[data-testid="home-inapp-banner"]');
    const waText = await waPage.textContent('[data-testid="home-inapp-banner"]');
    assert.ok(waText.includes('WhatsApp') && waText.includes('Safari'), 'Alerta in-app deve orientar abrir no Safari');
    await whatsappCtx.close();

    // ------------------------------------------------------------------
    // CENÁRIO D: Modo standalone (PWA instalada) — oculta banner automaticamente
    // ------------------------------------------------------------------
    const standaloneCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
    });
    const standalonePage = await standaloneCtx.newPage();
    await standalonePage.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { get: () => true });
    });
    await standalonePage.goto(BASE_URL, { waitUntil: 'networkidle' });
    assert.equal(
      await standalonePage.locator('[data-testid="home-install-banner"]').count(),
      0,
      'Banner de instalação deve ficar oculto em modo standalone'
    );
    await standaloneCtx.close();

    console.log('E2E FASE 1 APROVADO: build PWA, zero requisições externas, IndexedDB Blob, ergonomia mobile e Guia PWA (Android/iOS/WhatsApp/Standalone).');
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

run().catch((err) => {
  console.error('FALHA E2E FASE 1:', err);
  process.exit(1);
});
