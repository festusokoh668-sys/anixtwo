import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { initPWAInstallListener } from './hooks/usePWAInstall';
import App from './App.tsx';
import './index.css';

// Capture beforeinstallprompt before React mounts so mobile browsers never miss the event
initPWAInstallListener();

// Register Sora PWA service worker for offline caching without forced idle page reloads
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let pendingReloadListenerAttached = false;
  const triggerCleanReload = () => {
    window.location.reload();
  };

  registerSW({
    immediate: true,
    onNeedReload() {
      const win = window as Window & { __soraHasActiveDownloads?: boolean };
      if (win.__soraHasActiveDownloads) {
        if (!pendingReloadListenerAttached) {
          pendingReloadListenerAttached = true;
          window.addEventListener('sora-downloads-idle', triggerCleanReload, { once: true });
        }
        return;
      }
      triggerCleanReload();
    },
    onRegisteredSW(_swUrl, registration) {
      const checkForUpdate = () => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        void registration?.update().catch(() => {});
      };
      checkForUpdate();
      window.addEventListener('online', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });
      window.addEventListener('focus', checkForUpdate);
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
