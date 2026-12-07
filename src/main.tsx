import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { initPWAInstallListener } from './hooks/usePWAInstall';
import { hasRemoteBuildChanged } from './utils/liveSyncLogic';
import App from './App.tsx';
import './index.css';

// Capture beforeinstallprompt before React mounts so mobile browsers never miss the event
initPWAInstallListener();

const APP_BUILD_STORAGE_KEY = 'sora_web_sync_build_id';
const SW_RELOAD_GUARD_KEY = 'sora_sw_reload_guard';

function isInstalledSoraApp(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
      nav.standalone === true ||
      document.referrer.startsWith('android-app://')
  );
}

// Register Sora PWA service worker for offline caching + automatic live AI Studio update sync
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let activeRegistration: ServiceWorkerRegistration | undefined;
  const hadPreviousController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  let deferredReloadPending = false;

  const hasActiveDownloadsRunning = (): boolean => {
    try {
      return Boolean((window as Window & { __soraHasActiveDownloads?: boolean }).__soraHasActiveDownloads);
    } catch {
      return false;
    }
  };

  const triggerCleanReloadOnce = () => {
    if (reloading) return;
    if (hasActiveDownloadsRunning()) {
      deferredReloadPending = true;
      return;
    }
    try {
      const last = Number(sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || '0');
      if (Date.now() - last < 15_000) return;
      sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(Date.now()));
    } catch {
      // ignore storage errors
    }
    reloading = true;
    deferredReloadPending = false;
    window.location.reload();
  };

  window.addEventListener('sora-downloads-idle', () => {
    if (deferredReloadPending && !hasActiveDownloadsRunning()) {
      triggerCleanReloadOnce();
    }
  });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadPreviousController) {
      triggerCleanReloadOnce();
    }
  });

  const checkRemoteWebBuildUpdate = async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    try {
      const res = await fetch('/api/app-version', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { buildId?: string };
      const remoteBuild = String(data.buildId || '').trim();
      if (!remoteBuild) return;

      const knownBuild = localStorage.getItem(APP_BUILD_STORAGE_KEY);
      localStorage.setItem(APP_BUILD_STORAGE_KEY, remoteBuild);

      if (hasRemoteBuildChanged(knownBuild, remoteBuild)) {
        await activeRegistration?.update().catch(() => {});
        if (isInstalledSoraApp()) {
          triggerCleanReloadOnce();
        }
      }
    } catch {
      // Non-fatal when offline or server restarting
    }
  };

  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      activeRegistration = registration;
      const checkForUpdate = () => {
        if (document.visibilityState === 'hidden') return;
        void registration?.update().catch(() => {});
        void checkRemoteWebBuildUpdate();
      };

      checkForUpdate();
      window.setInterval(checkForUpdate, 60_000);
      window.addEventListener('focus', checkForUpdate);
      window.addEventListener('online', checkForUpdate);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });
    },
    onRegisterError() {
      // Non-fatal in environments that restrict service workers
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
