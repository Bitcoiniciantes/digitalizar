# Digitalizar

Aplicativo web progressivo (PWA) **100% mobile e 100% local** para digitalização de documentos em smartphones Android e iPhone (iOS), sem cadastro, sem nuvem, sem custo e com privacidade absoluta.

## Princípios

* **100% Mobile:** ergonomia de uma mão (zona do polegar), tema escuro de alto contraste, `100dvh`, respeito a `env(safe-area-inset-*)` e alvos de toque mínimos de `48×48px`.
* **Privacidade Total:** todos os documentos permanecem no IndexedDB do celular como `Blob` binário (nunca Base64), sem banco remoto, sem login e sem tráfego externo em tempo de execução.
* **Custo Zero:** hospedagem estática no Cloudflare Pages (cada arquivo estritamente abaixo de 25 MB).

## Stack (Fases 1 a 5)

* HTML5, CSS3 e JavaScript puro (ES Modules)
* [Vite](https://vite.dev/) `8.x` + `vite-plugin-pwa` `2.x` (Workbox com `globIgnores` para ativos pesados)
* OpenCV.js `4.10.0-release.1` self-hosted (`public/opencv/opencv.js`, lazy loading, liberação `try/finally .delete()`)
* Tesseract.js `7.0.0` + `tesseract.js-core@7.0.0` (single-thread WASM LSTM) + `tessdata_fast` (`por` e `eng`) 100% self-hosted em `public/tesseract/` e `public/models/`
* `pdf-lib@1.17.1` + `@pdf-lib/fontkit@1.1.1` + `Roboto-Regular.ttf` (`public/fonts/`) para PDF normal e pesquisável (`3 Tr` + `Tz`) sob demanda + Web Share API com fallback
* `fflate@0.8.4` (lazy chunk) para backup e restauração local em `.zip` (`metadata.json` + imagens binárias `level: 0`)
* IndexedDB nativo (`src/database/db.js`, `src/database/documentRepository.js` e `src/database/backupService.js`)
* Vitest + `pdfjs-dist` (dev) + Playwright para validação automatizada

## Desenvolvimento Local

```bash
npm install
npm run dev
```

## Build de Produção e Pré-visualização

```bash
npm run build
npm run preview
```

## Testes Automatizados

```bash
npm test
npm run test:e2e
npm run test:e2e:phase2
npm run test:e2e:phase3
npm run test:e2e:phase4
npm run test:e2e:phase5
```

## Documentação do Projeto

* [DECISOES.md](./DECISOES.md) — decisões técnicas consolidadas
* [ROADMAP.md](./ROADMAP.md) — fases e andamento
* [PRIVACIDADE.md](./PRIVACIDADE.md) — modelo de dados local e cuidados
* [CHANGELOG.md](./CHANGELOG.md) — histórico por fase
