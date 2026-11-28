import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Platform } from 'react-native';
import { useMocks } from '../services/config';
import {
  BeforeInstallPromptEventLike,
  dismissInstallBanner,
  forcePwaInstallUi,
  isIosSafari,
  isStandaloneDisplay,
  isWebPlatform,
  shouldRegisterServiceWorker,
  wasInstallBannerDismissed,
} from '../lib/pwaInstall';

type PwaInstallContextValue = {
  /** Can trigger native install prompt */
  canInstall: boolean;
  /** Show Install app affordances (not standalone, web) */
  showInstallUi: boolean;
  /** iOS needs Share → Add to Home Screen instructions */
  needsIosHint: boolean;
  /** One-time home banner */
  showHomeBanner: boolean;
  /** New SW waiting */
  updateAvailable: boolean;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  dismissBanner: () => void;
  applyUpdate: () => void;
};

const PwaInstallContext = createContext<PwaInstallContextValue | null>(null);

export function PwaInstallProvider({ children }: { children: React.ReactNode }) {
  const mocks = useMocks();
  const [deferred, setDeferred] = useState<BeforeInstallPromptEventLike | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(true);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (!isWebPlatform()) return;
    setStandalone(isStandaloneDisplay());
    setBannerDismissed(wasInstallBannerDismissed());

    const onBip = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEventLike);
    };
    window.addEventListener('beforeinstallprompt', onBip);

    const onInstalled = () => {
      setDeferred(null);
      setStandalone(true);
    };
    window.addEventListener('appinstalled', onInstalled);

    const mq = window.matchMedia?.('(display-mode: standalone)');
    const onMq = () => setStandalone(isStandaloneDisplay());
    mq?.addEventListener?.('change', onMq);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBip);
      window.removeEventListener('appinstalled', onInstalled);
      mq?.removeEventListener?.('change', onMq);
    };
  }, []);

  // Register SW only in production web builds (never mocks / __DEV__)
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const isDev = typeof __DEV__ !== 'undefined' && __DEV__;
    if (!shouldRegisterServiceWorker({ useMocks: mocks, isDev })) return;

    let cancelled = false;
    void navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        if (cancelled) return;
        if (reg.waiting) {
          setWaitingWorker(reg.waiting);
          setUpdateAvailable(true);
        }
        reg.addEventListener('updatefound', () => {
          const sw = reg.installing;
          if (!sw) return;
          sw.addEventListener('statechange', () => {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) {
              setWaitingWorker(sw);
              setUpdateAvailable(true);
            }
          });
        });
        // Periodic update check
        const id = window.setInterval(() => {
          reg.update().catch(() => undefined);
        }, 60 * 60 * 1000);
        return () => window.clearInterval(id);
      })
      .catch((err) => {
        console.warn('SW registration failed', err);
      });

    return () => {
      cancelled = true;
    };
  }, [mocks]);

  const promptInstall = useCallback(async () => {
    if (!deferred) {
      if (forcePwaInstallUi()) return 'accepted' as const;
      return 'unavailable' as const;
    }
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      setDeferred(null);
      return choice.outcome;
    } catch {
      return 'unavailable' as const;
    }
  }, [deferred]);

  const dismissBanner = useCallback(() => {
    dismissInstallBanner();
    setBannerDismissed(true);
  }, []);

  const applyUpdate = useCallback(() => {
    if (waitingWorker) {
      waitingWorker.postMessage('SKIP_WAITING');
    }
    // Reload once controller changes
    if (isWebPlatform()) {
      const onController = () => {
        window.location.reload();
      };
      navigator.serviceWorker?.addEventListener('controllerchange', onController);
      // Fallback reload
      window.setTimeout(() => window.location.reload(), 500);
    }
  }, [waitingWorker]);

  const forced = isWebPlatform() && forcePwaInstallUi();
  const needsIosHint = isWebPlatform() && isIosSafari() && !standalone;
  // Install chrome is independent of SW registration; force flag helps screenshots / QA.
  const showInstallUi =
    Platform.OS === 'web' &&
    !standalone &&
    (forced || Boolean(deferred) || needsIosHint);
  const showHomeBanner = showInstallUi && !bannerDismissed;

  const value = useMemo(
    () => ({
      canInstall: Boolean(deferred) || forced,
      showInstallUi,
      needsIosHint,
      showHomeBanner,
      updateAvailable,
      promptInstall,
      dismissBanner,
      applyUpdate,
    }),
    [
      deferred,
      forced,
      showInstallUi,
      needsIosHint,
      showHomeBanner,
      updateAvailable,
      promptInstall,
      dismissBanner,
      applyUpdate,
    ],
  );

  return <PwaInstallContext.Provider value={value}>{children}</PwaInstallContext.Provider>;
}

export function usePwaInstall(): PwaInstallContextValue {
  const ctx = useContext(PwaInstallContext);
  if (!ctx) {
    return {
      canInstall: false,
      showInstallUi: false,
      needsIosHint: false,
      showHomeBanner: false,
      updateAvailable: false,
      promptInstall: async () => 'unavailable',
      dismissBanner: () => undefined,
      applyUpdate: () => undefined,
    };
  }
  return ctx;
}
