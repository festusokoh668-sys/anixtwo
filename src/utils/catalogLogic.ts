import type {
  Anime,
  AnimeReview,
  BrowseFilters,
  DiscoverCategoryTab,
  Episode,
  WatchHistoryEntry,
  WatchlistEntry,
} from '../types/anime';
import { mergeAnimeSearchResults } from './anilistMapper';
import { sanitizeRealImageUrl } from './animeImageLogic';

export const COMPLETION_THRESHOLD_RATIO = 0.85;

export const DEFAULT_BROWSE_FILTERS: BrowseFilters = {
  query: '',
  genre: 'All',
  year: 'All',
  minRating: 0,
  popularityTier: 'all',
  type: 'all',
  airingStatus: 'all',
  audioFilter: 'all',
  sortBy: 'popular',
  categoryTab: 'all',
};

function sanitizeAnimeSeasons(
  seasons: Anime['seasons'],
  fallbackThumb: string,
  baseSeasons?: Anime['seasons']
): Anime['seasons'] {
  if (!Array.isArray(seasons)) return [];
  const baseThumbById = new Map<string, string>();
  if (Array.isArray(baseSeasons)) {
    for (const bs of baseSeasons) {
      for (const ep of bs.episodes || []) {
        const clean = sanitizeRealImageUrl(ep.thumbnail);
        if (clean) baseThumbById.set(ep.id, clean);
      }
    }
  }
  return seasons.map((season) => ({
    ...season,
    episodes: (season.episodes || []).map((ep) => ({
      ...ep,
      thumbnail:
        sanitizeRealImageUrl(ep.thumbnail) ||
        baseThumbById.get(ep.id) ||
        fallbackThumb,
    })),
  }));
}

export function mergeCatalogWithOverrides(
  baseCatalog: Anime[],
  overrides: Anime[]
): Anime[] {
  const overrideMap = new Map(overrides.map((item) => [item.id, item]));
  const merged: Anime[] = [];

  for (const base of baseCatalog) {
    const ov = overrideMap.get(base.id);
    if (ov) {
      if (ov.deleted) continue;
      const coverImage = sanitizeRealImageUrl(ov.coverImage) || base.coverImage;
      const posterImage = sanitizeRealImageUrl(ov.posterImage) || base.posterImage;
      const fallbackThumb = coverImage || posterImage || '';
      const rawSeasons = ov.seasons && ov.seasons.length > 0 ? ov.seasons : base.seasons;
      merged.push({
        ...base,
        ...ov,
        coverImage,
        posterImage,
        fallbackCoverImage: sanitizeRealImageUrl(ov.fallbackCoverImage) || base.fallbackCoverImage,
        fallbackPosterImage: sanitizeRealImageUrl(ov.fallbackPosterImage) || base.fallbackPosterImage,
        genres: ov.genres && ov.genres.length > 0 ? ov.genres : base.genres,
        collections: ov.collections ? ov.collections : base.collections,
        seasons: sanitizeAnimeSeasons(rawSeasons, fallbackThumb, base.seasons),
        similarIds: ov.similarIds ? ov.similarIds : base.similarIds,
      });
      overrideMap.delete(base.id);
    } else {
      merged.push(base);
    }
  }

  for (const extra of overrideMap.values()) {
    if (!extra.deleted) {
      const coverImage = sanitizeRealImageUrl(extra.coverImage);
      const posterImage = sanitizeRealImageUrl(extra.posterImage);
      merged.push({
        ...extra,
        coverImage,
        posterImage,
        fallbackCoverImage: sanitizeRealImageUrl(extra.fallbackCoverImage) || undefined,
        fallbackPosterImage: sanitizeRealImageUrl(extra.fallbackPosterImage) || undefined,
        seasons: sanitizeAnimeSeasons(extra.seasons, coverImage || posterImage || ''),
      });
    }
  }

  return merged;
}

