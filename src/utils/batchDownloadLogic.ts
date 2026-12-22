import type { Anime, Episode, Season } from '../types/anime';

export interface EpisodeBatchRange {
  index: number;
  label: string;
  startEpisode: number;
  endEpisode: number;
  episodes: Episode[];
}

export const BATCH_RANGE_SIZE = 50;

function makePlaceholderEpisode(
  anime: Anime,
  seasonNumber: number,
  episodeNumber: number
): Episode {
  return {
    id: `${anime.slug}-s${seasonNumber}-e${episodeNumber}`,
    seasonNumber,
    episodeNumber,
    title: anime.type === 'Movie' ? anime.title : `Episode ${episodeNumber}`,
    description: '',
    durationSeconds: 1440,
    thumbnail: anime.coverImage || anime.posterImage || '',
    airedDate: '',
    sources: {
      sourceType: 'unavailable',
      url1080p: '',
      url720p: '',
      url480p: '',
      embedUrl: '',
      licenseNote: '',
    },
    subtitles: [],
  };
}

/**
 * Splits a season's episodes into clean MovieBox-style buckets of 50 (e.g., 1–50, 51–100).
 */
export function buildEpisodeRanges(
  episodes: Episode[],
  chunkSize: number = BATCH_RANGE_SIZE
): EpisodeBatchRange[] {
  if (!Array.isArray(episodes) || episodes.length === 0) return [];
  const safeChunk = Math.max(1, Math.floor(chunkSize));
  const sorted = [...episodes].sort((a, b) => a.episodeNumber - b.episodeNumber);
  const ranges: EpisodeBatchRange[] = [];

  for (let i = 0; i < sorted.length; i += safeChunk) {
    const slice = sorted.slice(i, i + safeChunk);
    const startEp = slice[0].episodeNumber;
    const endEp = slice[slice.length - 1].episodeNumber;
    ranges.push({
      index: ranges.length,
      label: startEp === endEp ? `Ep ${startEp}` : `${startEp}–${endEp}`,
      startEpisode: startEp,
      endEpisode: endEp,
      episodes: slice,
    });
  }

  return ranges;
}

/**
 * Filters out non-episode videos (trailers, promos, commercials, teasers, PV extras)
 * so episode grids only display real watchable episodes.
 */
export function filterRealEpisodes<T extends Pick<Episode, 'title' | 'description' | 'episodeNumber'>>(
  episodes: readonly T[]
): T[] {
  if (!Array.isArray(episodes) || episodes.length === 0) return [];
  return episodes.filter((ep) => {
    const title = (ep.title || '').trim().toLowerCase();
    const desc = (ep.description || '').trim().toLowerCase();
    if (
      /\b(trailer|promo|teaser|commercial|cm\s*\d*|pv\s*\d*|preview\s*video)\b/i.test(title) ||
      title.includes('promotional video') ||
      desc.includes('promotional video') ||
      desc.includes('official trailer')
    ) {
      return false;
    }
    return ep.episodeNumber > 0;
  });
}

/**
 * Resolves the downloadable episode list for a given season.
 * If an anime reports more episodes than are currently hydrated (e.g., before live seasons finish),
 * fills missing episode numbers sequentially so batch ranges 1-50, 51-100 remain complete.
 */
export function resolveDownloadableSeasonEpisodes(
  anime: Anime,
  seasonNumber: number
): { season: Season | undefined; episodes: Episode[] } {
  const season =
    anime.seasons.find((s) => s.seasonNumber === seasonNumber) || anime.seasons[0];

  if (!season) {
    const fallbackTotal = Math.max(1, Math.min(2000, anime.episodeCount || 1));
    const generated: Episode[] = Array.from({ length: fallbackTotal }, (_, idx) =>
      makePlaceholderEpisode(anime, 1, idx + 1)
    );
    return { season: undefined, episodes: generated };
  }

  const sorted = filterRealEpisodes(season.episodes).sort(
    (a, b) => a.episodeNumber - b.episodeNumber
  );
  if (anime.seasons.length === 1 && anime.episodeCount > sorted.length && sorted.length > 0) {
    const byNum = new Map<number, Episode>();
    for (const ep of sorted) {
      byNum.set(ep.episodeNumber, ep);
    }
    const maxCount = Math.min(2000, anime.episodeCount);
    const completed: Episode[] = [];
    for (let epNum = 1; epNum <= maxCount; epNum += 1) {
      const existing = byNum.get(epNum);
      completed.push(
        existing || makePlaceholderEpisode(anime, season.seasonNumber, epNum)
      );
    }
    return { season, episodes: completed };
  }

  return { season, episodes: sorted };
}

/**
 * Formats instantaneous download speed (bytes/sec) into a readable label.
 */
