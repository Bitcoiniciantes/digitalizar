# Digitalizar

Aplicativo web progressivo (PWA) **100% mobile e 100% local** para digitalização de documentos em smartphones Android e iPhone (iOS), sem cadastro, sem nuvem, sem custo e com privacidade absoluta.

## Princípios

* **100% Mobile:** ergonomia de uma mão (zona do polegar), tema escuro de alto contraste, `100dvh`, respeito a `env(safe-area-inset-*)` e alvos de toque mínimos de `48×48px`.
* **Privacidade Total:** todos os documentos permanecem no IndexedDB do celular como `Blob` binário (nunca Base64), sem banco remoto, sem login e sem tráfego externo em tempo de execução.
* **Custo Zero:** hospedagem estática no Cloudflare Pages (cada arquivo estritamente abaixo de 25 MB).

## Stack (Fase 1)

* HTML5, CSS3 e JavaScript puro (ES Modules)
* [Vite](https://vite.dev/) `8.x` + `vite-plugin-pwa` `2.x` (Workbox)
* IndexedDB nativo (`src/database/db.js` e `src/database/documentRepository.js`)
* Vitest + Playwright para validação automatizada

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
```

## Documentação do Projeto

* [DECISOES.md](./DECISOES.md) — decisões técnicas consolidadas
* [ROADMAP.md](./ROADMAP.md) — fases e andamento
* [PRIVACIDADE.md](./PRIVACIDADE.md) — modelo de dados local e cuidados
* [CHANGELOG.md](./CHANGELOG.md) — histórico por fase
