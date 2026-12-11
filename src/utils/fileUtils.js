/**
 * Utilitários de arquivos, formatação e ciclo de vida seguro de ObjectURLs.
 */

const objectUrlStats = {
  created: 0,
  revoked: 0,
  peakLive: 0
};

export function getObjectUrlStats() {
  return {
    created: objectUrlStats.created,
    revoked: objectUrlStats.revoked,
    live: objectUrlStats.created - objectUrlStats.revoked,
    peakLive: objectUrlStats.peakLive
  };
}

if (typeof window !== 'undefined') {
  window.__digitalizarUrlStats = getObjectUrlStats;
}

export class ObjectUrlRegistry {
  constructor() {
    /** @type {Set<string>} */
    this.urls = new Set();
  }

  /**
   * Cria uma ObjectURL a partir de um Blob e registra para revogação posterior.
   * @param {Blob|null|undefined} blob
   * @returns {string|null}
   */
  create(blob) {
    if (!blob || !(blob instanceof Blob)) return null;
    const url = URL.createObjectURL(blob);
    this.urls.add(url);
    objectUrlStats.created += 1;
    const live = objectUrlStats.created - objectUrlStats.revoked;
    if (live > objectUrlStats.peakLive) objectUrlStats.peakLive = live;
    return url;
  }

  /**
   * Revoga uma URL específica.
   * @param {string|null|undefined} url
   */
  revoke(url) {
    if (!url) return;
    if (this.urls.has(url)) {
      URL.revokeObjectURL(url);
      this.urls.delete(url);
      objectUrlStats.revoked += 1;
    }
  }

  /**
   * Revoga todas as ObjectURLs rastreadas por este registro.
   */
  revokeAll() {
    for (const url of this.urls) {
      URL.revokeObjectURL(url);
      objectUrlStats.revoked += 1;
    }
    this.urls.clear();
  }

  get size() {
    return this.urls.size;
  }
}

/**
 * Formata bytes em unidade legível em pt-BR.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  const formatted = exp === 0 ? Math.round(value).toString() : value.toFixed(1).replace('.', ',');
  return `${formatted} ${units[exp]}`;
}

/**
 * Formata timestamp para exibição compacta mobile em pt-BR.
 * @param {number} timestamp
 * @returns {string}
 */
export function formatDatePtBr(timestamp) {
  if (!timestamp) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleDateString('pt-BR');
  }
}

/**
 * Normaliza texto para busca insensível a acentos e caixa.
 * @param {string} text
 * @returns {string}
 */
export function normalizeForSearch(text) {
  if (!text) return '';
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Gera um identificador único local sem dependências externas.
 * @param {string} prefix
 * @returns {string}
 */
export function createId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

/**
 * Copia texto para a área de transferência com fallback para iOS/ambientes restritos.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback abaixo
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Escapa texto para inserção segura em templates HTML.
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const DEFAULT_FOLDER_COLOR = '#10B981';
const HEX_FOLDER_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Valida cor hexadecimal de pasta (#RRGGBB) com fallback seguro (#10B981).
 * @param {unknown} color
 * @returns {string}
 */
export function sanitizeFolderColor(color) {
  if (typeof color !== 'string') return DEFAULT_FOLDER_COLOR;
  const trimmed = color.trim();
  return HEX_FOLDER_COLOR_RE.test(trimmed) ? trimmed : DEFAULT_FOLDER_COLOR;
}

/**
 * Traduz erros técnicos do navegador (QuotaExceededError e falhas de import dinâmico offline)
 * para mensagens claras em português brasileiro.
 * @param {unknown} error
 * @param {string} [fallbackMessage]
 * @returns {string}
 */
export function translateErrorPtBr(error, fallbackMessage = 'Ocorreu um erro inesperado.') {
  const errName = typeof error === 'object' && error !== null ? String(error.name || '') : '';
  const rawMsg =
    typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null && typeof error.message === 'string'
        ? error.message
        : '';

  if (
    errName === 'QuotaExceededError' ||
    errName === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /QuotaExceededError|NS_ERROR_DOM_QUOTA_REACHED|exceeded the quota|quota has been exceeded/i.test(rawMsg)
  ) {
    return 'Armazenamento cheio no dispositivo. Exporte um backup (.zip) e exclua documentos antigos para liberar espaço.';
  }

  if (
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(
      rawMsg
    )
  ) {
    return 'Recursos offline ausentes: vá em Configurações → Preparar uso offline';
  }

  return rawMsg.trim() || fallbackMessage;
}
