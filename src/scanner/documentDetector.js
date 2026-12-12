/**
 * Detecção automática dos 4 cantos do papel (OpenCV.js 4.10 local):
 * - Pós-captura (obrigatória): roda na foto capturada/importada e posiciona os 4 pontos
 * - Tempo real no preview (opcional/desligável): roda em resolução reduzida (<= 480px)
 * - Todos os cv.Mat e cv.MatVector são liberados rigorosamente em blocos try/finally
 */

import { createMatScope, getLoadedOpenCV, loadOpenCV } from './opencvLoader.js';
import { withBlobCanvas } from '../utils/imageUtils.js';

/**
 * Retorna um retângulo padrão normalizado [0..1] com pequena margem segura.
 * Ordem: [topo-esquerdo, topo-direito, base-direito, base-esquerdo].
 * @param {number} [margin]
 */
export function getDefaultCorners(margin = 0.06) {
  return [
    { x: margin, y: margin },
    { x: 1 - margin, y: margin },
    { x: 1 - margin, y: 1 - margin },
    { x: margin, y: 1 - margin }
  ];
}

/**
 * Ordena 4 pontos quaisquer na ordem horária padrão:
 * [0: topo-esquerdo, 1: topo-direito, 2: base-direito, 3: base-esquerdo].
 * @param {Array<{x:number, y:number}>} pts
 * @returns {Array<{x:number, y:number}>}
 */
export function orderCorners(pts) {
  if (!Array.isArray(pts) || pts.length !== 4) {
    return getDefaultCorners();
  }

  const bySum = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const topLeft = bySum[0];
  const bottomRight = bySum[3];

  const remaining = [bySum[1], bySum[2]];
  const byDiff = remaining.sort((a, b) => a.y - a.x - (b.y - b.x));
  const topRight = byDiff[0];
  const bottomLeft = byDiff[1];

  return [topLeft, topRight, bottomRight, bottomLeft];
}

/**
 * Calcula área absoluta de um quadrilátero (fórmula de Shoelace).
 * @param {Array<{x:number, y:number}>} pts
 */
export function quadArea(pts) {
  if (!pts || pts.length !== 4) return 0;
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % 4];
    sum += curr.x * next.y - next.x * curr.y;
  }
  return Math.abs(sum) / 2;
}

function segmentsProperlyOrTouchIntersect(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }

  const onSeg = (p, q, r) =>
    Math.min(p.x, q.x) - 1e-6 <= r.x &&
    r.x <= Math.max(p.x, q.x) + 1e-6 &&
    Math.min(p.y, q.y) - 1e-6 <= r.y &&
    r.y <= Math.max(p.y, q.y) + 1e-6;

  if (Math.abs(d1) <= 1e-6 && onSeg(a, b, c)) return true;
  if (Math.abs(d2) <= 1e-6 && onSeg(a, b, d)) return true;
  if (Math.abs(d3) <= 1e-6 && onSeg(c, d, a)) return true;
  if (Math.abs(d4) <= 1e-6 && onSeg(c, d, b)) return true;
  return false;
}

/**
 * Verifica se o quadrilátero é convexo, sem cruzamento de arestas e com área mínima válida.
 * @param {Array<{x:number, y:number}>} orderedPts
 * @param {number} imgW
 * @param {number} imgH
 * @param {{ minAreaRatio?: number, maxAreaRatio?: number, minSideRatio?: number }} [limits]
 */
export function isValidDocumentQuad(
  orderedPts,
  imgW,
  imgH,
  { minAreaRatio = 0.04, maxAreaRatio = 1.0, minSideRatio = 0.1 } = {}
) {
  if (!Array.isArray(orderedPts) || orderedPts.length !== 4) return false;
  if (!orderedPts.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return false;

  const imgArea = imgW * imgH;
  if (!Number.isFinite(imgArea) || imgArea <= 0) return false;

  // Verifica ausência de cruzamento entre arestas opostas
  if (
    segmentsProperlyOrTouchIntersect(orderedPts[0], orderedPts[1], orderedPts[2], orderedPts[3]) ||
    segmentsProperlyOrTouchIntersect(orderedPts[1], orderedPts[2], orderedPts[3], orderedPts[0])
  ) {
    return false;
  }

  const area = quadArea(orderedPts);
  const ratio = area / imgArea;
  if (ratio < minAreaRatio || ratio > maxAreaRatio + 1e-6) return false;

  // Verifica convexidade pelo sinal consistente do produto vetorial (escala com a área da imagem)
  const minCross = Math.max(1e-7, imgArea * 1e-6);
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const p0 = orderedPts[i];
    const p1 = orderedPts[(i + 1) % 4];
    const p2 = orderedPts[(i + 2) % 4];
    const cross = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
    if (Math.abs(cross) < minCross) return false;
    const curSign = cross > 0 ? 1 : -1;
    if (sign === 0) sign = curSign;
    else if (sign !== curSign) return false;
  }

  // Lado mínimo proporcional à menor dimensão
  const minSide = Math.min(imgW, imgH) * minSideRatio;
  for (let i = 0; i < 4; i++) {
    const a = orderedPts[i];
    const b = orderedPts[(i + 1) % 4];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    if (dist < minSide) return false;
  }

  return true;
}

/** Limites mínimos muito baixos: no recorte manual só rejeitamos geometria degenerada. */
export const MANUAL_QUAD_LIMITS = Object.freeze({ minAreaRatio: 0.002, maxAreaRatio: 1.0, minSideRatio: 0.015 });

