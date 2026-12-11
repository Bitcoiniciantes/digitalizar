# Privacidade e Modelo de Dados Local (`PRIVACIDADE.md`)

O **Digitalizar** foi construído com **privacidade absoluta por arquitetura**.

## 1. Onde seus documentos ficam armazenados

* Todos os documentos digitalizados, fotos originais, versões tratadas, miniaturas, pastas e textos extraídos via OCR permanecem **exclusivamente no seu celular**, armazenados localmente no banco **IndexedDB** do navegador/PWA em formato binário (`Blob`).
* **Nenhum arquivo, imagem ou texto é enviado pela internet.**
* Não existe servidor de processamento, banco de dados remoto, conta de usuário, login, rastreador, analytics, anúncios ou carregamento de bibliotecas externas (CDNs) em tempo de execução.

## 2. O papel da hospedagem

* O servidor estático (Cloudflare Pages) entrega apenas os arquivos do aplicativo (HTML, CSS, JavaScript, ícones e, nas fases seguintes, os motores locais de imagem e OCR).
* Depois que os recursos estiverem em cache no celular, o aplicativo opera integralmente em **modo avião**.

## 3. Limites e cuidados importantes no celular

* **Limpeza de dados do navegador ou desinstalação:** se você limpar os dados do navegador ou desinstalar o aplicativo da Tela Inicial, os documentos armazenados localmente serão apagados permanentemente pelo sistema operacional.
* **Usuários de iPhone (Safari iOS):** o Safari pode remover dados de sites abertos apenas em abas comuns após **7 dias de inatividade**. Por isso, é fortemente recomendado **instalar o Digitalizar na Tela de Início** usando o Guia de Instalação do próprio aplicativo.
* **Backup manual em `.zip`:** recomendamos exportar periodicamente um backup local em arquivo `.zip` nas Configurações e guardá-lo em um local seguro da sua escolha.
