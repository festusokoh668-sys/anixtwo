import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { initPWAInstallListener } from './hooks/usePWAInstall';
import App from './App.tsx';
import './index.css';

// Capture beforeinstallprompt before React mounts so mobile browsers never miss the event
initPWAInstallListener();

// Register Sora PWA service worker for offline caching without forced reloads while the app is open
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onNeedRefresh() {
      // Never interrupt or reload an open/idle session; updates activate cleanly on next launch
    },
    onNeedReload() {
      // Never force-reload while the user has the app open or left it idle
    },
    onRegisterError() {
      // Non-fatal in environments that restrict service workers
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