export function getCatalogByDiscoverTab(
  catalogue: Anime[],
  tab: DiscoverCategoryTab
): Anime[] {
  switch (tab) {
    case 'trending':
      return catalogue
        .filter((a) => a.isTrending || a.collections.includes('trending'))
        .sort((a, b) => b.popularityScore - a.popularityScore);
    case 'popular':
      return [...catalogue].sort((a, b) => b.popularityScore - a.popularityScore);
    case 'latest':
      return [...catalogue].sort(
        (a, b) =>
          (b.isNewRelease ? 1 : 0) - (a.isNewRelease ? 1 : 0) ||
          b.releaseYear - a.releaseYear ||
          b.popularityScore - a.popularityScore
      );
    case 'upcoming':
      return catalogue.filter((a) => a.airingStatus === 'Upcoming');
    case 'completed':
      return catalogue
        .filter((a) => a.airingStatus === 'Finished Airing')
        .sort((a, b) => b.popularityScore - a.popularityScore);
    case 'movies':
      return catalogue.filter((a) => a.type === 'Movie');
    case 'series':
      return catalogue.filter((a) => a.type === 'TV Series' || a.type === 'OVA');
    case 'top_rated':
      return [...catalogue].sort(
        (a, b) => b.communityRating - a.communityRating || b.ratingCount - a.ratingCount
      );
    case 'most_watched':
      return [...catalogue].sort(
        (a, b) => (b.watchCount ?? b.ratingCount * 150) - (a.watchCount ?? a.ratingCount * 150)
      );
    case 'dubbed':
      return catalogue
        .filter((a) => Boolean(a.hasDub))
        .sort((a, b) => b.popularityScore - a.popularityScore);
    case 'classics':
      return catalogue
        .filter((a) => a.collections.includes('classic') || a.releaseYear <= 2014)
        .sort((a, b) => b.communityRating - a.communityRating || a.releaseYear - b.releaseYear);
    case 'hidden_gems':
      return catalogue
        .filter((a) => a.collections.includes('hidden_gems') || a.popularityScore < 76)
        .sort((a, b) => b.communityRating - a.communityRating);
    case 'all':
    default:
      return catalogue;
  }
}

