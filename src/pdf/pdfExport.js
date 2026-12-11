/**
 * Exportação sob demanda de PDF Normal e PDF Pesquisável (sem armazenar PDFs no IndexedDB).
 * Gerencia criação segura de Blob PDF, sanitização de nome de arquivo e download direto.
 */

import { buildPdfBytes } from './searchablePdf.js';

/**
 * Gera nome de arquivo seguro (.pdf) preservando legibilidade em português.
 * @param {string} title
 * @param {string} [suffix]
 * @returns {string}
 */
export function sanitizePdfFilename(title, suffix = '') {
  const base = String(title || 'documento')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 _-]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 64) || 'documento';

  return `${base}${suffix}.pdf`;
}

/**
 * Verifica se o documento possui ao menos uma página com palavras OCR e bboxes disponíveis.
 * @param {{ pages?: Array<{ ocrData?: { words?: Array<object> } | null }> }} docBundle
 */
export function hasSearchableOcrData(docBundle) {
  const pages = Array.isArray(docBundle?.pages) ? docBundle.pages : [];
  return pages.some((p) => Array.isArray(p?.ocrData?.words) && p.ocrData.words.length > 0);
}

/**
 * Gera um PDF sob demanda (normal ou pesquisável) como Blob binário em memória.
 *
 * @param {{ document: object, pages: Array<object> }} docBundle
 * @param {{
 *   mode: 'normal'|'searchable',
 *   onProgress?: (info: { current: number, total: number, message: string }) => void
 * }} options
 */
export async function generateDocumentPdfBlob(docBundle, { mode = 'normal', onProgress } = {}) {
  const result = await buildPdfBytes(docBundle, { mode, onProgress });
  const blob = new Blob([result.bytes], { type: 'application/pdf' });
  const suffix = mode === 'searchable' ? '_pesquisavel' : '';
  const filename = sanitizePdfFilename(docBundle?.document?.title, suffix);

  return {
    blob,
    filename,
    size: blob.size,
    pageCount: result.pageCount,
    searchablePagesCount: result.searchablePagesCount,
    totalWordsEmbedded: result.totalWordsEmbedded,
    mode
  };
}

/**
 * Dispara o download direto do Blob PDF no aparelho e revoga a ObjectURL após o disparo.
 * @param {Blob} pdfBlob
 * @param {string} filename
 */
export function triggerPdfDownload(pdfBlob, filename) {
  const url = URL.createObjectURL(pdfBlob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // Aguarda tempo suficiente para o Safari iOS / Chrome Android iniciar a leitura do blob antes de revogar
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 15000);
  }
}
