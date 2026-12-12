import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { initPWAInstallListener } from './hooks/usePWAInstall';
import App from './App.tsx';
import './index.css';

// Capture beforeinstallprompt before React mounts so mobile browsers never miss the event
initPWAInstallListener();

// Register Sora PWA service worker for offline caching without forced idle page reloads
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      window.addEventListener('online', () => {
        if (document.visibilityState === 'visible') {
          void registration?.update().catch(() => {});
        }
      });
    },
    onRegisterError() {
      // Non-fatal in environments that restrict service workers
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
