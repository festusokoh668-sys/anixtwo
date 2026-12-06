import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Capture beforeinstallprompt early at module evaluation time so slow mobile renders never miss it
let capturedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let listenersInitialized = false;
const promptSubscribers = new Set<(evt: BeforeInstallPromptEvent | null) => void>();
const installedSubscribers = new Set<() => void>();

export function initPWAInstallListener(): void {
  if (typeof window === 'undefined' || listenersInitialized) return;
  listenersInitialized = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    capturedDeferredPrompt = e as BeforeInstallPromptEvent;
    for (const cb of promptSubscribers) {
      cb(capturedDeferredPrompt);
    }
  });

  window.addEventListener('appinstalled', () => {
    capturedDeferredPrompt = null;
    for (const cb of promptSubscribers) {
      cb(null);
    }
    for (const cb of installedSubscribers) {
      cb();
    }
  });
}

if (typeof window !== 'undefined') {
  initPWAInstallListener();
}

function detectStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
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
    () => capturedDeferredPrompt
  );
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectStandaloneMode());
  const [installAcceptedPending, setInstallAcceptedPending] = useState<boolean>(false);
  const [isIOS] = useState<boolean>(() => detectIOSDevice());
  const [isAndroid] = useState<boolean>(() => detectAndroidDevice());
  const [isInAppBrowser] = useState<boolean>(() => detectInAppBrowser());

  useEffect(() => {
    initPWAInstallListener();
    setIsInstalled(detectStandaloneMode());
    if (capturedDeferredPrompt) {
      setDeferredPrompt(capturedDeferredPrompt);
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
    mediaQuery.addEventListener?.('change', handleDisplayModeChange);

    return () => {
      promptSubscribers.delete(onPromptChange);
      installedSubscribers.delete(onAppInstalled);
      mediaQuery.removeEventListener?.('change', handleDisplayModeChange);
    };
  }, []);

  const install = useCallback(async (): Promise<boolean> => {
    const activePrompt = deferredPrompt || capturedDeferredPrompt;
    if (!activePrompt) return false;
    try {
      await activePrompt.prompt();
      const { outcome } = await activePrompt.userChoice;
      capturedDeferredPrompt = null;
      setDeferredPrompt(null);
      if (outcome === 'accepted') {
        // Wait for real appinstalled / standalone confirmation instead of claiming installed immediately
        // (crucial on Android phones where WebAPK minting or launcher shortcut permissions can block the icon)
        setInstallAcceptedPending(true);
        return true;
      }
      return false;
    } catch {
      capturedDeferredPrompt = null;
      setDeferredPrompt(null);
      return false;
    }
  }, [deferredPrompt]);

  const clearInstallPending = useCallback(() => {
    setInstallAcceptedPending(false);
  }, []);

  return {
    isInstallable: Boolean(deferredPrompt || capturedDeferredPrompt),
    isInstalled,
    installAcceptedPending,
    clearInstallPending,
    isIOS,
    isAndroid,
    isInAppBrowser,
    install,
  };
}
