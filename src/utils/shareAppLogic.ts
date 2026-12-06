export const SORA_SHARE_TITLE = 'Sora — Stream Anime, Read Manga & Novels';
export const SORA_SHARE_MESSAGE =
  'Watch anime, read manga, and explore novels cleanly on Sora:';

export type ShareAppId =
  | 'whatsapp'
  | 'telegram'
  | 'x'
  | 'facebook'
  | 'reddit'
  | 'linkedin'
  | 'sms'
  | 'email';

export interface AppShareTarget {
  id: ShareAppId;
  name: string;
  href: string;
  external: boolean;
}

function normalizeRootUrl(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    // Map AI Studio private dev hostnames (ais-dev-*) to the public shared origin (ais-pre-*)
    // so shared links work cleanly for recipients without dev-session permissions.
    const host = parsed.host.replace(/^ais-dev-/i, 'ais-pre-');
    return `${parsed.protocol}//${host}/`;
  } catch {
    return '';
  }
}

/**
 * Resolves a clean, breakage-free canonical root URL for sharing Sora.
 * Always strips sub-paths (such as /profile), temporary query params, and hashes.
 */
export function resolveAppShareUrl(options?: {
  origin?: string | null;
  configuredOrigin?: string | null;
}): string {
  const configured = normalizeRootUrl(options?.configuredOrigin);
  if (configured) return configured;

  const runtime = normalizeRootUrl(options?.origin);
  if (runtime) return runtime;

  if (typeof window !== 'undefined' && window.location?.origin) {
    const browserRoot = normalizeRootUrl(window.location.origin);
    if (browserRoot) return browserRoot;
  }

  return 'https://sora.app/';
}

/**
 * Generates properly URI-encoded, non-breaking share URLs for a group of apps.
 */
export function buildAppShareTargets(
  shareUrlInput: string,
  message: string = SORA_SHARE_MESSAGE
): AppShareTarget[] {
  const safeUrl = normalizeRootUrl(shareUrlInput) || 'https://sora.app/';
  const cleanMsg = String(message || SORA_SHARE_MESSAGE).trim();
  const combinedSpace = `${cleanMsg} ${safeUrl}`;
  const combinedNewline = `${cleanMsg}\n${safeUrl}`;

  return [
    {
      id: 'whatsapp',
      name: 'WhatsApp',
      href: `https://api.whatsapp.com/send?text=${encodeURIComponent(combinedNewline)}`,
      external: true,
    },
    {
      id: 'telegram',
      name: 'Telegram',
      href: `https://t.me/share/url?url=${encodeURIComponent(safeUrl)}&text=${encodeURIComponent(cleanMsg)}`,
      external: true,
    },
    {
      id: 'x',
      name: 'X / Twitter',
      href: `https://twitter.com/intent/tweet?text=${encodeURIComponent(cleanMsg)}&url=${encodeURIComponent(safeUrl)}`,
      external: true,
    },
    {
      id: 'facebook',
      name: 'Facebook',
      href: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(safeUrl)}`,
      external: true,
    },
    {
      id: 'reddit',
      name: 'Reddit',
      href: `https://www.reddit.com/submit?url=${encodeURIComponent(safeUrl)}&title=${encodeURIComponent(SORA_SHARE_TITLE)}`,
      external: true,
    },
    {
      id: 'linkedin',
      name: 'LinkedIn',
      href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(safeUrl)}`,
      external: true,
    },
    {
      id: 'sms',
      name: 'Messages',
      href: `sms:?body=${encodeURIComponent(combinedSpace)}`,
      external: false,
    },
    {
      id: 'email',
      name: 'Email',
      href: `mailto:?subject=${encodeURIComponent(SORA_SHARE_TITLE)}&body=${encodeURIComponent(`${cleanMsg}\n\n${safeUrl}`)}`,
      external: false,
    },
  ];
}
