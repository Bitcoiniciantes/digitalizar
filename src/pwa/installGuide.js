/**
 * Guia de Instalação PWA (Seção 4.10):
 * - Detecção de plataforma (iOS / Android)
 * - Detecção de modo instalado (display-mode: standalone ou navigator.standalone)
 * - Detecção de navegador embutido (WhatsApp, Instagram, Facebook, etc.)
 * - Captura e disparo do evento beforeinstallprompt (Android)
 */

/**
 * Detecta plataforma, modo standalone e navegador embutido (in-app browser).
 * Função pura/injetável para permitir testes unitários determinísticos.
 *
 * @param {{
 *   userAgent?: string,
 *   platform?: string,
 *   maxTouchPoints?: number,
 *   standalone?: boolean,
 *   displayModeStandalone?: boolean
 * }} [env]
 */
export function detectEnvironment(env) {
  const ua = env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const navPlatform = env?.platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '');
  const maxTouchPoints = env?.maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);

  const isIPhoneIPad = /iPhone|iPad|iPod/i.test(ua) || (/MacIntel/i.test(navPlatform) && maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);

  const platform = isIPhoneIPad ? 'ios' : isAndroid ? 'android' : 'other';

  const standaloneFlag =
    env?.standalone ?? (typeof navigator !== 'undefined' ? Boolean(navigator.standalone) : false);
  const mediaStandalone =
    env?.displayModeStandalone ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(display-mode: standalone)').matches
      : false);

  const isStandalone = Boolean(standaloneFlag || mediaStandalone);

  // Detecção de navegadores embutidos (in-app browsers)
  let inAppName = null;
  if (/WhatsApp/i.test(ua)) {
    inAppName = 'WhatsApp';
  } else if (/Instagram/i.test(ua)) {
    inAppName = 'Instagram';
  } else if (/FBAN|FBAV|FB_IAB|Messenger/i.test(ua)) {
    inAppName = 'Facebook';
  } else if (/LinkedInApp/i.test(ua)) {
    inAppName = 'LinkedIn';
  } else if (/BytedanceWebview|musical_ly|TikTok/i.test(ua)) {
    inAppName = 'TikTok';
  } else if (/Twitter/i.test(ua)) {
    inAppName = 'X (Twitter)';
  } else if (/Line\//i.test(ua)) {
    inAppName = 'LINE';
  } else if (isIPhoneIPad && /AppleWebKit/i.test(ua) && !/Safari\//i.test(ua) && !isStandalone) {
    // WebView genérico no iOS (ex.: links abertos dentro de apps de mensagem)
    inAppName = 'navegador interno do aplicativo';
  } else if (isAndroid && /;\s*wv\)/i.test(ua)) {
    // Android System WebView embutido
    inAppName = 'navegador interno do aplicativo';
  }

  const isInAppBrowser = Boolean(inAppName);
  const recommendedBrowser = platform === 'ios' ? 'Safari' : 'Chrome';

  return {
    platform,
    isIOS: platform === 'ios',
    isAndroid: platform === 'android',
    isStandalone,
    isInAppBrowser,
    inAppName,
    recommendedBrowser,
    defaultTab: platform === 'ios' ? 'ios' : 'android'
  };
}

/**
 * Controlador de ciclo de vida da instalação PWA (beforeinstallprompt / appinstalled).
 */
export class InstallController {
  constructor() {
    this.deferredPrompt = null;
    this.env = detectEnvironment();
    this.listeners = new Set();
    this._boundBeforeInstall = this._onBeforeInstallPrompt.bind(this);
    this._boundInstalled = this._onAppInstalled.bind(this);
  }

  init() {
    this.env = detectEnvironment();
    if (typeof window === 'undefined') return;

    window.addEventListener('beforeinstallprompt', this._boundBeforeInstall);
    window.addEventListener('appinstalled', this._boundInstalled);

    if (typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(display-mode: standalone)');
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', () => {
          this.env = detectEnvironment();
          this._notify();
        });
      }
    }
  }

  _onBeforeInstallPrompt(event) {
    event.preventDefault();
    this.deferredPrompt = event;
    this._notify();
  }

  _onAppInstalled() {
    this.deferredPrompt = null;
    this.env = detectEnvironment({ ...this.env, displayModeStandalone: true });
    this._notify();
  }

  canPromptNativeInstall() {
    return Boolean(this.deferredPrompt) && !this.env.isStandalone && !this.env.isInAppBrowser;
  }

  async promptNativeInstall() {
    if (!this.deferredPrompt) {
      return { outcome: 'unavailable' };
    }
    const promptEvent = this.deferredPrompt;
    this.deferredPrompt = null;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice?.outcome === 'accepted') {
      this.env = detectEnvironment({ ...this.env, displayModeStandalone: true });
    }
    this._notify();
    return { outcome: choice?.outcome || 'dismissed' };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _notify() {
    for (const listener of this.listeners) {
      try {
        listener(this.getState());
      } catch {
        // Ignora erro de listener isolado
      }
    }
  }

  getState() {
    return {
      ...this.env,
      canPromptNative: this.canPromptNativeInstall()
    };
  }
}
