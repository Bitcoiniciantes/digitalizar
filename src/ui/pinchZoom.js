/**
 * Controlador de Pinch-to-Zoom (2 dedos) e Duplo Toque (1x <-> 2.5x) para o Visualizador mobile:
 * - Mantém `touch-action: pan-y` quando zoom === 1x para NUNCA travar a rolagem vertical da página
 * - Alterna para `touch-action: none` quando zoom > 1x permitindo pan fluido limitado às bordas da imagem
 * - Suporta pinça com 2 dedos, duplo toque (touch e dblclick) e reset em 1 toque
 */

export const MIN_ZOOM_SCALE = 1;
export const MAX_ZOOM_SCALE = 4;
export const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_WINDOW_MS = 320;
const DOUBLE_TAP_MAX_DIST_PX = 36;

/**
 * Limita a escala de zoom ao intervalo seguro [1, 4].
 * @param {number} scale
 */
export function clampZoomScale(scale) {
  if (!Number.isFinite(scale) || scale <= MIN_ZOOM_SCALE) return MIN_ZOOM_SCALE;
  return Math.min(MAX_ZOOM_SCALE, scale);
}

/**
 * Retorna a próxima escala ao dar duplo toque (1x <-> 2.5x).
 * @param {number} currentScale
 */
export function computeNextDoubleTapScale(currentScale) {
  return currentScale > 1.08 ? MIN_ZOOM_SCALE : DOUBLE_TAP_SCALE;
}

/**
 * Limita o deslocamento de pan (tx, ty) para que a imagem ampliada nunca saia dos limites visíveis.
 * @param {number} tx
 * @param {number} ty
 * @param {number} scale
 * @param {number} containerW
 * @param {number} containerH
 */
export function clampPanOffset(tx, ty, scale, containerW, containerH) {
  if (scale <= 1.001 || containerW <= 0 || containerH <= 0) {
    return { tx: 0, ty: 0 };
  }
  const maxX = ((scale - 1) * containerW) / 2;
  const maxY = ((scale - 1) * containerH) / 2;
  return {
    tx: Math.max(-maxX, Math.min(maxX, tx)),
    ty: Math.max(-maxY, Math.min(maxY, ty))
  };
}

/**
 * Retorna o valor ideal de `touch-action` conforme o nível de zoom atual.
 * Em 1x mantém `pan-y` para rolagem vertical livre; ampliado usa `none` para pan 2D.
 * @param {number} scale
 */
export function getTouchActionForScale(scale) {
  return scale > 1.02 ? 'none' : 'pan-y';
}

export class PinchZoomController {
  /**
   * @param {HTMLElement} viewportEl
   * @param {HTMLElement} targetEl
   * @param {{ onScaleChange?: (scale: number) => void }} [options]
   */
  constructor(viewportEl, targetEl, { onScaleChange } = {}) {
    this.viewportEl = viewportEl;
    this.targetEl = targetEl;
    this.onScaleChange = onScaleChange;

    this.scale = MIN_ZOOM_SCALE;
    this.tx = 0;
    this.ty = 0;

    // Estado de pinça (2 dedos)
    this.isPinching = false;
    this.pinchStartDist = 0;
    this.pinchStartScale = 1;
    this.pinchStartTx = 0;
    this.pinchStartTy = 0;
    this.pinchStartMid = { x: 0, y: 0 };

    // Estado de pan (1 dedo quando ampliado)
    this.isPanning = false;
    this.panStartX = 0;
    this.panStartY = 0;
    this.panOriginTx = 0;
    this.panOriginTy = 0;

    // Estado de duplo toque
    this.lastTapTime = 0;
    this.lastTapX = 0;
    this.lastTapY = 0;
    this.multiTouchActive = false;

    this._onTouchStart = this._handleTouchStart.bind(this);
    this._onTouchMove = this._handleTouchMove.bind(this);
    this._onTouchEnd = this._handleTouchEnd.bind(this);
    this._onTouchCancel = this._handleTouchCancel.bind(this);
    this._onDblClick = this._handleDblClick.bind(this);

    this.viewportEl.style.touchAction = getTouchActionForScale(this.scale);
    this.viewportEl.addEventListener('touchstart', this._onTouchStart, { passive: false });
    this.viewportEl.addEventListener('touchmove', this._onTouchMove, { passive: false });
    this.viewportEl.addEventListener('touchend', this._onTouchEnd, { passive: true });
    this.viewportEl.addEventListener('touchcancel', this._onTouchCancel, { passive: true });
    this.viewportEl.addEventListener('dblclick', this._onDblClick);

    this._applyTransform(false);
  }

