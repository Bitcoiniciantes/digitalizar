import fs from 'node:fs';
import path from 'node:path';

const ASSETS = [
  {
    name: 'OpenCV.js 4.10.0',
    src: path.resolve('node_modules/@techstark/opencv-js/dist/opencv.js'),
    dest: path.resolve('public/opencv/opencv.js')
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
