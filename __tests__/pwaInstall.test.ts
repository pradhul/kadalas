/**
 * @jest-environment jsdom
 */
import {
  dismissInstallBanner,
  forcePwaInstallUi,
  isStandaloneDisplay,
  shouldRegisterServiceWorker,
  wasInstallBannerDismissed,
} from '../src/lib/pwaInstall';

describe('pwaInstall helpers', () => {
  beforeEach(() => {
    localStorage.clear();
    // reset URL
    window.history.replaceState({}, '', '/');
    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: { register: async () => ({}) },
    });
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: query.includes('standalone') ? false : false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  });

  it('does not register SW in mocks or dev', () => {
    expect(shouldRegisterServiceWorker({ useMocks: true, isDev: false })).toBe(false);
    expect(shouldRegisterServiceWorker({ useMocks: false, isDev: true })).toBe(false);
    expect(shouldRegisterServiceWorker({ useMocks: false, isDev: false })).toBe(true);
  });

  it('tracks dismissible install banner', () => {
    expect(wasInstallBannerDismissed()).toBe(false);
    dismissInstallBanner();
    expect(wasInstallBannerDismissed()).toBe(true);
  });

  it('forcePwaInstallUi reads query and localStorage', () => {
    expect(forcePwaInstallUi()).toBe(false);
    window.history.replaceState({}, '', '/?pwa=1');
    expect(forcePwaInstallUi()).toBe(true);
    window.history.replaceState({}, '', '/');
    localStorage.setItem('kadalas_force_pwa_ui', '1');
    expect(forcePwaInstallUi()).toBe(true);
  });

  it('detects standalone display-mode', () => {
    expect(isStandaloneDisplay()).toBe(false);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: query.includes('display-mode: standalone'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    expect(isStandaloneDisplay()).toBe(true);
  });
});

describe('SW fetch policy helpers (inline)', () => {
  function isGoogleApi(hostname: string) {
    return /(^|\.)googleapis\.com$|(^|\.)gstatic\.com$|(^|\.)google\.com$|(^|\.)accounts\.google\.com$/i.test(
      hostname,
    );
  }

  it('never treats Google API hosts as cacheable', () => {
    expect(isGoogleApi('www.googleapis.com')).toBe(true);
    expect(isGoogleApi('oauth2.googleapis.com')).toBe(true);
    expect(isGoogleApi('accounts.google.com')).toBe(true);
    expect(isGoogleApi('kadalas.netlify.app')).toBe(false);
  });
});
