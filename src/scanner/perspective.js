/**
 * Correção de perspectiva (warpPerspective) e rotação (90° esquerda/direita) usando OpenCV.js 4.10 local.
 * Todo cv.Mat é liberado estritamente em blocos try/finally com .delete().
 */

import { createMatScope, loadOpenCV } from './opencvLoader.js';
import { denormalizeCorners, isValidDocumentQuad, orderCorners } from './documentDetector.js';
import {
  canvasToBlob,
  computeBoundedSize,
  createThumbnailFromSource,
  DEFAULT_JPEG_QUALITY,
  MAX_SCAN_DIMENSION,
  releaseCanvas,
  withBlobCanvas
} from '../utils/imageUtils.js';

/**
 * Calcula as dimensões naturais do papel retificado a partir dos 4 cantos em pixels,
 * respeitando o teto preventivo de 2200px no lado maior.
 * @param {Array<{x:number, y:number}>} orderedPx
 * @param {number} [maxDimension]
 */
export function computeWarpDimensions(orderedPx, maxDimension = MAX_SCAN_DIMENSION) {
  const [tl, tr, br, bl] = orderedPx;
  const widthTop = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const widthBottom = Math.hypot(br.x - bl.x, br.y - bl.y);
  const heightRight = Math.hypot(br.x - tr.x, br.y - tr.y);
  const heightLeft = Math.hypot(bl.x - tl.x, bl.y - tl.y);

  const rawW = Math.max(32, Math.round(Math.max(widthTop, widthBottom)));
  const rawH = Math.max(32, Math.round(Math.max(heightLeft, heightRight)));

  return computeBoundedSize(rawW, rawH, maxDimension);
}

/**
 * Executa warpPerspective e rotação (0/90/180/270) retornando um cv.Mat já rastreado no scope informado.
 *
 * @param {any} cv
 * @param {any} srcMat
 * @param {Array<{x:number, y:number}>} normalizedCorners
 * @param {number} rotationDeg
 * @param {ReturnType<typeof createMatScope>} scope
 * @returns {any} cv.Mat RGBA retificado e rotacionado (registrado no scope)
 */
export function warpAndRotateMat(cv, srcMat, normalizedCorners, rotationDeg, scope) {
  const srcW = srcMat.cols;
  const srcH = srcMat.rows;

  if (!Array.isArray(normalizedCorners) || normalizedCorners.length !== 4) {
    throw new Error('Área de recorte inválida: ajuste os 4 cantos sem cruzamento e com área mínima.');
  }

  const rawPxCorners = denormalizeCorners(normalizedCorners, srcW, srcH);
  if (!isValidDocumentQuad(rawPxCorners, srcW, srcH)) {
    throw new Error('Área de recorte inválida: os 4 cantos devem formar uma área convexa, sem cruzamento e com tamanho mínimo.');
  }

  const pxCorners = orderCorners(rawPxCorners);
  const { width: dstW, height: dstH } = computeWarpDimensions(pxCorners, MAX_SCAN_DIMENSION);

  const srcTri = scope.track(
    cv.matFromArray(4, 1, cv.CV_32FC2, [
      pxCorners[0].x,
      pxCorners[0].y,
      pxCorners[1].x,
      pxCorners[1].y,
      pxCorners[2].x,
      pxCorners[2].y,
      pxCorners[3].x,
      pxCorners[3].y
    ])
  );

  const dstTri = scope.track(
    cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, dstW - 1, 0, dstW - 1, dstH - 1, 0, dstH - 1])
  );

  const transform = scope.track(cv.getPerspectiveTransform(srcTri, dstTri));
  const warped = scope.track(new cv.Mat());

  cv.warpPerspective(
    srcMat,
    warped,
    transform,
    new cv.Size(dstW, dstH),
    cv.INTER_LINEAR,
    cv.BORDER_REPLICATE,
    new cv.Scalar()
  );

  // Libera intermediários imediatamente para manter pico de RAM baixo no iOS
  scope.release(transform);
  scope.release(dstTri);
  scope.release(srcTri);

  const normRot = ((rotationDeg % 360) + 360) % 360;
  if (normRot === 0) {
    return warped;
  }

  const rotated = scope.track(new cv.Mat());
  if (normRot === 90) {
    cv.rotate(warped, rotated, cv.ROTATE_90_CLOCKWISE);
  } else if (normRot === 180) {
    cv.rotate(warped, rotated, cv.ROTATE_180);
  } else if (normRot === 270) {
    cv.rotate(warped, rotated, cv.ROTATE_90_COUNTERCLOCKWISE);
  } else {
    warped.copyTo(rotated);
  }

  scope.release(warped);
  return rotated;
}

/**
 * Aplica correção de perspectiva e rotação a partir de um Blob original e retorna Blob JPEG + miniatura.
 * @param {Blob} originalBlob
 * @param {Array<{x:number, y:number}>} normalizedCorners
 * @param {number} [rotationDeg]
 */
export async function warpDocumentBlob(originalBlob, normalizedCorners, rotationDeg = 0) {
  const cv = await loadOpenCV();

  return withBlobCanvas(originalBlob, async (srcCanvas) => {
    const scope = createMatScope();
    const outCanvas = document.createElement('canvas');
    try {
      const srcMat = scope.track(cv.imread(srcCanvas));
      const resultMat = warpAndRotateMat(cv, srcMat, normalizedCorners, rotationDeg, scope);
      scope.release(srcMat);

      outCanvas.width = resultMat.cols;
      outCanvas.height = resultMat.rows;
      cv.imshow(outCanvas, resultMat);

      const blob = await canvasToBlob(outCanvas, 'image/jpeg', DEFAULT_JPEG_QUALITY);
      const thumbnailBlob = await createThumbnailFromSource(outCanvas, outCanvas.width, outCanvas.height);

      return {
        blob,
        thumbnailBlob,
        width: outCanvas.width,
        height: outCanvas.height
      };
    } finally {
      scope.dispose();
      releaseCanvas(outCanvas);
    }
  });
}
