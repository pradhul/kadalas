/** Web-only PWA install helpers. Safe to import on native (no-ops). */

export type BeforeInstallPromptEventLike = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};

const DISMISS_BANNER_KEY = 'kadalas_pwa_install_banner_dismissed';
const UPDATE_RELOAD_KEY = 'kadalas_pwa_update_reloaded';

export function isWebPlatform(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

/** Running as installed PWA (standalone / iOS home screen). */
export function isStandaloneDisplay(): boolean {
  if (!isWebPlatform()) return false;
  const mq = window.matchMedia?.('(display-mode: standalone)');
  if (mq?.matches) return true;
  // iOS Safari
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(nav.standalone);
}

export function isIosSafari(): boolean {
  if (!isWebPlatform()) return false;
  const ua = window.navigator.userAgent || '';
  const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const webkit = /WebKit/i.test(ua);
  const chromeIos = /CriOS/i.test(ua);
  return iOS && webkit && !chromeIos;
}

export function wasInstallBannerDismissed(): boolean {
  if (!isWebPlatform()) return true;
  try {
    return localStorage.getItem(DISMISS_BANNER_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissInstallBanner(): void {
  if (!isWebPlatform()) return;
  try {
    localStorage.setItem(DISMISS_BANNER_KEY, '1');
  } catch {
    /* ignore */
  }
}

export function shouldRegisterServiceWorker(options: {
  useMocks: boolean;
  isDev: boolean;
}): boolean {
  if (!isWebPlatform()) return false;
  if (options.useMocks) return false;
  if (options.isDev) return false;
  return 'serviceWorker' in navigator;
}

/** Demo / screenshot helper: ?pwa=1 or localStorage kadalas_force_pwa_ui=1 */
export function forcePwaInstallUi(): boolean {
  if (!isWebPlatform()) return false;
  try {
    if (localStorage.getItem('kadalas_force_pwa_ui') === '1') return true;
    return new URLSearchParams(window.location.search).get('pwa') === '1';
  } catch {
    return false;
  }
}
