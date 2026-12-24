import { useCallback, useEffect, useState } from 'react';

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

// Capture beforeinstallprompt early at module evaluation time so slow mobile renders never miss it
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

function detectStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true ||
    window.__soraAppInstalled === true
  );
}

function detectIOSDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent.toLowerCase();
  return /iphone|ipad|ipod/.test(ua);
}

function detectAndroidDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return /android/i.test(window.navigator.userAgent);
}

function detectInAppBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|WhatsApp|Telegram|Line\/|MicroMessenger|GSA\/|; wv\)/i.test(ua);
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => capturedDeferredPrompt || getEarlyCapturedPrompt()
  );
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectStandaloneMode());
  const [installAcceptedPending, setInstallAcceptedPending] = useState<boolean>(false);
  const [isIOS] = useState<boolean>(() => detectIOSDevice());
  const [isAndroid] = useState<boolean>(() => detectAndroidDevice());
  const [isInAppBrowser] = useState<boolean>(() => detectInAppBrowser());

  useEffect(() => {
    initPWAInstallListener();
    setIsInstalled(detectStandaloneMode());
    const initialPrompt = capturedDeferredPrompt || getEarlyCapturedPrompt();
    if (initialPrompt) {
      capturedDeferredPrompt = initialPrompt;
      setDeferredPrompt(initialPrompt);
    }

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayModeChange = () => {
      const standalone = detectStandaloneMode();
      setIsInstalled(standalone);
      if (standalone) {
        setInstallAcceptedPending(false);
      }
    };

    const onPromptChange = (evt: BeforeInstallPromptEvent | null) => {
      setDeferredPrompt(evt);
    };

    const onAppInstalled = () => {
      setIsInstalled(true);
      setInstallAcceptedPending(false);
      setDeferredPrompt(null);
    };

    promptSubscribers.add(onPromptChange);
    installedSubscribers.add(onAppInstalled);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleDisplayModeChange);
    }

    return () => {
      promptSubscribers.delete(onPromptChange);
      installedSubscribers.delete(onAppInstalled);
      if (typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleDisplayModeChange);
      }
    };
  }, []);

  const install = useCallback(async (): Promise<boolean> => {
    const activePrompt = deferredPrompt || capturedDeferredPrompt || getEarlyCapturedPrompt();
    if (!activePrompt) return false;
    try {
      await activePrompt.prompt();
      const { outcome } = await activePrompt.userChoice;
      capturedDeferredPrompt = null;
      window.__soraDeferredInstallPrompt = null;
      setDeferredPrompt(null);
      if (outcome === 'accepted') {
        setInstallAcceptedPending(true);
        return true;
      }
      return false;
    } catch {
      capturedDeferredPrompt = null;
      window.__soraDeferredInstallPrompt = null;
      setDeferredPrompt(null);
      return false;
    }
  }, [deferredPrompt]);

  const clearInstallPending = useCallback(() => {
    setInstallAcceptedPending(false);
  }, []);

  return {
    isInstallable: Boolean(deferredPrompt || capturedDeferredPrompt || getEarlyCapturedPrompt()),
    isInstalled,
    installAcceptedPending,
    clearInstallPending,
    isIOS,
    isAndroid,
    isInAppBrowser,
    install,
  };
}
