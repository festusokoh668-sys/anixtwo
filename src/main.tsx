import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Register AniXTwo PWA service worker for offline app-shell caching
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onRegisterError() {
      // Non-fatal in environments that restrict service workers
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
