/**
 * Tela de Câmera e Captura 100% mobile (Seção 4.2):
 * - Câmera traseira WebRTC (<video playsinline autoplay muted>) + captura via <canvas>
 * - Botão de fallback para câmera nativa (<input type="file" accept="image/*" capture="environment">)
 * - Importação única ou múltipla da galeria
 * - Detecção de bordas em tempo real opcional/desligável (<= 480px, throttled ~3.3 FPS)
 * - Captura sequencial multipágina na mesma sessão
 */

import { ICONS } from './icons.js';
import { CameraService } from '../camera/cameraService.js';
import { processNativeCaptureFile } from '../camera/nativeCaptureService.js';
import { processGalleryFiles } from '../camera/galleryService.js';
import { detectCornersLivePreview } from '../scanner/documentDetector.js';
import { loadOpenCV } from '../scanner/opencvLoader.js';
import { releaseCanvas } from '../utils/imageUtils.js';

const LIVE_DETECT_INTERVAL_MS = 300; // ~3.3 FPS (seguro para Safari iOS)

/**
 * @param {{
 *   session: import('../scanner/scanner.js').ScanSession,
 *   urlRegistry: import('../utils/fileUtils.js').ObjectUrlRegistry,
 *   liveDetectionEnabled: boolean,
 *   onToggleLiveDetection: (enabled: boolean) => Promise<void>,
 *   onBack: () => void,
 *   onGoToEditor: (mode?: 'crop'|'enhance') => void,
 *   onToast: (msg: string) => void
 * }} props
 */
