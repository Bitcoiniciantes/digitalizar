# Roadmap — Digitalizar (`ROADMAP.md`)

Acompanhamento fase a fase da construção do aplicativo **Digitalizar**.

| Fase | Descrição | Status |
|---|---|---|
| **Fase 0** | Diagnóstico do ambiente, auditoria de bibliotecas/tamanhos (< 25 MB), análise de riscos iOS/Android, estratégia `3 Tr` e consolidação de `DECISOES.md` | **Concluída** |
| **Fase 1** | Estrutura Vite + `vite-plugin-pwa`, layout 100% mobile dark (`100dvh`, safe-areas, thumb-zone), camada IndexedDB (Blobs binários), navegação e Guia de Instalação PWA (4.10) | **Concluída** |
| **Fase 2** | Câmera WebRTC + fallback nativo, galeria múltipla, redimensionamento ≤ 2200px, OpenCV 4.10 local, detecção 4 cantos, lupa touch, perspectiva, 6 filtros e multipágina | **Concluída** |
| **Fase 3** | OCR local 100% self-hosted (`tesseract.js@7` + `tessdata_fast` `por` / `por+eng`), Web Worker, progresso, cópia e edição de texto | **Concluída** |
| **Fase 4** | Geração sob demanda de PDF normal e PDF pesquisável (`pdf-lib` + `fontkit` + `3 Tr` + `Roboto-Regular.ttf`) + validação obrigatória via `pdfjs-dist` | **Concluída** |
| **Fase 5** | Pastas/categorias, busca por título + texto OCR, visualizador com pinch-to-zoom, Web Share API + fallback download, backup/restauração `.zip` (`fflate`) e medidor de espaço | **Concluída** |
| **Fase 6** | Pré-aquecimento offline completo (OpenCV + WASM único + `por` + fonte TTF + chunks `lazy-*`), validação em modo avião real com zero requisições externas, auditoria de memória e revisão final | **Concluída** |