export function normalizeSearchText(raw?: string | null): string {
  return String(raw || '')
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function toSearchCompactKey(raw?: string | null): string {
  return normalizeSearchText(raw).replace(/[^a-z0-9]/g, '');
}

function matchesAnimeSearch(item: Anime, rawQuery: string): boolean {
  const normalizedQuery = normalizeSearchText(rawQuery);
  if (!normalizedQuery) return true;

  const title = normalizeSearchText(item.title);
  const altTitle = normalizeSearchText(item.alternativeTitle);
  const studio = normalizeSearchText(item.studio);
  const genres = Array.isArray(item.genres)
    ? item.genres.map((g) => normalizeSearchText(g)).filter(Boolean)
    : [];

  if (
    title.includes(normalizedQuery) ||
    altTitle.includes(normalizedQuery) ||
    studio.includes(normalizedQuery) ||
    genres.some((g) => g.includes(normalizedQuery))
  ) {
    return true;
  }

  const compactQuery = toSearchCompactKey(normalizedQuery);
  if (compactQuery.length >= 3) {
    if (
      toSearchCompactKey(title).includes(compactQuery) ||
      toSearchCompactKey(altTitle).includes(compactQuery)
    ) {
      return true;
    }
  }

  const queryTokens = normalizedQuery
    .split(/[\s\-_:;,.!?/()]+/)
    .filter((t) => t.length > 0);
  if (queryTokens.length > 1) {
    const combined = `${title} ${altTitle} ${studio} ${genres.join(' ')}`;
    const combinedCompact = toSearchCompactKey(combined);
    return queryTokens.every((token) => {
      if (combined.includes(token)) return true;
      const compactToken = toSearchCompactKey(token);
      return compactToken.length >= 2 && combinedCompact.includes(compactToken);
    });
  }

  return false;
}

export function filterAndSortAnime(catalogue: Anime[], filters: BrowseFilters): Anime[] {
  const normalizedQuery = normalizeSearchText(filters.query);
  const baseList =
    filters.categoryTab && filters.categoryTab !== 'all'
      ? getCatalogByDiscoverTab(catalogue, filters.categoryTab)
      : catalogue;

  const filtered = baseList.filter((item) => {
    if (normalizedQuery && !matchesAnimeSearch(item, normalizedQuery)) {
      return false;
    }

    if (filters.genre && filters.genre !== 'All') {
      if (!item.genres.some((g) => g.toLowerCase() === filters.genre.toLowerCase())) {
        return false;
      }
    }

    if (filters.year && filters.year !== 'All') {
      if (filters.year === 'Classic') {
        if (item.releaseYear >= 2020) return false;
      } else if (String(item.releaseYear) !== filters.year) {
        return false;
      }
    }

    if (filters.minRating > 0 && item.communityRating < filters.minRating) {
      return false;
    }

    if (filters.popularityTier === 'top50' && item.popularityScore < 88) {
      return false;
    }
    if (
      filters.popularityTier === 'rising' &&
      (item.popularityScore < 75 || item.popularityScore >= 88)
    ) {
      return false;
    }
    if (filters.popularityTier === 'cult' && item.popularityScore >= 75) {
      return false;
    }

    if (filters.type !== 'all') {
      if (filters.type === 'series') {
        if (item.type !== 'TV Series' && item.type !== 'OVA') return false;
      } else if (item.type !== filters.type) {
        return false;
      }
    }

    if (filters.airingStatus !== 'all' && item.airingStatus !== filters.airingStatus) {
      return false;
    }

    if (filters.audioFilter === 'dub' && !item.hasDub) {
      return false;
    }
    if (filters.audioFilter === 'sub' && item.hasSub === false) {
      return false;
    }

    return true;
  });

  const sorted = [...filtered];
  switch (filters.sortBy) {
    case 'alphabetical':
      sorted.sort((a, b) => a.title.localeCompare(b.title));
      break;
    case 'newest':
      sorted.sort((a, b) => b.releaseYear - a.releaseYear || b.popularityScore - a.popularityScore);
      break;
    case 'rating':
      sorted.sort((a, b) => b.communityRating - a.communityRating || b.ratingCount - a.ratingCount);
      break;
    case 'most_watched':
      sorted.sort(
        (a, b) => (b.watchCount ?? b.ratingCount * 150) - (a.watchCount ?? a.ratingCount * 150)
      );
      break;
    case 'popular':
    default:
      if (!filters.categoryTab || filters.categoryTab === 'all') {
        sorted.sort(
          (a, b) => b.popularityScore - a.popularityScore || b.communityRating - a.communityRating
        );
      }
      break;
  }

  return sorted;
}

export function getSearchSuggestions(catalogue: Anime[], query: string, limit = 6): Anime[] {
  const q = normalizeSearchText(query);
  if (!q) return [];
  const compactQ = toSearchCompactKey(q);
  return catalogue
    .filter((a) => matchesAnimeSearch(a, q))
    .sort((a, b) => {
      const aTitle = normalizeSearchText(a.title);
      const bTitle = normalizeSearchText(b.title);
      const aStarts =
        aTitle.startsWith(q) || (compactQ.length >= 2 && toSearchCompactKey(aTitle).startsWith(compactQ))
          ? 1
          : 0;
      const bStarts =
        bTitle.startsWith(q) || (compactQ.length >= 2 && toSearchCompactKey(bTitle).startsWith(compactQ))
          ? 1
          : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;
      return b.popularityScore - a.popularityScore;
    })
    .slice(0, limit);
}

export type CardStatusBadge = 'NEW' | 'TRENDING' | 'HD';

export function getCardBadges(anime: Anime): CardStatusBadge[] {
  const badges: CardStatusBadge[] = [];
  if (anime.isTrending || anime.collections.includes('trending')) {
    badges.push('TRENDING');
  }
  if (
    anime.isNewRelease ||
    anime.collections.includes('new_episodes') ||
    (anime.releaseYear >= 2026 && anime.airingStatus !== 'Upcoming')
  ) {
    badges.push('NEW');
  }
  const hasPlayableStream = anime.seasons.some((s) =>
    s.episodes.some((ep) => ep.sources.sourceType !== 'unavailable')
  );
  if ((anime.isHD ?? hasPlayableStream) && badges.length < 2) {
    badges.push('HD');
  }
  return badges.slice(0, 2);
}

export function getPersonalizedRecommendations(
  catalogue: Anime[],
  watchHistory: WatchHistoryEntry[],
  watchlist: WatchlistEntry[],
  limit = 10
): { items: Anime[]; reason: string } {
  const animeMap = new Map(catalogue.map((a) => [a.id, a]));
  const genreWeights = new Map<string, number>();
  const studioWeights = new Map<string, number>();
  const watchedOrSavedIds = new Set<string>();

  for (const h of watchHistory) {
    const a = animeMap.get(h.animeId);
    if (!a) continue;
    watchedOrSavedIds.add(a.id);
    const weight = h.completed ? 3 : 2;
    for (const g of a.genres) {
      genreWeights.set(g, (genreWeights.get(g) ?? 0) + weight);
    }
    studioWeights.set(a.studio, (studioWeights.get(a.studio) ?? 0) + 1.5);
  }

  for (const w of watchlist) {
    if (w.status === 'dropped') continue;
    const a = animeMap.get(w.animeId);
    if (!a) continue;
    watchedOrSavedIds.add(a.id);
    const weight = w.isFavorite ? 4 : 2;
    for (const g of a.genres) {
      genreWeights.set(g, (genreWeights.get(g) ?? 0) + weight);
    }
    studioWeights.set(a.studio, (studioWeights.get(a.studio) ?? 0) + 1);
  }

  if (genreWeights.size === 0) {
    const fallback = catalogue
      .filter((a) => a.collections.includes('recommended') || a.communityRating >= 8.8)
      .sort((a, b) => b.communityRating - a.communityRating || b.popularityScore - a.popularityScore)
      .slice(0, limit);
    return {
      items: fallback,
      reason: 'Curated by Sora editors — watch or save anime to personalize picks',
    };
  }

  const topGenres = Array.from(genreWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([g]) => g);

  const scored = catalogue
    .map((anime) => {
      let affinity = 0;
      for (const g of anime.genres) {
        affinity += genreWeights.get(g) ?? 0;
      }
      affinity += studioWeights.get(anime.studio) ?? 0;
      const unseenBonus = watchedOrSavedIds.has(anime.id) ? 0 : 25;
      const qualityScore = anime.communityRating * 0.6 + anime.popularityScore * 0.04;
      return {
        anime,
        score: affinity * 3 + unseenBonus + qualityScore,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.anime);

  return {
    items: scored,
    reason: `Tailored to your interest in ${topGenres.join(' & ')}`,
  };
}

export function isEpisodeCompleted(
  positionSeconds: number,
  durationSeconds: number,
  threshold = COMPLETION_THRESHOLD_RATIO
): boolean {
  if (durationSeconds <= 0 || positionSeconds < 0) return false;
  const clampedPosition = Math.min(positionSeconds, durationSeconds);
  return clampedPosition / durationSeconds >= threshold;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatRemainingTime(positionSeconds: number, durationSeconds: number): string {
  const remaining = Math.max(0, Math.floor(durationSeconds - positionSeconds));
  if (remaining === 0) return 'Finished';
  if (remaining < 60) return `${remaining}s left`;
  const mins = Math.ceil(remaining / 60);
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}h ${remMins}m left`;
  }
  return `${mins}m left`;
}

export function computeCommunityRatingStats(
  baseRating: number,
  baseCount: number,
  reviews: AnimeReview[]
): { averageRating: number; totalCount: number } {
  if (reviews.length === 0) {
    return {
      averageRating: Number(baseRating.toFixed(1)),
      totalCount: baseCount,
    };
  }
  const userSum = reviews.reduce((acc, r) => acc + r.rating, 0);
  const totalCount = baseCount + reviews.length;
  const totalSum = baseRating * baseCount + userSum;
  return {
    averageRating: Number((totalSum / totalCount).toFixed(1)),
    totalCount,
  };
}

export function validateReviewInput(input: {
  rating: number;
  title: string;
  body: string;
}): string | null {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 10) {
    return 'Please select a score between 1 and 10.';
  }
  const trimmedTitle = input.title.trim();
  if (trimmedTitle.length < 1 || trimmedTitle.length > 120) {
    return 'Review headline must be between 1 and 120 characters.';
  }
  const trimmedBody = input.body.trim();
  if (trimmedBody.length < 10) {
    return 'Review must be at least 10 characters long.';
  }
  if (trimmedBody.length > 2000) {
    return 'Review cannot exceed 2000 characters.';
  }
  return null;
}

export function validateAuthCredentials(input: {
  mode: 'login' | 'register' | 'reset';
  email: string;
  password?: string;
  displayName?: string;
}): string | null {
  const email = input.email.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'Please enter a valid email address.';
  }
  if (input.mode === 'reset') return null;

  const password = input.password ?? '';
  if (password.length < 6) {
    return 'Password must be at least 6 characters.';
  }

  if (input.mode === 'register') {
    const name = (input.displayName ?? '').trim();
    if (name.length < 2 || name.length > 60) {
      return 'Display name must be between 2 and 60 characters.';
    }
  }
  return null;
}

export interface ContinueWatchingItem {
  anime: Anime;
  episode: Episode;
  history: WatchHistoryEntry;
  progressPercent: number;
}

export function getContinueWatchingItems(
  historyEntries: WatchHistoryEntry[],
  catalogue: Anime[],
  options?: { includeCompleted?: boolean; limit?: number }
): ContinueWatchingItem[] {
  const includeCompleted = options?.includeCompleted ?? true;
  const animeMap = new Map(catalogue.map((a) => [a.id, a]));
  const sorted = [...historyEntries].sort((a, b) => b.lastWatchedAt - a.lastWatchedAt);

  const seenAnime = new Set<string>();
  const items: ContinueWatchingItem[] = [];

  for (const entry of sorted) {
    if (seenAnime.has(entry.animeId)) continue;
    const anime = animeMap.get(entry.animeId);
    if (!anime) continue;

    const allEpisodes = anime.seasons
      .slice()
      .sort((a, b) => a.seasonNumber - b.seasonNumber)
      .flatMap((s) => s.episodes.slice().sort((a, b) => a.episodeNumber - b.episodeNumber));

    let episode =
      allEpisodes.find((ep) => ep.id === entry.episodeId) ||
      allEpisodes.find((ep) => ep.episodeNumber === entry.episodeNumber);

    if (!episode && allEpisodes.length > 0) {
      episode = allEpisodes[0];
    }

    const resolvedEpisode: Episode = episode ?? {
      id: entry.episodeId || `${anime.id}-ep-${entry.episodeNumber || 1}`,
      seasonNumber: 1,
      episodeNumber: entry.episodeNumber || 1,
      title: entry.episodeTitle || `Episode ${entry.episodeNumber || 1}`,
      description: '',
      durationSeconds: entry.durationSeconds || 1440,
      airedDate: '',
      thumbnail: anime.coverImage || anime.posterImage,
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

    if (!entry.completed && entry.positionSeconds > 0) {
      seenAnime.add(entry.animeId);
      const duration =
        entry.durationSeconds > 0 ? entry.durationSeconds : resolvedEpisode.durationSeconds || 1440;
      const progressPercent = Math.min(
        100,
        Math.max(2, Math.round((entry.positionSeconds / Math.max(1, duration)) * 100))
      );
      items.push({
        anime,
        episode: resolvedEpisode,
        history: entry,
        progressPercent,
      });
    } else if (includeCompleted && (entry.completed || entry.positionSeconds > 0)) {
      seenAnime.add(entry.animeId);
      // If user finished this episode and a next episode exists, offer the next episode or show the completed episode
      const currentIdx = allEpisodes.findIndex((ep) => ep.id === resolvedEpisode.id);
      const nextEp =
        entry.completed && currentIdx !== -1 && currentIdx < allEpisodes.length - 1
          ? allEpisodes[currentIdx + 1]
          : null;

      if (nextEp) {
        items.push({
          anime,
          episode: nextEp,
          history: {
            ...entry,
            episodeId: nextEp.id,
            episodeNumber: nextEp.episodeNumber,
            episodeTitle: nextEp.title,
            positionSeconds: 0,
            durationSeconds: nextEp.durationSeconds || entry.durationSeconds || 1440,
            completed: false,
          },
          progressPercent: 4,
        });
      } else {
        items.push({
          anime,
          episode: resolvedEpisode,
          history: entry,
          progressPercent: 100,
        });
      }
    }

    if (options?.limit && items.length >= options.limit) {
      break;
    }
  }

  return items;
}

export function findAdjacentEpisodes(
  anime: Anime,
  currentEpisodeId: string
): { previous: Episode | null; next: Episode | null; current: Episode | null } {
  const all = anime.seasons
    .slice()
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .flatMap((s) => s.episodes.slice().sort((a, b) => a.episodeNumber - b.episodeNumber));

  const idx = all.findIndex((ep) => ep.id === currentEpisodeId);
  if (idx === -1) return { previous: null, next: null, current: null };

  return {
    previous: idx > 0 ? all[idx - 1] : null,
    current: all[idx],
    next: idx < all.length - 1 ? all[idx + 1] : null,
  };
}

export function normalizeEmbedUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com')) {
      if (parsed.pathname.startsWith('/embed/')) return parsed.toString();
      const v = parsed.searchParams.get('v');
      if (v) return `https://www.youtube.com/embed/${encodeURIComponent(v)}?rel=0`;
      const shorts = parsed.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]+)/);
      if (shorts) return `https://www.youtube.com/embed/${shorts[1]}?rel=0`;
    }
    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      if (id) return `https://www.youtube.com/embed/${encodeURIComponent(id)}?rel=0`;
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export function formatSeasonSummary(
  anime: Pick<Anime, 'type' | 'totalSeasons' | 'seasons'>
): string {
  if (anime.type === 'Movie') {
    return 'Movie';
  }
  const count = Math.max(anime.totalSeasons || 0, anime.seasons?.length || 0, 1);
  return count === 1 ? '1 Season' : `${count} Seasons`;
}

