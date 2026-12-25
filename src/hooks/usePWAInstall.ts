import { useCallback, useEffect, useState } from 'react';
import {
  detectPWAEnvironment,
  type PWABrowserKind,
  type PWAEnvironmentInfo,
  type PWAOSKind,
} from '../utils/pwaInstallLogic';

export type { PWABrowserKind, PWAOSKind };
export type PWAInstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __soraDeferredInstallPrompt?: BeforeInstallPromptEvent | null;
    __soraAppInstalled?: boolean;
  }
}

function getEarlyCapturedPrompt(): BeforeInstallPromptEvent | null {
  if (typeof window === 'undefined') return null;
  return window.__soraDeferredInstallPrompt || null;
}

// Capture beforeinstallprompt early at module evaluation time so slow renders never miss it
let capturedDeferredPrompt: BeforeInstallPromptEvent | null = getEarlyCapturedPrompt();
let listenersInitialized = false;
const promptSubscribers = new Set<(evt: BeforeInstallPromptEvent | null) => void>();
const installedSubscribers = new Set<() => void>();

export function initPWAInstallListener(): void {
  if (typeof window === 'undefined' || listenersInitialized) return;
  listenersInitialized = true;

  if (!capturedDeferredPrompt && window.__soraDeferredInstallPrompt) {
    capturedDeferredPrompt = window.__soraDeferredInstallPrompt;
  }

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    const promptEvt = e as BeforeInstallPromptEvent;
    window.__soraDeferredInstallPrompt = promptEvt;
    capturedDeferredPrompt = promptEvt;
    for (const cb of promptSubscribers) {
      cb(capturedDeferredPrompt);
    }
  });

  window.addEventListener('sora:beforeinstallprompt', () => {
    const early = getEarlyCapturedPrompt();
    if (early && early !== capturedDeferredPrompt) {
      capturedDeferredPrompt = early;
      for (const cb of promptSubscribers) {
        cb(capturedDeferredPrompt);
      }
    }
  });

  const handleInstalled = () => {
    window.__soraDeferredInstallPrompt = null;
    window.__soraAppInstalled = true;
    capturedDeferredPrompt = null;
    for (const cb of promptSubscribers) {
      cb(null);
    }
    for (const cb of installedSubscribers) {
      cb();
    }
  };

  window.addEventListener('appinstalled', handleInstalled);
  window.addEventListener('sora:appinstalled', handleInstalled);
}

if (typeof window !== 'undefined') {
  initPWAInstallListener();
}

function readBrowserEnvironment(): PWAEnvironmentInfo {
  if (typeof window === 'undefined') {
    return detectPWAEnvironment({ userAgent: '' });
  }
  let isEmbeddedFrame = false;
  try {
    isEmbeddedFrame = window.self !== window.top;
  } catch {
    isEmbeddedFrame = true;
  }

  const isStandaloneDisplay =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches;

  const isNavigatorStandalone =
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;

  return detectPWAEnvironment({
    userAgent: window.navigator.userAgent || '',
    platform: window.navigator.platform || '',
    maxTouchPoints: window.navigator.maxTouchPoints || 0,
    isStandaloneDisplay,
    isNavigatorStandalone,
    isAppInstalledFlag: window.__soraAppInstalled === true,
    isEmbeddedFrame,
  });
}

