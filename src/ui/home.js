/**
 * Tela inicial 100% mobile (Seção 4.1 + Banner Guia PWA 4.10).
 * - Identidade visual própria "Digitalizar"
 * - Banner discreto dispensável de instalação (oculto se standalone)
 * - Alerta de navegador embutido (WhatsApp/Instagram)
 * - Barra de busca rápida (título e texto OCR)
 * - Filtro de pastas/categorias
 * - Lista de documentos recentes com miniatura (Blob via ObjectUrlRegistry), data, páginas e pasta
 * - Barra inferior na zona do polegar: DIGITALIZAR (principal) + Galeria (secundário)
 */

import { ICONS } from './icons.js';
import { copyToClipboard, escapeHtml, formatDatePtBr, sanitizeFolderColor } from '../utils/fileUtils.js';

/**
 * Renderiza a Tela Inicial.
 * @param {{
 *   documents: Array<object>,
 *   folders: Array<object>,
 *   activeFolderId: string,
 *   searchQuery: string,
 *   installState: object,
 *   bannerDismissed: boolean,
 *   updateAvailable?: boolean,
 *   urlRegistry: import('../utils/fileUtils.js').ObjectUrlRegistry,
 *   onSearchChange: (q: string) => void,
 *   onSelectFolder: (folderId: string) => void,
 *   onOpenDocument: (docId: string) => void,
 *   onNavigate: (view: string, params?: object) => void,
 *   onImportGalleryFiles: (files: FileList) => Promise<void>,
 *   onOpenInstallGuide: () => void,
 *   onTriggerNativeInstall: () => Promise<void>,
 *   onDismissBanner: () => Promise<void>,
 *   onApplyUpdate?: () => void,
 *   onToast: (msg: string) => void
 * }} props
 * @returns {DocumentFragment}
 */
