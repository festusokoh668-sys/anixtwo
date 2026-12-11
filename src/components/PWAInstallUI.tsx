import React from 'react';
import {
  CheckCircle2,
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
      className={`inline-flex items-center gap-1.5 rounded-md border border-madder-500/45 bg-madder-600/15 hover:bg-madder-600/30 text-madder-200 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
        compact ? 'px-2.5 py-1.5 text-xs font-semibold' : 'px-3 py-1.5 text-xs font-semibold'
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

          {!installAcceptedPending && (
            <ul className="space-y-2 text-xs text-slate-300">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-madder-400 shrink-0 mt-0.5" />
                <span>Cache anime episode video segments locally on your device for offline watching.</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-madder-400 shrink-0 mt-0.5" />
                <span>Save full manga chapters locally to read anywhere with zero internet connection.</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-madder-400 shrink-0 mt-0.5" />
                <span>Launches full-screen from your Home Screen or desktop like a native app.</span>
              </li>
            </ul>
          )}

          {isInAppBrowser ? (
            <div className="rounded-lg bg-[#121B16]/75 border border-emerald-400/20 p-3.5 space-y-2 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 text-madder-400" />
                <span>Open in Chrome or Safari First</span>
              </p>
              <p className="text-slate-300 leading-relaxed">
                You opened Sora Two inside an in-app browser, which cannot add real apps to your Home Screen. Tap the top-right menu (⋮ or Share) and choose{' '}
                <strong className="text-white">Open in Chrome</strong> (Android) or{' '}
                <strong className="text-white">Open in Safari</strong> (iPhone), then install from there.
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
            <div className="rounded-lg bg-[#121B16]/75 border border-emerald-400/20 p-3.5 space-y-2 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <Share className="w-3.5 h-3.5 text-madder-400" />
                <span>Install on iPhone / iPad (Safari)</span>
              </p>
              <ol className="list-decimal list-inside space-y-1 text-slate-300 leading-relaxed">
                <li>
                  Tap the <strong className="text-white">Share</strong> button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-white">Add to Home Screen</strong>, then tap <strong className="text-white">Add</strong>.
                </li>
                <li>
                  Swipe to the last Home Screen page or App Library to open <strong className="text-white">Sora</strong>.
                </li>
              </ol>
            </div>
          ) : isAndroid ? (
            <div className="rounded-lg bg-[#121B16]/75 border border-emerald-400/20 p-3.5 space-y-2.5 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-madder-400" />
                <span>Phone says &ldquo;Added&rdquo; but icon is missing?</span>
              </p>
              <ol className="list-decimal list-inside space-y-1.5 text-slate-300 leading-relaxed">
                <li>
                  <strong className="text-white">Check your App Drawer:</strong> Swipe up on your Home Screen and search for <strong className="text-white">Sora</strong> (some Android launchers add new web apps there instead of Page 1). Press &amp; drag it to your Home Screen.
                </li>
                <li>
                  <strong className="text-white">Allow Home Screen Shortcuts:</strong> On Xiaomi, Tecno, Infinix, Oppo, or Vivo phones, go to <strong className="text-white">Settings → Apps → Chrome → Permissions → Home screen shortcuts → Always allow</strong>.
                </li>
                <li>
                  <strong className="text-white">Or pin a direct shortcut:</strong> Tap Chrome&apos;s <strong className="text-white">⋮</strong> menu → <strong className="text-white">Add to Home screen</strong> → <strong className="text-white">Create shortcut</strong>.
                </li>
              </ol>
            </div>
          ) : (
            <div className="rounded-lg bg-[#121B16]/75 border border-emerald-400/20 p-3.5 space-y-2 text-xs text-slate-200">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <HardDriveDownload className="w-3.5 h-3.5 text-madder-400" />
                <span>How to Install Sora Two</span>
              </p>
              <ol className="list-decimal list-inside space-y-1 text-slate-300 leading-relaxed">
                <li>
                  Open Sora Two directly in Chrome, Edge, or Brave (outside an embedded preview if applicable).
                </li>
                <li>
                  Click the <strong className="text-white">Install</strong> icon in your browser&apos;s address bar or browser menu (<strong className="text-white">Install Sora Two</strong> / <strong className="text-white">Add to Home Screen</strong>).
                </li>
                <li>
                  Launch the installed Sora Two app to download and play episodes &amp; manga offline.
                </li>
              </ol>
            </div>
          )}

          {isAndroid && isInstallable && !isInAppBrowser && (
            <div className="rounded-lg bg-[#121B16]/55 border border-emerald-400/15 p-3 space-y-1.5 text-[11px] text-slate-300">
              <p className="font-semibold text-emerald-200">
                If your phone says &ldquo;Added&rdquo; but no icon shows:
              </p>
              <p className="leading-relaxed">
                Swipe up to open your <strong className="text-white">App Drawer</strong> for <strong className="text-white">Sora</strong>, or enable <strong className="text-white">Home screen shortcuts</strong> under <strong className="text-white">Settings → Apps → Chrome → Permissions</strong>.
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={closePWAGate}
            className="w-full rounded-lg border border-emerald-400/20 bg-transparent hover:bg-[#121B16]/75 py-2 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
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
      className="fixed bottom-16 lg:bottom-4 left-3 right-3 sm:right-auto sm:left-4 z-[60] flex items-center justify-between sm:justify-start gap-3 rounded-lg bg-[#121B16]/95 border border-madder-500/45 backdrop-blur-md px-3.5 py-2 text-xs text-slate-100 shadow-2xl"
    >
      <div className="flex items-center gap-2 min-w-0">
        <WifiOff className="w-3.5 h-3.5 text-madder-400 shrink-0" />
        <span className="truncate font-medium">
          Offline Mode — {savedTotal > 0 ? `${savedTotal} saved item${savedTotal === 1 ? '' : 's'} ready` : 'Cached shell active'}
        </span>
      </div>
      <button
        type="button"
        onClick={() => onNavigate('/downloads')}
        className="px-2.5 py-1 rounded bg-madder-600 hover:bg-madder-500 text-[11px] font-semibold text-white shrink-0 cursor-pointer"
      >
        Downloads
      </button>
    </div>
  );
}
