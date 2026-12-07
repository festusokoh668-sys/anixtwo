export const OWNER_ADMIN_EMAIL = 'festusokoh668@gmail.com';

export function normalizeAdminEmail(email: string | null | undefined): string {
  return String(email || '').trim().toLowerCase();
}

export function isOwnerAdminEmail(email: string | null | undefined): boolean {
  return normalizeAdminEmail(email) === OWNER_ADMIN_EMAIL;
}

export function isOwnerAdminUser(params: {
  email?: string | null;
  emailVerified?: boolean | null;
}): boolean {
  return Boolean(params.emailVerified) && isOwnerAdminEmail(params.email);
}

export interface AdminConsoleEnvironment {
  isOwnerAdmin: boolean;
  isStandalonePwa: boolean;
  hostname: string;
  isEmbeddedIframe: boolean;
}

/**
 * Exposes the Admin Console UI strictly to the single verified owner account
 * inside Google AI Studio / local workspace browser previews — never inside the
 * installed Sora PWA ("the real sora app") or shared/external viewer apps.
 */
export function shouldExposeAdminConsole(env: AdminConsoleEnvironment): boolean {
  if (!env.isOwnerAdmin) return false;
  if (env.isStandalonePwa) return false;

  const host = String(env.hostname || '').trim().toLowerCase();
  if (!host) return false;

  if (host.startsWith('ais-pre-')) return false;

  if (
    env.isEmbeddedIframe ||
    host.startsWith('ais-dev-') ||
    host === 'localhost' ||
    host === '127.0.0.1'
  ) {
    return true;
  }

  return false;
}

export function detectAdminConsoleClientEnvironment(isOwnerAdmin: boolean): boolean {
  if (typeof window === 'undefined') return false;

  const nav = window.navigator as Navigator & { standalone?: boolean };
  const isStandalonePwa = Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.matchMedia?.('(display-mode: fullscreen)')?.matches ||
      window.matchMedia?.('(display-mode: minimal-ui)')?.matches ||
      nav.standalone === true ||
      document.referrer.startsWith('android-app://')
  );

  let isEmbeddedIframe = false;
  try {
    isEmbeddedIframe = window.self !== window.top;
  } catch {
    isEmbeddedIframe = true;
  }

  return shouldExposeAdminConsole({
    isOwnerAdmin,
    isStandalonePwa,
    hostname: window.location.hostname || '',
    isEmbeddedIframe,
  });
}
