/**
 * Gerador de PDF Normal e PDF Pesquisável 100% local e sob demanda (Seção 4.6, D3 e D5):
 * - Lazy loading real de `pdf-lib`, `@pdf-lib/fontkit` e `/fonts/Roboto-Regular.ttf`
 * - Dimensão dinâmica (D3): largura ancorada em A4 (595.28 pt) com altura proporcional a cada imagem
 * - Conversão de coordenadas Tesseract (topo-esquerdo px) -> PDF (base-esquerda pt) usando altura dinâmica real
 * - Camada invisível real com estado gráfico isolado (`q ... Q`) e operador nativo `3 Tr` (nunca opacity: 0)
 * - Escala horizontal via operador nativo `Tz` calculada com `font.widthOfTextAtSize()` para alinhar ao bbox
 * - Compatibilidade de imagem: suporta JPEG/PNG diretamente e converte WebP/outros para JPEG via canvas
 */

import {
  canvasToBlob,
  computeBoundedSize,
  decodeImageWithExif,
  DEFAULT_JPEG_QUALITY,
  releaseCanvas
} from '../utils/imageUtils.js';
import { translateErrorPtBr } from '../utils/fileUtils.js';

export const A4_WIDTH_PT = 595.28;
export const FONT_URL = '/fonts/Roboto-Regular.ttf';

// Controlado pela Trava D5: validado via pdfjs-dist para acentuação PT-BR no /ToUnicode
export const DEFAULT_FONT_SUBSET = true;

let cachedFontBytes = null;

/**
 * Calcula largura e altura da página PDF ancorada em largura A4 (595.28 pt)
 * proporcional à imagem real da página (Decisão D3).
 *
 * @param {number} imgWidth
 * @param {number} imgHeight
 * @returns {{ widthPt: number, heightPt: number }}
 */
export function computeDynamicPageSize(imgWidth, imgHeight) {
  const safeW = Math.max(1, Number(imgWidth) || 1);
  const safeH = Math.max(1, Number(imgHeight) || 1);
  const widthPt = A4_WIDTH_PT;
  const heightPt = Number((A4_WIDTH_PT * (safeH / safeW)).toFixed(2));
  return { widthPt, heightPt };
}

/**
 * Converte um bbox do Tesseract (origem topo-esquerdo, pixels) para coordenadas PDF
 * (origem base-esquerda, pontos a 72 dpi) usando a altura dinâmica real da página.
 *
 * @param {{
 *   bbox: { x0: number, y0: number, x1: number, y1: number },
 *   imageWidth: number,
 *   imageHeight: number,
 *   pageWidthPt: number,
 *   pageHeightPt: number,
 *   unitFullHeight: number,
 *   unitAscentHeight: number
 * }} params
 */
export function mapWordBboxToPdf({
  bbox,
  imageWidth,
  imageHeight,
  pageWidthPt,
  pageHeightPt,
  unitFullHeight,
  unitAscentHeight
}) {
  const scaleX = pageWidthPt / Math.max(1, imageWidth);
  const scaleY = pageHeightPt / Math.max(1, imageHeight);

  const xPdf = bbox.x0 * scaleX;
  const bboxWidthPt = Math.max(1, (bbox.x1 - bbox.x0) * scaleX);
  const bboxHeightPt = Math.max(2, (bbox.y1 - bbox.y0) * scaleY);
  const yBottomPdf = pageHeightPt - bbox.y1 * scaleY;

  const safeUnitFull = unitFullHeight > 0 ? unitFullHeight : 1.15;
  const safeUnitAscent = unitAscentHeight > 0 ? unitAscentHeight : 0.92;

  const fontSize = Math.max(3, bboxHeightPt / safeUnitFull);
  const descenderPt = fontSize * Math.max(0, safeUnitFull - safeUnitAscent);
  const yBaselinePdf = Math.max(0, Math.min(pageHeightPt - 1, yBottomPdf + descenderPt));

  return {
    xPdf,
    yBottomPdf,
    yBaselinePdf,
    bboxWidthPt,
    bboxHeightPt,
    fontSize
  };
}

