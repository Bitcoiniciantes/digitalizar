import fs from 'node:fs';
import path from 'node:path';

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
