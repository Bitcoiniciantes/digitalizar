# Changelog (`CHANGELOG.md`)

## Fase 6 — Offline Real (Modo Avião), Otimização e Auditoria Final *(Concluída e enviada ao GitHub)*

* Blindagem completa do modo offline em [offlineAssets.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/pwa/offlineAssets.js) e [vite.config.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/vite.config.js):
  * Todos os chunks JS dinâmicos (`lazy-tesseract`, `lazy-pdflib`, `lazy-fontkit`, `lazy-fflate`) ficam fora do precache inicial (App Shell `308,4 KiB` < `1 MiB`) e são fixados explicitamente em `digitalizar-offline-engines` ao acionar **"Preparar uso offline"**.
  * Adicionado `matchOptions: { ignoreVary: true }` nas regras `CacheFirst` do Workbox (evitando falhas de cache por cabeçalhos `Vary: Origin` / `Vary: Accept-Encoding` em Modo Avião real).
* Ciclo seguro de atualização do Service Worker (`registerType: 'prompt'` + `skipWaiting: false`): banner discreto na Home permite atualizar quando ocioso, sem nunca interromper câmera, recorte, OCR, PDF ou backup em andamento.
* Auditoria automatizada de build e privacidade ([audit-dist.mjs](file:///c:/Users/joelh/.manus/Digitalizar%201.0/scripts/audit-dist.mjs)) + telemetria de auditoria para `cv.Mat`, `ObjectURL` e Workers OCR.
* Validação E2E real de Modo Avião ([run-phase6-offline-e2e.mjs](file:///c:/Users/joelh/.manus/Digitalizar%201.0/tests/e2e/run-phase6-offline-e2e.mjs)): `setOffline(true)` + `page.reload()` + OpenCV + OCR PT-BR + PDF pesquisável (`pdfjs-dist`) + backup/restauração `.zip` com `0` vazamentos e `0` requisições externas.

## Fase 5 — Documentos, Compartilhamento Web Share, Pinch-to-Zoom e Backup `.zip` *(Concluída e enviada ao GitHub)*

* Integrado `fflate@0.8.4` em chunk lazy (`lazy-fflate-*.js`, fora do precache inicial — App Shell `322,64 KiB`) e pré-aquecido em "Preparar uso offline".
* Implementado [backupService.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/database/backupService.js) para exportação e restauração local `.zip` (`metadata.json` + imagens binárias com `level: 0`, zero Base64, validação prévia de integridade antes de gravar no IndexedDB e mesclagem segura sem colisão de IDs).
* Web Share API segura para iOS em [pdfExport.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/pdf/pdfExport.js) e [documentViewer.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/ui/documentViewer.js): chamada síncrona de `navigator.share({ files: [pdfFile] })` dentro do gesto de toque usando PDF já gerado em memória, `AbortError` tratado silenciosamente e fallback automático para download.
* Implementado [pinchZoom.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/ui/pinchZoom.js) no Visualizador (pinça 2 dedos + duplo toque `1× ↔ 2,5×`, pan fluido limitado às bordas e `touch-action: pan-y` em `1×` preservando rolagem vertical).
* Adicionada renomeação de pastas em [folders.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/ui/folders.js) e validado o rodapé discreto `"Copyright © Jhamad"` (Home, Configurações e Privacidade; ausente na Câmera, Editor, Visualizador e PDFs).

## Fase 4 — PDF Normal e Pesquisável Sob Demanda *(Concluída e enviada ao GitHub)*

* Integrados `pdf-lib@1.17.1`, `@pdf-lib/fontkit@1.1.1` (lazy-loaded em chunks `lazy-pdflib` e `lazy-fontkit` fora do precache inicial — App Shell `302,29 KiB`) e `public/fonts/Roboto-Regular.ttf` (`503,0 KB`, fora do precache via `globIgnores` e incluído em "Preparar uso offline").
* Implementados [searchablePdf.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/pdf/searchablePdf.js) e [pdfExport.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/pdf/pdfExport.js) com geração estritamente sob demanda (zero PDF salvo no IndexedDB), largura ancorada em A4 (`595,28 pt`) com altura dinâmica proporcional por página (D3) e conversão automática de WebP → JPEG quando necessário.
* Camada invisível de texto selecionável usando estado gráfico isolado `q ... Q`, operador nativo `3 Tr` (nunca `opacity: 0`) e escala horizontal `Tz` medida por `font.widthOfTextAtSize()`.
* Trava D5 validada com `pdfjs-dist`: `Roboto-Regular.ttf` com `subset: true` preservou 100% da acentuação PT-BR e coordenadas dentro da página em testes unitários e E2E completos (OCR real → PDF baixado → `pdfjs-dist`, `0` requisições externas).
* Fluxo no Visualizador com botões **"PDF Normal"** e **"PDF Pesquisável"**, detectando ausência de OCR e oferecendo **"Rodar OCR e gerar PDF"** em 1 toque.

## Fase 3 — OCR Local em Português 100% Self-Hosted *(Concluída e enviada ao GitHub)*

* Integrado `tesseract.js@7.0.0` + `tesseract.js-core@7.0.0` (builds WASM single-thread LSTM sem `SharedArrayBuffer`) 100% self-hosted em `public/tesseract/` (sincronizados via `scripts/sync-assets.mjs`).
* Adicionados modelos oficiais `tessdata_fast` em `public/models/`: `por.traineddata.gz` (`0,95 MB`) e `eng.traineddata.gz` (`1,87 MB`), ambos fora do precache inicial (`globIgnores`).
* Engine OCR sequencial ([ocrEngine.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/ocr/ocrEngine.js)) processando estritamente 1 página por vez em 1 único Web Worker com `blocks: true`, barra de progresso, cancelamento, watchdog para minimização mobile e `worker.terminate()` garantido em `finally`.
* Normalização de palavras, linhas e `bbox` ([ocrLayout.js](file:///c:/Users/joelh/.manus/Digitalizar%201.0/src/ocr/ocrLayout.js)), cópia 1-toque, edição de texto separada da imagem preservando bboxes para a Fase 4, indexação imediata para busca local e seletor `por`/`por+eng` + cache offline seletivo em Configurações.

## Fase 2 — Câmera, Captura, OpenCV 4.10 Local, Filtros e Multipágina *(Concluída e enviada ao GitHub)*

* Adicionado `public/_headers` para Cloudflare Pages e enviado commit da Fase 1 (`eb96b86`) para `main` no GitHub.
* `globIgnores` no Workbox garantindo que `/opencv/**`, `/tesseract/**`, `/models/**` e `/fonts/**` nunca entrem no precache inicial (App Shell `254,81 KiB`).
* Redimensionamento preventivo (`<= 2200px`) respeitando orientação EXIF (`createImageBitmap` com `imageOrientation: 'from-image'` + parser EXIF de fallback).
* Câmera traseira WebRTC (`<video playsinline autoplay muted>` + captura via `<canvas>`), botão de fallback para câmera nativa (`capture="environment"`) e importação múltipla sequencial da galeria.
* OpenCV `4.10.0-release.1` (`9,90 MB`) self-hosted com lazy loading, correção de `Module.then` do Emscripten e liberação estrita `try/finally .delete()` auditada (`0` vazamentos em `272` alocações).
* Detecção automática dos 4 cantos pós-captura (e preview ao vivo opcional throttled `<= 480px` a ~3,3 FPS), ajuste manual touch com `touch-action: none` e **lupa flutuante de precisão**.
* Correção de perspectiva (`warpPerspective`), rotação 90°, 6 filtros obrigatórios (`Otimizado`, `Original`, `Colorido`, `Cinza`, `P&B Texto`, `Alto Contraste`), ajustes manuais não destrutivos (Brilho, Contraste, Nitidez) e fluxo multipágina completo (reordenar, adicionar, excluir e re-editar documentos salvos).

## Fase 1 — Estrutura, PWA, Guia de Instalação (4.10) e Interface Mobile *(Concluída e enviada ao GitHub)*

* Inicialização do projeto Vite 8 + `vite-plugin-pwa` 2.0 (Workbox) com identidade visual autoral **Digitalizar**.
* Ícones PWA próprios (`192×192`, `512×512`, `maskable 512×512`, `apple-touch-icon 180×180` e `favicon.svg`).
* Layout 100% mobile em modo escuro (`100dvh`, safe-areas, zona do polegar, alvos `>= 48×48px`).
* Camada IndexedDB (`documents`, `pages`, `folders`, `settings`) usando exclusivamente `Blob` binário (zero Base64).
* Navegação mobile completa entre Início, Câmera, Editor, Visualizador, Pastas, Configurações e Privacidade.
* Guia de Instalação PWA (4.10) com banner dispensável, detecção automática de iOS/Android/standalone/navegador embutido (WhatsApp/Instagram), suporte a `beforeinstallprompt` e instruções ilustradas.
* Status inicial do cache offline e armazenamento local (`navigator.storage.estimate` / `persist`) nas Configurações.

## Fase 0 — Diagnóstico e Planejamento *(Concluída)*

* Verificação de ambiente, auditoria de bibliotecas/tamanhos (< 25 MB/arquivo), análise crítica de riscos Safari iOS / Chrome Android, definição da estratégia `3 Tr` para PDF pesquisável e aprovação das decisões D1–D5.
