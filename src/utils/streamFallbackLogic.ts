import { DEFAULT_MAIN_WEB_URL } from './liveSyncLogic.ts';
import { resolvePublicShareOrigin } from './qrVideoShareLogic.ts';

function normalizeOrigin(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * Returns ordered candidate origins for `/api/stream` & `/api/proxy`.
 * Same-origin (`''`) is always tried first; distinct live/public backup
 * origins follow in case the current origin's serverless backend is paused.
 */
export function resolveStreamApiOrigins(
  currentOrigin?: string | null,
  fallbackOrigin?: string | null
): string[] {
  const curNorm = normalizeOrigin(currentOrigin);
  const candidates: string[] = [''];
  const seen = new Set<string>(curNorm ? [curNorm] : []);

  const rawExtras = [fallbackOrigin, DEFAULT_MAIN_WEB_URL];
  for (let i = 0; i < rawExtras.length; i += 1) {
    const raw = String(rawExtras[i] || '').trim();
    if (!raw) continue;
    const resolved = resolvePublicShareOrigin(raw);
    const norm = normalizeOrigin(resolved);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    candidates.push(norm);
  }

  return candidates;
}

export function isPausedDeploymentResponse(status: number, bodyText?: string | null): boolean {
  if (status === 402) return true;
  const sample = String(bodyText || '').slice(0, 1500).toLowerCase();
  return (
    sample.includes('deployment is temporarily paused') ||
    sample.includes('deployment_paused')
  );
}

export function isHtmlBackendFallback(
  status: number,
  bodyText?: string | null,
  contentType?: string | null
): boolean {
  if (isPausedDeploymentResponse(status, bodyText)) return false;
  const ct = String(contentType || '').toLowerCase();
  const sample = String(bodyText || '').trimStart().slice(0, 300).toLowerCase();
  if (ct.includes('text/html')) return true;
  return sample.startsWith('<!doctype html') || sample.startsWith('<html');
}

export function classifyStreamHttpError(
  status: number,
  bodyText?: string | null,
  apiErrorMessage?: string | null,
  contentType?: string | null
): { isPaused: boolean; isMissingBackend?: boolean; message: string } {
  if (isPausedDeploymentResponse(status, bodyText)) {
    return {
      isPaused: true,
      message:
        'App hosting is paused (HTTP 402). Open your active live URL or reactivate your hosting, or play your saved Downloads.',
    };
  }
  if (isHtmlBackendFallback(status, bodyText, contentType)) {
    return {
      isPaused: false,
      isMissingBackend: true,
      message: 'Streaming API backend is unavailable on this host.',
    };
  }
  if (status === 408 || status === 504 || status === 524) {
    return {
      isPaused: false,
      message: `Streaming server timed out (HTTP ${status}). Tap Retry to try again.`,
    };
  }
  if (status >= 500) {
    return {
      isPaused: false,
      message: `Streaming service error (HTTP ${status}). Tap Retry to try again.`,
    };
  }
  const cleanApiErr = String(apiErrorMessage || '').trim();
  if (cleanApiErr) {
    return {
      isPaused: false,
      message: cleanApiErr,
    };
  }
  return {
    isPaused: false,
    message: 'Video playback is temporarily unavailable. Please try again.',
  };
}

export function extractStreamHost(rawUrl?: string | null): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isNonRetryableStreamHttpStatus(status: number): boolean {
  return (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 410 ||
    status === 415
  );
}

export function resolveStreamFailureMessage(params: {
  sawPausedHost: boolean;
  sawMissingBackend?: boolean;
  lastError?: string | null;
}): string {
  if (params.sawPausedHost) {
    return 'App hosting is paused (HTTP 402). Open your active live URL or reactivate your hosting, or play your saved Downloads.';
  }
  if (params.lastError && params.lastError.trim()) {
    return params.lastError.trim();
  }
  if (params.sawMissingBackend) {
    return 'Streaming backend is not active on this host. Redeploy with backend functions enabled or open your active live URL.';
  }
  return 'Video playback is temporarily unavailable. Please try again.';
}