export function isValidManualQuad(orderedPts, imgW, imgH) {
  return isValidDocumentQuad(orderedPts, imgW, imgH, MANUAL_QUAD_LIMITS);
}

/**
 * Converte pontos em pixels para coordenadas normalizadas [0..1].
 * @param {Array<{x:number, y:number}>} pts
 * @param {number} width
 * @param {number} height
 */
export function normalizeCorners(pts, width, height) {
  return pts.map((p) => ({
    x: Math.min(1, Math.max(0, p.x / width)),
    y: Math.min(1, Math.max(0, p.y / height))
  }));
}

/**
 * Converte pontos normalizados [0..1] para coordenadas em pixels.
 * @param {Array<{x:number, y:number}>} corners
 * @param {number} width
 * @param {number} height
 */
export function denormalizeCorners(corners, width, height) {
  return corners.map((p) => ({
    x: p.x * width,
    y: p.y * height
  }));
}

/**
 * Procura o maior quadrilátero de documento em uma imagem binária de bordas/máscara.
 * @param {any} cv
 * @param {any} binaryMat
 * @param {number} imgW
 * @param {number} imgH
 * @param {ReturnType<typeof createMatScope>} scope
 */
function findBestQuadInBinary(cv, binaryMat, imgW, imgH, scope) {
  const contours = scope.track(new cv.MatVector());
  const hierarchy = scope.track(new cv.Mat());

  cv.findContours(binaryMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

  let bestPts = null;
  let bestArea = 0;

  for (let i = 0; i < contours.size(); i++) {
    const contour = scope.track(contours.get(i));
    const area = cv.contourArea(contour);
    if (area < imgW * imgH * 0.1) {
      scope.release(contour);
      continue;
    }

    const peri = cv.arcLength(contour, true);
    const approx = scope.track(new cv.Mat());
    cv.approxPolyDP(contour, approx, 0.025 * peri, true);

    if (approx.rows === 4) {
      const pts = [];
      for (let r = 0; r < 4; r++) {
        pts.push({
          x: approx.data32S[r * 2],
          y: approx.data32S[r * 2 + 1]
        });
      }
      const ordered = orderCorners(pts);
      if (
        isValidDocumentQuad(ordered, imgW, imgH, {
          minAreaRatio: 0.1,
          maxAreaRatio: 0.985,
          minSideRatio: 0.15
        }) &&
        area > bestArea
      ) {
        bestArea = area;
        bestPts = ordered;
      }
    }

    scope.release(approx);
    scope.release(contour);
  }

  scope.release(hierarchy);
  scope.release(contours);
  return bestPts;
}

/**
 * Executa detecção de 4 cantos diretamente em um <canvas> já redimensionado (ex.: <= 600px).
 * Libera rigorosamente todos os cv.Mat em try/finally.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {any} cv
 * @returns {{ corners: Array<{x:number, y:number}>, detected: boolean }}
 */
export function detectCornersOnCanvas(canvas, cv) {
  const width = canvas.width;
  const height = canvas.height;
  if (!width || !height) {
    return { corners: getDefaultCorners(), detected: false };
  }

  const scope = createMatScope();
  try {
    const src = scope.track(cv.imread(canvas));
    const gray = scope.track(new cv.Mat());
    const blurred = scope.track(new cv.Mat());
    const edges = scope.track(new cv.Mat());
    const closed = scope.track(new cv.Mat());
    const kernel = scope.track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));

    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);

    // Estratégia 1: Canny + fechamento morfológico para unir bordas interrompidas
    cv.Canny(blurred, edges, 45, 140);
    cv.morphologyEx(edges, closed, cv.MORPH_CLOSE, kernel);

    let bestPts = findBestQuadInBinary(cv, closed, width, height, scope);

    // Estratégia 2 (fallback): Otsu threshold para folhas claras sobre superfícies escuras
    if (!bestPts) {
      const thresh = scope.track(new cv.Mat());
      const threshClosed = scope.track(new cv.Mat());
      cv.threshold(blurred, thresh, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.morphologyEx(thresh, threshClosed, cv.MORPH_CLOSE, kernel);
      bestPts = findBestQuadInBinary(cv, threshClosed, width, height, scope);
      scope.release(threshClosed);
      scope.release(thresh);
    }

    if (bestPts) {
      return {
        corners: normalizeCorners(bestPts, width, height),
        detected: true
      };
    }

    return {
      corners: getDefaultCorners(),
      detected: false
    };
  } finally {
    scope.dispose();
  }
}

/**
 * Detecção pós-captura obrigatória a partir de um Blob de foto.
 * @param {Blob} imageBlob
 * @returns {Promise<{ corners: Array<{x:number, y:number}>, detected: boolean }>}
 */
export async function detectDocumentCorners(imageBlob) {
  const cv = await loadOpenCV();
  return withBlobCanvas(
    imageBlob,
    (canvas) => detectCornersOnCanvas(canvas, cv),
    { maxDimension: 640 }
  );
}

/**
 * Detecção opcional em tempo real no preview da câmera (<= 480px, throttled).
 * Só executa se OpenCV já estiver pronto para nunca travar o preview.
 * @param {HTMLCanvasElement} previewCanvas
 */
export function detectCornersLivePreview(previewCanvas) {
  const cv = getLoadedOpenCV();
  if (!cv) {
    return { corners: null, detected: false };
  }
  const result = detectCornersOnCanvas(previewCanvas, cv);
  return {
    corners: result.detected ? result.corners : null,
    detected: result.detected
  };
}
