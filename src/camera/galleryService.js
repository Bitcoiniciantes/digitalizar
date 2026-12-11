/**
 * Importação de uma ou múltiplas imagens da galeria com processamento sequencial
 * (EXIF + redimensionamento preventivo <= 2200px) para proteger a RAM em dispositivos móveis.
 */

import { normalizeAndResizeImage } from '../utils/imageUtils.js';

/**
 * Processa uma lista de arquivos de imagem sequencialmente (1 por vez),
 * evitando picos de memória quando o usuário seleciona várias fotos em alta resolução.
 *
 * @param {FileList|Array<File>} files
 * @param {(info: { current: number, total: number }) => void} [onProgress]
 * @returns {Promise<Array<{ blob: Blob, thumbnailBlob: Blob, width: number, height: number, fileName: string }>>}
 */
export async function processGalleryFiles(files, onProgress) {
  const rawList = Array.from(files || []).filter(Boolean);
  if (rawList.length === 0) {
    return [];
  }

  const results = [];
  let skippedCount = 0;

  for (let i = 0; i < rawList.length; i++) {
    const file = rawList[i];
    if (typeof onProgress === 'function') {
      onProgress({ current: i + 1, total: rawList.length });
    }

    if (file.type && !file.type.startsWith('image/')) {
      skippedCount += 1;
      continue;
    }

    try {
      const normalized = await normalizeAndResizeImage(file);
      results.push({
        ...normalized,
        fileName: file.name || `pagina-${i + 1}.jpg`
      });
    } catch {
      skippedCount += 1;
    }
  }

  if (results.length === 0 && skippedCount > 0) {
    throw new Error(
      rawList.length === 1
        ? 'Não foi possível importar a imagem selecionada (arquivo corrompido ou formato não suportado).'
        : `Nenhuma das ${rawList.length} imagens pôde ser importada (arquivos corrompidos ou formato não suportado).`
    );
  }

  Object.defineProperty(results, 'skippedCount', {
    value: skippedCount,
    enumerable: false
  });

  return results;
}

/**
 * Abre seletor da galeria aceitando uma ou múltiplas imagens.
 * @param {(info: { current: number, total: number }) => void} [onProgress]
 */
export function pickFromGallery(onProgress) {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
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
      const files = Array.from(input.files || []);
      cleanup();
      if (files.length === 0) {
        resolve([]);
        return;
      }
      try {
        const processed = await processGalleryFiles(files, onProgress);
        resolve(processed);
      } catch (error) {
        reject(error);
      }
    });

    input.addEventListener('cancel', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve([]);
    });

    input.click();
  });
}
