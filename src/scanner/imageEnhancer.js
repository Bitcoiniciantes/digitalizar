/**
 * Pipeline de processamento de imagem não destrutivo (OpenCV.js 4.10 local):
 * 6 filtros obrigatórios:
 *   1. original       — Original
 *   2. color          — Colorido realçado
 *   3. grayscale      — Tons de cinza
 *   4. bw             — Preto e branco (limiarização adaptativa para texto nítido)
 *   5. high_contrast  — Alto contraste
 *   6. optimized      — Documento otimizado (remoção de sombras e fundo branco limpo)
 *
 * Ajustes manuais: brilho (-50..50), contraste (-50..50), nitidez (0..100).
 * Sempre parte do originalBlob preservado (não destrutivo) e libera 100% dos cv.Mat em try/finally.
 */

import { createMatScope, loadOpenCV } from './opencvLoader.js';
import { warpAndRotateMat } from './perspective.js';
import { getDefaultCorners } from './documentDetector.js';
import {
  canvasToBlob,
  createThumbnailFromSource,
  DEFAULT_JPEG_QUALITY,
  releaseCanvas,
  withBlobCanvas
} from '../utils/imageUtils.js';

export const FILTER_LIST = [
  { id: 'optimized', label: 'Otimizado' },
  { id: 'original', label: 'Original' },
  { id: 'color', label: 'Colorido' },
  { id: 'grayscale', label: 'Cinza' },
  { id: 'bw', label: 'P&B Texto' },
  { id: 'high_contrast', label: 'Alto Contraste' }
];

export const DEFAULT_ADJUSTMENTS = {
  brightness: 0,
  contrast: 0,
  sharpness: 0
};

/**
 * Aplica unsharp mask leve/médio em um Mat RGBA ou BGR/Gray.
 * @param {any} cv
 * @param {any} mat
 * @param {number} amount - 0..1.5
 * @param {ReturnType<typeof createMatScope>} scope
 */
function applyUnsharpMask(cv, mat, amount, scope) {
  if (amount <= 0.01) return;
  const blurred = scope.track(new cv.Mat());
  cv.GaussianBlur(mat, blurred, new cv.Size(0, 0), 1.6);
  cv.addWeighted(mat, 1 + amount, blurred, -amount, 0, mat);
  scope.release(blurred);
}

/**
 * Remove sombras estimando a iluminação de fundo em canal único via dilatação + blur
 * e normalizando (divisão por fundo) para papel branco limpo com texto escuro.
 * @param {any} cv
 * @param {any} singleChannelMat
 * @param {ReturnType<typeof createMatScope>} scope
 * @returns {any} novo cv.Mat 8UC1 normalizado (registrado no scope)
 */
function removeShadowsSingleChannel(cv, singleChannelMat, scope) {
  // Kernel proporcional à resolução para estimar fundo iluminado sem apagar letras
  const dim = Math.max(singleChannelMat.cols, singleChannelMat.rows);
  const kSize = Math.max(15, Math.min(41, (Math.round(dim / 45) | 1)));

  const kernel = scope.track(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(7, 7)));
  const dilated = scope.track(new cv.Mat());
  const bg = scope.track(new cv.Mat());
  const floatImg = scope.track(new cv.Mat());
  const floatBg = scope.track(new cv.Mat());
  const divided = scope.track(new cv.Mat());
  const out = scope.track(new cv.Mat());

  cv.dilate(singleChannelMat, dilated, kernel);
  cv.GaussianBlur(dilated, bg, new cv.Size(kSize, kSize), 0);

  singleChannelMat.convertTo(floatImg, cv.CV_32F);
  bg.convertTo(floatBg, cv.CV_32F);
  // Evita divisão por zero somando 1.0 ao fundo
  const ones = scope.track(new cv.Mat(floatBg.rows, floatBg.cols, cv.CV_32F, new cv.Scalar(1)));
  cv.add(floatBg, ones, floatBg);
  cv.divide(floatImg, floatBg, divided, 255.0);

  // Leve estiramento para deixar papel bem branco e tinta bem nítida
  divided.convertTo(out, cv.CV_8U, 1.12, -16);

  scope.release(ones);
  scope.release(divided);
  scope.release(floatBg);
  scope.release(floatImg);
  scope.release(bg);
  scope.release(dilated);
  scope.release(kernel);

  return out;
}

/**
 * Aplica um dos 6 filtros obrigatórios sobre um Mat RGBA e retorna o novo Mat RGBA no scope.
 * @param {any} cv
 * @param {any} rgbaMat
 * @param {string} filterId
 * @param {ReturnType<typeof createMatScope>} scope
 */
