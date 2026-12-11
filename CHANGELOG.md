# Changelog (`CHANGELOG.md`)

## Fase 3 — OCR Local em Português 100% Self-Hosted *(Concluída — aguardando aprovação para push)*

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