export function buildHeroTrendingSlides(catalog: Anime[], targetCount = 12): Anime[] {
  if (catalog.length === 0) return [];
  const limit = Math.max(10, targetCount);
  const seen = new Set<string>();
  const slides: Anime[] = [];

  const pushUnique = (items: Anime[]) => {
    for (const item of items) {
      if (slides.length >= limit) break;
      if (!seen.has(item.id)) {
        seen.add(item.id);
        slides.push(item);
      }
    }
  };

  // 1. All trending anime sorted by popularity
  const trending = catalog
    .filter((a) => a.isTrending || a.collections.includes('trending'))
    .sort((a, b) => b.popularityScore - a.popularityScore);
  pushUnique(trending);

  // 2. Explicitly featured anime
  if (slides.length < limit) {
    const featured = catalog
      .filter((a) => a.isFeatured)
      .sort((a, b) => b.popularityScore - a.popularityScore);
    pushUnique(featured);
  }

  // 3. Top popular fallback so we always guarantee at least 10 slides when catalog permits
  if (slides.length < limit) {
    const popular = [...catalog].sort((a, b) => b.popularityScore - a.popularityScore);
    pushUnique(popular);
  }

  return slides;
}

export function pickRandomSlideIndex(
  length: number,
  lastIndex?: number | null,
  rng: () => number = Math.random
): number {
  if (length <= 1) return 0;
  const raw = Math.floor(Math.max(0, Math.min(0.9999999, rng())) * length);
  if (
    typeof lastIndex === 'number' &&
    Number.isInteger(lastIndex) &&
    lastIndex >= 0 &&
    lastIndex < length &&
    raw === lastIndex
  ) {
    // Pick uniformly among the remaining length - 1 slides so consecutive reloads never repeat
    const offset = 1 + Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (length - 1));
    return (lastIndex + offset) % length;
  }
  return raw;
}

