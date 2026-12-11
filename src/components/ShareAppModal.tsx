import React, { useMemo, useState } from 'react';
import { Check, Copy, Mail, MessageSquare, Share2, X } from 'lucide-react';
import {
  buildAppShareTargets,
  resolveAppShareUrl,
  SORA_SHARE_MESSAGE,
  SORA_SHARE_TITLE,
  type AppShareTarget,
  type ShareAppId,
} from '../utils/shareAppLogic';
import { BrandLogo } from './BrandLogo';

interface ShareAppModalProps {
  open: boolean;
  onClose: () => void;
  onCopied?: () => void;
}

const APP_STYLES: Record<
  ShareAppId,
  { bg: string; border: string; iconBg: string; short: string }
> = {
  whatsapp: {
    bg: 'hover:bg-[#16A34A]/15',
    border: 'border-emerald-400/20 hover:border-[#25D366]/55',
    iconBg: 'bg-[#25D366]/20 text-[#4ADE80]',
    short: 'WA',
  },
  telegram: {
    bg: 'hover:bg-[#0EA5E9]/15',
    border: 'border-emerald-400/20 hover:border-[#34D399]/55',
    iconBg: 'bg-[#0EA5E9]/20 text-[#34D399]',
    short: 'TG',
  },
  x: {
    bg: 'hover:bg-white/10',
    border: 'border-emerald-400/20 hover:border-white/40',
    iconBg: 'bg-white/10 text-white',
    short: 'X',
  },
  facebook: {
    bg: 'hover:bg-[#10B981]/15',
    border: 'border-emerald-400/20 hover:border-[#60A5FA]/55',
    iconBg: 'bg-[#10B981]/20 text-[#60A5FA]',
    short: 'FB',
  },
  reddit: {
    bg: 'hover:bg-[#F97316]/15',
    border: 'border-emerald-400/20 hover:border-[#FB923C]/55',
    iconBg: 'bg-[#F97316]/20 text-[#FB923C]',
    short: 'RD',
  },
  linkedin: {
    bg: 'hover:bg-[#0284C7]/15',
    border: 'border-emerald-400/20 hover:border-[#34D399]/55',
    iconBg: 'bg-[#0284C7]/20 text-[#6EE7B7]',
    short: 'in',
  },
  sms: {
    bg: 'hover:bg-emerald-500/15',
    border: 'border-emerald-400/20 hover:border-emerald-400/55',
    iconBg: 'bg-emerald-500/20 text-emerald-300',
    short: 'SMS',
  },
  email: {
    bg: 'hover:bg-amber-500/15',
    border: 'border-emerald-400/20 hover:border-amber-400/55',
    iconBg: 'bg-amber-500/20 text-amber-300',
    short: '@',
  },
};

function AppBadgeIcon({ id }: { id: ShareAppId }) {
  if (id === 'sms') {
    return <MessageSquare className="w-5 h-5" />;
  }
  if (id === 'email') {
    return <Mail className="w-5 h-5" />;
  }
  if (id === 'whatsapp') {
    return (
      <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true">
        <path d="M12.04 2a9.9 9.9 0 0 0-8.5 14.98L2.5 22l5.16-1.02A9.9 9.9 0 1 0 12.04 2Zm0 18.1a8.18 8.18 0 0 1-4.17-1.14l-.3-.18-3.06.6.64-2.98-.2-.31a8.18 8.18 0 1 1 7.09 4.01Zm4.49-6.13c-.25-.12-1.45-.72-1.68-.8-.22-.08-.39-.12-.55.12-.17.25-.64.8-.79.96-.14.17-.29.19-.54.06-.25-.12-1.05-.39-2-1.24-.74-.66-1.24-1.47-1.38-1.72-.15-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.13-.15.17-.25.25-.42.08-.17.04-.31-.02-.44-.06-.12-.55-1.33-.76-1.82-.2-.48-.4-.41-.55-.42h-.47c-.17 0-.44.06-.67.31-.23.25-.88.86-.88 2.1 0 1.24.9 2.44 1.02 2.61.13.17 1.77 2.71 4.29 3.8.6.26 1.07.41 1.43.53.6.19 1.15.16 1.58.1.48-.07 1.45-.59 1.66-1.17.2-.58.2-1.07.14-1.17-.06-.1-.23-.17-.48-.29Z" />
      </svg>
    );
  }
  if (id === 'telegram') {
    return (
      <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true">
        <path d="M21.4 4.3 2.9 11.4c-1.2.5-1.2 1.2-.2 1.5l4.7 1.5 11-6.9c.5-.3 1-.1.6.2l-8.9 8-.3 4.9c.5 0 .7-.2 1-.5l2.4-2.3 4.9 3.6c.9.5 1.5.2 1.8-.8l3.2-15c.3-1.3-.5-1.9-1.7-1.3Z" />
      </svg>
    );
  }
  if (id === 'x') {
    return (
      <svg viewBox="0 0 24 24" className="w-4.5 h-4.5 fill-current" aria-hidden="true">
        <path d="M18.9 2H22l-6.8 7.8L23 22h-6.1l-4.8-6.3L6.6 22H3.5l7.2-8.3L3.2 2h6.3l4.3 5.7L18.9 2Zm-1.1 18h1.7L8.5 3.9H6.7L17.8 20Z" />
      </svg>
    );
  }
  if (id === 'facebook') {
    return (
      <svg viewBox="0 0 24 24" className="w-5 h-5 fill-current" aria-hidden="true">
        <path d="M13.5 22v-8h2.7l.4-3.1h-3.1V8.9c0-.9.3-1.5 1.6-1.5h1.6V4.6c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.4-4 4.1v2.3H7.6V14h2.7v8h3.2Z" />
      </svg>
    );
  }
  return <span className="text-xs font-extrabold tracking-tight">{APP_STYLES[id].short}</span>;
}

