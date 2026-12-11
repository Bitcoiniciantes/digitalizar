/**
 * Componente touch de ajuste manual dos 4 cantos com Lupa Flutuante de Precisão (Seção 4.2):
 * - touch-action: none no canvas (evita scroll ou pull-to-refresh acidental)
 * - Alças de toque grandes (área de acerto >= 64x64px)
 * - Lupa flutuante (2.5x zoom + mira) posicionada acima do dedo durante o arraste
 */

import { decodeImageWithExif, releaseCanvas } from '../utils/imageUtils.js';

const HANDLE_HIT_RADIUS_CSS = 36; // 72x72px de área útil de toque
const HANDLE_DRAW_RADIUS_CSS = 13;
const LOUPE_RADIUS_CSS = 56;
const LOUPE_ZOOM = 2.4;

export class CropLoupeController {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{
   *   corners: Array<{x:number, y:number}>,
   *   onChange?: (corners: Array<{x:number, y:number}>) => void
   * }} options
   */
  constructor(canvas, { corners, onChange } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.corners = corners.map((c) => ({ ...c }));
    this.onChange = onChange;

    this.decoded = null;
    this.destroyed = false;
    this.imgRect = { x: 0, y: 0, width: 1, height: 1 };
    this.activeIndex = -1;
    this.activePointerId = null;
    this.pointerCss = { x: 0, y: 0 };
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onResize = this.resize.bind(this);

    this.canvas.style.touchAction = 'none';
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerUp);
    this.canvas.addEventListener('lostpointercapture', this._onPointerUp);
    window.addEventListener('resize', this._onResize);
  }

  /**
   * Carrega o Blob de imagem para o canvas de recorte.
   * @param {Blob} blob
   */
  async loadImage(blob) {
    if (this.destroyed) return;
    if (this.decoded) {
      this.decoded.release();
      this.decoded = null;
    }
    const decoded = await decodeImageWithExif(blob);
    if (this.destroyed) {
      decoded.release();
      return;
    }
    if (this.decoded) {
      this.decoded.release();
    }
    this.decoded = decoded;
    this.resize();
  }

  /**
   * Atualiza os 4 cantos externamente (ex.: botão "Detectar cantos" ou "Tela cheia").
   * @param {Array<{x:number, y:number}>} nextCorners
   */
  setCorners(nextCorners) {
    this.corners = nextCorners.map((c) => ({ ...c }));
    this.draw();
  }

  getCorners() {
    return this.corners.map((c) => ({ ...c }));
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));

    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(cssW * this.dpr);
    this.canvas.height = Math.round(cssH * this.dpr);

    if (this.decoded) {
      const pad = 18;
      const availW = Math.max(1, cssW - pad * 2);
      const availH = Math.max(1, cssH - pad * 2);
      const scale = Math.min(availW / this.decoded.width, availH / this.decoded.height);
      const drawW = this.decoded.width * scale;
      const drawH = this.decoded.height * scale;
      this.imgRect = {
        x: (cssW - drawW) / 2,
        y: (cssH - drawH) / 2,
        width: drawW,
        height: drawH
      };
    }

    this.draw();
  }

  _cornerToCanvasCss(corner) {
    return {
      x: this.imgRect.x + corner.x * this.imgRect.width,
      y: this.imgRect.y + corner.y * this.imgRect.height
    };
  }

  _canvasCssToNormalized(x, y) {
    const nx = (x - this.imgRect.x) / this.imgRect.width;
    const ny = (y - this.imgRect.y) / this.imgRect.height;
    return {
      x: Math.min(1, Math.max(0, nx)),
      y: Math.min(1, Math.max(0, ny))
    };
  }

  _getEventCssPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
  }

  _handlePointerDown(event) {
    if (this.destroyed || !this.decoded) return;
    if (this.activePointerId !== null) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const pt = this._getEventCssPoint(event);

    let closestIdx = -1;
    let closestDist = HANDLE_HIT_RADIUS_CSS;

    for (let i = 0; i < this.corners.length; i++) {
      const c = this._cornerToCanvasCss(this.corners[i]);
      const d = Math.hypot(pt.x - c.x, pt.y - c.y);
      if (d <= closestDist) {
        closestDist = d;
        closestIdx = i;
      }
    }

    if (closestIdx !== -1) {
      this.activeIndex = closestIdx;
      this.activePointerId = event.pointerId;
      this.pointerCss = pt;
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Ignora se pointer capture não suportado
      }
      this.draw();
    }
  }

  _handlePointerMove(event) {
    if (this.destroyed || this.activeIndex === -1 || !this.decoded) return;
    if (this.activePointerId !== null && event.pointerId !== this.activePointerId) return;
    event.preventDefault();
    const pt = this._getEventCssPoint(event);
    this.pointerCss = pt;
    this.corners[this.activeIndex] = this._canvasCssToNormalized(pt.x, pt.y);
    this.draw();
    if (typeof this.onChange === 'function') {
      this.onChange(this.getCorners());
    }
  }

  _handlePointerUp(event) {
    if (this.activeIndex === -1) return;
    if (this.activePointerId !== null && event.pointerId !== this.activePointerId) return;
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      // Ignora
    }
    this.activeIndex = -1;
    this.activePointerId = null;
    if (!this.destroyed) {
      this.draw();
    }
  }

  draw() {
    if (!this.ctx) return;
    const cssW = this.canvas.width / this.dpr;
    const cssH = this.canvas.height / this.dpr;

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    if (!this.decoded) {
      ctx.restore();
      return;
    }

    // 1. Imagem base
    ctx.drawImage(this.decoded.source, this.imgRect.x, this.imgRect.y, this.imgRect.width, this.imgRect.height);

    const pts = this.corners.map((c) => this._cornerToCanvasCss(c));

    // 2. Máscara escura fora do quadrilátero selecionado
    ctx.save();
    ctx.fillStyle = 'rgba(7, 11, 16, 0.56)';
    ctx.beginPath();
    ctx.rect(0, 0, cssW, cssH);
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    // 3. Contorno verde de alto contraste
    ctx.save();
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2.6;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    // 4. Alças de toque dos 4 cantos
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const isActive = i === this.activeIndex;
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, isActive ? HANDLE_DRAW_RADIUS_CSS + 3 : HANDLE_DRAW_RADIUS_CSS, 0, Math.PI * 2);
      ctx.fillStyle = isActive ? 'rgba(52, 211, 153, 0.36)' : 'rgba(16, 185, 129, 0.25)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = isActive ? '#34D399' : '#10B981';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.restore();
    }

    // 5. Lupa de precisão flutuante acima do dedo durante o arraste
    if (this.activeIndex !== -1) {
      this._drawMagnifyingLoupe(ctx, pts[this.activeIndex], cssW, cssH);
    }

    ctx.restore();
  }

  /**
   * Desenha lupa circular ampliada 2.4x com mira central acima do dedo.
   */
  _drawMagnifyingLoupe(ctx, cornerCss, cssW, cssH) {
    const cornerNorm = this.corners[this.activeIndex];
    const r = LOUPE_RADIUS_CSS;

    // Posiciona acima do dedo; se próximo do topo, desloca para lateral oposta superior para o polegar nunca cobrir
    let cx = cornerCss.x;
    let cy = cornerCss.y - r - 52;
    if (cy - r < 10) {
      cy = Math.max(r + 12, cornerCss.y + r + 52);
      if (cy + r > cssH - 10) {
        cy = r + 14;
        cx = cornerCss.x < cssW / 2 ? cssW - r - 14 : r + 14;
      }
    }
    cx = Math.min(cssW - r - 10, Math.max(r + 10, cx));

    const srcX = cornerNorm.x * this.decoded.width;
    const srcY = cornerNorm.y * this.decoded.height;
    const sampleRadiusX = (r / this.imgRect.width) * (this.decoded.width / LOUPE_ZOOM);
    const sampleRadiusY = (r / this.imgRect.height) * (this.decoded.height / LOUPE_ZOOM);

    ctx.save();
    // Sombra da lupa
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#0B0F14';
    ctx.fill();
    ctx.shadowBlur = 0;

    // Recorte circular + imagem ampliada
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
    ctx.clip();

    ctx.drawImage(
      this.decoded.source,
      srcX - sampleRadiusX,
      srcY - sampleRadiusY,
      sampleRadiusX * 2,
      sampleRadiusY * 2,
      cx - r,
      cy - r,
      r * 2,
      r * 2
    );

    // Mira de precisão central
    ctx.strokeStyle = '#34D399';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy);
    ctx.lineTo(cx + 14, cy);
    ctx.moveTo(cx, cy - 14);
    ctx.lineTo(cx, cy + 14);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#10B981';
    ctx.fill();
    ctx.restore();

    // Anel externo da lupa
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = '#34D399';
    ctx.stroke();
    ctx.restore();
  }

  destroy() {
    this.destroyed = true;
    if (this.activePointerId !== null) {
      try {
        this.canvas.releasePointerCapture(this.activePointerId);
      } catch {
        // Ignora
      }
      this.activePointerId = null;
    }
    this.activeIndex = -1;
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    this.canvas.removeEventListener('lostpointercapture', this._onPointerUp);
    window.removeEventListener('resize', this._onResize);

    if (this.decoded) {
      this.decoded.release();
      this.decoded = null;
    }
    releaseCanvas(this.canvas);
  }
}
