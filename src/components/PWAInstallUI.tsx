import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Laptop,
  Loader2,
  Share,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { useOffline } from '../context/OfflineContext';
import { buildStandaloneInstallHref } from '../utils/pwaInstallLogic';
import { BrandLogo } from './BrandLogo';

interface PWAInstallButtonProps {
  compact?: boolean;
  className?: string;
}

/**
 * In-app install button mounted in the Navbar.
 * Launches the native browser/OS install prompt when available, and hides cleanly when running installed.
 */
export function PWAInstallButton({ compact = false, className = '' }: PWAInstallButtonProps) {
  const { isInstalled, waitingForInstallPrompt, requestPWAInstall } = useOffline();

  if (isInstalled) {
    return null;
  }

  return (
    <button
      type="button"
      disabled={waitingForInstallPrompt}
      onClick={() => void requestPWAInstall('Install Sora for offline viewing and standalone launch.')}
      aria-label="Install Sora"
      title="Install Sora"
      className={`inline-flex items-center gap-1.5 bg-transparent border-0 text-madder-300 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 ${
        compact ? 'px-1 sm:px-1.5 py-1 text-xs font-semibold' : 'px-1.5 py-1 text-xs font-semibold'
      } ${className}`}
    >
      {waitingForInstallPrompt ? (
        <Loader2 className="w-3.5 h-3.5 text-madder-400 shrink-0 animate-spin" />
      ) : (
        <Download className="w-3.5 h-3.5 text-madder-400 shrink-0" />
      )}
      {compact ? (
        <>
          <span className="sm:hidden">Install</span>
          <span className="hidden sm:inline">Install Sora</span>
        </>
      ) : (
        <span>Install Sora</span>
      )}
    </button>
  );
}

/**
 * Guided install modal shown when the native prompt cannot open automatically
 * (e.g., iOS/macOS Safari, Firefox, dismissed prompt cooldown, or embedded preview frames).
 */
