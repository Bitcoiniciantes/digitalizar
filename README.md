# Digitalizar

Aplicativo web progressivo (PWA) **100% mobile, 100% local e 100% offline** para digitalização de documentos em smartphones Android e iPhone (iOS), sem cadastro, sem nuvem, sem custo e com privacidade absoluta.

## Princípios

* **100% Mobile:** ergonomia de uma mão (zona do polegar), tema escuro de alto contraste, `100dvh`, respeito a `env(safe-area-inset-*)` e alvos de toque mínimos de `48×48px`.
* **Privacidade Total:** todos os documentos permanecem exclusivamente no IndexedDB do celular como `Blob` binário (nunca Base64), sem banco remoto, sem login, sem analytics e com `0` requisições externas em tempo de execução.
* **Offline Real (Modo Avião):** após acionar **Configurações → Preparar uso offline**, interface, câmera/galeria, OpenCV, OCR em português, geração de PDF pesquisável, busca e backup `.zip` operam integralmente sem internet.
* **Custo Zero:** hospedagem estática no Cloudflare Pages (`dist/_headers` configurado e todos os arquivos individuais bem abaixo de `25 MiB`).

## Arquitetura e Stack

* HTML5, CSS3 e JavaScript puro (ES Modules — zero frameworks pesados)
* [Vite](https://vite.dev/) `8.4.2` + `vite-plugin-pwa` `2.0.0` (Workbox com `registerType: 'prompt'` seguro e App Shell `< 1 MiB`)
* OpenCV.js `4.10.0-release.1` self-hosted (`public/opencv/opencv.js`, `9,90 MiB`, lazy loading, liberação `try/finally .delete()`)
* Tesseract.js `7.0.0` + `tesseract.js-core@7.0.0` (builds WASM single-thread LSTM, sem `SharedArrayBuffer`) + `tessdata_fast` (`por` `0,95 MiB` obrigatório e `eng` `1,87 MiB` opcional) 100% self-hosted
* `pdf-lib@1.17.1` + `@pdf-lib/fontkit@1.1.1` + `Roboto-Regular.ttf` (`public/fonts/`, `503 KB`, `subset: true` validado via `pdfjs-dist`) para PDF normal e PDF pesquisável (`q ... Q`, `3 Tr` e `Tz`) sob demanda + Web Share API segura para iOS
* `fflate@0.8.4` (chunk lazy) para backup e restauração local `.zip` (`metadata.json` + imagens binárias com `level: 0`)
* IndexedDB nativo (`src/database/db.js`, `src/database/documentRepository.js`, `src/database/backupService.js`)

## Desenvolvimento Local

```bash
npm install
npm run dev
```

## Build de Produção e Auditoria

```bash
npm run build
npm run audit:dist
npm run preview
```

## Testes Automatizados

```bash
npm test                 # Testes unitários + validação pdfjs-dist (acentuação PT-BR + 3 Tr + Tz)
npm run test:e2e         # E2E Fase 1 (PWA, IndexedDB Blob, ergonomia mobile, Guia PWA 4.10, rodapé)
npm run test:e2e:phase2  # E2E Fase 2 (OpenCV 4.10 lazy, resize <=2200px, lupa, 6 filtros, 0 vazamentos cv.Mat)
npm run test:e2e:phase3  # E2E Fase 3 (OCR local PT-BR sequencial, bboxes, edição, busca, 0 rede externa)
npm run test:e2e:phase4  # E2E Fase 4 (OCR -> PDF pesquisável WebP/JPEG -> pdfjs-dist, 0 PDF no IndexedDB)
npm run test:e2e:phase5  # E2E Fase 5 (backup/restauração .zip, Web Share + fallback, pinch-to-zoom, pastas)
npm run test:e2e:phase6  # E2E Fase 6 (Modo Avião real: setOffline(true) + reload + OpenCV + OCR + PDF + .zip)
```

## Deploy no Cloudflare Pages

* **Build command:** `npm run build`
* **Build output directory:** `dist`
* **Cabeçalhos:** configurados automaticamente via `public/_headers` → `dist/_headers`.

## Documentação do Projeto

* [DECISOES.md](./DECISOES.md) — decisões técnicas consolidadas (D0–D7)
* [ROADMAP.md](./ROADMAP.md) — status das Fases 0 a 6
* [PRIVACIDADE.md](./PRIVACIDADE.md) — modelo de dados local e cuidados no celular
* [CHANGELOG.md](./CHANGELOG.md) — histórico detalhado por fase
