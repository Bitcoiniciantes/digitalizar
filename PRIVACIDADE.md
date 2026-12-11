# Privacidade e Modelo de Dados Local (`PRIVACIDADE.md`)

O **Digitalizar** foi construído com **privacidade absoluta por arquitetura** e auditado em modo avião real (`0` requisições externas).

## 1. Onde seus documentos ficam armazenados

* Todos os documentos digitalizados, fotos originais (`<= 2200px`), versões tratadas, miniaturas, pastas e textos extraídos via OCR permanecem **exclusivamente no seu celular**, armazenados localmente no banco **IndexedDB** do navegador/PWA em formato binário (`Blob`, **nunca** Base64).
* PDFs normais e pesquisáveis são gerados **sob demanda em memória** e não são duplicados no IndexedDB.
* **Nenhum arquivo, imagem ou texto é enviado pela internet.**
* Não existe servidor de processamento, banco de dados remoto, conta de usuário, login, rastreador, analytics, anúncios ou carregamento de bibliotecas/fontes externas (CDNs) em tempo de execução.

## 2. O papel da hospedagem (Cloudflare Pages)

* A hospedagem estática entrega exclusivamente os arquivos do aplicativo (HTML, CSS, JavaScript, ícones, OpenCV 4.10, Tesseract.js 7 WASM single-thread, modelos `tessdata_fast` e fonte `Roboto-Regular.ttf`).
* Após tocar em **"Preparar uso offline"** em Configurações, todos os motores e módulos dinâmicos ficam em cache no celular e o aplicativo opera integralmente em **modo avião** (captura/galeria, OpenCV, OCR PT-BR, PDF pesquisável, busca e backup `.zip`).

## 3. Limites e cuidados importantes no celular

* **Limpeza de dados do navegador ou desinstalação:** se você limpar os dados do site ou desinstalar o aplicativo da Tela Inicial, os documentos armazenados localmente serão apagados permanentemente pelo sistema operacional.
* **Usuários de iPhone (Safari iOS):** o Safari pode remover dados de sites abertos apenas em abas comuns após **7 dias de inatividade**. Por isso, recomendamos instalar o **Digitalizar** na **Tela de Início** usando o Guia de Instalação do próprio aplicativo.
* **Backup manual em `.zip`:** utilize periodicamente **Configurações → Backup manual (.zip) → Exportar .zip** para guardar uma cópia integral dos seus documentos em um local seguro de sua escolha e restaurá-la quando necessário.