export function PWAInstallGateModal() {
  const {
    pwaGate,
    closePWAGate,
    isInstalled,
    isInstallable,
    installAcceptedPending,
    installDismissed,
    waitingForInstallPrompt,
    isIOS,
    isAndroid,
    isEmbedded,
    isInAppBrowser,
    browserKind,
    osKind,
    supportsNativeInstallPrompt,
    installPWA,
    requestPWAInstall,
  } = useOffline();
  const [standaloneHref, setStandaloneHref] = useState<string>('/?install=1');

  useEffect(() => {
    if (pwaGate.open && typeof window !== 'undefined') {
      setStandaloneHref(buildStandaloneInstallHref(window.location.href));
    }
  }, [pwaGate.open]);

  if (!pwaGate.open) return null;

  const isEdge = browserKind === 'edge';
  const isMacSafari = browserKind === 'safari' && osKind === 'macos';
  const isFirefox = browserKind === 'firefox';
  const isWindows = osKind === 'windows';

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
        className="my-auto w-full max-w-md rounded-xl bg-[#0B1C16] border border-white/[0.08] shadow-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] sm:max-h-[88dvh]"
      >
        <div className="shrink-0 px-4 sm:px-5 pt-4 pb-3.5 sm:pt-5 sm:pb-4 flex items-start justify-between gap-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-3">
            <BrandLogo size={36} />
            <div>
              <h2 id="pwa-gate-title" className="font-display text-base font-bold text-white">
                {isInstalled
                  ? 'Sora Installed'
                  : installAcceptedPending
                    ? 'Installing Sora...'
                    : 'Install Sora'}
              </h2>
              <p className="text-[11px] font-mono text-madder-400">
                {isInstalled
                  ? 'Standalone desktop & mobile app active'
                  : installAcceptedPending
                    ? isAndroid || isIOS
                      ? 'Check your Home Screen'
                      : 'Preparing standalone desktop window'
                    : 'Standalone app & offline viewing'}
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

          {isInstalled ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Sora is already installed and running as an app.</span>
              </div>
              <button
                type="button"
                onClick={closePWAGate}
                className="w-full rounded-lg bg-madder-600 hover:bg-madder-500 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
          ) : installAcceptedPending ? (
            <div className="space-y-3">
              <div className="border-t border-white/[0.08] pt-3 space-y-2 text-xs text-slate-200">
                <p className="font-semibold text-white flex items-center gap-1.5">
                  {isAndroid || isIOS ? (
                    <Smartphone className="w-3.5 h-3.5 text-madder-400" />
                  ) : (
                    <Laptop className="w-3.5 h-3.5 text-madder-400" />
                  )}
                  <span>Installation Requested</span>
                </p>
                <p className="text-slate-300 leading-relaxed">
                  {isAndroid || isIOS ? (
                    <>
                      Confirm installation if prompted. <strong className="text-white">Sora</strong>{' '}
                      will appear on your Home Screen and App Drawer once complete.
                    </>
                  ) : (
                    <>
                      Confirm installation if prompted. <strong className="text-white">Sora</strong>{' '}
                      will open in its own standalone window and appear in your Start menu or Desktop.
                    </>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={closePWAGate}
                className="w-full rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 py-2 text-xs font-semibold text-slate-200 hover:text-white transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          ) : isInstallable ? (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={closePWAGate}
                className="w-full inline-flex items-center justify-center rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:text-white transition-colors cursor-pointer"
              >
                Not Now
              </button>
              <button
                type="button"
                onClick={() => void installPWA()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 px-4 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Install Sora</span>
              </button>
            </div>
          ) : waitingForInstallPrompt ? (
            <div className="flex items-center gap-2.5 rounded-lg border border-white/10 bg-white/[0.03] px-3.5 py-3 text-xs text-slate-300">
              <Loader2 className="w-4 h-4 text-madder-400 animate-spin shrink-0" />
              <span>Checking browser installation support...</span>
            </div>
          ) : (
            <div className="space-y-3">
              {isEmbedded ? (
                <div className="border-t border-white/[0.08] pt-3 space-y-3 text-xs text-slate-200">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <ExternalLink className="w-3.5 h-3.5 text-madder-400" />
                    <span>Embedded Preview Detected</span>
                  </p>
                  <p className="text-slate-300 leading-relaxed">
                    Browsers block app installation inside embedded frames. Open{' '}
                    <strong className="text-white">Sora</strong> directly in a top-level browser
                    window to install it.
                  </p>
                  <a
                    href={standaloneHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={closePWAGate}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 px-4 py-2.5 text-xs font-semibold text-emerald-200 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open App URL Outside Preview Frame</span>
                  </a>
                </div>
              ) : isInAppBrowser ? (
                <div className="border-t border-white/[0.08] pt-3 space-y-2 text-xs text-slate-200">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <ExternalLink className="w-3.5 h-3.5 text-madder-400" />
                    <span>Open in Chrome or Safari</span>
                  </p>
                  <p className="text-slate-300 leading-relaxed">
                    Tap the menu and choose <strong className="text-white">Open in Chrome</strong>{' '}
                    or <strong className="text-white">Open in Safari</strong>, then tap{' '}
                    <strong className="text-white">Install Sora</strong>.
                  </p>
                </div>
              ) : isIOS ? (
                <div className="border-t border-white/[0.08] pt-3 space-y-2 text-xs text-slate-200">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <Share className="w-3.5 h-3.5 text-madder-400" />
                    <span>Install on iPhone / iPad (Safari)</span>
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-300 leading-relaxed">
                    <li>
                      Tap <strong className="text-white">Share</strong> in Safari&apos;s toolbar.
                    </li>
                    <li>
                      Scroll down and tap <strong className="text-white">Add to Home Screen</strong>.
                    </li>
                  </ol>
                </div>
              ) : isAndroid ? (
                <div className="border-t border-white/[0.08] pt-3 space-y-2 text-xs text-slate-200">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <Smartphone className="w-3.5 h-3.5 text-madder-400" />
                    <span>Install on Android (Chrome / Edge)</span>
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-300 leading-relaxed">
                    <li>
                      Tap the browser menu (<strong className="text-white">⋮</strong>) in the top right.
                    </li>
                    <li>
                      Tap <strong className="text-white">Install app</strong> or{' '}
                      <strong className="text-white">Add to Home screen</strong>.
                    </li>
                  </ol>
                </div>
              ) : isMacSafari ? (
                <div className="border-t border-white/[0.08] pt-3 space-y-2 text-xs text-slate-200">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <Laptop className="w-3.5 h-3.5 text-madder-400" />
                    <span>Install on Mac (Safari)</span>
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-300 leading-relaxed">
                    <li>
                      Click <strong className="text-white">File</strong> in the Mac menu bar (or{' '}
                      <strong className="text-white">Share</strong> in Safari).
                    </li>
                    <li>
                      Choose <strong className="text-white">Add to Dock</strong>.
                    </li>
                  </ol>
                </div>
              ) : isFirefox ? (
                <div className="border-t border-white/[0.08] pt-3 space-y-2 text-xs text-slate-200">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <Laptop className="w-3.5 h-3.5 text-madder-400" />
                    <span>Browser Support Notice</span>
                  </p>
                  <p className="text-slate-300 leading-relaxed">
                    Firefox desktop does not support standalone PWA installation. Open Sora in{' '}
                    <strong className="text-white">Google Chrome</strong> or{' '}
                    <strong className="text-white">Microsoft Edge</strong> to install on your laptop.
                  </p>
                </div>
              ) : (
                <div className="border-t border-white/[0.08] pt-3 space-y-2 text-xs text-slate-200">
                  <p className="font-semibold text-white flex items-center gap-1.5">
                    <Laptop className="w-3.5 h-3.5 text-madder-400" />
                    <span>
                      {isEdge
                        ? isWindows
                          ? 'Install in Microsoft Edge (Windows)'
                          : 'Install in Microsoft Edge'
                        : isWindows
                          ? 'Install in Google Chrome (Windows)'
                          : 'Install on Desktop'}
                    </span>
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-300 leading-relaxed">
                    <li>
                      {isEdge ? (
                        <>
                          Click the <strong className="text-white">App available</strong> icon on
                          the right side of Edge&apos;s address bar.
                        </>
                      ) : (
                        <>
                          Click the <strong className="text-white">Install Sora</strong> icon on the
                          right side of Chrome&apos;s address bar.
                        </>
                      )}
                    </li>
                    <li>
                      {isEdge ? (
                        <>
                          Or open <strong className="text-white">⋯ → Apps → Install this site as an app</strong>.
                        </>
                      ) : (
                        <>
                          Or open{' '}
                          <strong className="text-white">
                            ⋮ → Cast, save, and share → Install page as app…
                          </strong>
                        </>
                      )}
                    </li>
                  </ol>
                  {installDismissed && (
                    <p className="text-[11px] text-amber-300/90 leading-relaxed pt-1">
                      Automatic prompts pause after dismissal; use the browser bar icon or menu
                      above to install anytime.
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2.5 pt-1">
                {supportsNativeInstallPrompt && !isEmbedded && (
                  <button
                    type="button"
                    onClick={() => void requestPWAInstall(pwaGate.reason)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-madder-600 hover:bg-madder-500 py-2 px-3 text-xs font-semibold text-white transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Check Install Prompt</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={closePWAGate}
                  className={`${
                    supportsNativeInstallPrompt && !isEmbedded ? 'flex-1' : 'w-full'
                  } rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 py-2 text-xs font-semibold text-slate-200 hover:text-white transition-colors cursor-pointer`}
                >
                  Close
                </button>
              </div>
            </div>
          )}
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
      className="fixed bottom-16 lg:bottom-4 left-3 right-3 sm:right-auto sm:left-4 z-[60] flex items-center justify-between sm:justify-start gap-3 bg-[#071510]/95 border-t border-madder-500/45 backdrop-blur-md px-3.5 py-2 text-xs text-slate-100 shadow-2xl"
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
