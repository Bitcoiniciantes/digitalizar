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
export async function generateDocumentPdfBlob(docBundle, { mode = 'normal', quality = 'high', onProgress } = {}) {
  const result = await buildPdfBytes(docBundle, { mode, quality, onProgress });
  const blob = new Blob([result.bytes], { type: 'application/pdf' });
  const suffix = (mode === 'searchable' ? '_pesquisavel' : '') + (quality === 'compact' ? '_compacto' : '');
  const filename = sanitizePdfFilename(docBundle?.document?.title, suffix);

  return {
    blob,
    filename,
    size: blob.size,
    pageCount: result.pageCount,
    searchablePagesCount: result.searchablePagesCount,
    totalWordsEmbedded: result.totalWordsEmbedded,
    quality,
    mode
  };
}

/**
 * Dispara o download direto de qualquer Blob (PDF ou .zip) no aparelho e revoga a ObjectURL após o disparo.
 * @param {Blob} blob
 * @param {string} filename
 */
export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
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

export function triggerPdfDownload(pdfBlob, filename) {
  triggerBlobDownload(pdfBlob, filename);
}

/**
 * Verifica de forma síncrona se o navegador suporta Web Share API com arquivos PDF.
 * @param {string} [filename]
 * @returns {boolean}
 */
export function canSharePdfFiles(filename = 'documento.pdf') {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    const probeFile = new File([new Uint8Array([37, 80, 68, 70])], filename, { type: 'application/pdf' });
    return Boolean(navigator.canShare({ files: [probeFile] }));
  } catch {
    return false;
  }
}

/**
 * Compartilha um PDF JÁ GERADO em memória via Web Share API (WhatsApp, e-mail, Arquivos iOS, etc.).
 * IMPORTANTE (Safari iOS): deve ser chamado diretamente no handler de clique/toque, sem `await`
 * prévio de geração demorada que expiraria a ativação transitória do gesto do usuário.
 *
 * Trata `AbortError` silenciosamente e faz fallback automático para download quando indisponível.
 *
 * @param {Blob} pdfBlob
 * @param {string} filename
 * @param {string} [title]
 * @returns {Promise<{ status: 'shared'|'cancelled'|'fallback_download' }>}
 */
export function sharePdfBlobWithFallback(pdfBlob, filename, title = 'Documento Digitalizado') {
  if (!pdfBlob) {
    return Promise.resolve({ status: 'cancelled' });
  }

  let pdfFile = null;
  let canNativeShare = false;
  try {
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function'
    ) {
      pdfFile = new File([pdfBlob], filename, { type: 'application/pdf' });
      canNativeShare = Boolean(navigator.canShare({ files: [pdfFile] }));
    }
  } catch {
    canNativeShare = false;
  }

  if (!canNativeShare || !pdfFile) {
    triggerBlobDownload(pdfBlob, filename);
    return Promise.resolve({ status: 'fallback_download' });
  }

  // Invoca navigator.share() SINCRONAMENTE dentro do gesto de clique do usuário (seguro para Safari iOS)
  return navigator
    .share({
      title,
      files: [pdfFile]
    })
    .then(() => ({ status: 'shared' }))
    .catch((err) => {
      if (err && err.name === 'AbortError') {
        // Usuário fechou a folha de compartilhamento — trata silenciosamente
        return { status: 'cancelled' };
      }
      // Fallback automático para download se o sistema recusar ou falhar no compartilhamento
      triggerBlobDownload(pdfBlob, filename);
      return { status: 'fallback_download' };
    });
}
