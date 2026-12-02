import type {
  Anime,
  AnimeReview,
  BrowseFilters,
  DiscoverCategoryTab,
  Episode,
  WatchHistoryEntry,
  WatchlistEntry,
} from '../types/anime';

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
      merged.push({
        ...base,
        ...ov,
        genres: ov.genres && ov.genres.length > 0 ? ov.genres : base.genres,
        collections: ov.collections ? ov.collections : base.collections,
        seasons: ov.seasons && ov.seasons.length > 0 ? ov.seasons : base.seasons,
        similarIds: ov.similarIds ? ov.similarIds : base.similarIds,
      });
      overrideMap.delete(base.id);
    } else {
      merged.push(base);
    }
  }

  for (const extra of overrideMap.values()) {
    if (!extra.deleted) {
      merged.push(extra);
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

export function filterAndSortAnime(catalogue: Anime[], filters: BrowseFilters): Anime[] {
  const normalizedQuery = filters.query.trim().toLowerCase();
  const baseList =
    filters.categoryTab && filters.categoryTab !== 'all'
      ? getCatalogByDiscoverTab(catalogue, filters.categoryTab)
      : catalogue;

  const filtered = baseList.filter((item) => {
    if (normalizedQuery) {
      const matchesTitle = item.title.toLowerCase().includes(normalizedQuery);
      const matchesAlt = item.alternativeTitle.toLowerCase().includes(normalizedQuery);
      const matchesGenre = item.genres.some((g) => g.toLowerCase().includes(normalizedQuery));
      const matchesStudio = item.studio.toLowerCase().includes(normalizedQuery);
      if (!matchesTitle && !matchesAlt && !matchesGenre && !matchesStudio) {
        return false;
      }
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
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return catalogue
    .filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.alternativeTitle.toLowerCase().includes(q) ||
        a.genres.some((g) => g.toLowerCase().includes(q)) ||
        a.studio.toLowerCase().includes(q)
    )
    .sort((a, b) => {
      const aStarts = a.title.toLowerCase().startsWith(q) ? 1 : 0;
      const bStarts = b.title.toLowerCase().startsWith(q) ? 1 : 0;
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
      reason: 'Curated by AniXTwo editors — watch or save anime to personalize picks',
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

