/**
 * Serviço de câmera WebRTC 100% mobile (foco Safari iOS e Chrome Android):
 * - Solicita câmera traseira (facingMode: "environment")
 * - Anexa a <video playsinline autoplay muted>
 * - Captura frame via <canvas> (zero dependência da API ImageCapture)
 * - Encerra tracks imediatamente ao sair da tela ou minimizar o app (visibilitychange)
 */

import {
  canvasToBlob,
  computeBoundedSize,
  createThumbnailFromSource,
  DEFAULT_JPEG_QUALITY,
  MAX_SCAN_DIMENSION,
  releaseCanvas
} from '../utils/imageUtils.js';

export class CameraService {
  constructor() {
    /** @type {MediaStream|null} */
    this.stream = null;
    /** @type {HTMLVideoElement|null} */
    this.videoEl = null;
    this._onVisibilityChange = null;
  }

  /**
   * Verifica se o navegador suporta getUserMedia (requer HTTPS ou localhost).
   */
  static isSupported() {
    return (
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices) &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
    );
  }

  /**
   * Inicia o streaming da câmera traseira no elemento <video>.
   * @param {HTMLVideoElement} videoEl
   * @param {{ onInterrupted?: () => void }} [options]
   */
  async start(videoEl, { onInterrupted } = {}) {
    this.stop();

    if (!CameraService.isSupported()) {
      throw new Error(
        'Câmera ao vivo indisponível neste navegador (verifique se está usando HTTPS). Use o botão "Câmera nativa" abaixo.'
      );
    }

    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('autoplay', '');
    videoEl.setAttribute('muted', '');
    videoEl.playsInline = true;
    videoEl.muted = true;
    videoEl.autoplay = true;

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });
    } catch (firstError) {
      // Fallback para constraints mínimas se algum aparelho rejeitar width/height ideal
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false
        });
      } catch (secondError) {
        const errName = secondError?.name || firstError?.name || '';
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
          throw new Error(
            'Permissão de câmera negada. Libere a câmera nas configurações do navegador ou use "Câmera nativa".'
          );
        }
        if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          throw new Error('Nenhuma câmera encontrada neste aparelho. Você pode importar imagens da galeria.');
        }
        throw new Error('Não foi possível abrir a câmera ao vivo. Tente usar "Câmera nativa" ou "Galeria".');
      }
    }

    this.stream = stream;
    this.videoEl = videoEl;

    try {
      videoEl.srcObject = stream;

      await new Promise((resolve, reject) => {
        if (videoEl.readyState >= 1 && videoEl.videoWidth > 0) {
          resolve();
          return;
        }

        let timeoutId = null;
        const cleanup = () => {
          if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
          videoEl.removeEventListener('loadedmetadata', onLoaded);
          videoEl.removeEventListener('error', onError);
        };
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error('Erro ao iniciar o vídeo da câmera.'));
        };

        timeoutId = setTimeout(() => {
          cleanup();
          reject(new Error('Tempo esgotado ao iniciar o vídeo da câmera. Use "Câmera nativa" ou "Galeria".'));
        }, 8000);

        videoEl.addEventListener('loadedmetadata', onLoaded, { once: true });
        videoEl.addEventListener('error', onError, { once: true });
      });
    } catch (error) {
      this.stop();
      throw error;
    }

    try {
      await videoEl.play();
    } catch {
      // Safari pode requerer gesto ou já estar tocando; o frame continua disponível se readyState >= 2
    }

    // Encerra a câmera ao minimizar o app para não drenar bateria nem travar reabertura no iOS
    this._onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        this.stop();
        if (typeof onInterrupted === 'function') {
          onInterrupted();
        }
      }
    };
    document.addEventListener('visibilitychange', this._onVisibilityChange);

    return {
      width: videoEl.videoWidth,
      height: videoEl.videoHeight
    };
  }

  /**
   * Indica se o vídeo está ativo com dimensões válidas.
   */
  isActive() {
    return Boolean(this.stream && this.videoEl && this.videoEl.videoWidth > 0 && this.videoEl.videoHeight > 0);
  }

  /**
   * Captura um frame nítido via <canvas> limitado a 2200px e retorna Blob JPEG + miniatura.
   * @returns {Promise<{ blob: Blob, thumbnailBlob: Blob, width: number, height: number }>}
   */
  async captureFrame() {
    if (!this.isActive()) {
      throw new Error('A câmera não está pronta para captura.');
    }

    const srcW = this.videoEl.videoWidth;
    const srcH = this.videoEl.videoHeight;
    const target = computeBoundedSize(srcW, srcH, MAX_SCAN_DIMENSION);

    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;

    try {
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.videoEl, 0, 0, target.width, target.height);

      const blob = await canvasToBlob(canvas, 'image/jpeg', DEFAULT_JPEG_QUALITY);
      const thumbnailBlob = await createThumbnailFromSource(canvas, target.width, target.height);
      return {
        blob,
        thumbnailBlob,
        width: target.width,
        height: target.height
      };
    } finally {
      releaseCanvas(canvas);
    }
  }

  /**
   * Desenha um frame reduzido (máx. 480px de largura) em um canvas reutilizável para detecção ao vivo throttled.
   * @param {HTMLCanvasElement} scratchCanvas
   * @param {number} [maxWidth]
   * @returns {{ width: number, height: number } | null}
   */
  grabPreviewFrame(scratchCanvas, maxWidth = 480) {
    if (!this.isActive()) return null;
    const srcW = this.videoEl.videoWidth;
    const srcH = this.videoEl.videoHeight;
    const scale = srcW > maxWidth ? maxWidth / srcW : 1;
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    if (scratchCanvas.width !== w || scratchCanvas.height !== h) {
      scratchCanvas.width = w;
      scratchCanvas.height = h;
    }

    const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(this.videoEl, 0, 0, w, h);
    return { width: w, height: h };
  }

  /**
   * Libera todas as tracks de mídia e desvincula o elemento <video>.
   */
  stop() {
    if (this._onVisibilityChange) {
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
      this._onVisibilityChange = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignora
        }
      }
      this.stream = null;
    }

    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.srcObject = null;
      } catch {
        // ignora
      }
      this.videoEl = null;
    }
  }
}