const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

export function sanitizeYoutubeVideoId(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;

  if (YOUTUBE_ID_RE.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      const fromQuery = parsed.searchParams.get('v')?.trim();
      if (fromQuery && YOUTUBE_ID_RE.test(fromQuery)) return fromQuery;
      const parts = parsed.pathname.split('/').filter(Boolean);
      const embedIdx = parts.findIndex((p) => p === 'embed' || p === 'shorts' || p === 'v');
      if (embedIdx >= 0 && parts[embedIdx + 1] && YOUTUBE_ID_RE.test(parts[embedIdx + 1])) {
        return parts[embedIdx + 1];
      }
    } else if (host === 'youtu.be') {
      const candidate = parsed.pathname.replace(/^\/+/, '').split('/')[0]?.trim();
      if (candidate && YOUTUBE_ID_RE.test(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export function buildHeroTrailerEmbedUrl(
  rawVideoId: string,
  options?: { startSeconds?: number; origin?: string }
): string | null {
  const videoId = sanitizeYoutubeVideoId(rawVideoId);
  if (!videoId) return null;

  const startSeconds = Math.max(0, Math.min(60, Math.floor(options?.startSeconds ?? 6)));
  const params = new URLSearchParams({
    autoplay: '1',
    mute: '1',
    controls: '0',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    loop: '1',
    playlist: videoId,
    iv_load_policy: '3',
    disablekb: '1',
    fs: '0',
    enablejsapi: '1',
    start: String(startSeconds),
  });

  if (options?.origin && /^https?:\/\//i.test(options.origin)) {
    params.set('origin', options.origin);
  }

  return `https://www.youtube-nocookie.com/embed/${videoId}?${params.toString()}`;
}

const GENRE_ALIASES: Record<string, string> = {
  'science fiction': 'sci-fi',
  'sci fi': 'sci-fi',
  scifi: 'sci-fi',
  'slice-of-life': 'slice of life',
  sliceoflife: 'slice of life',
  shounen: 'shonen',
  shoujo: 'shojo',
  'magical girl': 'mahou shoujo',
  'mahou-shoujo': 'mahou shoujo',
  'fan service': 'ecchi',
  fanservice: 'ecchi',
  sexy: 'ecchi',
  suggestive: 'ecchi',
  harem: 'ecchi',
  'reverse harem': 'ecchi',
};

const GENRE_SPECIFICITY_WEIGHTS: Record<string, number> = {
  ecchi: 5.0,
  'sci-fi': 4.4,
  mecha: 4.4,
  sports: 4.4,
  horror: 4.4,
  music: 4.4,
  'mahou shoujo': 4.4,
  psychological: 3.9,
  mystery: 3.6,
  thriller: 3.6,
  romance: 3.6,
  'slice of life': 3.6,
  isekai: 3.5,
  historical: 3.5,
  supernatural: 2.3,
  fantasy: 1.4,
  drama: 1.2,
  comedy: 1.2,
  adventure: 1.1,
  action: 1.0,
  seinen: 0.9,
  shonen: 0.9,
  shojo: 0.9,
};

const ANILIST_COMPATIBLE_GENRES: Record<string, string> = {
  action: 'Action',
  adventure: 'Adventure',
  comedy: 'Comedy',
  drama: 'Drama',
  ecchi: 'Ecchi',
  fantasy: 'Fantasy',
  horror: 'Horror',
  'mahou shoujo': 'Mahou Shoujo',
  mecha: 'Mecha',
  music: 'Music',
  mystery: 'Mystery',
  psychological: 'Psychological',
  romance: 'Romance',
  'sci-fi': 'Sci-Fi',
  'slice of life': 'Slice of Life',
  sports: 'Sports',
  supernatural: 'Supernatural',
  thriller: 'Thriller',
};

const DEFINING_GENRE_THRESHOLD = 3.0;
const STRICT_PRIMARY_GENRE_THRESHOLD = 4.0;

export interface RankRelatedAnimeOptions {
  recommendedIds?: ReadonlySet<number>;
  strictDefining?: boolean;
}

function normalizeTitleKey(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeGenreToken(raw: string): string {
  const cleaned = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return GENRE_ALIASES[cleaned] || cleaned;
}

function getGenreSpecificityWeight(normalizedGenre: string): number {
  return GENRE_SPECIFICITY_WEIGHTS[normalizedGenre] ?? 1.8;
}

/**
 * Picks up to `maxCount` AniList-compatible genres ordered by specificity so a show tagged
 * `['Action', 'Adventure', 'Sci-Fi', 'Shonen']` fetches related `Sci-Fi` anime and a show
 * tagged `['Comedy', 'Ecchi', 'Romance']` fetches related `Ecchi` anime rather than generic tags.
 */
export function pickPrimaryRelatedGenres(
  anime: Pick<Anime, 'genres'>,
  maxCount = 2
): string[] {
  const seen = new Set<string>();
  const scored: Array<{ canonical: string; score: number; index: number }> = [];
  const rawGenres = Array.isArray(anime.genres) ? anime.genres : [];

  for (let i = 0; i < rawGenres.length; i += 1) {
    const norm = normalizeGenreToken(rawGenres[i]);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    const canonical = ANILIST_COMPATIBLE_GENRES[norm];
    if (!canonical) continue;
    const leadBonus = i === 0 ? 0.35 : 0;
    scored.push({
      canonical,
      score: getGenreSpecificityWeight(norm) + leadBonus,
      index: i,
    });
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, Math.max(0, maxCount)).map((s) => s.canonical);
}

/**
 * Ranks related anime strictly by normalized genre affinity — prioritizing defining genres
 * (e.g. Ecchi, Sci-Fi, Mecha, Sports, Horror, Music, Mahou Shoujo) over broad tags
 * (Action/Adventure/Comedy/Romance). When the target has a strict defining primary genre
 * and matching candidates exist, non-matching entries are excluded rather than diluting
 * the rail, and AniList community recommendations matching that theme are boosted to the top.
 */
export function rankRelatedAnime(
  target: Anime,
  candidates: Anime[],
  limit = 12,
  options?: RankRelatedAnimeOptions
): Anime[] {
  if (!target || limit <= 0 || !Array.isArray(candidates) || candidates.length === 0) {
    return [];
  }

  const recommendedIds = options?.recommendedIds;
  const strictDefining = options?.strictDefining !== false;

  const targetTitleKey = normalizeTitleKey(target.title);
  const targetGenresList: string[] = [];
  const targetGenresSet = new Set<string>();
  const rawTargetGenres = Array.isArray(target.genres) ? target.genres : [];
  for (let i = 0; i < rawTargetGenres.length; i += 1) {
    const norm = normalizeGenreToken(rawTargetGenres[i]);
    if (!norm || targetGenresSet.has(norm)) continue;
    targetGenresSet.add(norm);
    targetGenresList.push(norm);
  }

  const leadGenre = targetGenresList[0] || '';
  const primaryCanonical = pickPrimaryRelatedGenres(target, 1)[0] || '';
  const primaryNorm = normalizeGenreToken(primaryCanonical);
  const isStrictPrimary = Boolean(
    primaryNorm && getGenreSpecificityWeight(primaryNorm) >= STRICT_PRIMARY_GENRE_THRESHOLD
  );
  const definingGenres = new Set<string>(
    targetGenresList.filter((g) => getGenreSpecificityWeight(g) >= DEFINING_GENRE_THRESHOLD)
  );
  const similarIdSet = new Set<string>(Array.isArray(target.similarIds) ? target.similarIds : []);

  const seenIds = new Set<string>([target.id]);
  const seenSlugs = new Set<string>([target.slug]);
  const seenTitles = new Set<string>(targetTitleKey ? [targetTitleKey] : []);
  const seenAnilistIds = new Set<number>(target.anilistId ? [target.anilistId] : []);

  const scored: Array<{
    anime: Anime;
    tier: number;
    score: number;
  }> = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    if (!candidate) continue;
    const candTitleKey = normalizeTitleKey(candidate.title);
    if (
      seenIds.has(candidate.id) ||
      seenSlugs.has(candidate.slug) ||
      (candidate.anilistId && seenAnilistIds.has(candidate.anilistId)) ||
      (candTitleKey && seenTitles.has(candTitleKey))
    ) {
      continue;
    }

    seenIds.add(candidate.id);
    seenSlugs.add(candidate.slug);
    if (candidate.anilistId) seenAnilistIds.add(candidate.anilistId);
    if (candTitleKey) seenTitles.add(candTitleKey);

    const isCuratedSimilar = similarIdSet.has(candidate.id) || similarIdSet.has(candidate.slug);
    const isRecommended = Boolean(
      candidate.anilistId && recommendedIds && recommendedIds.has(candidate.anilistId)
    );

    if (targetGenresSet.size === 0) {
      if (!isCuratedSimilar && !isRecommended) continue;
      scored.push({
        anime: candidate,
        tier: isRecommended ? 2 : 1,
        score:
          (isRecommended ? 4.0 : 0) +
          candidate.communityRating +
          (candidate.popularityScore || 0) * 0.05,
      });
      continue;
    }

    const candGenresSet = new Set<string>();
    const rawCandGenres = Array.isArray(candidate.genres) ? candidate.genres : [];
    for (let j = 0; j < rawCandGenres.length; j += 1) {
      const norm = normalizeGenreToken(rawCandGenres[j]);
      if (norm) candGenresSet.add(norm);
    }

    let sharedCount = 0;
    let sharedWeight = 0;
    let matchedDefining = 0;
    candGenresSet.forEach((g) => {
      if (targetGenresSet.has(g)) {
        sharedCount += 1;
        sharedWeight += getGenreSpecificityWeight(g);
        if (definingGenres.has(g)) {
          matchedDefining += 1;
        }
      }
    });

    if (sharedCount === 0 && !isRecommended) {
      continue;
    }

    const matchesPrimary = Boolean(primaryNorm && candGenresSet.has(primaryNorm));
    const matchesLead = Boolean(leadGenre && candGenresSet.has(leadGenre));
    const unionCount = targetGenresSet.size + candGenresSet.size - sharedCount;
    const jaccard = unionCount > 0 ? sharedCount / unionCount : 0;
    const qualityScore =
      (candidate.communityRating || 0) * 0.08 + (candidate.popularityScore || 0) * 0.005;

    let tier = 0;
    if (definingGenres.size > 0) {
      if (matchesPrimary) {
        tier = 3;
      } else if (matchedDefining > 0) {
        tier = 2;
      } else {
        tier = 1;
      }
    } else {
      tier = 2;
    }

    const score =
      matchedDefining * 10 +
      (matchesPrimary ? 8 : 0) +
      (isRecommended ? 4.0 : 0) +
      sharedWeight * 2.2 +
      (matchesLead ? 1.5 : 0) +
      jaccard * 3.0 +
      (isCuratedSimilar ? 1.2 : 0) +
      qualityScore;

    scored.push({ anime: candidate, tier, score });
  }

  let finalPool = scored;
  if (strictDefining && isStrictPrimary) {
    const primaryOnly = scored.filter((entry) => entry.tier === 3);
    if (primaryOnly.length > 0) {
      finalPool = primaryOnly;
    } else {
      const definingOnly = scored.filter((entry) => entry.tier >= 2);
      if (definingOnly.length > 0) {
        finalPool = definingOnly;
      }
    }
  } else if (strictDefining && definingGenres.size > 0) {
    const definingOnly = scored.filter((entry) => entry.tier >= 2);
    if (definingOnly.length > 0) {
      finalPool = definingOnly;
    }
  }

  finalPool.sort(
    (a, b) =>
      b.tier - a.tier ||
      b.score - a.score ||
      (b.anime.communityRating || 0) - (a.anime.communityRating || 0) ||
      (b.anime.popularityScore || 0) - (a.anime.popularityScore || 0)
  );

  return finalPool.slice(0, limit).map((entry) => entry.anime);
}

export function buildHomeAllVideosList(
  catalogue: Anime[],
  liveExtras: Anime[] = []
): Anime[] {
  const sortedBase = filterAndSortAnime(catalogue, DEFAULT_BROWSE_FILTERS);
  return mergeAnimeSearchResults(sortedBase, liveExtras || []);
}
