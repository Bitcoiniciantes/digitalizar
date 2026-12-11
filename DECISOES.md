# Decisões Técnicas Consolidadas (`DECISOES.md`)

Este documento registra as decisões arquiteturais definitivas do projeto **Digitalizar**, aprovadas ao final da Fase 0.

---

## D0 — Princípios Inegociáveis

* **100% Mobile-First (smartphones iOS e Android):** interface projetada exclusivamente para uso com uma mão (zona do polegar), orientação retrato, `100dvh`, respeito estrito a `env(safe-area-inset-*)` e alvos de toque mínimos de `48×48px`. Sem escopo desktop.
* **Zero Banco de Dados Remoto e Zero Tráfego Externo:** nenhum documento, foto, texto OCR ou dado pessoal sai do aparelho. Sem backend, sem login, sem cadastro, sem analytics, sem CDNs externos em tempo de execução.
* **Hospedagem Estática Gratuita:** Cloudflare Pages (limite estrito de **25 MB por arquivo individual**), entregue a partir do repositório `https://github.com/Bitcoiniciantes/digitalizar`.
* **Armazenamento Exclusivamente Binário no IndexedDB:** imagens salvas sempre como `Blob` (JPEG qualidade `0.85–0.90` ou WebP), **nunca** como string Base64. PDFs gerados sob demanda (sem duplicar arquivos no banco).

---

## D1 — Nome e Identidade Visual