/**
 * Calcula percentual de escala horizontal para o operador PDF `Tz` (100 = escala normal).
 * @param {number} bboxWidthPt
 * @param {number} measuredWidthPt
 * @returns {number}
 */
export function computeHorizontalScalePercent(bboxWidthPt, measuredWidthPt) {
  if (!Number.isFinite(measuredWidthPt) || measuredWidthPt <= 0) return 100;
  const rawPct = (bboxWidthPt / measuredWidthPt) * 100;
  return Number(Math.min(300, Math.max(35, rawPct)).toFixed(2));
}

/**
 * Detecta formato de imagem pelos magic bytes (JPEG ou PNG suportados nativamente pelo pdf-lib).
 * @param {Uint8Array} bytes
 * @returns {'jpeg'|'png'|'other'}
 */
export function detectImageFormat(bytes) {
  if (!bytes || bytes.byteLength < 4) return 'other';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  return 'other';
}

/**
 * Converte um Blob para Uint8Array compatível com pdf-lib (JPEG ou PNG).
 * Se o Blob for WebP ou outro formato, converte para JPEG via canvas temporário.
 * @param {Blob|Uint8Array} input
 * @returns {Promise<{ bytes: Uint8Array, format: 'jpeg'|'png' }>}
 */
export async function ensureSupportedPdfImage(input) {
  if (input instanceof Uint8Array) {
    const fmt = detectImageFormat(input);
    if (fmt === 'jpeg' || fmt === 'png') return { bytes: input, format: fmt };
    throw new Error('Bytes de imagem em formato não suportado diretamente (use JPEG ou PNG).');
  }

  if (!(input instanceof Blob)) {
    throw new TypeError('Imagem da página deve ser um Blob binário ou Uint8Array.');
  }

  const rawBytes = new Uint8Array(await input.arrayBuffer());
  const fmt = detectImageFormat(rawBytes);
  if (fmt === 'jpeg' || fmt === 'png') {
    return { bytes: rawBytes, format: fmt };
  }

  // Fallback para WebP/HEIC/outros: converte para JPEG em canvas e libera memória no finally
  if (typeof document === 'undefined') {
    throw new Error('Conversão de WebP para JPEG requer ambiente de navegador.');
  }

  const decoded = await decodeImageWithExif(input);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = decoded.width;
    canvas.height = decoded.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, decoded.width, decoded.height);
    ctx.drawImage(decoded.source, 0, 0, decoded.width, decoded.height);
    const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', DEFAULT_JPEG_QUALITY);
    const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
    return { bytes: jpegBytes, format: 'jpeg' };
  } finally {
    decoded.release();
    releaseCanvas(canvas);
  }
}

export const PDF_QUALITY = { HIGH: 'high', COMPACT: 'compact' };
export const COMPACT_MAX_DIMENSION = 1400;
export const COMPACT_JPEG_QUALITY = 0.68;

/**
 * Reduz a imagem para o modo Compacto (máx. 1400px no lado maior, JPEG 0.68).
 * Retorna também as dimensões originais decodificadas, usadas para manter a proporção da página
 * e o alinhamento da camada invisível (as coordenadas do OCR são proporcionais, não absolutas).
 * @param {Blob} input
 * @returns {Promise<{ bytes: Uint8Array, format: 'jpeg', width: number, height: number, sourceWidth: number, sourceHeight: number }>}
 */
export async function compactPdfImage(input) {
  if (typeof document === 'undefined') {
    throw new Error('Compactação de imagem requer ambiente de navegador.');
  }
  const decoded = await decodeImageWithExif(input);
  const canvas = document.createElement('canvas');
  try {
    const { width, height } = computeBoundedSize(decoded.width, decoded.height, COMPACT_MAX_DIMENSION);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(decoded.source, 0, 0, width, height);
    const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', COMPACT_JPEG_QUALITY);
    return {
      bytes: new Uint8Array(await jpegBlob.arrayBuffer()),
      format: 'jpeg',
      width,
      height,
      sourceWidth: decoded.width,
      sourceHeight: decoded.height
    };
  } finally {
    decoded.release();
    releaseCanvas(canvas);
  }
}

