import { describe, expect, it } from 'vitest';
import { detectEnvironment } from '../../src/pwa/installGuide.js';

describe('Guia de Instalação PWA — detectEnvironment (Seção 4.10)', () => {
  it('identifica iPhone Safari em aba normal', () => {
    const env = detectEnvironment({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      standalone: false,
      displayModeStandalone: false
    });

    expect(env.platform).toBe('ios');
    expect(env.isIOS).toBe(true);
    expect(env.defaultTab).toBe('ios');
    expect(env.isStandalone).toBe(false);
    expect(env.isInAppBrowser).toBe(false);
    expect(env.recommendedBrowser).toBe('Safari');
  });

  it('oculta instalação quando iPhone está em modo standalone (PWA instalada)', () => {
    const env = detectEnvironment({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      standalone: true,
      displayModeStandalone: false
    });

    expect(env.isIOS).toBe(true);
    expect(env.isStandalone).toBe(true);
    expect(env.isInAppBrowser).toBe(false);
  });

  it('identifica Android Chrome corretamente', () => {
    const env = detectEnvironment({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      standalone: false,
      displayModeStandalone: false
    });

    expect(env.platform).toBe('android');
    expect(env.isAndroid).toBe(true);
    expect(env.defaultTab).toBe('android');
    expect(env.isStandalone).toBe(false);
    expect(env.isInAppBrowser).toBe(false);
    expect(env.recommendedBrowser).toBe('Chrome');
  });

  it('detecta navegador embutido do WhatsApp no iOS', () => {
    const env = detectEnvironment({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.24.10',
      standalone: false,
      displayModeStandalone: false
    });

    expect(env.isIOS).toBe(true);
    expect(env.isInAppBrowser).toBe(true);
    expect(env.inAppName).toBe('WhatsApp');
    expect(env.recommendedBrowser).toBe('Safari');
  });

  it('detecta navegador embutido do Instagram no Android', () => {
    const env = detectEnvironment({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 Instagram 330.0.0.40.92',
      standalone: false,
      displayModeStandalone: false
    });

    expect(env.isAndroid).toBe(true);
    expect(env.isInAppBrowser).toBe(true);
    expect(env.inAppName).toBe('Instagram');
    expect(env.recommendedBrowser).toBe('Chrome');
  });
});