* **Nome oficial do aplicativo:** **Digitalizar**
* **Descrição curta:** App familiar/pessoal para digitalizar documentos com privacidade absoluta.
* **Tema:** Modo escuro (dark mode) de alto contraste pensado para leitura rápida e uso confortável em ambientes claros ou escuros:
  * Fundo principal: `#0B0F14`
  * Superfícies/cartões: `#141A23` e `#1C2431`
  * Acento principal: esmeralda `#10B981` (alto contraste sobre fundo escuro e texto preto `#04130D` em botões principais)
  * Tipografia: pilha nativa do sistema (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`) para zero latência e zero fonte externa na UI.
* **Identidade visual autoral:** ícone próprio combinando folha de documento com mira de cantos de digitalização.

---

## D2 — Motor de Visão Computacional (`OpenCV.js`)

* **Versão aprovada:** `@techstark/opencv-js@4.10.0-release.1` (Apache-2.0).
* **Tamanho real:** `9,90 MB` (39,6% do limite de 25 MB do Cloudflare Pages; `2,78 MB` mais leve que a série 5.0).
* **Self-hosting e carregamento:** servido de `public/opencv/opencv.js`, carregado sob demanda (lazy loading — nunca na abertura da tela inicial).
* **Memória:** redimensionamento preventivo de toda imagem de entrada para no máximo **2200px** no lado maior; liberação estrita de todo `cv.Mat` em blocos `try/finally` (`.delete()`).

---

## D3 — Geometria do PDF Gerado e Coordenadas do OCR

* **Dimensão da página:** largura ancorada em A4 (`595.28 pt` para retrato; `841.89 pt` para paisagem) com **altura dinâmica proporcional ao recorte real da imagem** (sem bordas brancas artificiais em recibos, notas ou documentos não-A4).
* **Alinhamento OCR → PDF (Fase 4):** o gerador de PDF pesquisável usará obrigatoriamente a altura dinâmica real `pageHeightPt` de cada página ao converter coordenadas do Tesseract (topo-esquerdo em pixels) para PDF (base-esquerda em pontos a 72 dpi):
  * `scale = pageWidthPt / imgWidthPx`
  * `yBottomPdf = pageHeightPt - y1 * scale`
  * `yBaselinePdf = yBottomPdf + descenderPt`
* **Texto invisível selecionável:** operador nativo PDF **Text Rendering Mode 3 (`3 Tr`)** via `pdf-lib` (`setTextRenderingMode(TextRenderingMode.Invisible)`), combinando `setTextMatrix(hScale, 0, 0, 1, xPdf, yBaselinePdf)` para ajuste exato à largura de cada `bbox`.

---

## D4 — OCR Local, WASM Single-Thread e Estratégia de Cache Offline

* **Engine OCR:** `tesseract.js@7.0.0` + `tesseract.js-core@7.0.0` (Apache-2.0), 100% self-hosted em `public/tesseract/` e `public/models/`.
* **Variante WASM single-thread:** uso exclusivo dos builds `*-lstm.wasm.js` (`tesseract-core-lstm.wasm.js`, `tesseract-core-simd-lstm.wasm.js`, `tesseract-core-relaxedsimd-lstm.wasm.js` — `3,72 MB` cada), que são **single-thread** e **não dependem de `SharedArrayBuffer`, COOP ou COEP**, garantindo compatibilidade plena com Safari iOS, Chrome Android e Cloudflare Pages sem cabeçalhos especiais.
* **Modelos `tessdata_fast`:**
  * Português (`por.traineddata.gz` — `1,33 MB`): padrão obrigatório.
  * Inglês (`eng.traineddata.gz` — `2,82 MB`): opcional, baixado apenas quando o usuário ativar "Português + Inglês".
* **API `tesseract.js@7.0.0`:** chamada explícita com `recognize(img, {}, { text: true, blocks: true })` e extração da hierarquia `blocks → paragraphs → lines → words`; `cacheMethod: 'none'` para evitar duplicação no `idb-keyval`, delegando o cache offline ao Workbox.
* **Estratégia de cache offline (Workbox):**
  * `maximumFileSizeToCacheInBytes: 15 * 1024 * 1024` (15 MB).
  * **Precache imediato (< 1 MB):** App Shell (HTML, CSS, JS da UI, ícones, manifest).
  * **Cache seletivo (`CacheFirst`):** baixa apenas `opencv.js` (`9,90 MB`) + **a única variante WASM suportada pelo celular** (`3,72 MB`) + `por.traineddata.gz` (`1,33 MB`) ≈ **16 MB total real por aparelho**.
  * **Transparência ao usuário:** a tela de **Configurações** exibe o status real do cache offline e oferece botão manual **"Preparar modo offline"** para pré-carregar os recursos antes de viajar ou ficar sem internet.

---

## D5 — Fonte TTF UTF-8 para PDF Pesquisável

* **Fonte aprovada:** `Roboto-Regular.ttf` (Apache-2.0, `503,0 KB` em `public/fonts/`), incorporada via `@pdf-lib/fontkit`.
* **Subsetting (validado na Fase 4):** mantido `{ subset: true }`. Validado objetivamente via `pdfjs-dist` que a tabela `/ToUnicode` preserva 100% dos caracteres acentuados em português (`ç, ã, õ, á, é, ê, í, ó, ô, ú`, maiúsculas e minúsculas), mantendo o PDF leve sem necessidade de fallback para `{ subset: false }`.

---

## D6 — Guia de Instalação PWA e Proteção contra In-App Browsers (Seção 4.10)

* **Banner discreto e dispensável** na tela inicial, ocultado automaticamente quando `display-mode: standalone` ou `navigator.standalone === true`.
* **Guia permanente nas Configurações** com duas abas (**iPhone / iOS** e **Android**), selecionando automaticamente o sistema do dispositivo:
  * **Android:** captura `beforeinstallprompt` para oferecer botão direto **"Instalar aplicativo"** (1 toque) e fallback ilustrado (`Menu ⋮ → Instalar app`).
  * **iPhone (iOS):** passo a passo ilustrado (`Compartilhar → Adicionar à Tela de Início → Adicionar`) com explicação direta sobre a política de 7 dias do Safari iOS.
* **Navegadores embutidos (WhatsApp, Instagram, Facebook, etc.):** detecção automática com alerta orientando a abrir o link no **Safari (iOS)** ou **Chrome (Android)** + botão **"Copiar link"** de 1 toque.

---

## D7 — Ciclo de Atualização do Service Worker e Política de Publicação

* **Atualização segura (`registerType: 'prompt'` + `skipWaiting: false`):** novos deploys no Cloudflare Pages baixam a atualização em segundo plano sem substituir o Service Worker ativo enquanto o usuário estiver em câmera, recorte, OCR, geração de PDF ou backup `.zip`. Quando ocioso na Home, um banner discreto permite aplicar a nova versão em 1 toque (`Atualizar agora`).
* **Cache de chunks dinâmicos (`lazy-*`):** os módulos `lazy-tesseract`, `lazy-pdflib`, `lazy-fontkit` e `lazy-fflate` ficam fora do precache inicial (mantendo App Shell `< 1 MiB`) e são fixados explicitamente no `Cache Storage` (`digitalizar-offline-engines`) ao acionar **"Preparar uso offline"**, garantindo operação 100% em Modo Avião sem falhas de importação dinâmica.
* **Repositório e publicação:** remoto configurado em `origin`: `https://github.com/Bitcoiniciantes/digitalizar.git` (branch `main`). Nenhum `git push` e nenhuma publicação em produção é executada sem aprovação expressa do usuário.