export function ShareAppModal({ open, onClose, onCopied }: ShareAppModalProps) {
  const [copied, setCopied] = useState(false);

  const shareUrl = useMemo(() => {
    const configuredOrigin =
      typeof import.meta !== 'undefined' && import.meta.env
        ? (import.meta.env.VITE_APP_URL as string | undefined) ||
          (import.meta.env.VITE_SITE_URL as string | undefined)
        : undefined;
    return resolveAppShareUrl({ configuredOrigin });
  }, []);

  const targets: AppShareTarget[] = useMemo(
    () => buildAppShareTargets(shareUrl, SORA_SHARE_MESSAGE),
    [shareUrl]
  );

  const supportsNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  if (!open) return null;

  const handleCopy = async () => {
    let didCopy = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(shareUrl);
        didCopy = true;
      } catch {
        // Fallback to textarea execCommand when Clipboard API is blocked (e.g. iframe policy)
      }
    }

    if (!didCopy) {
      try {
        const area = document.createElement('textarea');
        area.value = shareUrl;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        didCopy = document.execCommand('copy');
        document.body.removeChild(area);
      } catch {
        didCopy = false;
      }
    }

    if (didCopy) {
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  const handleNativeShare = async () => {
    if (!supportsNativeShare) return;
    try {
      await navigator.share({
        title: SORA_SHARE_TITLE,
        text: SORA_SHARE_MESSAGE,
        url: shareUrl,
      });
    } catch {
      // User canceled native sheet
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-sora-title"
      onClick={onClose}
      className="fixed inset-0 z-[90] flex items-start sm:items-center justify-center overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] bg-[#020303]/80 backdrop-blur-sm p-3 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-auto w-full max-w-md rounded-2xl border border-emerald-400/20 bg-[#0A0F0D] shadow-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] sm:max-h-[88dvh]"
      >
        <div className="shrink-0 px-4 sm:px-5 pt-4 pb-3.5 sm:pt-5 sm:pb-4 flex items-start justify-between gap-3 border-b border-emerald-400/15">
          <div className="flex items-center gap-3">
            <BrandLogo size={36} />
            <div>
              <h2 id="share-sora-title" className="font-display text-base font-bold text-white">
                Share Sora Two
              </h2>
              <p className="text-xs text-slate-400">
                Choose an app or copy the official Sora Two link
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="p-1.5 rounded-lg bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] p-4 sm:p-5 space-y-5">
          {/* Canonical Copyable URL */}
          <div className="space-y-1.5">
            <label htmlFor="sora-share-url-input" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Official Sora Link
            </label>
            <div className="flex items-center gap-2 rounded-xl border border-emerald-400/20 bg-[#050706] p-1.5 pl-3">
              <input
                id="sora-share-url-input"
                type="text"
                readOnly
                value={shareUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 bg-transparent border-0 text-xs font-mono text-emerald-200 focus:outline-none truncate"
              />
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-madder-600 hover:bg-madder-500 px-3 py-2 text-xs font-semibold text-white transition-colors shrink-0 border-0 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy Link'}</span>
              </button>
            </div>
          </div>

          {/* Group of Shareable Apps */}
          <div className="space-y-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Share to App
            </p>
            <div className="grid grid-cols-2 min-[370px]:grid-cols-4 gap-2 sm:gap-2.5">
              {targets.map((target) => {
                const style = APP_STYLES[target.id];
                return (
                  <a
                    key={target.id}
                    href={target.href}
                    target={target.external ? '_blank' : undefined}
                    rel={target.external ? 'noopener noreferrer' : undefined}
                    className={`flex flex-col items-center justify-center gap-1.5 sm:gap-2 rounded-xl border bg-[#121B16]/70 px-1 py-2.5 sm:px-2 sm:py-3 text-center transition-colors no-underline ${style.bg} ${style.border}`}
                  >
                    <span
                      className={`flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center rounded-full ${style.iconBg}`}
                    >
                      <AppBadgeIcon id={target.id} />
                    </span>
                    <span className="text-[10.5px] sm:text-[11px] font-medium text-slate-200 leading-tight whitespace-nowrap">
                      {target.name}
                    </span>
                  </a>
                );
              })}
            </div>
          </div>

          {supportsNativeShare && (
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-400/25 bg-[#121B16] hover:bg-[#103B29] px-4 py-2.5 text-xs font-semibold text-emerald-200 hover:text-white transition-colors cursor-pointer"
            >
              <Share2 className="w-4 h-4 text-madder-400" />
              <span>More Apps on Device</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