function applyFilterToRgbaMat(cv, rgbaMat, filterId, scope) {
  if (filterId === 'original') {
    const copy = scope.track(rgbaMat.clone());
    return copy;
  }

  if (filterId === 'color') {
    // Colorido realçado: melhora contraste local e saturação preservando carimbos/assinaturas
    const rgb = scope.track(new cv.Mat());
    const hsv = scope.track(new cv.Mat());
    const channels = scope.track(new cv.MatVector());
    const outRgba = scope.track(new cv.Mat());

    cv.cvtColor(rgbaMat, rgb, cv.COLOR_RGBA2RGB);
    rgb.convertTo(rgb, -1, 1.16, 4);
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    cv.split(hsv, channels);

    const h = scope.track(channels.get(0));
    const s = scope.track(channels.get(1));
    const v = scope.track(channels.get(2));
    s.convertTo(s, -1, 1.24, 0);
    v.convertTo(v, -1, 1.06, 4);

    const mergedChannels = scope.track(new cv.MatVector());
    mergedChannels.push_back(h);
    mergedChannels.push_back(s);
    mergedChannels.push_back(v);
    cv.merge(mergedChannels, hsv);
    cv.cvtColor(hsv, rgb, cv.COLOR_HSV2RGB);
    applyUnsharpMask(cv, rgb, 0.35, scope);
    cv.cvtColor(rgb, outRgba, cv.COLOR_RGB2RGBA);

    scope.release(mergedChannels);
    scope.release(v);
    scope.release(s);
    scope.release(h);
    scope.release(channels);
    scope.release(hsv);
    scope.release(rgb);
    return outRgba;
  }

  if (filterId === 'grayscale') {
    const gray = scope.track(new cv.Mat());
    const norm = scope.track(new cv.Mat());
    const outRgba = scope.track(new cv.Mat());

    cv.cvtColor(rgbaMat, gray, cv.COLOR_RGBA2GRAY);
    cv.normalize(gray, norm, 0, 255, cv.NORM_MINMAX);
    cv.cvtColor(norm, outRgba, cv.COLOR_GRAY2RGBA);

    scope.release(norm);
    scope.release(gray);
    return outRgba;
  }

  if (filterId === 'bw') {
    // Preto e branco com limiarização adaptativa Gaussiana para texto ultra nítido
    const gray = scope.track(new cv.Mat());
    const clean = scope.track(new cv.Mat());
    const bw = scope.track(new cv.Mat());
    const outRgba = scope.track(new cv.Mat());

    cv.cvtColor(rgbaMat, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, clean, new cv.Size(3, 3), 0);

    const blockSize = Math.max(15, Math.min(35, (Math.round(Math.max(gray.cols, gray.rows) / 60) | 1)));
    cv.adaptiveThreshold(clean, bw, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, blockSize, 12);
    cv.cvtColor(bw, outRgba, cv.COLOR_GRAY2RGBA);

    scope.release(bw);
    scope.release(clean);
    scope.release(gray);
    return outRgba;
  }

  if (filterId === 'high_contrast') {
    const gray = scope.track(new cv.Mat());
    const stretched = scope.track(new cv.Mat());
    const outRgba = scope.track(new cv.Mat());

    cv.cvtColor(rgbaMat, gray, cv.COLOR_RGBA2GRAY);
    cv.normalize(gray, stretched, 0, 255, cv.NORM_MINMAX);
    stretched.convertTo(stretched, -1, 1.55, -55);
    applyUnsharpMask(cv, stretched, 0.55, scope);
    cv.cvtColor(stretched, outRgba, cv.COLOR_GRAY2RGBA);

    scope.release(stretched);
    scope.release(gray);
    return outRgba;
  }

  // 'optimized' — Documento otimizado: remoção de sombras preservando cores suaves e fundo branco limpo
  const rgb = scope.track(new cv.Mat());
  const planes = scope.track(new cv.MatVector());
  const merged = scope.track(new cv.MatVector());
  const outRgb = scope.track(new cv.Mat());
  const outRgba = scope.track(new cv.Mat());

  cv.cvtColor(rgbaMat, rgb, cv.COLOR_RGBA2RGB);
  cv.split(rgb, planes);

  const cleanedPlanes = [];
  for (let i = 0; i < 3; i++) {
    const ch = scope.track(planes.get(i));
    const cleanCh = removeShadowsSingleChannel(cv, ch, scope);
    scope.release(ch);
    cleanedPlanes.push(cleanCh);
    merged.push_back(cleanCh);
  }

  cv.merge(merged, outRgb);
  applyUnsharpMask(cv, outRgb, 0.4, scope);
  cv.cvtColor(outRgb, outRgba, cv.COLOR_RGB2RGBA);

  for (const p of cleanedPlanes) scope.release(p);
  scope.release(outRgb);
  scope.release(merged);
  scope.release(planes);
  scope.release(rgb);
  return outRgba;
}

