import { ASSETS } from '../data/animeCatalog';
import type { Anime } from '../types/anime';

export const LOCAL_HERO_BACKDROPS: readonly string[] = [
  ASSETS.heroAstral,
  ASSETS.heroChronicle,
  ASSETS.heroOrbit,
  ASSETS.heroShrine,
  ASSETS.heroCursedDomain,
  ASSETS.heroWalledCitadel,
];

export const LOCAL_POSTER_FALLBACKS: readonly string[] = [
  ASSETS.posterShadowMonarch,
  ASSETS.posterDemonBlade,
  ASSETS.posterElven,
  ASSETS.posterStellar,
  ASSETS.posterArcane,
  ASSETS.posterCourier,
];

function computeSeedHash(seed?: string): number {
  const s = (seed || 'sora-two').trim();
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function pickLocalHeroBackdrop(seed?: string): string {
  const idx = computeSeedHash(seed) % LOCAL_HERO_BACKDROPS.length;
  return LOCAL_HERO_BACKDROPS[idx] || ASSETS.heroChronicle;
}

export function pickLocalPosterFallback(seed?: string): string {
  const idx = computeSeedHash(seed) % LOCAL_POSTER_FALLBACKS.length;
  return LOCAL_POSTER_FALLBACKS[idx] || ASSETS.posterShadowMonarch;
}

export function buildImageProxyFallbackUrl(rawUrl?: string | null): string | null {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/proxy')) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return `/api/proxy?kind=image&url=${encodeURIComponent(trimmed)}`;
  }
  return null;
}

function pushUniqueCandidate(list: string[], seen: Set<string>, candidate?: string | null): void {
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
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
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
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
    pushCandidateWithProxy(list, seen, anime.fallbackCoverImage, false);
    pushCandidateWithProxy(list, seen, anime.posterImage, true);
    pushCandidateWithProxy(list, seen, anime.fallbackPosterImage, false);
  }

  const seed = anime?.id || anime?.slug || anime?.title || extraCandidates?.[0] || 'sora';
  pushUniqueCandidate(list, seen, pickLocalHeroBackdrop(seed));
  return list;
}

export function buildAnimePosterCandidates(anime?: AnimeImageFields | null): string[] {
  const list: string[] = [];
  const seen = new Set<string>();

  if (anime) {
    pushCandidateWithProxy(list, seen, anime.posterImage, true);
    pushCandidateWithProxy(list, seen, anime.fallbackPosterImage, false);
    pushCandidateWithProxy(list, seen, anime.coverImage, true);
    pushCandidateWithProxy(list, seen, anime.fallbackCoverImage, false);
  }

  const seed = anime?.id || anime?.slug || anime?.title || 'sora';
  pushUniqueCandidate(list, seen, pickLocalPosterFallback(seed));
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