export function formatDownloadSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return '';
  }
  if (bytesPerSec < 1024) {
    return `${Math.round(bytesPerSec)} B/s`;
  }
  const kb = bytesPerSec / 1024;
  if (kb < 1024) {
    return `${Math.round(kb)} KB/s`;
  }
  const mb = kb / 1024;
  return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB/s`;
}

/**
 * Picks other recommended anime for the Downloads page discovery shelf,
 * prioritizing titles the user has not yet saved or queued.
 */
export function pickOtherDownloadableAnime(
  catalog: Anime[],
  savedSlugs: Set<string>,
  activeSlugs: Set<string>,
  limit: number = 8,
  batchIndex: number = 0
): Anime[] {
  if (!Array.isArray(catalog) || catalog.length === 0 || limit <= 0) return [];

  const notDownloaded = catalog.filter(
    (a) => !savedSlugs.has(a.slug) && !activeSlugs.has(a.slug)
  );
  const remaining = catalog.filter(
    (a) => savedSlugs.has(a.slug) || activeSlugs.has(a.slug)
  );

  const scoreAnime = (a: Anime) =>
    (a.isTrending ? 50 : 0) +
    a.communityRating * 10 +
    Math.min(20, Math.log10(Math.max(1, a.episodeCount)) * 6);

  const rankedPrimary = [...notDownloaded].sort((a, b) => scoreAnime(b) - scoreAnime(a));
  const rankedSecondary = [...remaining].sort((a, b) => scoreAnime(b) - scoreAnime(a));
  const pool = [...rankedPrimary, ...rankedSecondary];

  if (pool.length <= limit) {
    return pool;
  }

  const safeBatch = Number.isFinite(batchIndex) ? Math.max(0, Math.floor(batchIndex)) : 0;
  const start = (safeBatch * limit) % pool.length;
  const picked: Anime[] = [];
  for (let i = 0; i < limit; i += 1) {
    picked.push(pool[(start + i) % pool.length]);
  }
  return picked;
}

export function getEstimatedEpisodeBytes(quality: string = '720p'): number {
  switch (quality) {
    case '1080p':
      return 340 * 1024 * 1024;
    case '720p':
      return 178 * 1024 * 1024;
    case '480p':
      return 92 * 1024 * 1024;
    case '360p':
      return 51 * 1024 * 1024;
    case '240p':
      return 28 * 1024 * 1024;
    default:
      return 178 * 1024 * 1024;
  }
}

function deterministicBitrateVarianceFactor(seedKey: string): number {
  if (!seedKey) return 1;
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const normalized = (hash >>> 0) / 4294967295; // 0..1
  // Realistic VBR bitrate spread between ~0.76x and ~1.28x (e.g., 39 MB to 65 MB at 360p)
  return 0.76 + normalized * 0.52;
}

/**
 * Estimates episode download size in bytes when the live stream hasn't been probed yet,
 * factoring in quality bitrate, episode duration, and per-anime/episode VBR complexity
 * so episodes and shows do not display identical cloned MB numbers.
 */
export function estimateEpisodeDownloadBytes(
  episode?:
    | Pick<Episode, 'durationSeconds'> & { id?: string; episodeNumber?: number }
    | { id?: string; episodeNumber?: number; durationSeconds?: number }
    | null,
  quality: string = '720p'
): number {
  const baseBytes = getEstimatedEpisodeBytes(quality);
  const rawDuration = episode?.durationSeconds;
  const durationRatio =
    rawDuration && Number.isFinite(rawDuration) && rawDuration > 0
      ? Math.max(0.25, Math.min(8, rawDuration / 1440))
      : 1;
  const seedKey = [episode?.id || '', String(episode?.episodeNumber ?? '')]
    .filter(Boolean)
    .join('::');
  const vbrFactor = deterministicBitrateVarianceFactor(seedKey);
  return Math.round(baseBytes * durationRatio * vbrFactor);
}

/**
 * Computes combined MB/bytes across all currently selected episodes,
 * preferring any real probed/active byte size when known.
 */
export function calculateSelectedEpisodesBytes(
  episodes: readonly Pick<Episode, 'id' | 'durationSeconds' | 'episodeNumber'>[],
  selectedIds: ReadonlySet<string>,
  quality: string = '720p',
  resolvedBytesById?: ReadonlyMap<string, number>
): number {
  let total = 0;
  for (const ep of episodes) {
    if (!selectedIds.has(ep.id)) continue;
    const known = resolvedBytesById?.get(ep.id);
    total += known && known > 0 ? known : estimateEpisodeDownloadBytes(ep, quality);
  }
  return total;
}

export function formatMbSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2).replace(/\.?0+$/, '')} GB`;
  }
  return `${Math.max(1, Math.round(mb))} MB`;
}