/**
 * Aplica ajustes manuais (brilho, contraste, nitidez) in-place sobre um Mat RGBA.
 * @param {any} cv
 * @param {any} rgbaMat
 * @param {{ brightness?: number, contrast?: number, sharpness?: number }} adjustments
 * @param {ReturnType<typeof createMatScope>} scope
 */
function applyManualAdjustments(cv, rgbaMat, adjustments, scope) {
  const brightness = Number(adjustments?.brightness) || 0; // -50..50
  const contrast = Number(adjustments?.contrast) || 0; // -50..50
  const sharpness = Number(adjustments?.sharpness) || 0; // 0..100

  if (brightness !== 0 || contrast !== 0) {
    const rgb = scope.track(new cv.Mat());
    cv.cvtColor(rgbaMat, rgb, cv.COLOR_RGBA2RGB);

    const alpha = Math.max(0.4, 1 + contrast / 50);
    const beta = brightness * 1.4 + 128 * (1 - alpha);
    rgb.convertTo(rgb, -1, alpha, beta);

    cv.cvtColor(rgb, rgbaMat, cv.COLOR_RGB2RGBA);
    scope.release(rgb);
  }

  if (sharpness > 0) {
    const rgb = scope.track(new cv.Mat());
    cv.cvtColor(rgbaMat, rgb, cv.COLOR_RGBA2RGB);
    applyUnsharpMask(cv, rgb, (sharpness / 100) * 1.15, scope);
    cv.cvtColor(rgb, rgbaMat, cv.COLOR_RGB2RGBA);
    scope.release(rgb);
  }
}

/**
 * Executa o pipeline completo não destrutivo a partir do `originalBlob`:
 * recorte/perspectiva -> rotação -> filtro -> ajustes manuais -> Blob JPEG + miniatura.
 *
 * @param {Blob} originalBlob
 * @param {{
 *   corners?: Array<{x:number, y:number}>|null,
 *   rotation?: number,
 *   filter?: string,
 *   adjustments?: { brightness: number, contrast: number, sharpness: number },
 *   maxPreviewDimension?: number
 * }} options
 * @returns {Promise<{ processedBlob: Blob, thumbnailBlob: Blob, width: number, height: number }>}
 */
export async function enhanceDocumentPage(originalBlob, options = {}) {
  const cv = await loadOpenCV();
  const corners = options.corners && options.corners.length === 4 ? options.corners : getDefaultCorners(0);
  const rotation = Number(options.rotation) || 0;
  const filter = options.filter || 'optimized';
  const adjustments = { ...DEFAULT_ADJUSTMENTS, ...(options.adjustments || {}) };

  return withBlobCanvas(
    originalBlob,
    async (srcCanvas) => {
      const scope = createMatScope();
      const outCanvas = document.createElement('canvas');
      try {
        const srcMat = scope.track(cv.imread(srcCanvas));
        const warpedMat = warpAndRotateMat(cv, srcMat, corners, rotation, scope);
        scope.release(srcMat);

        const filteredMat = applyFilterToRgbaMat(cv, warpedMat, filter, scope);
        scope.release(warpedMat);

        applyManualAdjustments(cv, filteredMat, adjustments, scope);

        outCanvas.width = filteredMat.cols;
        outCanvas.height = filteredMat.rows;
        cv.imshow(outCanvas, filteredMat);

        const processedBlob = await canvasToBlob(outCanvas, 'image/jpeg', DEFAULT_JPEG_QUALITY);
        const thumbnailBlob = await createThumbnailFromSource(outCanvas, outCanvas.width, outCanvas.height);

        return {
          processedBlob,
          thumbnailBlob,
          width: outCanvas.width,
          height: outCanvas.height
        };
      } finally {
        scope.dispose();
        releaseCanvas(outCanvas);
      }
    },
    options.maxPreviewDimension ? { maxDimension: options.maxPreviewDimension } : undefined
  );
}

/** Filtros que binarizam/endurecem a imagem e podem apagar cedilhas e acentos no OCR. */
const OCR_GRAYSCALE_FILTERS = new Set(['bw', 'high_contrast', 'high-contrast', 'optimized', 'document']);

export function shouldUseGrayscaleForOcr(filterId) {
  return OCR_GRAYSCALE_FILTERS.has(filterId || 'optimized');
}

/**
 * Compara proporções de duas caixas w×h com tolerância (blindagem defensiva do OCR):
 * dimensões inválidas (<= 0 ou não finitas) nunca casam; diferença de até 2px em
 * ambos os eixos casa (faixas finas / arredondamento JPEG); caso contrário, compara
 * as proporções com desvio relativo <= tol.
 * @param {number} wA
 * @param {number} hA
 * @param {number} wB
 * @param {number} hB
 * @param {number} [tol]
 * @returns {boolean}
 */
