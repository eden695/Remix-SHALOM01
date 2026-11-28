// PWA Installation & Service Worker Hook for SHALOM (shared reactive state across components)
import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface PWAState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isInstalled: boolean;
  isIOS: boolean;
}

const pwaListeners = new Set<(state: PWAState) => void>();
let pwaInitialized = false;

function detectInitialPWAState(): PWAState {
  if (typeof window === 'undefined') {
    return { deferredPrompt: null, isInstalled: false, isIOS: false };
  }
  const userAgent = window.navigator.userAgent.toLowerCase();
  const isAndroidWebView =
    window.location.protocol === 'file:' ||
    /; wv\)/.test(userAgent) ||
    (/android/.test(userAgent) && /\bwv\b/.test(userAgent));
  const isStandalone =
    isAndroidWebView ||
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  const isIOSDevice = /iphone|ipad|ipod/.test(userAgent);

  return {
    deferredPrompt: null,
    isInstalled: isStandalone,
    isIOS: isIOSDevice,
  };
}

let pwaState: PWAState = detectInitialPWAState();

function updatePWAState(patch: Partial<PWAState>) {
  pwaState = { ...pwaState, ...patch };
  pwaListeners.forEach((fn) => fn(pwaState));
}

function initPWASingleton() {
  if (pwaInitialized || typeof window === 'undefined') return;
  pwaInitialized = true;
  pwaState = detectInitialPWAState();

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    updatePWAState({ deferredPrompt: e as BeforeInstallPromptEvent });
  });

  window.addEventListener('appinstalled', () => {
    updatePWAState({ isInstalled: true, deferredPrompt: null });
  });

  const isHttpOrigin =
    window.location.protocol === 'https:' || window.location.protocol === 'http:';

  if ('serviceWorker' in navigator && isHttpOrigin) {
    const expectedSwUrl = new URL('./sw.js', window.location.href).href;

    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        regs.forEach((reg) => {
          const scriptUrl =
            reg.active?.scriptURL || reg.installing?.scriptURL || reg.waiting?.scriptURL;
          if (scriptUrl && scriptUrl !== expectedSwUrl) {
            reg.unregister().catch(() => {});
          }
        });
      })
      .catch(() => {});

    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      try {
        if (sessionStorage.getItem('shalom_sw_reloaded_v14')) return;
        sessionStorage.setItem('shalom_sw_reloaded_v14', '1');
      } catch {
        // ignore storage restriction
      }
      window.location.reload();
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => {}))
      .catch((err) => {
        console.warn('SW register error:', err);
      });

    navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
      if (event.data && event.data.type === 'SHALOM_TRIGGER_SYNC') {
        window.dispatchEvent(new Event('shalom-sw-sync-trigger'));
      }
    });
  }
}

export async function requestBackgroundSync(tag = 'shalom-outbox-sync'): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const syncMgr = (reg as unknown as { sync?: { register: (t: string) => Promise<void> } }).sync;
    if (syncMgr && typeof syncMgr.register === 'function') {
      await syncMgr.register(tag);
      return true;
    }
  } catch {
    // Background Sync API unsupported or denied
  }
  return false;
}

export function usePWAInstall() {
  const [state, setState] = useState<PWAState>(() => pwaState);

  useEffect(() => {
    initPWASingleton();
    setState(pwaState);
    pwaListeners.add(setState);
    return () => {
      pwaListeners.delete(setState);
    };
  }, []);

  const install = async () => {
    if (!pwaState.deferredPrompt) return false;
    await pwaState.deferredPrompt.prompt();
    const { outcome } = await pwaState.deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      updatePWAState({ isInstalled: true, deferredPrompt: null });
      return true;
    }
    return false;
  };

  return {
    isInstallable: !state.isInstalled && !!state.deferredPrompt,
    isInstalled: state.isInstalled,
    isIOS: state.isIOS,
    install,
  };
}
