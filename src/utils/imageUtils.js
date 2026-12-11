/**
 * Utilitários de imagem mobile-safe:
 * - Redimensionamento preventivo (máx. 2200px no lado maior) antes de OpenCV/Tesseract
 * - Respeito rigoroso à orientação EXIF (createImageBitmap com imageOrientation: 'from-image' + fallback)
 * - Geração de miniaturas leves em Blob binário (nunca Base64)
 * - Liberação explícita de ImageBitmap e Canvas para evitar crash Jetsam no Safari iOS
 */

export const MAX_SCAN_DIMENSION = 2200;
export const DEFAULT_JPEG_QUALITY = 0.88;
export const THUMB_MAX_DIMENSION = 360;
export const THUMB_JPEG_QUALITY = 0.78;

/**
 * Libera o backing store de um <canvas> imediatamente após o uso.
 * @param {HTMLCanvasElement|null|undefined} canvas
 */
export function releaseCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Converte um <canvas> em Blob binário (JPEG 0.85–0.90 por padrão).
 * @param {HTMLCanvasElement} canvas
 * @param {string} [type]
 * @param {number} [quality]
 * @returns {Promise<Blob>}
 */
export function canvasToBlob(canvas, type = 'image/jpeg', quality = DEFAULT_JPEG_QUALITY) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Falha ao codificar imagem do canvas para Blob binário.'));
      },
      type,
      quality
    );
  });
}

/**
 * Lê a tag EXIF Orientation (0x0112) de um ArrayBuffer JPEG (valores 1..8).
 * Retorna 1 se não for JPEG ou não possuir tag de orientação.
 * @param {ArrayBuffer} buffer
 * @returns {number}
 */
export function readJpegExifOrientation(buffer) {
  if (!buffer || buffer.byteLength < 12) return 1;
  const view = new DataView(buffer);

  // Assinatura JPEG SOI (0xFFD8)
  if (view.getUint16(0, false) !== 0xffd8) return 1;

  let offset = 2;
  const length = view.byteLength;

  while (offset + 4 < length) {
    const marker = view.getUint16(offset, false);
    offset += 2;

    // Marcadores sem payload ou fim de cabeçalho (SOS / EOI)
    if (marker === 0xffda || marker === 0xffd9) break;
    if ((marker & 0xff00) !== 0xff00) break;

    const size = view.getUint16(offset, false);
    if (size < 2 || offset + size > length) break;

    // APP1 (EXIF)
    if (marker === 0xffe1 && size >= 14) {
      // "Exif\0\0" = 0x45786966 0x0000
      if (view.getUint32(offset + 2, false) === 0x45786966 && view.getUint16(offset + 6, false) === 0x0000) {
        const tiffStart = offset + 8;
        if (tiffStart + 8 > length) return 1;
        const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
        if (!littleEndian && view.getUint16(tiffStart, false) !== 0x4d4d) return 1;

        const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
        const ifdStart = tiffStart + firstIfdOffset;
        if (ifdStart + 2 > length) return 1;

        const entries = view.getUint16(ifdStart, littleEndian);
        for (let i = 0; i < entries; i++) {
          const entryOffset = ifdStart + 2 + i * 12;
          if (entryOffset + 12 > length) break;
          const tag = view.getUint16(entryOffset, littleEndian);
          if (tag === 0x0112) {
            const orientation = view.getUint16(entryOffset + 8, littleEndian);
            return orientation >= 1 && orientation <= 8 ? orientation : 1;
          }
        }
      }
      return 1;
    }

    offset += size;
  }

  return 1;
}

/**
 * Calcula dimensões proporcionais limitadas a maxDimension no lado maior.
 * @param {number} width
 * @param {number} height
 * @param {number} maxDimension
 */
export function computeBoundedSize(width, height, maxDimension = MAX_SCAN_DIMENSION) {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxDimension) {
    return { width: safeW, height: safeH, scale: 1 };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
    scale
  };
}

/**
 * Aplica transformação EXIF 2..8 em um contexto 2D de canvas (usado apenas no fallback).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} orientation
 * @param {number} width
 * @param {number} height
 */
function applyExifTransform(ctx, orientation, width, height) {
  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, width, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, width, height);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, height);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, height, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, height, width);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, width);
      break;
    default:
      break;
  }
}

/**
 * Decodifica um Blob de imagem respeitando orientação EXIF.
 * Prioriza createImageBitmap(blob, { imageOrientation: 'from-image' }) com fallback seguro.
 * O chamador DEVE invocar `release()` no objeto retornado em bloco finally.
 *
 * @param {Blob} blob
 * @returns {Promise<{ source: ImageBitmap|HTMLImageElement, width: number, height: number, exifOrientation: number, needsManualExif: boolean, release: () => void }>}
 */
