# Changelog (`CHANGELOG.md`)

## Fase 1 — Estrutura, PWA, Guia de Instalação (4.10) e Interface Mobile *(Concluída)*

* Inicialização do projeto Vite 8 + `vite-plugin-pwa` 2.0 (Workbox) com identidade visual autoral **Digitalizar**.
* Ícones PWA próprios (`192×192`, `512×512`, `maskable 512×512`, `apple-touch-icon 180×180` e `favicon.svg`).
* Layout 100% mobile em modo escuro (`100dvh`, safe-areas, zona do polegar, alvos `>= 48×48px`).
* Camada IndexedDB (`documents`, `pages`, `folders`, `settings`) usando exclusivamente `Blob` binário (zero Base64).
* Navegação mobile completa entre Início, Câmera, Editor, Visualizador, Pastas, Configurações e Privacidade.
* Guia de Instalação PWA (4.10) com banner dispensável, detecção automática de iOS/Android/standalone/navegador embutido (WhatsApp/Instagram), suporte a `beforeinstallprompt` e instruções ilustradas.
* Status inicial do cache offline e armazenamento local (`navigator.storage.estimate` / `persist`) nas Configurações.

## Fase 0 — Diagnóstico e Planejamento *(Concluída)*

* Verificação de ambiente, auditoria de bibliotecas/tamanhos (< 25 MB/arquivo), análise crítica de riscos Safari iOS / Chrome Android, definição da estratégia `3 Tr` para PDF pesquisável e aprovação das decisões D1–D5.