export function renderCameraView({
  session,
  urlRegistry,
  liveDetectionEnabled,
  onToggleLiveDetection,
  onBack,
  onGoToEditor,
  onToast
}) {
  const fragment = document.createDocumentFragment();
  const camera = new CameraService();

  let liveEnabled = Boolean(liveDetectionEnabled);
  let liveTimer = null;
  let isDetectingFrame = false;
  let isBusy = false;
  let cameraReady = false;
  let cameraError = '';
  let disposed = false;

  const scratchCanvas = document.createElement('canvas');

  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <button type="button" class="icon-btn" data-action="back" aria-label="Voltar para início" data-testid="camera-back">
        ${ICONS.back}
      </button>
      <h1 class="top-bar__title">Digitalizar</h1>
    </div>
    <div class="top-bar__actions">
      <button
        type="button"
        class="chip ${liveEnabled ? 'chip--active' : ''}"
        data-action="toggle-live"
        data-testid="toggle-live-edges"
        aria-pressed="${liveEnabled}"
      >
        ${ICONS.scanFrame}
        <span>Bordas ao vivo</span>
      </button>
    </div>
  `;

  const viewfinder = document.createElement('section');
  viewfinder.className = 'camera-viewfinder';
  viewfinder.dataset.testid = 'camera-stage';
  viewfinder.innerHTML = `
    <video class="camera-viewfinder__video" playsinline autoplay muted data-testid="camera-video"></video>
    <canvas class="camera-viewfinder__overlay" aria-hidden="true"></canvas>
    <div class="camera-fallback" data-el="fallback" style="display:none;">
      <div class="camera-reticle">${ICONS.camera}</div>
      <h2 class="empty-state__title" data-el="fallback-title">Iniciando câmera...</h2>
      <p class="empty-state__text" data-el="fallback-text">
        Aguarde ou use a câmera nativa do celular (foco macro e HDR) ou importe fotos da galeria.
      </p>
      <div style="display:flex; gap:10px; width:100%; max-width:320px; flex-wrap:wrap;">
        <button type="button" class="btn btn--primary btn--full" data-action="native-camera">
          ${ICONS.camera}
          <span>Usar câmera nativa</span>
        </button>
        <button type="button" class="btn btn--secondary btn--full" data-action="gallery">
          ${ICONS.gallery}
          <span>Importar da galeria</span>
        </button>
      </div>
    </div>
    <div class="busy-overlay" data-el="busy" style="display:none;">
      <div class="spinner" aria-hidden="true"></div>
      <p class="card__title" data-el="busy-text">Processando página...</p>
    </div>
  `;

  const controls = document.createElement('footer');
  controls.className = 'camera-controls';
  controls.innerHTML = `
    <input type="file" accept="image/*" capture="environment" class="sr-only" data-el="native-input" data-testid="native-camera-input">
    <input type="file" accept="image/*" multiple class="sr-only" data-el="gallery-input" data-testid="camera-gallery-input">

    <div class="camera-controls__aux">
      <button type="button" class="mini-btn" data-action="native-camera" data-testid="btn-native-camera">
        ${ICONS.camera}
        <span>Câmera nativa</span>
      </button>
      <span class="section-meta" data-el="camera-hint">Aponte para o documento</span>
    </div>

    <div class="camera-controls__shutter-row">
      <button type="button" class="mini-btn" style="justify-self:start;" data-action="gallery" data-testid="camera-btn-gallery">
        ${ICONS.gallery}
        <span>Galeria</span>
      </button>

      <button type="button" class="shutter-btn" data-action="shutter" aria-label="Capturar página" data-testid="btn-shutter" disabled></button>

      <button type="button" class="session-pill" data-action="review" data-testid="btn-review-session" style="display:none;">
        <img class="session-pill__thumb" data-el="session-thumb" alt="">
        <span data-el="session-count">0</span>
      </button>
    </div>
  `;

  const videoEl = viewfinder.querySelector('video');
  const overlayCanvas = viewfinder.querySelector('.camera-viewfinder__overlay');
  const fallbackEl = viewfinder.querySelector('[data-el="fallback"]');
  const fallbackTitleEl = viewfinder.querySelector('[data-el="fallback-title"]');
  const fallbackTextEl = viewfinder.querySelector('[data-el="fallback-text"]');
  const busyEl = viewfinder.querySelector('[data-el="busy"]');
  const busyTextEl = viewfinder.querySelector('[data-el="busy-text"]');

  const nativeInput = controls.querySelector('[data-el="native-input"]');
  const galleryInput = controls.querySelector('[data-el="gallery-input"]');
  const shutterBtn = controls.querySelector('[data-action="shutter"]');
  const reviewBtn = controls.querySelector('[data-action="review"]');
  const sessionThumb = controls.querySelector('[data-el="session-thumb"]');
  const sessionCount = controls.querySelector('[data-el="session-count"]');
  const cameraHint = controls.querySelector('[data-el="camera-hint"]');
  const liveToggleBtn = header.querySelector('[data-action="toggle-live"]');

  function setBusy(flag, text = 'Detectando bordas...') {
    isBusy = flag;
    busyEl.style.display = flag ? 'flex' : 'none';
    busyTextEl.textContent = text;
    shutterBtn.disabled = flag || !cameraReady;
  }

  function updateSessionBadge() {
    if (session.pageCount > 0) {
      reviewBtn.style.display = 'inline-flex';
      const lastPage = session.pages[session.pages.length - 1];
      const url = lastPage?.thumbnailBlob ? urlRegistry.create(lastPage.thumbnailBlob) : null;
      if (url) {
        sessionThumb.src = url;
        sessionThumb.style.display = 'block';
      } else {
        sessionThumb.style.display = 'none';
      }
      sessionCount.textContent = `${session.pageCount} ${session.pageCount === 1 ? 'pág.' : 'págs.'} →`;
    } else {
      reviewBtn.style.display = 'none';
    }
  }

  function clearOverlay() {
    const ctx = overlayCanvas.getContext('2d');
    if (ctx && overlayCanvas.width > 0 && overlayCanvas.height > 0) {
      ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    }
  }

  function drawLiveQuad(corners) {
    const rect = overlayCanvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
      overlayCanvas.width = w;
      overlayCanvas.height = h;
    }

    const ctx = overlayCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    if (!corners || corners.length !== 4) return;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(corners[0].x * w, corners[0].y * h);
    for (let i = 1; i < 4; i++) {
      ctx.lineTo(corners[i].x * w, corners[i].y * h);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#34D399';
    ctx.stroke();
    ctx.restore();
  }

  function stopLiveLoop() {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
    clearOverlay();
  }

  async function startLiveLoop() {
    stopLiveLoop();
    if (disposed || !liveEnabled || !cameraReady) return;

    cameraHint.textContent = 'Carregando detector de bordas...';
    try {
      await loadOpenCV();
    } catch {
      if (!disposed) {
        cameraHint.textContent = 'Detector ao vivo indisponível';
      }
      return;
    }

    if (disposed || !liveEnabled || !cameraReady) return;
    cameraHint.textContent = 'Bordas ao vivo (3 FPS)';

    liveTimer = setInterval(() => {
      if (disposed) {
        stopLiveLoop();
        return;
      }
      if (isDetectingFrame || isBusy || !camera.isActive()) return;
      isDetectingFrame = true;
      try {
        const frame = camera.grabPreviewFrame(scratchCanvas, 480);
        if (frame) {
          const res = detectCornersLivePreview(scratchCanvas);
          drawLiveQuad(res.detected ? res.corners : null);
        }
      } catch {
        clearOverlay();
      } finally {
        isDetectingFrame = false;
      }
    }, LIVE_DETECT_INTERVAL_MS);
  }

  async function initCamera() {
    if (disposed) return;
    fallbackEl.style.display = 'flex';
    fallbackTitleEl.textContent = 'Abrindo câmera traseira...';
    fallbackTextEl.textContent = 'Aguardando permissão. Você também pode usar a câmera nativa ou galeria.';
    shutterBtn.disabled = true;

    try {
      await camera.start(videoEl, {
        onInterrupted: () => {
          if (disposed) return;
          cameraReady = false;
          stopLiveLoop();
          shutterBtn.disabled = true;
          fallbackEl.style.display = 'flex';
          fallbackTitleEl.textContent = 'Câmera pausada em segundo plano';
          fallbackTextEl.textContent = 'Toque em "Câmera nativa" ou volte e reabra para continuar.';
        }
      });
      if (disposed) {
        camera.stop();
        return;
      }
      cameraReady = true;
      cameraError = '';
      fallbackEl.style.display = 'none';
      shutterBtn.disabled = isBusy;
      cameraHint.textContent = liveEnabled ? 'Bordas ao vivo (3 FPS)' : 'Pronto para capturar';
      if (liveEnabled) {
        startLiveLoop();
      }
    } catch (error) {
      if (disposed) {
        camera.stop();
        return;
      }
      cameraReady = false;
      cameraError = error?.message || 'Câmera indisponível.';
      fallbackEl.style.display = 'flex';
      fallbackTitleEl.textContent = 'Câmera ao vivo indisponível';
      fallbackTextEl.textContent = cameraError;
      shutterBtn.disabled = true;
      cameraHint.textContent = 'Use Câmera nativa ou Galeria';
    }
  }

  async function handleCapturedImage(captured, { openEditorAfter = true } = {}) {
    if (disposed) return;
    setBusy(true, 'Carregando OpenCV e detectando 4 cantos...');
    try {
      const addedPage = await session.addPage(captured, { autoProcess: false });
      if (disposed) {
        const idx = session.pages.indexOf(addedPage);
        if (idx !== -1) session.removePage(idx);
        return;
      }
      updateSessionBadge();
      if (openEditorAfter) {
        onGoToEditor('crop');
      } else {
        onToast(`Página ${session.pageCount} adicionada à sessão.`);
      }
    } catch (error) {
      if (!disposed) {
        onToast(error?.message || 'Erro ao processar a foto capturada.');
      }
    } finally {
      if (!disposed) {
        setBusy(false);
      }
    }
  }

  header.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      onBack();
      return;
    }
    if (event.target.closest('[data-action="toggle-live"]')) {
      liveEnabled = !liveEnabled;
      liveToggleBtn.classList.toggle('chip--active', liveEnabled);
      liveToggleBtn.setAttribute('aria-pressed', String(liveEnabled));
      await onToggleLiveDetection(liveEnabled);
      if (disposed) return;
      if (liveEnabled) {
        await startLiveLoop();
      } else {
        stopLiveLoop();
        cameraHint.textContent = cameraReady ? 'Pronto para capturar' : 'Use Câmera nativa ou Galeria';
      }
    }
  });

  viewfinder.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="native-camera"]')) {
      nativeInput.click();
    } else if (event.target.closest('[data-action="gallery"]')) {
      galleryInput.click();
    }
  });

  controls.addEventListener('click', async (event) => {
    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn || isBusy) return;

    const action = actionBtn.dataset.action;
    if (action === 'native-camera') {
      nativeInput.click();
    } else if (action === 'gallery') {
      galleryInput.click();
    } else if (action === 'review') {
      if (session.pageCount > 0) {
        onGoToEditor('crop');
      }
    } else if (action === 'shutter') {
      if (!camera.isActive()) return;
      setBusy(true, 'Capturando frame...');
      try {
        const frame = await camera.captureFrame();
        if (disposed) return;
        await handleCapturedImage(frame, { openEditorAfter: true });
      } catch (error) {
        if (!disposed) {
          setBusy(false);
          onToast(error?.message || 'Erro ao capturar foto.');
        }
      }
    }
  });

  nativeInput.addEventListener('change', async () => {
    const file = nativeInput.files?.[0];
    nativeInput.value = '';
    if (!file || disposed) return;
    setBusy(true, 'Redimensionando foto (EXIF ≤ 2200px)...');
    try {
      const normalized = await processNativeCaptureFile(file);
      if (disposed) return;
      if (normalized) {
        await handleCapturedImage(normalized, { openEditorAfter: true });
      }
    } catch (error) {
      if (!disposed) {
        setBusy(false);
        onToast(error?.message || 'Erro ao importar da câmera nativa.');
      }
    }
  });

  galleryInput.addEventListener('change', async () => {
    const files = Array.from(galleryInput.files || []);
    galleryInput.value = '';
    if (files.length === 0 || disposed) return;

    setBusy(true, `Importando ${files.length} ${files.length === 1 ? 'imagem' : 'imagens'}...`);
    const addedPages = [];
    try {
      const normalizedList = await processGalleryFiles(files, ({ current, total }) => {
        if (!disposed) {
          busyTextEl.textContent = `Otimizando imagem ${current} de ${total}...`;
        }
      });
      if (disposed) return;

      for (let i = 0; i < normalizedList.length; i++) {
        if (disposed) break;
        busyTextEl.textContent = `Detectando bordas (${i + 1}/${normalizedList.length})...`;
        const added = await session.addPage(normalizedList[i], { autoProcess: false });
        addedPages.push(added);
      }

      if (disposed) {
        for (const p of addedPages) {
          const idx = session.pages.indexOf(p);
          if (idx !== -1) session.removePage(idx);
        }
        return;
      }

      updateSessionBadge();
      if (normalizedList.skippedCount > 0) {
        const n = normalizedList.skippedCount;
        onToast(
          n === 1
            ? '1 foto corrompida ou incompatível foi ignorada.'
            : `${n} fotos corrompidas ou incompatíveis foram ignoradas.`
        );
      }
      if (session.pageCount > 0) {
        onGoToEditor('crop');
      }
    } catch (error) {
      if (!disposed) {
        setBusy(false);
        onToast(error?.message || 'Erro ao importar imagens da galeria.');
      }
    }
  });

  fragment.append(header, viewfinder, controls);

  return {
    fragment,
    mount() {
      updateSessionBadge();
      initCamera();
    },
    cleanup() {
      disposed = true;
      stopLiveLoop();
      camera.stop();
      releaseCanvas(scratchCanvas);
      releaseCanvas(overlayCanvas);
    }
  };
}
