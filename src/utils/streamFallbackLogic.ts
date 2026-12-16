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

export function resolveStreamFailureMessage(params: {
  sawPausedHost: boolean;
  lastError?: string | null;
}): string {
  if (params.sawPausedHost) {
    return 'App hosting is paused (HTTP 402). Open your active live URL or reactivate your hosting, or play your saved Downloads.';
  }
  return params.lastError && params.lastError.trim()
    ? params.lastError.trim()
    : 'Video playback is temporarily unavailable. Please try again.';
}