function waitForDeferredPrompt(timeoutMs: number): Promise<BeforeInstallPromptEvent | null> {
  const existing = capturedDeferredPrompt || getEarlyCapturedPrompt();
  if (existing) {
    return Promise.resolve(existing);
  }
  if (typeof window === 'undefined' || timeoutMs <= 0) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    let timerId = 0;

    const finish = (evt: BeforeInstallPromptEvent | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timerId);
      promptSubscribers.delete(onPrompt);
      resolve(evt);
    };

    const onPrompt = (evt: BeforeInstallPromptEvent | null) => {
      if (evt) finish(evt);
    };

    promptSubscribers.add(onPrompt);

    // Ensure waiting or pending service workers activate immediately so Chromium fires beforeinstallprompt
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (reg?.waiting) {
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
          return navigator.serviceWorker.ready;
        })
        .catch(() => undefined);
    }

    timerId = window.setTimeout(() => {
      finish(capturedDeferredPrompt || getEarlyCapturedPrompt());
    }, timeoutMs);
  });
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => capturedDeferredPrompt || getEarlyCapturedPrompt()
  );
  const [env, setEnv] = useState<PWAEnvironmentInfo>(() => readBrowserEnvironment());
  const [installAcceptedPending, setInstallAcceptedPending] = useState<boolean>(false);
  const [installDismissed, setInstallDismissed] = useState<boolean>(false);
  const [installedInSession, setInstalledInSession] = useState<boolean>(false);
  const [waitingForPrompt, setWaitingForPrompt] = useState<boolean>(false);

  useEffect(() => {
    initPWAInstallListener();
    setEnv(readBrowserEnvironment());
    const initialPrompt = capturedDeferredPrompt || getEarlyCapturedPrompt();
    if (initialPrompt) {
      capturedDeferredPrompt = initialPrompt;
      setDeferredPrompt(initialPrompt);
    }

    const standaloneQuery = window.matchMedia('(display-mode: standalone)');
    const wcoQuery = window.matchMedia('(display-mode: window-controls-overlay)');
    const handleDisplayModeChange = () => {
      const nextEnv = readBrowserEnvironment();
      setEnv(nextEnv);
      if (nextEnv.isInstalled) {
        setInstallAcceptedPending(false);
        setInstallDismissed(false);
      }
    };

    const onPromptChange = (evt: BeforeInstallPromptEvent | null) => {
      setDeferredPrompt(evt);
      if (evt) {
        setWaitingForPrompt(false);
        setInstallDismissed(false);
      }
    };

    const onAppInstalled = () => {
      setEnv((prev) => ({ ...prev, isInstalled: true }));
      setInstallAcceptedPending(false);
      setInstallDismissed(false);
      setInstalledInSession(true);
      setWaitingForPrompt(false);
      setDeferredPrompt(null);
    };

    promptSubscribers.add(onPromptChange);
    installedSubscribers.add(onAppInstalled);
    if (typeof standaloneQuery.addEventListener === 'function') {
      standaloneQuery.addEventListener('change', handleDisplayModeChange);
    }
    if (typeof wcoQuery.addEventListener === 'function') {
      wcoQuery.addEventListener('change', handleDisplayModeChange);
    }

    return () => {
      promptSubscribers.delete(onPromptChange);
      installedSubscribers.delete(onAppInstalled);
      if (typeof standaloneQuery.removeEventListener === 'function') {
        standaloneQuery.removeEventListener('change', handleDisplayModeChange);
      }
      if (typeof wcoQuery.removeEventListener === 'function') {
        wcoQuery.removeEventListener('change', handleDisplayModeChange);
      }
    };
  }, []);

  const triggerPrompt = useCallback(
    async (promptEvt: BeforeInstallPromptEvent): Promise<PWAInstallOutcome> => {
      try {
        await promptEvt.prompt();
        const { outcome } = await promptEvt.userChoice;
        capturedDeferredPrompt = null;
        window.__soraDeferredInstallPrompt = null;
        setDeferredPrompt(null);
        if (outcome === 'accepted') {
          setInstallDismissed(false);
          setInstallAcceptedPending(true);
          return 'accepted';
        }
        setInstallAcceptedPending(false);
        setInstallDismissed(true);
        return 'dismissed';
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        // If transient user activation expired before prompt() ran, keep the prompt alive for an instant button tap
        if (errName === 'NotAllowedError') {
          capturedDeferredPrompt = promptEvt;
          window.__soraDeferredInstallPrompt = promptEvt;
          setDeferredPrompt(promptEvt);
          return 'unavailable';
        }
        capturedDeferredPrompt = null;
        window.__soraDeferredInstallPrompt = null;
        setDeferredPrompt(null);
        return 'unavailable';
      }
    },
    []
  );

  const installWithOutcome = useCallback(
    async (waitMs = 0): Promise<PWAInstallOutcome> => {
      const immediatePrompt =
        deferredPrompt || capturedDeferredPrompt || getEarlyCapturedPrompt();
      if (immediatePrompt) {
        return triggerPrompt(immediatePrompt);
      }

      if (waitMs > 0 && env.supportsNativeInstallPrompt && !env.isEmbedded && !env.isInstalled) {
        setWaitingForPrompt(true);
        try {
          const awaitedPrompt = await waitForDeferredPrompt(waitMs);
          if (awaitedPrompt) {
            return await triggerPrompt(awaitedPrompt);
          }
        } finally {
          setWaitingForPrompt(false);
        }
      }

      return 'unavailable';
    },
    [deferredPrompt, env.isEmbedded, env.isInstalled, env.supportsNativeInstallPrompt, triggerPrompt]
  );

  const install = useCallback(async (): Promise<boolean> => {
    const outcome = await installWithOutcome(0);
    return outcome === 'accepted';
  }, [installWithOutcome]);

  const clearInstallPending = useCallback(() => {
    setInstallAcceptedPending(false);
  }, []);

  return {
    isInstallable: Boolean(deferredPrompt || capturedDeferredPrompt || getEarlyCapturedPrompt()),
    isInstalled: env.isInstalled,
    installedInSession,
    installAcceptedPending,
    installDismissed,
    clearInstallPending,
    waitingForPrompt,
    isIOS: env.isIOS,
    isAndroid: env.isAndroid,
    isDesktop: env.isDesktop,
    isEmbedded: env.isEmbedded,
    isInAppBrowser: env.isInAppBrowser,
    browserKind: env.browserKind,
    osKind: env.osKind,
    supportsNativeInstallPrompt: env.supportsNativeInstallPrompt,
    install,
    installWithOutcome,
  };
}
