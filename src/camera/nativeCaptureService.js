/**
 * Fallback de câmera nativa do celular (<input type="file" accept="image/*" capture="environment">).
 * Garante foco macro e HDR nativos no iOS e Android sempre que o usuário preferir ou se o WebRTC falhar.
 */

import { normalizeAndResizeImage } from '../utils/imageUtils.js';

/**
 * Abre o seletor de câmera nativa do dispositivo e normaliza a foto (EXIF + <= 2200px).
 * @returns {Promise<{ blob: Blob, thumbnailBlob: Blob, width: number, height: number } | null>}
 */
export function captureWithNativeCamera() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    input.style.pointerEvents = 'none';
    document.body.appendChild(input);

    let settled = false;
    const cleanup = () => {
      input.remove();
    };

    input.addEventListener('change', async () => {
      if (settled) return;
      settled = true;
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve(null);
        return;
      }
      try {
        const normalized = await normalizeAndResizeImage(file);
        resolve(normalized);
      } catch (error) {
        reject(error);
      }
    });

    input.addEventListener('cancel', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    });

    input.click();
  });
}

/**
 * Processa um File obtido diretamente de um <input type="file" capture="environment"> montado no DOM.
 * @param {File} file
 */
export async function processNativeCaptureFile(file) {
  if (!file) return null;
  return normalizeAndResizeImage(file);
}