export function renderHomeView(props) {
  const {
    documents,
    folders,
    activeFolderId,
    searchQuery,
    installState,
    bannerDismissed,
    updateAvailable,
    urlRegistry,
    onSearchChange,
    onSelectFolder,
    onOpenDocument,
    onNavigate,
    onImportGalleryFiles,
    onOpenInstallGuide,
    onTriggerNativeInstall,
    onDismissBanner,
    onApplyUpdate,
    onToast
  } = props;

  const folderMap = new Map(folders.map((f) => [f.id, f]));
  const fragment = document.createDocumentFragment();

  // Cabeçalho
  const header = document.createElement('header');
  header.className = 'top-bar';
  header.innerHTML = `
    <div class="top-bar__left">
      <div class="brand-mark">
        ${ICONS.brand}
        <div class="brand-mark__text">
          <span class="brand-mark__name">Digitalizar</span>
          <span class="brand-mark__sub">100% local no celular</span>
        </div>
      </div>
    </div>
    <div class="top-bar__actions">
      <button type="button" class="icon-btn" data-nav="folders" aria-label="Pastas e categorias" data-testid="nav-folders">
        ${ICONS.folder}
      </button>
      <button type="button" class="icon-btn" data-nav="settings" aria-label="Configurações" data-testid="nav-settings">
        ${ICONS.settings}
      </button>
    </div>
  `;

  header.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-nav]');
    if (btn) onNavigate(btn.dataset.nav);
  });

  // Corpo rolável
  const main = document.createElement('main');
  main.className = 'screen-body';

  // Alerta de navegador embutido (WhatsApp / Instagram / etc.) — prioridade sobre o banner comum
  let topBannerHtml = '';
  if (installState.isInAppBrowser && !installState.isStandalone) {
    topBannerHtml = `
      <section class="banner banner--warning" aria-label="Aviso de navegador interno" data-testid="home-inapp-banner">
        <div class="banner__top">
          <div class="banner__lead">
            <span class="banner__icon">${ICONS.alert}</span>
            <div>
              <p class="banner__title">Aberto pelo ${escapeHtml(installState.inAppName)}</p>
              <p class="banner__text">
                Para instalar o app e proteger seus documentos, abra este link no <strong>${escapeHtml(installState.recommendedBrowser)}</strong>.
              </p>
            </div>
          </div>
        </div>
        <div class="banner__actions">
          <button type="button" class="btn btn--secondary" data-action="copy-link">
            ${ICONS.copy}
            <span>Copiar link</span>
          </button>
          <button type="button" class="btn btn--ghost" data-action="open-install-guide">
            <span>Ver como abrir</span>
          </button>
        </div>
      </section>
    `;
  } else if (!installState.isStandalone && !bannerDismissed) {
    const ctaLabel = installState.canPromptNative ? 'Instalar aplicativo' : 'Ver como instalar';
    const ctaAction = installState.canPromptNative ? 'native-install' : 'open-install-guide';
    const subText = installState.isIOS
      ? 'Adicione à Tela de Início para tela cheia offline e evitar limpeza após 7 dias.'
      : 'Instale na tela inicial para abrir em 1 toque e usar mesmo sem internet.';

    topBannerHtml = `
      <section class="banner banner--install" aria-label="Instalar aplicativo" data-testid="home-install-banner">
        <div class="banner__top">
          <div class="banner__lead">
            <span class="banner__icon">${ICONS.smartphone}</span>
            <div>
              <p class="banner__title">Instale o Digitalizar no celular</p>
              <p class="banner__text">${subText}</p>
            </div>
          </div>
          <button type="button" class="icon-btn" data-action="dismiss-banner" aria-label="Dispensar aviso de instalação" data-testid="dismiss-install-banner">
            ${ICONS.close}
          </button>
        </div>
        <div class="banner__actions">
          <button type="button" class="btn btn--primary" data-action="${ctaAction}" data-testid="banner-install-cta">
            ${ICONS.download}
            <span>${ctaLabel}</span>
          </button>
          ${
            installState.canPromptNative
              ? `<button type="button" class="btn btn--secondary" data-action="open-install-guide"><span>Guia</span></button>`
              : ''
          }
        </div>
      </section>
    `;
  }

  // Chips de pastas
  const folderChipsHtml = [
    `<button type="button" class="chip ${activeFolderId === 'ALL' ? 'chip--active' : ''}" data-folder="ALL">Todos</button>`,
    `<button type="button" class="chip ${activeFolderId === 'NONE' ? 'chip--active' : ''}" data-folder="NONE">Sem pasta</button>`,
    ...folders.map(
      (f) => `
        <button type="button" class="chip ${activeFolderId === f.id ? 'chip--active' : ''}" data-folder="${escapeHtml(f.id)}">
          <span class="chip__dot" style="background:${sanitizeFolderColor(f.color)}"></span>
          <span>${escapeHtml(f.name)}</span>
        </button>
      `
    )
  ].join('');

  // Lista de documentos ou estado vazio
  let docsSectionHtml = '';
  if (documents.length === 0) {
    const isFiltering = Boolean(searchQuery.trim()) || activeFolderId !== 'ALL';
    docsSectionHtml = `
      <div class="empty-state" data-testid="empty-docs">
        <span class="empty-state__icon">${isFiltering ? ICONS.search : ICONS.doc}</span>
        <h2 class="empty-state__title">
          ${isFiltering ? 'Nenhum documento encontrado' : 'Nenhum documento digitalizado ainda'}
        </h2>
        <p class="empty-state__text">
          ${
            isFiltering
              ? 'Tente outro termo de busca ou mude o filtro de pasta.'
              : 'Toque em DIGITALIZAR abaixo para escanear com a câmera ou importe fotos da sua galeria.'
          }
        </p>
      </div>
    `;
  } else {
    const itemsHtml = documents
      .map((doc) => {
        const thumbUrl = doc.thumbnailBlob ? urlRegistry.create(doc.thumbnailBlob) : null;
        const folder = doc.folderId ? folderMap.get(doc.folderId) : null;
        const pagesLabel = doc.pageCount === 1 ? '1 página' : `${doc.pageCount || 0} páginas`;

        return `
          <li>
            <button type="button" class="doc-card" data-doc-id="${escapeHtml(doc.id)}" data-testid="doc-card">
              <div class="doc-card__thumb">
                ${
                  thumbUrl
                    ? `<img src="${thumbUrl}" alt="" loading="lazy">`
                    : ICONS.doc
                }
              </div>
              <div class="doc-card__info">
                <span class="doc-card__title">${escapeHtml(doc.title)}</span>
                <div class="doc-card__meta">
                  <span>${escapeHtml(formatDatePtBr(doc.updatedAt || doc.createdAt))}</span>
                  <span>•</span>
                  <span>${escapeHtml(pagesLabel)}</span>
                </div>
                <div class="doc-card__meta">
                  ${
                    folder
                      ? `<span class="badge"><span class="chip__dot" style="background:${sanitizeFolderColor(folder.color)}"></span>${escapeHtml(folder.name)}</span>`
                      : `<span class="badge">Sem pasta</span>`
                  }
                  ${doc.ocrFullText ? `<span class="badge badge--accent">OCR</span>` : ''}
                </div>
              </div>
              <span class="privacy-strip__right">${ICONS.chevronRight}</span>
            </button>
          </li>
        `;
      })
      .join('');

    docsSectionHtml = `<ul class="doc-list" data-testid="doc-list">${itemsHtml}</ul>`;
  }

  const updateBannerHtml = updateAvailable
    ? `
      <section class="banner banner--install" aria-label="Atualização disponível" data-testid="sw-update-banner">
        <div class="banner__top">
          <div class="banner__lead">
            <span class="banner__icon">${ICONS.download}</span>
            <div>
              <p class="banner__title">Nova versão do Digitalizar pronta</p>
              <p class="banner__text">Atualize quando terminar — seus documentos locais permanecem intactos.</p>
            </div>
          </div>
        </div>
        <div class="banner__actions">
          <button type="button" class="btn btn--primary" data-action="apply-sw-update" data-testid="btn-apply-sw-update">
            ${ICONS.check}
            <span>Atualizar agora</span>
          </button>
        </div>
      </section>
    `
    : '';

  main.innerHTML = `
    ${updateBannerHtml}
    ${topBannerHtml}

    <div class="search-box">
      <span class="search-box__icon">${ICONS.search}</span>
      <label class="sr-only" for="home-search-input">Buscar documentos por título ou texto OCR</label>
      <input
        id="home-search-input"
        type="search"
        class="search-box__input"
        placeholder="Buscar por título ou texto OCR..."
        value="${escapeHtml(searchQuery)}"
        autocomplete="off"
        data-testid="home-search"
      >
      ${
        searchQuery
          ? `<button type="button" class="search-box__clear" data-action="clear-search" aria-label="Limpar busca">${ICONS.close}</button>`
          : ''
      }
    </div>

    <div class="chips-row" role="region" aria-label="Filtrar por pasta">
      ${folderChipsHtml}
    </div>

    <div class="section-header">
      <h1 class="section-title">Documentos recentes</h1>
      <span class="section-meta">${documents.length} ${documents.length === 1 ? 'item' : 'itens'}</span>
    </div>

    ${docsSectionHtml}

    <button type="button" class="privacy-strip" data-action="open-privacy" data-testid="home-privacy-link">
      <span class="privacy-strip__left">
        ${ICONS.shield}
        <span>Privacidade Local: nada sai do seu celular</span>
      </span>
      <span class="privacy-strip__right">${ICONS.chevronRight}</span>
    </button>

    <footer class="app-footer app-footer--above-dock" data-testid="app-footer">Copyright © 2026 Jhamad</footer>
  `;

  // Eventos da Home
  const searchInput = main.querySelector('#home-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      onSearchChange(e.target.value);
    });
  }

  main.addEventListener('click', async (event) => {
    const clearBtn = event.target.closest('[data-action="clear-search"]');
    if (clearBtn) {
      onSearchChange('');
      return;
    }

    const folderBtn = event.target.closest('[data-folder]');
    if (folderBtn) {
      onSelectFolder(folderBtn.dataset.folder);
      return;
    }

    const docBtn = event.target.closest('[data-doc-id]');
    if (docBtn) {
      onOpenDocument(docBtn.dataset.docId);
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    if (action === 'open-install-guide') {
      onOpenInstallGuide();
    } else if (action === 'native-install') {
      await onTriggerNativeInstall();
    } else if (action === 'dismiss-banner') {
      await onDismissBanner();
    } else if (action === 'apply-sw-update') {
      if (typeof onApplyUpdate === 'function') onApplyUpdate();
    } else if (action === 'open-privacy') {
      onNavigate('privacy');
    } else if (action === 'copy-link') {
      const ok = await copyToClipboard(window.location.href);
      onToast(ok ? 'Link copiado! Abra no navegador do celular.' : 'Copie o endereço na barra superior.');
    }
  });

  // Zona do polegar inferior (thumb-zone)
  const dock = document.createElement('nav');
  dock.className = 'thumb-dock';
  dock.setAttribute('aria-label', 'Ações principais de digitalização');
  dock.innerHTML = `
    <input type="file" accept="image/*" multiple class="sr-only" id="home-gallery-input" data-testid="home-gallery-input">
    <button type="button" class="btn btn--secondary btn--gallery" data-action="gallery" data-testid="btn-gallery">
      ${ICONS.gallery}
      <span>Galeria</span>
    </button>
    <button type="button" class="btn btn--primary btn--scan" data-action="scan" data-testid="btn-scan">
      ${ICONS.camera}
      <span>Digitalizar</span>
    </button>
  `;

  const galleryInput = dock.querySelector('#home-gallery-input');
  galleryInput.addEventListener('change', async () => {
    const files = galleryInput.files;
    if (files && files.length > 0 && typeof onImportGalleryFiles === 'function') {
      await onImportGalleryFiles(files);
    }
    galleryInput.value = '';
  });

  dock.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'scan') {
      onNavigate('camera', { mode: 'camera' });
    } else if (btn.dataset.action === 'gallery') {
      // Disparo síncrono no gesto do usuário (compatível com Safari iOS)
      galleryInput.click();
    }
  });

  fragment.append(header, main, dock);
  return fragment;
}
