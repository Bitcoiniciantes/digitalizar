import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ASSETS = [
  {
    name: 'OpenCV.js 4.10.0',
    src: path.resolve('node_modules/@techstark/opencv-js/dist/opencv.js'),
    dest: path.resolve('public/opencv/opencv.js')
  },
  {
    name: 'Tesseract.js 7 Worker',
    src: path.resolve('node_modules/tesseract.js/dist/worker.min.js'),
    dest: path.resolve('public/tesseract/worker.min.js')
  },
  {
    name: 'Tesseract Core LSTM (base single-thread)',
    src: path.resolve('node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js'),
    dest: path.resolve('public/tesseract/tesseract-core-lstm.wasm.js')
  },
  {
    name: 'Tesseract Core LSTM (SIMD single-thread)',
    src: path.resolve('node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js'),
    dest: path.resolve('public/tesseract/tesseract-core-simd-lstm.wasm.js')
  },
  {
    name: 'Tesseract Core LSTM (RelaxedSIMD single-thread)',
    src: path.resolve('node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js'),
    dest: path.resolve('public/tesseract/tesseract-core-relaxedsimd-lstm.wasm.js')
  }
];

for (const asset of ASSETS) {
  if (!fs.existsSync(asset.src)) {
    console.warn(`[sync-assets] Origem não encontrada para ${asset.name}: ${asset.src}`);
    continue;
  }

  const srcStat = fs.statSync(asset.src);
  const destExists = fs.existsSync(asset.dest);
  if (destExists && fs.statSync(asset.dest).size === srcStat.size) {
    continue;
  }

  fs.mkdirSync(path.dirname(asset.dest), { recursive: true });
  fs.copyFileSync(asset.src, asset.dest);
  const sizeMb = (srcStat.size / (1024 * 1024)).toFixed(2);
  console.log(`[sync-assets] Copiado ${asset.name} (${sizeMb} MB) -> ${path.relative(process.cwd(), asset.dest)}`);
}

// Modelos OCR versionados em public/models/v2 (URL nova invalida o cache immutable/CacheFirst da v1.0,
// que prendia o tessdata_fast antigo na mesma URL /models/por.traineddata.gz).
// Português: tessdata_best (maior precisão em acentos/cedilha). Inglês (opcional): tessdata_fast.
const MODELS_V2_DIR = path.resolve('public/models/v2');
const POR_MODEL_PATH = path.join(MODELS_V2_DIR, 'por.traineddata.gz');
const ENG_MODEL_PATH = path.join(MODELS_V2_DIR, 'eng.traineddata.gz');
const POR_BEST_URL = 'https://github.com/tesseract-ocr/tessdata_best/raw/main/por.traineddata';
const POR_BEST_MIN_GZ_BYTES = 4 * 1024 * 1024; // tessdata_fast gz ~1 MB; best gz ~6,9 MB
const MAX_MODEL_BYTES = 25 * 1024 * 1024;

// Migração pontual: copia o modelo inglês legado (raiz de public/models) para v2 quando necessário.
const LEGACY_ENG_MODEL_PATH = path.resolve('public/models/eng.traineddata.gz');
if (!fs.existsSync(ENG_MODEL_PATH) && fs.existsSync(LEGACY_ENG_MODEL_PATH)) {
  fs.mkdirSync(MODELS_V2_DIR, { recursive: true });
  fs.copyFileSync(LEGACY_ENG_MODEL_PATH, ENG_MODEL_PATH);
  console.log('[sync-assets] eng.traineddata.gz (tessdata_fast) migrado para public/models/v2/.');
}

const porSize = fs.existsSync(POR_MODEL_PATH) ? fs.statSync(POR_MODEL_PATH).size : 0;
if (porSize < POR_BEST_MIN_GZ_BYTES) {
  console.log('[sync-assets] por.traineddata.gz ausente ou tessdata_fast; baixando tessdata_best...');
  const res = await fetch(POR_BEST_URL);
  if (!res.ok) {
    throw new Error(`[sync-assets] Falha ao baixar tessdata_best/por (HTTP ${res.status}).`);
  }
  const gz = zlib.gzipSync(Buffer.from(await res.arrayBuffer()), { level: 9 });
  if (gz.length < POR_BEST_MIN_GZ_BYTES || gz.length >= MAX_MODEL_BYTES) {
    throw new Error(`[sync-assets] por.traineddata.gz com tamanho inesperado (${gz.length} bytes).`);
  }
  fs.mkdirSync(path.dirname(POR_MODEL_PATH), { recursive: true });
  fs.writeFileSync(POR_MODEL_PATH, gz);
  console.log(`[sync-assets] por.traineddata.gz (tessdata_best) gravado: ${gz.length} bytes.`);
}