  _getDistance(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  _getMidpoint(t1, t2) {
    return {
      x: (t1.clientX + t2.clientX) / 2,
      y: (t1.clientY + t2.clientY) / 2
    };
  }

  _applyTransform(animate = false) {
    const rect = this.viewportEl.getBoundingClientRect();
    const clamped = clampPanOffset(this.tx, this.ty, this.scale, rect.width, rect.height);
    this.tx = clamped.tx;
    this.ty = clamped.ty;

    this.targetEl.style.transition = animate ? 'transform 180ms ease-out' : 'none';
    this.targetEl.style.transform = `translate3d(${this.tx.toFixed(1)}px, ${this.ty.toFixed(1)}px, 0) scale(${this.scale.toFixed(3)})`;
    this.viewportEl.style.touchAction = getTouchActionForScale(this.scale);
    this.viewportEl.dataset.zoomScale = this.scale.toFixed(2);

    if (typeof this.onScaleChange === 'function') {
      this.onScaleChange(this.scale);
    }
  }

  toggleDoubleTapZoom(clientX, clientY) {
    const nextScale = computeNextDoubleTapScale(this.scale);
    if (nextScale === MIN_ZOOM_SCALE) {
      this.scale = MIN_ZOOM_SCALE;
      this.tx = 0;
      this.ty = 0;
      this._applyTransform(true);
      return;
    }

    const rect = this.viewportEl.getBoundingClientRect();
    const relX = clientX - (rect.left + rect.width / 2);
    const relY = clientY - (rect.top + rect.height / 2);

    this.scale = nextScale;
    this.tx = -relX * (nextScale - 1);
    this.ty = -relY * (nextScale - 1);
    this._applyTransform(true);
  }

  reset() {
    this.scale = MIN_ZOOM_SCALE;
    this.tx = 0;
    this.ty = 0;
    this.isPinching = false;
    this.isPanning = false;
    this._applyTransform(true);
  }

  _handleDblClick(event) {
    event.preventDefault();
    this.toggleDoubleTapZoom(event.clientX, event.clientY);
  }

  _handleTouchStart(event) {
    if (event.touches.length > 2) {
      this.multiTouchActive = true;
      this.isPinching = false;
      this.isPanning = false;
      this.lastTapTime = 0;
      if (this.scale <= 1.05) {
        this.reset();
      }
      return;
    }

    if (event.touches.length === 2) {
      event.preventDefault();
      this.multiTouchActive = true;
      this.lastTapTime = 0;
      this.isPinching = true;
      this.isPanning = false;
      this.pinchStartDist = Math.max(10, this._getDistance(event.touches[0], event.touches[1]));
      this.pinchStartScale = this.scale;
      this.pinchStartTx = this.tx;
      this.pinchStartTy = this.ty;
      this.pinchStartMid = this._getMidpoint(event.touches[0], event.touches[1]);
      return;
    }

    if (event.touches.length === 1 && this.scale > 1.02) {
      this.isPanning = true;
      this.panStartX = event.touches[0].clientX;
      this.panStartY = event.touches[0].clientY;
      this.panOriginTx = this.tx;
      this.panOriginTy = this.ty;
    }
  }

  _handleTouchMove(event) {
    if (event.touches.length > 2) {
      this.multiTouchActive = true;
      this.isPinching = false;
      this.isPanning = false;
      this.lastTapTime = 0;
      if (this.scale <= 1.05) {
        this.reset();
      }
      return;
    }

    if (this.isPinching && event.touches.length === 2) {
      event.preventDefault();
      const dist = this._getDistance(event.touches[0], event.touches[1]);
      const mid = this._getMidpoint(event.touches[0], event.touches[1]);
      const ratio = dist / this.pinchStartDist;

      this.scale = clampZoomScale(this.pinchStartScale * ratio);
      this.tx = this.pinchStartTx + (mid.x - this.pinchStartMid.x);
      this.ty = this.pinchStartTy + (mid.y - this.pinchStartMid.y);
      this._applyTransform(false);
      return;
    }

    if (this.isPanning && event.touches.length === 1 && this.scale > 1.02) {
      event.preventDefault();
      const dx = event.touches[0].clientX - this.panStartX;
      const dy = event.touches[0].clientY - this.panStartY;
      this.tx = this.panOriginTx + dx;
      this.ty = this.panOriginTy + dy;
      this._applyTransform(false);
    }
  }

  _handleTouchCancel() {
    this.isPinching = false;
    this.isPanning = false;
    this.lastTapTime = 0;
    this.multiTouchActive = false;
    if (this.scale <= 1.05) {
      this.reset();
    }
  }

  _handleTouchEnd(event) {
    if (event.type === 'touchcancel') {
      this._handleTouchCancel();
      return;
    }

    if (this.isPinching && event.touches.length < 2) {
      this.isPinching = false;
      if (this.scale <= 1.05) {
        this.reset();
      }
      if (event.touches.length === 0) {
        this.multiTouchActive = false;
      }
      return;
    }

    if (event.touches.length === 0 && this.multiTouchActive) {
      this.multiTouchActive = false;
      this.isPanning = false;
      return;
    }

    if (event.touches.length === 0 && event.changedTouches.length === 1) {
      const touch = event.changedTouches[0];
      const moved = this.isPanning
        ? Math.hypot(touch.clientX - this.panStartX, touch.clientY - this.panStartY)
        : 0;
      this.isPanning = false;

      if (moved < 12) {
        const now = Date.now();
        const distFromPrev = Math.hypot(touch.clientX - this.lastTapX, touch.clientY - this.lastTapY);
        if (now - this.lastTapTime <= DOUBLE_TAP_WINDOW_MS && distFromPrev <= DOUBLE_TAP_MAX_DIST_PX) {
          this.lastTapTime = 0;
          this.toggleDoubleTapZoom(touch.clientX, touch.clientY);
        } else {
          this.lastTapTime = now;
          this.lastTapX = touch.clientX;
          this.lastTapY = touch.clientY;
        }
      }
    }
  }

  destroy() {
    this.viewportEl.removeEventListener('touchstart', this._onTouchStart);
    this.viewportEl.removeEventListener('touchmove', this._onTouchMove);
    this.viewportEl.removeEventListener('touchend', this._onTouchEnd);
    this.viewportEl.removeEventListener('touchcancel', this._onTouchCancel);
    this.viewportEl.removeEventListener('dblclick', this._onDblClick);
  }
}