/**
 * Carrega Roboto-Regular.ttf sob demanda da própria origem (/fonts/Roboto-Regular.ttf).
 * @param {Uint8Array|ArrayBuffer} [overrideBytes]
 * @returns {Promise<Uint8Array>}
 */
async function loadFontBytes(overrideBytes) {
  if (overrideBytes) {
    return overrideBytes instanceof Uint8Array ? overrideBytes : new Uint8Array(overrideBytes);
  }
  if (cachedFontBytes) return cachedFontBytes;

  const url = typeof window !== 'undefined' ? new URL(FONT_URL, window.location.origin).href : FONT_URL;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Não foi possível carregar a fonte local (${FONT_URL}). Conecte-se uma vez ou use "Preparar uso offline".`
    );
  }
  cachedFontBytes = new Uint8Array(await response.arrayBuffer());
  return cachedFontBytes;
}

/**
 * Agrupa palavras OCR por linha para preservar espaçamento natural entre palavras
 * e ordem de leitura correta em leitores PDF (iOS Arquivos, Google Drive, Acrobat, pdfjs).
 * @param {Array<{ text: string, lineIndex?: number, bbox: { x0:number, y0:number, x1:number, y1:number } }>} words
 */
function prepareOrderedWords(words) {
  if (!Array.isArray(words) || words.length === 0) return [];

  const valid = words
    .map((w, idx) => ({
      text: String(w?.text ?? '').replace(/[\r\n\t]+/g, ' ').trim(),
      lineIndex: Number.isInteger(w?.lineIndex) ? w.lineIndex : 0,
      bbox: w?.bbox,
      order: idx
    }))
    .filter((w) => w.text.length > 0 && w.bbox && w.bbox.x1 > w.bbox.x0 && w.bbox.y1 > w.bbox.y0);

  valid.sort((a, b) => {
    if (a.lineIndex !== b.lineIndex) return a.lineIndex - b.lineIndex;
    if (a.bbox.x0 !== b.bbox.x0) return a.bbox.x0 - b.bbox.x0;
    return a.order - b.order;
  });

  return valid.map((w, i) => {
    const next = valid[i + 1];
    const isLastInLine = !next || next.lineIndex !== w.lineIndex;
    return {
      ...w,
      // Adiciona espaço separador após palavras que não encerram a linha para seleção/cópia fluida
      token: isLastInLine ? w.text : `${w.text} `
    };
  });
}

/**
 * Gera os bytes de um PDF normal (somente imagens) ou pesquisável (imagem + camada invisível 3 Tr + Tz).
 * Executado estritamente sob demanda (nunca salvo no IndexedDB).
 *
 * @param {{
 *   document: { title?: string },
 *   pages: Array<{
 *     processedBlob?: Blob|Uint8Array,
 *     originalBlob?: Blob|Uint8Array,
 *     width?: number,
 *     height?: number,
 *     ocrData?: {
 *       imageWidth?: number,
 *       imageHeight?: number,
 *       words?: Array<{ text: string, lineIndex?: number, bbox: { x0:number, y0:number, x1:number, y1:number } }>
 *     }|null
 *   }>
 * }} docBundle
 * @param {{
 *   mode?: 'normal'|'searchable',
 *   quality?: 'high'|'compact',
 *   imageCompressor?: (blob: Blob|Uint8Array) => Promise<{ bytes: Uint8Array, format: 'jpeg'|'png', sourceWidth?: number, sourceHeight?: number }>,
 *   subset?: boolean,
 *   fontBytes?: Uint8Array|ArrayBuffer,
 *   onProgress?: (info: { current: number, total: number, message: string }) => void
 * }} [options]
 */
export async function buildPdfBytes(docBundle, options = {}) {
  const mode = options.mode === 'searchable' ? 'searchable' : 'normal';
  const quality = options.quality === PDF_QUALITY.COMPACT ? PDF_QUALITY.COMPACT : PDF_QUALITY.HIGH;
  const imageCompressor = typeof options.imageCompressor === 'function' ? options.imageCompressor : compactPdfImage;
  const subset = options.subset !== undefined ? Boolean(options.subset) : DEFAULT_FONT_SUBSET;
  const onProgress = options.onProgress;
  const pages = Array.isArray(docBundle?.pages) ? docBundle.pages : [];

  if (pages.length === 0) {
    throw new Error('O documento não possui páginas para gerar PDF.');
  }

  const report = (current, total, message) => {
    if (typeof onProgress === 'function') {
      onProgress({ current, total, message });
    }
  };

  report(0, pages.length, 'Carregando gerador de PDF local...');

  // Lazy loading real: pdf-lib e @pdf-lib/fontkit só são carregados ao exportar PDF
  let pdfLib;
  try {
    pdfLib = await import('pdf-lib');
  } catch (err) {
    throw new Error(translateErrorPtBr(err, 'Não foi possível carregar o gerador de PDF local.'));
  }
  const {
    PDFDocument,
    PDFNumber,
    PDFOperator,
    PDFOperatorNames,
    TextRenderingMode,
    beginText,
    endText,
    popGraphicsState,
    pushGraphicsState,
    setFontAndSize,
    setTextMatrix,
    setTextRenderingMode,
    showText
  } = pdfLib;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(docBundle?.document?.title || 'Documento Digitalizado');
  pdfDoc.setCreator('Digitalizar (100% local)');
  pdfDoc.setProducer('Digitalizar PWA');
  pdfDoc.setCreationDate(new Date());

  let embeddedFont = null;
  let unitFullHeight = 1.15;
  let unitAscentHeight = 0.92;

  if (mode === 'searchable') {
    let fontkitModule;
    try {
      fontkitModule = await import('@pdf-lib/fontkit');
    } catch (err) {
      throw new Error(translateErrorPtBr(err, 'Não foi possível carregar o módulo de fontes do PDF.'));
    }
    const fontkit = fontkitModule.default || fontkitModule;
    pdfDoc.registerFontkit(fontkit);

    const ttfBytes = await loadFontBytes(options.fontBytes);
    embeddedFont = await pdfDoc.embedFont(ttfBytes, { subset });
    unitFullHeight = embeddedFont.heightAtSize(1, { descender: true });
    unitAscentHeight = embeddedFont.heightAtSize(1, { descender: false });
  }

  let searchablePagesCount = 0;
  let totalWordsEmbedded = 0;

  for (let i = 0; i < pages.length; i++) {
    report(i + 1, pages.length, `Montando página ${i + 1} de ${pages.length}...`);

    const pageData = pages[i];
    const sourceImage = pageData.processedBlob || pageData.originalBlob;
    if (!sourceImage) continue;

    let imgBytes;
    let format;
    let layoutW = 0;
    let layoutH = 0;
    if (quality === PDF_QUALITY.COMPACT) {
      const compact = await imageCompressor(sourceImage);
      imgBytes = compact.bytes;
      format = compact.format;
      layoutW = compact.sourceWidth || 0;
      layoutH = compact.sourceHeight || 0;
    } else {
      ({ bytes: imgBytes, format } = await ensureSupportedPdfImage(sourceImage));
    }
    const embeddedImage = format === 'png' ? await pdfDoc.embedPng(imgBytes) : await pdfDoc.embedJpg(imgBytes);

    // Dimensão dinâmica real da página (D3): largura A4 (595.28 pt) e altura proporcional à imagem
    const { widthPt, heightPt } = computeDynamicPageSize(
      layoutW > 0 ? layoutW : embeddedImage.width,
      layoutH > 0 ? layoutH : embeddedImage.height
    );
    const pdfPage = pdfDoc.addPage([widthPt, heightPt]);

    // 1. Imagem otimizada como fundo em tela cheia da página
    pdfPage.drawImage(embeddedImage, {
      x: 0,
      y: 0,
      width: widthPt,
      height: heightPt
    });

    // 2. Camada de texto invisível selecionável e pesquisável (3 Tr + Tz)
    if (mode === 'searchable' && embeddedFont && pageData.ocrData?.words?.length) {
      const orderedWords = prepareOrderedWords(pageData.ocrData.words);
      if (orderedWords.length > 0) {
        const ocrImgW = pageData.ocrData.imageWidth || pageData.width || embeddedImage.width;
        const ocrImgH = pageData.ocrData.imageHeight || pageData.height || embeddedImage.height;

        // Prepara e codifica palavras válidas antes de gravar operadores na página
        const preparedDraws = [];

        for (const item of orderedWords) {
          const mapped = mapWordBboxToPdf({
            bbox: item.bbox,
            imageWidth: ocrImgW,
            imageHeight: ocrImgH,
            pageWidthPt: widthPt,
            pageHeightPt: heightPt,
            unitFullHeight,
            unitAscentHeight
          });

          // Mede largura da palavra sem espaço final para alinhar exatamente ao bbox da palavra
          let measuredWidth = 0;
          try {
            measuredWidth = embeddedFont.widthOfTextAtSize(item.text, mapped.fontSize);
          } catch {
            continue;
          }
          const tzPercent = computeHorizontalScalePercent(mapped.bboxWidthPt, measuredWidth);

          let encodedText;
          try {
            encodedText = embeddedFont.encodeText(item.token);
          } catch {
            // Caso algum caractere exótico não exista na fonte, ignora apenas esse caractere
            const safeToken = Array.from(item.token)
              .filter((ch) => {
                try {
                  embeddedFont.encodeText(ch);
                  return true;
                } catch {
                  return false;
                }
              })
              .join('');
            if (!safeToken.trim()) continue;
            encodedText = embeddedFont.encodeText(safeToken);
          }

          preparedDraws.push({ mapped, tzPercent, encodedText });
        }

        if (preparedDraws.length > 0) {
          // Registra a fonte TTF nos recursos (/Resources /Font) da página
          const fontKey = pdfPage.node.newFontDictionary(embeddedFont.name, embeddedFont.ref);

          const operators = [
            pushGraphicsState(),
            beginText(),
            setTextRenderingMode(TextRenderingMode.Invisible) // 3 Tr (texto invisível nativo)
          ];

          for (const draw of preparedDraws) {
            operators.push(
              setFontAndSize(fontKey, Number(draw.mapped.fontSize.toFixed(2))),
              PDFOperator.of(PDFOperatorNames.SetTextHorizontalScaling, [PDFNumber.of(draw.tzPercent)]), // Tz
              setTextMatrix(
                1,
                0,
                0,
                1,
                Number(draw.mapped.xPdf.toFixed(2)),
                Number(draw.mapped.yBaselinePdf.toFixed(2))
              ),
              showText(draw.encodedText)
            );
            totalWordsEmbedded += 1;
          }

          // Restaura escala horizontal padrão e fecha estado gráfico isolado (q ... Q)
          operators.push(
            PDFOperator.of(PDFOperatorNames.SetTextHorizontalScaling, [PDFNumber.of(100)]),
            endText(),
            popGraphicsState()
          );

          pdfPage.pushOperators(...operators);
          searchablePagesCount += 1;
        }
      }
    }
  }

  const pdfBytes = await pdfDoc.save();
  return {
    bytes: pdfBytes,
    pageCount: pdfDoc.getPageCount(),
    searchablePagesCount,
    totalWordsEmbedded,
    subsetUsed: subset
  };
}
