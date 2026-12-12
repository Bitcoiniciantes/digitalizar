/**
 * Auditoria estática final de build, privacidade e limites do Cloudflare Pages (Fase 6):
 * - Confirma presença e diretivas de `dist/_headers`
 * - Confirma que TODOS os arquivos de `dist/` estão abaixo de 25 MiB
 * - Confirma que o precache inicial do Workbox (`dist/sw.js`) está abaixo de 1 MiB e
 *   exclui `/opencv/`, `/tesseract/`, `/models/`, `/fonts/` e `/assets/lazy-*`
 * - Confirma ZERO URLs externas (CDNs, analytics, bancos remotos) em `src/`, `index.html`,
 *   `dist/index.html`, `dist/assets/index-*.css` e `dist/assets/index-*.js`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const DIST_DIR = path.resolve('dist');
const SRC_DIR = path.resolve('src');
const MAX_CF_FILE_MIB = 25;
const MAX_CF_FILE_BYTES = MAX_CF_FILE_MIB * 1024 * 1024;
const MAX_PRECACHE_BYTES = 1024 * 1024; // 1 MiB

const FORBIDDEN_EXTERNAL_PATTERNS = [
  /cdn\.jsdelivr\.net/i,
  /unpkg\.com/i,
  /cdnjs\.cloudflare\.com/i,
  /fonts\.googleapis\.com/i,
  /fonts\.gstatic\.com/i,
  /googletagmanager\.com/i,
  /google-analytics\.com/i,
  /supabase\.co/i,
  /firebaseio\.com/i,
  /firebaseapp\.com/i,
  /doubleclick\.net/i
];

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

// 1. Verifica dist/ e dist/_headers
assert.ok(fs.existsSync(DIST_DIR), 'dist/ não encontrado. Execute npm run build.');
const headersPath = path.join(DIST_DIR, '_headers');
assert.ok(fs.existsSync(headersPath), 'dist/_headers ausente!');
const headersText = fs.readFileSync(headersPath, 'utf8');
for (const requiredRule of ['/opencv/*', '/tesseract/*', '/models/*', '/fonts/*', '/sw.js', '/index.html']) {
  assert.ok(headersText.includes(requiredRule), `dist/_headers deve conter regra para ${requiredRule}`);
}

// 2. Audita tamanho de todos os arquivos individuais de dist/ (< 25 MiB)
const distFiles = walkFiles(DIST_DIR);
let largestFile = { rel: '', size: 0 };
for (const file of distFiles) {
  const size = fs.statSync(file).size;
  const rel = path.relative(DIST_DIR, file);
  if (size > largestFile.size) largestFile = { rel, size };
  assert.ok(
    size < MAX_CF_FILE_BYTES,
    `Arquivo ${rel} excede o limite de 25 MiB do Cloudflare Pages (${(size / 1024 / 1024).toFixed(2)} MiB)`
  );
}

// 2b. Modelo por deve ser tessdata_best (>= 4 MiB gz) em models/v2 e continuar < 25 MiB;
// o diretório v2 versionado invalida o cache immutable/CacheFirst da v1.0 (tessdata_fast na URL antiga).
const porModelPath = path.join(DIST_DIR, 'models', 'v2', 'por.traineddata.gz');
assert.ok(fs.existsSync(porModelPath), 'dist/models/v2/por.traineddata.gz ausente!');
assert.ok(
  !fs.existsSync(path.join(DIST_DIR, 'models', 'por.traineddata.gz')),
  'dist/models/por.traineddata.gz (raiz legada v1) não deve existir; modelos ficam em models/v2/.'
);
const porModelSize = fs.statSync(porModelPath).size;
assert.ok(porModelSize >= 4 * 1024 * 1024, `por.traineddata.gz parece tessdata_fast (${porModelSize} bytes); esperado tessdata_best.`);
console.log(`[audit] models/v2/por.traineddata.gz (tessdata_best) = ${porModelSize} bytes (${(porModelSize / 1024 / 1024).toFixed(2)} MiB)`);

// 3. Audita dist/sw.js (globIgnores e tamanho real do precache inicial < 1 MiB)
const swPath = path.join(DIST_DIR, 'sw.js');
assert.ok(fs.existsSync(swPath), 'dist/sw.js ausente!');
const swText = fs.readFileSync(swPath, 'utf8');
for (const forbiddenInPrecache of ['opencv.js', 'tesseract-core', 'worker.min.js', 'traineddata', 'Roboto-Regular.ttf', 'lazy-pdflib', 'lazy-fontkit', 'lazy-fflate', 'lazy-tesseract']) {
  assert.equal(swText.includes(forbiddenInPrecache), false, `${forbiddenInPrecache} não pode entrar no precache inicial de sw.js`);
}

// Extrai URLs do precache manifest do sw.js e soma o tamanho real em disco
const urlMatches = [...swText.matchAll(/url:"([^"]+)"/g)].map((m) => m[1]);
const uniquePrecacheUrls = [...new Set(urlMatches)];
let totalPrecacheBytes = 0;
for (const relUrl of uniquePrecacheUrls) {
  const cleanRel = relUrl.replace(/^\//, '');
  const diskPath = path.join(DIST_DIR, cleanRel);
  if (fs.existsSync(diskPath)) {
    totalPrecacheBytes += fs.statSync(diskPath).size;
  }
}
assert.ok(
  totalPrecacheBytes > 0 && totalPrecacheBytes < MAX_PRECACHE_BYTES,
  `Precache inicial (${(totalPrecacheBytes / 1024).toFixed(1)} KiB) excedeu o limite de 1 MiB!`
);

// 4. Audita zero URLs externas no código-fonte (src/, index.html) e App Shell compilado (dist/index.html, index-*.js/css)
const filesToScan = [
  path.resolve('index.html'),
  ...walkFiles(SRC_DIR),
  path.join(DIST_DIR, 'index.html'),
  ...distFiles.filter((f) => /assets[\\/]index-.*\.(js|css)$/.test(f))
];

const violations = [];
for (const file of filesToScan) {
  const content = fs.readFileSync(file, 'utf8');
  for (const regex of FORBIDDEN_EXTERNAL_PATTERNS) {
    if (regex.test(content)) {
      violations.push(`${path.relative(process.cwd(), file)} -> ${regex}`);
    }
  }
  // Verifica qualquer URL http(s):// que não seja namespace XML/SVG (w3.org) ou string de doc estática do bundler Rolldown
  const httpMatches = content.match(/https?:\/\/[^\s"'`)<>]+/g) || [];
  for (const url of httpMatches) {
    if (url.startsWith('http://www.w3.org/') || url.startsWith('https://rolldown.rs/')) continue;
    violations.push(`${path.relative(process.cwd(), file)} -> URL externa encontrada: ${url}`);
  }
}

assert.equal(violations.length, 0, `URLs externas proibidas encontradas:\n${violations.join('\n')}`);

console.log(
  `AUDITORIA DIST APROVADA: ${distFiles.length} arquivos em dist/ (maior: ${largestFile.rel} = ${(largestFile.size / 1024 / 1024).toFixed(2)} MiB < 25 MiB), precache App Shell = ${(totalPrecacheBytes / 1024).toFixed(1)} KiB (< 1 MiB), _headers válido e 0 URLs externas.`
);
