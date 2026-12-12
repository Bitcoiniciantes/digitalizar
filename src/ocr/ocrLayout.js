/**
 * Normalização de layout estruturado retornado pelo Tesseract.js v7 (`blocks: true`):
 * - Percorre blocks -> paragraphs -> lines -> words
 * - Valida e limita caixas delimitadoras (bbox: x0, y0, x1, y1) às dimensões reais da imagem
 * - Preserva texto bruto + texto editado separadamente da imagem + coordenadas prontas para PDF pesquisável (Fase 4)
 */

/**
 * Sanitiza e limita um bbox em pixels para dentro das dimensões reais da imagem.
 * Retorna null se a caixa for degenerada (largura <= 0 ou altura <= 0).
 *
 * @param {{ x0?: number, y0?: number, x1?: number, y1?: number } | null | undefined} bbox
 * @param {number} imgWidth
 * @param {number} imgHeight
 * @returns {{ x0: number, y0: number, x1: number, y1: number } | null}
 */
export function sanitizeBbox(bbox, imgWidth, imgHeight) {
  if (!bbox || typeof bbox !== 'object') return null;

  const rawX0 = Number(bbox.x0);
  const rawY0 = Number(bbox.y0);
  const rawX1 = Number(bbox.x1);
  const rawY1 = Number(bbox.y1);

  if (![rawX0, rawY0, rawX1, rawY1].every(Number.isFinite)) return null;

  const maxX = imgWidth > 0 ? imgWidth : Math.max(rawX1, 1);
  const maxY = imgHeight > 0 ? imgHeight : Math.max(rawY1, 1);

  const x0 = Math.min(maxX, Math.max(0, Math.round(rawX0)));
  const y0 = Math.min(maxY, Math.max(0, Math.round(rawY0)));
  const x1 = Math.min(maxX, Math.max(0, Math.round(rawX1)));
  const y1 = Math.min(maxY, Math.max(0, Math.round(rawY1)));

  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

/**
 * Junta palavras quebradas por hífen no fim da linha ("palavra-\ncontinua" -> "palavracontinua"),
 * apenas no texto corrido (cópia/busca). Nunca altera words/bbox usados no PDF pesquisável.
 * @param {string} text
 */
export function joinHyphenatedLines(text) {
  return String(text ?? '').replace(/(\p{L})-[ \t]*\r?\n[ \t]*(\p{Ll})/gu, '$1$2');
}

/**
 * Extrai estrutura normalizada de linhas, palavras e bboxes a partir da resposta do Tesseract.js v7.
 *
 * @param {{
 *   text?: string|null,
 *   confidence?: number|null,
 *   blocks?: Array<object>|null
 * }} tesseractData
 * @param {{
 *   lang: string,
 *   imageWidth: number,
 *   imageHeight: number
 * }} meta
 */
export function normalizeTesseractResult(tesseractData, { lang = 'por', imageWidth = 0, imageHeight = 0 } = {}) {
  const blocks = Array.isArray(tesseractData?.blocks) ? tesseractData.blocks : [];
  const lines = [];
  const words = [];

  for (const block of blocks) {
    const paragraphs = Array.isArray(block?.paragraphs) ? block.paragraphs : [];
    for (const para of paragraphs) {
      const rawLines = Array.isArray(para?.lines) ? para.lines : [];
      for (const rawLine of rawLines) {
        const lineWords = [];
        const rawWords = Array.isArray(rawLine?.words) ? rawLine.words : [];
        const lineIndex = lines.length;

        for (const rawWord of rawWords) {
          const cleanWord = String(rawWord?.text ?? '').trim();
          if (!cleanWord) continue;
          const bbox = sanitizeBbox(rawWord?.bbox, imageWidth, imageHeight);
          if (!bbox) continue;

          const wordObj = {
            text: cleanWord,
            confidence: Number.isFinite(Number(rawWord?.confidence)) ? Math.round(Number(rawWord.confidence)) : 0,
            lineIndex,
            bbox
          };
          lineWords.push(wordObj);
          words.push(wordObj);
        }

        const lineText = String(rawLine?.text ?? '')
          .replace(/\r?\n+/g, ' ')
          .trim() || lineWords.map((w) => w.text).join(' ').trim();

        if (!lineText && lineWords.length === 0) continue;

        const lineBbox =
          sanitizeBbox(rawLine?.bbox, imageWidth, imageHeight) ||
          (lineWords.length > 0
            ? {
                x0: Math.min(...lineWords.map((w) => w.bbox.x0)),
                y0: Math.min(...lineWords.map((w) => w.bbox.y0)),
                x1: Math.max(...lineWords.map((w) => w.bbox.x1)),
                y1: Math.max(...lineWords.map((w) => w.bbox.y1))
              }
            : null);

        lines.push({
          text: lineText,
          confidence: Number.isFinite(Number(rawLine?.confidence)) ? Math.round(Number(rawLine.confidence)) : 0,
          bbox: lineBbox,
          wordCount: lineWords.length
        });
      }
    }
  }

  const rawText = String(tesseractData?.text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();

  const finalText = joinHyphenatedLines(rawText || lines.map((l) => l.text).join('\n').trim());
  const avgConfidence = Number.isFinite(Number(tesseractData?.confidence))
    ? Math.max(0, Math.min(100, Math.round(Number(tesseractData.confidence))))
    : words.length > 0
      ? Math.round(words.reduce((acc, w) => acc + w.confidence, 0) / words.length)
      : 0;

  return {
    lang,
    text: finalText,
    editedText: finalText,
    confidence: avgConfidence,
    imageWidth: Math.max(0, Math.round(imageWidth)),
    imageHeight: Math.max(0, Math.round(imageHeight)),
    lines,
    words,
    updatedAt: Date.now()
  };
}

/**
 * Combina o texto OCR (preferindo `editedText` quando editado pelo usuário) de todas as páginas
 * de um documento para indexação local e cópia rápida.
 *
 * @param {Array<{ ocrData?: { editedText?: string, text?: string } | null }>} pages
 * @returns {string}
 */
export function buildDocumentOcrText(pages) {
  if (!Array.isArray(pages)) return '';
  return pages
    .map((p) => {
      if (!p?.ocrData) return '';
      const val = p.ocrData.editedText !== undefined && p.ocrData.editedText !== null
        ? p.ocrData.editedText
        : p.ocrData.text;
      return String(val || '').trim();
    })
    .filter(Boolean)
    .join('\n\n')
    .trim();
}