export async function decodeImageWithExif(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        exifOrientation: 1,
        needsManualExif: false,
        release: () => {
          try {
            bitmap.close();
          } catch {
            // já fechado
          }
        }
      };
    } catch {
      // Alguns navegadores antigos rejeitam o objeto de opções; tenta sem opções antes do fallback <img>
      try {
        const bitmap = await createImageBitmap(blob);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          exifOrientation: 1,
          needsManualExif: false,
          release: () => {
            try {
              bitmap.close();
            } catch {
              // já fechado
            }
          }
        };
      } catch {
        // Segue para fallback <img>
      }
    }
  }

  // Fallback seguro via <img> + leitura de tag EXIF (caso o ambiente não auto-oriente)
  let exifOrientation = 1;
  try {
    const headerBuf = await blob.slice(0, 65536).arrayBuffer();
    exifOrientation = readJpegExifOrientation(headerBuf);
  } catch {
    exifOrientation = 1;
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não foi possível decodificar a imagem selecionada.'));
      el.src = url;
    });

    // Navegadores modernos aplicam image-orientation: from-image por padrão em <img>.
    const autoOriented =
      typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('image-orientation', 'from-image');

    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      exifOrientation,
      needsManualExif: !autoOriented && exifOrientation > 1,
      release: () => {
        URL.revokeObjectURL(url);
      }
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/**
 * Gera uma miniatura JPEG compacta a partir de uma fonte já decodificada ou canvas.
 * @param {CanvasImageSource} source
 * @param {number} srcWidth
 * @param {number} srcHeight
 * @returns {Promise<Blob>}
 */
export async function createThumbnailFromSource(source, srcWidth, srcHeight) {
  const { width, height } = computeBoundedSize(srcWidth, srcHeight, THUMB_MAX_DIMENSION);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    return await canvasToBlob(canvas, 'image/jpeg', THUMB_JPEG_QUALITY);
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * Normaliza orientação EXIF e redimensiona preventivamente para no máximo 2200px no lado maior.
 * Retorna Blob binário JPEG otimizado + miniatura + dimensões reais.
 *
 * @param {Blob} inputBlob
 * @param {{ maxDimension?: number, quality?: number }} [options]
 * @returns {Promise<{ blob: Blob, thumbnailBlob: Blob, width: number, height: number }>}
 */
export async function normalizeAndResizeImage(
  inputBlob,
  { maxDimension = MAX_SCAN_DIMENSION, quality = DEFAULT_JPEG_QUALITY } = {}
) {
  const decoded = await decodeImageWithExif(inputBlob);
  const canvas = document.createElement('canvas');

  try {
    const swapAxes = decoded.needsManualExif && decoded.exifOrientation >= 5 && decoded.exifOrientation <= 8;
    const rawW = swapAxes ? decoded.height : decoded.width;
    const rawH = swapAxes ? decoded.width : decoded.height;
    const target = computeBoundedSize(rawW, rawH, maxDimension);

    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (decoded.needsManualExif) {
      const drawW = swapAxes ? target.height : target.width;
      const drawH = swapAxes ? target.width : target.height;
      ctx.save();
      applyExifTransform(ctx, decoded.exifOrientation, drawW, drawH);
      ctx.drawImage(decoded.source, 0, 0, drawW, drawH);
      ctx.restore();
    } else {
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
    }

    const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    const thumbnailBlob = await createThumbnailFromSource(canvas, target.width, target.height);

    return {
      blob,
      thumbnailBlob,
      width: target.width,
      height: target.height
    };
  } finally {
    decoded.release();
    releaseCanvas(canvas);
  }
}

/**
 * Renderiza um Blob em um canvas temporário e executa um callback com acesso ao canvas,
 * garantindo liberação imediata do canvas e ImageBitmap em bloco finally.
 *
 * @template T
 * @param {Blob} blob
 * @param {(canvas: HTMLCanvasElement, width: number, height: number) => Promise<T>|T} fn
 * @param {{ maxDimension?: number }} [options]
 * @returns {Promise<T>}
 */
export async function withBlobCanvas(blob, fn, { maxDimension = MAX_SCAN_DIMENSION } = {}) {
  const decoded = await decodeImageWithExif(blob);
  const canvas = document.createElement('canvas');
  try {
    const target = computeBoundedSize(decoded.width, decoded.height, maxDimension);
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
    return await fn(canvas, target.width, target.height);
  } finally {
    decoded.release();
    releaseCanvas(canvas);
  }
}

/**
 * Rotaciona um Blob de imagem em múltiplos de 90° (0, 90, 180, 270).
 * @param {Blob} blob
 * @param {number} degrees
 * @returns {Promise<{ blob: Blob, thumbnailBlob: Blob, width: number, height: number }>}
 */
export async function rotateImageBlob(blob, degrees) {
  const normalizedDeg = ((degrees % 360) + 360) % 360;
  if (normalizedDeg === 0) {
    return normalizeAndResizeImage(blob);
  }

  const decoded = await decodeImageWithExif(blob);
  const canvas = document.createElement('canvas');
  try {
    const swap = normalizedDeg === 90 || normalizedDeg === 270;
    const outW = swap ? decoded.height : decoded.width;
    const outH = swap ? decoded.width : decoded.height;
    const target = computeBoundedSize(outW, outH, MAX_SCAN_DIMENSION);

    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.translate(target.width / 2, target.height / 2);
    ctx.rotate((normalizedDeg * Math.PI) / 180);

    const drawW = swap ? target.height : target.width;
    const drawH = swap ? target.width : target.height;
    ctx.drawImage(decoded.source, -drawW / 2, -drawH / 2, drawW, drawH);

    const rotatedBlob = await canvasToBlob(canvas, 'image/jpeg', DEFAULT_JPEG_QUALITY);
    const thumbnailBlob = await createThumbnailFromSource(canvas, target.width, target.height);
    return {
      blob: rotatedBlob,
      thumbnailBlob,
      width: target.width,
      height: target.height
    };
  } finally {
    decoded.release();
    releaseCanvas(canvas);
  }
}