export function aspectRatioMatches(wA, hA, wB, hB, tol = 0.02) {
  const dims = [wA, hA, wB, hB];
  if (dims.some((d) => !Number.isFinite(d) || d <= 0)) return false;
  if (Math.abs(wA - wB) <= 2 && Math.abs(hA - hB) <= 2) return true;
  const rA = wA / hA;
  const rB = wB / hB;
  return Math.abs(rA - rB) / Math.max(rA, rB) <= tol;
}

/**
 * Geometria incompatível entre o cinza retificado e o alvo (processedBlob):
 * redimensionar aqui esmagaria/giraria o texto e o Tesseract devolveria lixo.
 * O chamador (OCR) deve cair para o processedBlob em vez de distorcer a imagem.
 */
export class OcrGeometryMismatchError extends Error {
  /**
   * @param {{ actualWidth: number, actualHeight: number, targetWidth: number, targetHeight: number }} dims
   */
  constructor({ actualWidth, actualHeight, targetWidth, targetHeight }) {
    super(
      `Geometria incompatível para o OCR: imagem ${actualWidth}x${actualHeight}, alvo ${targetWidth}x${targetHeight}.`
    );
    this.name = 'OcrGeometryMismatchError';
    this.code = 'OCR_GRAYSCALE_GEOMETRY_MISMATCH';
    this.actualWidth = actualWidth;
    this.actualHeight = actualHeight;
    this.targetWidth = targetWidth;
    this.targetHeight = targetHeight;
  }
}

/**
 * Converte um Mat já retificado em tons de cinza suave com EXATAMENTE targetW x targetH
 * (mesmas dimensões do processedBlob) e retorna Mat 1 canal rastreado no scope.
 * Blindagem: se a proporção real divergir do alvo, NÃO redimensiona (não distorce) —
 * lança OcrGeometryMismatchError liberando o Mat criado; quem chama cai para o processedBlob.
 * @param {any} cv
 * @param {any} warpedMat
 * @param {ReturnType<typeof createMatScope>} scope
 * @param {number} targetW
 * @param {number} targetH
 */
export function buildOcrGrayMat(cv, warpedMat, scope, targetW, targetH) {
  const gray = scope.track(new cv.Mat());
  try {
    cv.cvtColor(warpedMat, gray, cv.COLOR_RGBA2GRAY);
    if (targetW > 0 && targetH > 0 && (gray.cols !== targetW || gray.rows !== targetH)) {
      if (!aspectRatioMatches(gray.cols, gray.rows, targetW, targetH)) {
        throw new OcrGeometryMismatchError({
          actualWidth: gray.cols,
          actualHeight: gray.rows,
          targetWidth: targetW,
          targetHeight: targetH
        });
      }
      const resized = scope.track(new cv.Mat());
      cv.resize(gray, resized, new cv.Size(targetW, targetH), 0, 0, cv.INTER_AREA);
      scope.release(gray);
      return resized;
    }
    return gray;
  } catch (error) {
    // Caminho do erro (inclusive mismatch): libera o Mat criado antes de propagar
    scope.release(gray);
    throw error;
  }
}

/**
 * Gera em memória (sem persistir) a versão em tons de cinza suave da página para o OCR,
 * a partir de originalBlob + corners + rotation, com as mesmas dimensões do processedBlob.
 * @param {Blob} originalBlob
 * @param {{ corners?: Array<{x:number,y:number}>|null, rotation?: number, width?: number, height?: number }} options
 * @returns {Promise<Blob>}
 */
export async function renderOcrGrayscaleBlob(originalBlob, options = {}) {
  const cv = await loadOpenCV();
  const corners = options.corners && options.corners.length === 4 ? options.corners : getDefaultCorners(0);
  const rotation = Number(options.rotation) || 0;

  return withBlobCanvas(originalBlob, async (srcCanvas) => {
    const scope = createMatScope();
    const outCanvas = document.createElement('canvas');
    try {
      const srcMat = scope.track(cv.imread(srcCanvas));
      const warpedMat = warpAndRotateMat(cv, srcMat, corners, rotation, scope);
      scope.release(srcMat);
      const grayMat = buildOcrGrayMat(cv, warpedMat, scope, Number(options.width) || 0, Number(options.height) || 0);
      scope.release(warpedMat);
      outCanvas.width = grayMat.cols;
      outCanvas.height = grayMat.rows;
      cv.imshow(outCanvas, grayMat);
      return await canvasToBlob(outCanvas, 'image/jpeg', 0.92);
    } finally {
      scope.dispose();
      releaseCanvas(outCanvas);
    }
  });
}