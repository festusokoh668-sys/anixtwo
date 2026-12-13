import React from 'react';
import {
  Download,
  ExternalLink,
  HardDriveDownload,
  Share,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { useOffline } from '../context/OfflineContext';
import { BrandLogo } from './BrandLogo';

interface PWAInstallButtonProps {
  compact?: boolean;
  className?: string;
}

/**
 * In-app install button mounted in the Navbar / Mobile Drawer.
 * Automatically suppresses itself when already running as an installed standalone PWA.
 */
export function PWAInstallButton({ compact = false, className = '' }: PWAInstallButtonProps) {
  const { isInstalled, isInstallable, installPWA, openPWAGate } = useOffline();

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await installPWA();
    } else {
      openPWAGate(
        'Install the Sora Two app on your device to download episodes and manga chapters for offline playback.'
      );
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      aria-label="Install Sora Two App"
      title="Install Sora Two App for offline viewing"
      className={`inline-flex items-center gap-1.5 bg-transparent border-0 text-madder-300 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
        compact ? 'px-1 py-1 text-xs font-semibold' : 'px-1.5 py-1 text-xs font-semibold'
      } ${className}`}
    >
      <Smartphone className="w-3.5 h-3.5 text-madder-400 shrink-0" />
      <span>Install App</span>
    </button>
  );
}

/**
 * Modal gate triggered whenever a user tries to download or watch/read offline
 * or taps Install App when browser prompt isn't directly available (e.g. Android/iOS).
 */
export function PWAInstallGateModal() {
  const {
    pwaGate,
    closePWAGate,
    isInstallable,
    installAcceptedPending,
    isIOS,
    isAndroid,
    isInAppBrowser,
    installPWA,
  } = useOffline();

  if (!pwaGate.open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-gate-title"
      onClick={closePWAGate}
      className="fixed inset-0 z-[80] flex items-start sm:items-center justify-center overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] bg-[#020303]/80 backdrop-blur-sm p-3 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-auto w-full max-w-md rounded-xl bg-[#0A0F0D] border border-emerald-400/20 shadow-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] sm:max-h-[88dvh]"
      >
        <div className="shrink-0 px-4 sm:px-5 pt-4 pb-3.5 sm:pt-5 sm:pb-4 flex items-start justify-between gap-3 border-b border-emerald-400/15">
          <div className="flex items-center gap-3">
            <BrandLogo size={36} />
            <div>
              <h2 id="pwa-gate-title" className="font-display text-base font-bold text-white">
                {installAcceptedPending && isAndroid
                  ? 'Find Sora Two on Your Phone'
                  : 'Install Sora Two for Offline Access'}
              </h2>
              <p className="text-[11px] font-mono text-madder-400">
                App required for offline playback &amp; reading
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closePWAGate}
            aria-label="Close install dialog"
            className="p-1 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] p-4 sm:p-5 space-y-4">
          <p className="text-sm text-slate-300 leading-relaxed">{pwaGate.reason}</p>

          {isInAppBrowser ? (
            <div className="border-t border-emerald-400/15 pt-3 space-y-2 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 text-madder-400" />
                <span>Open in Chrome or Safari</span>
              </p>
              <p className="text-slate-300 leading-relaxed">
                Tap the top-right menu and choose <strong className="text-white">Open in Chrome</strong> or{' '}
                <strong className="text-white">Open in Safari</strong>, then install.
              </p>
            </div>
          ) : isInstallable ? (
            <button
              type="button"
              onClick={() => void installPWA()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 px-4 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>{pwaGate.actionLabel}</span>
            </button>
          ) : isIOS ? (
            <div className="border-t border-emerald-400/15 pt-3 space-y-2 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <Share className="w-3.5 h-3.5 text-madder-400" />
                <span>Install on iPhone / iPad (Safari)</span>
              </p>
              <ol className="list-decimal list-inside space-y-1 text-slate-300 leading-relaxed">
                <li>
                  Tap <strong className="text-white">Share</strong> in Safari.
                </li>
                <li>
                  Tap <strong className="text-white">Add to Home Screen</strong>, then <strong className="text-white">Add</strong>.
                </li>
              </ol>
            </div>
          ) : isAndroid ? (
            <div className="border-t border-emerald-400/15 pt-3 space-y-2 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-madder-400" />
                <span>Install on Android</span>
              </p>
              <ol className="list-decimal list-inside space-y-1.5 text-slate-300 leading-relaxed">
                <li>
                  Tap Chrome&apos;s <strong className="text-white">⋮</strong> menu and choose <strong className="text-white">Install app</strong> or <strong className="text-white">Add to Home screen</strong>.
                </li>
                <li>
                  Check your <strong className="text-white">App Drawer</strong> if the icon is not on Page 1.
                </li>
              </ol>
            </div>
          ) : (
            <div className="border-t border-emerald-400/15 pt-3 space-y-2 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <HardDriveDownload className="w-3.5 h-3.5 text-madder-400" />
                <span>Install Sora Two</span>
              </p>
              <p className="text-slate-300 leading-relaxed">
                Use the Install icon in your browser address bar or menu to install Sora Two for offline playback.
              </p>
            </div>
          )}

          {isAndroid && isInstallable && !isInAppBrowser && (
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Check your <strong className="text-white">App Drawer</strong> for <strong className="text-white">Sora</strong> if the Home Screen shortcut does not appear immediately.
            </p>
          )}

          <button
            type="button"
            onClick={closePWAGate}
            className="w-full bg-transparent border-0 py-2 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            {installAcceptedPending ? 'Done' : 'Not Now'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Non-intrusive connectivity banner shown when the device goes offline.
 */
export function OfflineIndicator({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { isOnline, offlineEpisodes, offlineChapters, offlineNovelChapters } = useOffline();

  if (isOnline) return null;

  const savedTotal =
    offlineEpisodes.length + offlineChapters.length + offlineNovelChapters.length;

  return (
    <div
      role="status"
      className="fixed bottom-16 lg:bottom-4 left-3 right-3 sm:right-auto sm:left-4 z-[60] flex items-center justify-between sm:justify-start gap-3 bg-[#050706]/95 border-t border-madder-500/45 backdrop-blur-md px-3.5 py-2 text-xs text-slate-100 shadow-2xl"
    >
      <div className="flex items-center gap-2 min-w-0">
        <WifiOff className="w-3.5 h-3.5 text-madder-400 shrink-0" />
        <span className="truncate font-medium">
          {savedTotal > 0 ? `Offline · ${savedTotal} saved` : 'Offline'}
        </span>
      </div>
      <button
        type="button"
        onClick={() => onNavigate('/downloads')}
        className="p-0 bg-transparent border-0 text-[11px] font-semibold text-madder-400 hover:text-madder-300 shrink-0 cursor-pointer"
      >
        Downloads
      </button>
    </div>
  );
}
