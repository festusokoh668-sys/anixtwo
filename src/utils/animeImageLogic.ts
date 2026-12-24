import type { Anime } from '../types/anime';

export const LOCAL_HERO_BACKDROPS: readonly string[] = [];

export const LOCAL_POSTER_FALLBACKS: readonly string[] = [];

export function isLocalAiAssetUrl(url?: string | null): boolean {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return false;
  let decoded = trimmed;
  if (trimmed.startsWith('/api/proxy')) {
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      decoded = trimmed;
    }
  }
  return /\/src\/assets\/images\/(?:hero_|poster_)/i.test(decoded);
}

export function sanitizeRealImageUrl(url?: string | null): string {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed || isLocalAiAssetUrl(trimmed)) return '';
  return trimmed;
}

export function pickNonAiImageUrl(...candidates: Array<string | undefined | null>): string {
  for (let i = 0; i < candidates.length; i += 1) {
    const clean = sanitizeRealImageUrl(candidates[i]);
    if (clean) return clean;
  }
  return '';
}

export function buildImageProxyFallbackUrl(rawUrl?: string | null): string | null {
  const trimmed = sanitizeRealImageUrl(rawUrl);
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/proxy')) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return `/api/proxy?kind=image&url=${encodeURIComponent(trimmed)}`;
  }
  return null;
}

function pushUniqueCandidate(list: string[], seen: Set<string>, candidate?: string | null): void {
  const trimmed = sanitizeRealImageUrl(candidate);
  if (!trimmed || seen.has(trimmed)) return;
  seen.add(trimmed);
  list.push(trimmed);
}

function pushCandidateWithProxy(
  list: string[],
  seen: Set<string>,
  candidate?: string | null,
  includeProxy = true
): void {
  const trimmed = sanitizeRealImageUrl(candidate);
  if (!trimmed) return;
  pushUniqueCandidate(list, seen, trimmed);
  if (includeProxy) {
    const proxied = buildImageProxyFallbackUrl(trimmed);
    if (proxied) {
      pushUniqueCandidate(list, seen, proxied);
    }
  }
}

export type AnimeImageFields = Partial<
  Pick<
    Anime,
    'id' | 'slug' | 'title' | 'coverImage' | 'fallbackCoverImage' | 'posterImage' | 'fallbackPosterImage'
  >
>;

export function buildAnimeBackdropCandidates(
  anime?: AnimeImageFields | null,
  extraCandidates?: Array<string | undefined | null>
): string[] {
  const list: string[] = [];
  const seen = new Set<string>();

  if (Array.isArray(extraCandidates)) {
    for (const extra of extraCandidates) {
      pushCandidateWithProxy(list, seen, extra, true);
    }
  }

  if (anime) {
    pushCandidateWithProxy(list, seen, anime.coverImage, true);
    pushCandidateWithProxy(list, seen, anime.posterImage, true);
    pushCandidateWithProxy(list, seen, anime.fallbackCoverImage, false);
    pushCandidateWithProxy(list, seen, anime.fallbackPosterImage, false);
  }

  return list;
}

export function buildAnimePosterCandidates(anime?: AnimeImageFields | null): string[] {
  const list: string[] = [];
  const seen = new Set<string>();

  if (anime) {
    pushCandidateWithProxy(list, seen, anime.posterImage, true);
    pushCandidateWithProxy(list, seen, anime.coverImage, true);
    pushCandidateWithProxy(list, seen, anime.fallbackPosterImage, false);
    pushCandidateWithProxy(list, seen, anime.fallbackCoverImage, false);
  }

  return list;
}

export function isPortraitDimensions(width: number, height: number): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  return height > width * 1.05;
}

export function isLikelyPortraitImageUrl(url?: string | null): boolean {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return false;
  const decoded = trimmed.startsWith('/api/proxy') ? decodeURIComponent(trimmed) : trimmed;
  if (/\/media\/anime\/banner\//i.test(decoded) || /\/hero_/i.test(decoded)) {
    return false;
  }
  return (
    /\/media\/(?:anime|manga)\/cover\//i.test(decoded) ||
    /\/poster_/i.test(decoded)
  );
}
