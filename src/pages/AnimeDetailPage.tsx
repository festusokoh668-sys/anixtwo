import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  Download,
  Edit3,
  Heart,
  Loader2,
  Play,
  Plus,
  Search,
  Share2,
  Star,
  Trash2,
  BookOpen,
  BookText,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useManga } from '../context/MangaContext';
import { useNovel } from '../context/NovelContext';
import { useOffline } from '../context/OfflineContext';
import { estimateEpisodeDownloadBytes, formatMbSize } from '../utils/batchDownloadLogic';
import {
  buildSizeProbeCacheKey,
  getCachedProbedEpisodeSize,
  probeRealEpisodeSize,
} from '../lib/streamSizeProbe';
import {
  deleteAnimeReview,
  subscribeAnimeReviews,
  upsertAnimeReview,
} from '../lib/firestoreService';
import type { Anime, AnimeReview, Episode, WatchlistStatus } from '../types/anime';
import {
  computeCommunityRatingStats,
  formatDuration,
  validateReviewInput,
} from '../utils/catalogLogic';
import { buildOfflineEpisodeKey } from '../utils/offlineManifestLogic';
import { HorizontalRail } from '../components/HorizontalRail';

interface AnimeDetailPageProps {
  slug: string;
  onNavigate: (path: string) => void;
}

const STATUS_LABELS: Record<WatchlistStatus, string> = {
  plan_to_watch: 'Plan to Watch',
  watching: 'Currently Watching',
  completed: 'Completed',
  on_hold: 'On Hold',
  dropped: 'Dropped',
};

export function AnimeDetailPage({ slug, onNavigate }: AnimeDetailPageProps) {
  const { firebaseUser, profile } = useAuth();
  const {
    catalog,
    getAnimeBySlug,
    fetchOrGetAnimeBySlug,
    loadLiveSeasons,
    isLoadingLiveSeasons,
    getWatchlistEntry,
    setWatchlistStatus,
    toggleFavorite,
    removeFromWatchlist,
    getEpisodeProgress,
    notify,
  } = useLibrary();
  const { getMangaBySlug, fetchOrGetMangaBySlug } = useManga();
  const { getNovelsForAnime, fetchRelatedNovelsForMedia } = useNovel();
  const {
    activeDownloads,
    getSavedEpisode,
    getActiveDownload,
    saveEpisodeOffline,
    cancelOfflineDownload,
    openBatchDownloader,
  } = useOffline();

  const [loadingExternal, setLoadingExternal] = useState(false);
  const [liveRelatedNovels, setLiveRelatedNovels] = useState<
    ReturnType<typeof getNovelsForAnime>
  >([]);
  const anime = useMemo(() => getAnimeBySlug(slug), [getAnimeBySlug, slug]);

  useEffect(() => {
    if (anime) {
      setLoadingExternal(false);
      return;
    }
    let cancelled = false;
    setLoadingExternal(true);
    void fetchOrGetAnimeBySlug(slug).finally(() => {
      if (!cancelled) setLoadingExternal(false);
    });
    return () => {
      cancelled = true;
    };
  }, [slug, anime, fetchOrGetAnimeBySlug]);

  useEffect(() => {
    if (anime?.linkedMangaSlug && !getMangaBySlug(anime.linkedMangaSlug)) {
      void fetchOrGetMangaBySlug(anime.linkedMangaSlug);
    }
  }, [anime?.linkedMangaSlug, getMangaBySlug, fetchOrGetMangaBySlug]);

  useEffect(() => {
    if (!anime) {
      setLiveRelatedNovels([]);
      return;
    }
    let cancelled = false;
    const slugIdMatch = anime.slug.match(/anilist-(\d+)/i);
    const anilistId = anime.anilistId || (slugIdMatch ? Number(slugIdMatch[1]) : undefined);
    void fetchRelatedNovelsForMedia({
      anilistId,
      title: anime.title,
      mediaType: 'ANIME',
    }).then((found) => {
      if (!cancelled) setLiveRelatedNovels(found);
    });
    return () => {
      cancelled = true;
    };
  }, [anime?.id, anime?.slug, anime?.title, anime?.anilistId, fetchRelatedNovelsForMedia]);

  const linkedManga = anime?.linkedMangaSlug ? getMangaBySlug(anime.linkedMangaSlug) : undefined;
  const relatedNovels = useMemo(() => {
    if (!anime) return [];
    const local = getNovelsForAnime(anime.slug, anime.linkedNovelSlug);
    const merged = [...local];
    const seen = new Set(
      local.map((n) => (n.anilistId ? `al:${n.anilistId}` : `slug:${n.slug}`))
    );
    for (const item of liveRelatedNovels) {
      const key = item.anilistId ? `al:${item.anilistId}` : `slug:${item.slug}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }, [anime, getNovelsForAnime, liveRelatedNovels]);

  const [coverImgSrc, setCoverImgSrc] = useState(anime?.coverImage || '');
  const [posterImgSrc, setPosterImgSrc] = useState(anime?.posterImage || '');

  useEffect(() => {
    if (anime) {
      setCoverImgSrc(anime.coverImage);
      setPosterImgSrc(anime.posterImage);
    }
  }, [anime]);

  const [selectedSeason, setSelectedSeason] = useState(1);
  const [episodeSearch, setEpisodeSearch] = useState('');
  const [episodeSortOrder, setEpisodeSortOrder] = useState<'asc' | 'desc'>('asc');
  const [episodeRangeIndex, setEpisodeRangeIndex] = useState(0);

  const [reviews, setReviews] = useState<AnimeReview[]>([]);
  const [reviewSort, setReviewSort] = useState<'newest' | 'highest'>('newest');

  // Review editor state
  const [isEditingReview, setIsEditingReview] = useState(false);
  const [reviewRating, setReviewRating] = useState(9);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewBody, setReviewBody] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [submittingReview, setSubmittingReview] = useState(false);

  useEffect(() => {
    setSelectedSeason(anime?.seasons[0]?.seasonNumber ?? 1);
    setEpisodeSearch('');
    setEpisodeSortOrder('asc');
    setEpisodeRangeIndex(0);
    setIsEditingReview(false);
    setReviewError(null);
  }, [anime?.id]);

  useEffect(() => {
    if (anime) {
      void loadLiveSeasons(anime);
    }
  }, [anime?.id, loadLiveSeasons]);

  useEffect(() => {
    setEpisodeRangeIndex(0);
  }, [selectedSeason, episodeSortOrder]);

  useEffect(() => {
    if (!anime) return;
    const unsub = subscribeAnimeReviews(
      anime.id,
      (items) => setReviews(items),
      () => {
        // Ignore transient offline errors
      }
    );
    return () => unsub();
  }, [anime?.id]);

  const myReview = useMemo(
    () => (firebaseUser ? reviews.find((r) => r.userId === firebaseUser.uid) : undefined),
    [reviews, firebaseUser]
  );

  useEffect(() => {
    if (myReview && isEditingReview) {
      setReviewRating(myReview.rating);
      setReviewTitle(myReview.title);
      setReviewBody(myReview.body);
    }
  }, [myReview, isEditingReview]);

  const currentSeasonObj = useMemo(
    () =>
      anime
        ? anime.seasons.find((s) => s.seasonNumber === selectedSeason) || anime.seasons[0]
        : undefined,
    [anime, selectedSeason]
  );

  const filteredSeasonEpisodes = useMemo(() => {
    const base = currentSeasonObj?.episodes ? [...currentSeasonObj.episodes] : [];
    const query = episodeSearch.trim().toLowerCase();
    const matched = query
      ? base.filter((ep) => {
          const epStr = String(ep.episodeNumber);
          return (
            epStr === query ||
            epStr.includes(query) ||
            `ep ${epStr}`.includes(query) ||
            `episode ${epStr}`.includes(query) ||
            ep.title.toLowerCase().includes(query)
          );
        })
      : base;

    matched.sort((a, b) =>
      episodeSortOrder === 'asc'
        ? a.episodeNumber - b.episodeNumber
        : b.episodeNumber - a.episodeNumber
    );
    return matched;
  }, [currentSeasonObj, episodeSearch, episodeSortOrder]);

  const EPISODE_PAGE_SIZE = 100;
  const episodeRanges = useMemo(() => {
    if (episodeSearch.trim() || filteredSeasonEpisodes.length <= EPISODE_PAGE_SIZE) {
      return [];
    }
    const ranges: Array<{ label: string; startIdx: number; endIdx: number }> = [];
    for (let i = 0; i < filteredSeasonEpisodes.length; i += EPISODE_PAGE_SIZE) {
      const slice = filteredSeasonEpisodes.slice(i, i + EPISODE_PAGE_SIZE);
      const firstNum = slice[0].episodeNumber;
      const lastNum = slice[slice.length - 1].episodeNumber;
      ranges.push({
        label: `${firstNum}–${lastNum}`,
        startIdx: i,
        endIdx: i + slice.length,
      });
    }
    return ranges;
  }, [filteredSeasonEpisodes, episodeSearch]);

  const visibleSeasonEpisodes = useMemo(() => {
    if (episodeRanges.length === 0) return filteredSeasonEpisodes;
    const safeIdx = Math.min(episodeRangeIndex, episodeRanges.length - 1);
    const range = episodeRanges[safeIdx];
    return filteredSeasonEpisodes.slice(range.startIdx, range.endIdx);
  }, [filteredSeasonEpisodes, episodeRanges, episodeRangeIndex]);

  const [probedBytesByKey, setProbedBytesByKey] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!anime) return;
    const candidates: Episode[] = [];
    const seenIds = new Set<string>();
    const allEps = anime.seasons.flatMap((s) => s.episodes);
    if (allEps[0]) {
      seenIds.add(allEps[0].id);
      candidates.push(allEps[0]);
    }
    for (const ep of visibleSeasonEpisodes.slice(0, 6)) {
      if (!seenIds.has(ep.id)) {
        seenIds.add(ep.id);
        candidates.push(ep);
      }
    }

    const toFetch: Episode[] = [];
    const cachedUpdates: Record<string, number> = {};
    for (const ep of candidates) {
      const key = buildSizeProbeCacheKey(ep.id, '720p', 'sub');
      const cached = getCachedProbedEpisodeSize(ep.id, '720p', 'sub');
      if (cached) {
        cachedUpdates[key] = cached.bytes;
      } else {
        toFetch.push(ep);
      }
    }
    if (Object.keys(cachedUpdates).length > 0) {
      setProbedBytesByKey((prev) => ({ ...prev, ...cachedUpdates }));
    }
    if (toFetch.length === 0) return;

    const controller = new AbortController();
    let cursor = 0;
    const workers = Array.from({ length: Math.min(2, toFetch.length) }, async () => {
      while (!controller.signal.aborted && cursor < toFetch.length) {
        const ep = toFetch[cursor++];
        const epSeason = anime.seasons.find((s) => s.seasonNumber === ep.seasonNumber);
        const result = await probeRealEpisodeSize(
          {
            episodeId: ep.id,
            animeId: anime.id,
            slug: anime.slug,
            title: epSeason?.streamTitle || anime.title,
            anilistId: epSeason?.anilistId || anime.anilistId,
            seasonNumber: epSeason?.anilistId ? 1 : ep.seasonNumber,
            episodeNumber: ep.episodeNumber,
            audioTrack: 'sub',
            quality: '720p',
          },
          controller.signal
        );
        if (result && !controller.signal.aborted) {
          const key = buildSizeProbeCacheKey(ep.id, '720p', 'sub');
          setProbedBytesByKey((prev) =>
            prev[key] === result.bytes ? prev : { ...prev, [key]: result.bytes }
          );
        }
      }
    });
    void Promise.all(workers);

    return () => controller.abort();
  }, [anime, visibleSeasonEpisodes]);

  const resolveEpisodeBytes = (ep: Episode | undefined, q = '720p') => {
    if (!ep) return estimateEpisodeDownloadBytes(undefined, q);
    const key = buildSizeProbeCacheKey(ep.id, q, 'sub');
    return (
      probedBytesByKey[key] ??
      getCachedProbedEpisodeSize(ep.id, q, 'sub')?.bytes ??
      estimateEpisodeDownloadBytes(ep, q)
    );
  };

  if (!anime && loadingExternal) {
    return (
      <main className="min-h-screen bg-[#04140E] pt-28 pb-16 px-4 flex items-center justify-center">
        <div className="text-center space-y-3">
          <Loader2 className="w-9 h-9 text-madder-400 animate-spin mx-auto" />
          <p className="text-sm font-mono text-slate-300">Loading official anime metadata...</p>
        </div>
      </main>
    );
  }

  if (!anime) {
    return (
      <main className="min-h-screen bg-[#04140E] pt-28 pb-16 px-4">
        <div className="max-w-xl mx-auto py-10 text-center space-y-4">
          <h1 className="font-display text-2xl font-bold text-white">Anime Not Found</h1>
          <p className="text-sm text-slate-400">
            The requested title could not be located in the Sora catalog.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('/browse')}
            className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
          >
            Browse Catalog
          </button>
        </div>
      </main>
    );
  }

  const watchlistEntry = getWatchlistEntry(anime.id);

  // Determine resume target or first episode
  const allEpisodes = anime.seasons.flatMap((s) => s.episodes);
  const inProgressEp = allEpisodes.find((ep) => {
    const prog = getEpisodeProgress(anime.id, ep.id);
    return prog && !prog.completed && prog.positionSeconds > 0;
  });
  const primaryWatchEp = inProgressEp || allEpisodes[0];

  const ratingStats = computeCommunityRatingStats(
    anime.communityRating,
    anime.ratingCount,
    reviews
  );

  const sortedReviews = [...reviews].sort((a, b) =>
    reviewSort === 'highest'
      ? b.rating - a.rating || b.updatedAt - a.updatedAt
      : b.updatedAt - a.updatedAt
  );

  const similarAnime =
    anime.similarIds.length > 0
      ? anime.similarIds
          .map((id) => catalog.find((a) => a.id === id))
          .filter((a): a is Anime => Boolean(a))
      : catalog
          .filter(
            (a) =>
              a.id !== anime.id &&
              a.genres.some((g) => anime.genres.includes(g))
          )
          .slice(0, 8);

  const loadingLiveSeasons = isLoadingLiveSeasons(anime.id);

  const handleDownloadEpisode = async (ep: Episode) => {
    const epKey = buildOfflineEpisodeKey(anime.slug, ep.id, 'sub');
    const active = getActiveDownload(epKey);
    if (active) {
      cancelOfflineDownload(epKey);
      notify('info', 'Offline download cancelled.');
      return;
    }
    if (getSavedEpisode(anime.slug, ep.id, 'sub')) {
      onNavigate('/downloads');
      return;
    }

    const epSeason = anime.seasons.find((s) => s.seasonNumber === ep.seasonNumber);
    const estBytes = resolveEpisodeBytes(ep, '720p');
    await saveEpisodeOffline({
      animeId: anime.id,
      animeSlug: anime.slug,
      animeTitle: epSeason?.streamTitle || anime.title,
      anilistId: epSeason?.anilistId || anime.anilistId,
      posterImage: anime.posterImage || anime.coverImage,
      episodeId: ep.id,
      seasonNumber: epSeason?.anilistId ? 1 : ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      episodeTitle: ep.title,
      durationSeconds: ep.durationSeconds,
      estimatedTotalBytes: estBytes,
      audioTrack: 'sub',
      quality: '720p',
    });
  };

  const handleShare = async () => {
    const shareUrl = `${window.location.origin}/anime/${anime.slug}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      notify('success', 'Link copied to clipboard.');
    } catch {
      notify('info', `Share URL: ${shareUrl}`);
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) {
      onNavigate('/login');
      return;
    }
    const validationErr = validateReviewInput({
      rating: reviewRating,
      title: reviewTitle,
      body: reviewBody,
    });
    if (validationErr) {
      setReviewError(validationErr);
      return;
    }
    setReviewError(null);
    setSubmittingReview(true);
    try {
      await upsertAnimeReview({
        animeId: anime.id,
        userId: firebaseUser.uid,
        authorName: profile?.displayName || firebaseUser.displayName || 'Member',
        authorPhoto: profile?.photoURL || '',
        rating: reviewRating,
        title: reviewTitle,
        body: reviewBody,
      });
      setIsEditingReview(false);
      setReviewTitle('');
      setReviewBody('');
      notify('success', myReview ? 'Review updated.' : 'Review published.');
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Could not publish review.');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleDeleteReview = async () => {
    if (!firebaseUser) return;
    await deleteAnimeReview(anime.id, firebaseUser.uid);
    setIsEditingReview(false);
    setReviewTitle('');
    setReviewBody('');
    notify('info', 'Review deleted.');
  };

  return (
    <main className="min-h-screen bg-[#04140E] pb-20 lg:pb-16">
      {/* Cinematic Cover Banner */}
      <div className="relative w-full h-[200px] sm:h-[440px] overflow-hidden bg-[#082117]">
        <img
          src={coverImgSrc}
          alt={anime.title}
          referrerPolicy="no-referrer"
          onError={() => {
            if (anime.fallbackCoverImage && coverImgSrc !== anime.fallbackCoverImage) {
              setCoverImgSrc(anime.fallbackCoverImage);
            }
          }}
          className="w-full h-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#04140E] via-black/20 to-transparent" />
      </div>

      {/* Main Content Container */}
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 -mt-24 sm:-mt-56 relative z-10 space-y-12 sm:space-y-14">
        {/* Header Split: Poster + Details */}
        <section className="flex flex-col md:flex-row gap-5 sm:gap-8 items-start">
          <div className="w-28 sm:w-56 shrink-0 rounded-2xl overflow-hidden border border-emerald-400/20 shadow-2xl bg-[#0C2E20]">
            <img
              src={posterImgSrc}
              alt={`${anime.title} poster`}
              referrerPolicy="no-referrer"
              onError={() => {
                if (anime.fallbackPosterImage && posterImgSrc !== anime.fallbackPosterImage) {
                  setPosterImgSrc(anime.fallbackPosterImage);
                }
              }}
              className="w-full aspect-[3/4] object-cover"
            />
          </div>

          <div className="flex-1 min-w-0 space-y-5 pt-2">
            <div className="space-y-1.5">
              <p className="text-xs sm:text-sm font-medium text-madder-300">
                {anime.alternativeTitle} · {anime.studio}
              </p>
              <h1
                className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight"
                style={{ textWrap: 'balance' }}
              >
                {anime.title}
              </h1>
            </div>

            {/* Clean Unboxed Metadata */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-slate-300 font-mono tabular-nums">
              <span className="text-sky-300 font-semibold">
                {ratingStats.averageRating.toFixed(1)} ★ ({ratingStats.totalCount.toLocaleString()})
              </span>
              <span aria-hidden="true">·</span>
              <span>{anime.releaseYear}</span>
              <span aria-hidden="true">·</span>
              <span>{anime.type}</span>
              <span aria-hidden="true">·</span>
              <span>{anime.totalSeasons} {anime.totalSeasons === 1 ? 'Season' : 'Seasons'}</span>
              <span aria-hidden="true">·</span>
              <span>{anime.episodeCount} {anime.episodeCount === 1 ? 'Episode' : 'Episodes'}</span>
              <span aria-hidden="true">·</span>
              <span>{anime.airingStatus}</span>
              <span aria-hidden="true">·</span>
              <span>{anime.contentRating}</span>
              <span aria-hidden="true">·</span>
              <span className="text-madder-300">
                {anime.hasDub ? 'JP Sub · EN Dub' : 'JP Sub'}
              </span>
            </div>

            <p className="text-sm sm:text-base text-slate-200 leading-relaxed max-w-3xl">
              {anime.synopsis}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs sm:text-sm text-slate-400 pt-1">
              <div>
                <span className="block text-slate-500">Genres</span>
                <span className="text-slate-200 font-medium">{anime.genres.join(' · ')}</span>
              </div>
              <div>
                <span className="block text-slate-500">Studio</span>
                <span className="text-slate-200 font-medium">{anime.studio}</span>
              </div>
              <div>
                <span className="block text-slate-500">Director</span>
                <span className="text-slate-200 font-medium">{anime.director}</span>
              </div>
            </div>

            {/* Primary Actions */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2">
              {primaryWatchEp && (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/watch/${anime.slug}/${primaryWatchEp.id}`)}
                    className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    <span>
                      {inProgressEp
                        ? `Resume Ep. ${inProgressEp.episodeNumber}`
                        : 'Watch Now'}
                    </span>
                  </button>
                  {anime.hasDub && (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate(`/watch/${anime.slug}/${primaryWatchEp.id}?audio=dub`)
                      }
                      className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-sky-300 hover:text-sky-200 transition-colors cursor-pointer"
                    >
                      <span>Watch English Dub</span>
                    </button>
                  )}
                </>
              )}

              {/* Add to My List / Status Control */}
              {!watchlistEntry ? (
                <button
                  type="button"
                  onClick={() => {
                    if (!firebaseUser) {
                      notify('info', 'Sign in to add titles to My List.');
                      onNavigate('/login');
                      return;
                    }
                    void setWatchlistStatus(anime.id, 'plan_to_watch', false);
                  }}
                  className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-sm font-medium text-white hover:text-madder-300 transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add to My List</span>
                </button>
              ) : (
                <div className="inline-flex items-center gap-3">
                  <label htmlFor="detail-watchlist-status" className="sr-only">
                    Watchlist status
                  </label>
                  <select
                    id="detail-watchlist-status"
                    value={watchlistEntry.status}
                    onChange={(e) =>
                      void setWatchlistStatus(anime.id, e.target.value as WatchlistStatus)
                    }
                    className="px-0 py-1.5 rounded-none bg-transparent border-0 text-sm font-medium text-madder-400 focus:outline-none cursor-pointer"
                  >
                    {Object.entries(STATUS_LABELS).map(([key, label]) => (
                      <option key={key} value={key} className="bg-[#082117]">
                        {label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    aria-label="Remove from My List"
                    onClick={() => void removeFromWatchlist(anime.id)}
                    className="p-0 bg-transparent border-0 text-xs text-slate-400 hover:text-amber-300 cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              )}

              <button
                type="button"
                aria-label={watchlistEntry?.isFavorite ? 'Unfavourite anime' : 'Favourite anime'}
                onClick={() => {
                  if (!firebaseUser) {
                    notify('info', 'Sign in to favourite anime.');
                    onNavigate('/login');
                    return;
                  }
                  void toggleFavorite(anime.id);
                }}
                className={`inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-sm font-medium transition-colors cursor-pointer ${
                  watchlistEntry?.isFavorite
                    ? 'text-amber-400 hover:text-amber-300'
                    : 'text-slate-200 hover:text-white'
                }`}
              >
                <Heart
                  className={`w-4 h-4 ${watchlistEntry?.isFavorite ? 'fill-current' : ''}`}
                />
                <span>{watchlistEntry?.isFavorite ? 'Favourited' : 'Favourite'}</span>
              </button>

              {(() => {
                const activeForAnime = Object.values(activeDownloads).filter(
                  (dl) => dl.animeSlug === anime.slug
                );
                const activeTotalBytes = activeForAnime.reduce(
                  (sum, dl) =>
                    sum +
                    (dl.estimatedTotalBytes || estimateEpisodeDownloadBytes(undefined, dl.quality || '720p')),
                  0
                );
                const heroEpBytes = resolveEpisodeBytes(primaryWatchEp, '720p');
                return (
                  <button
                    type="button"
                    onClick={() => openBatchDownloader(anime)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C2E20] hover:bg-madder-600/30 border border-emerald-400/30 hover:border-madder-500/60 px-3 py-1.5 text-sm font-semibold text-emerald-200 hover:text-white transition-colors cursor-pointer"
                  >
                    {activeForAnime.length > 0 ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-madder-400" />
                        <span>Downloading · {formatMbSize(activeTotalBytes)}</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-4 h-4 text-madder-400" />
                        <span>Download · {formatMbSize(heroEpBytes)}/ep</span>
                      </>
                    )}
                  </button>
                );
              })()}

              <button
                type="button"
                onClick={handleShare}
                className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-sm font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
              >
                <Share2 className="w-4 h-4" />
                <span>Share</span>
              </button>
            </div>
          </div>
        </section>

        {/* Read the Original Manga & Related Light Novels Section */}
        {(linkedManga || relatedNovels.length > 0) && (
          <section className="border-y border-emerald-400/15 py-5 space-y-5">
            {linkedManga && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-5">
                <div className="flex items-center gap-4 w-full sm:w-auto">
                  <div className="relative w-16 sm:w-20 aspect-[3/4] rounded-xl overflow-hidden shrink-0 bg-black/60">
                    <img
                      src={linkedManga.coverImage}
                      alt={linkedManga.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-madder-400">
                      <BookOpen className="w-3.5 h-3.5" />
                      Original Manga Available
                    </span>
                    <h3 className="text-lg sm:text-xl font-display font-bold text-white">
                      Read the {linkedManga.title} Manga on Sora
                    </h3>
                    <p className="text-xs text-slate-300 font-mono">
                      By {linkedManga.author} · {linkedManga.totalChapters} Chapters · {linkedManga.publicationStatus} · ★ {linkedManga.communityRating.toFixed(1)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate(`/manga/${linkedManga.slug}`)}
                  className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors shrink-0 cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Read Manga</span>
                </button>
              </div>
            )}

            {linkedManga && relatedNovels.length > 0 && (
              <div className="border-t border-emerald-400/15" />
            )}

            {relatedNovels.map((novel) => (
              <div
                key={novel.id}
                onClick={() => onNavigate(`/novel/${novel.slug}`)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onNavigate(`/novel/${novel.slug}`);
                  }
                }}
                className="flex flex-col sm:flex-row items-center justify-between gap-5 cursor-pointer group"
              >
                <div className="flex items-center gap-4 w-full sm:w-auto">
                  <div className="relative w-16 sm:w-20 aspect-[3/4] rounded-xl overflow-hidden shrink-0 bg-black/60">
                    <img
                      src={novel.coverUrl}
                      alt={novel.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-400">
                      <BookText className="w-3.5 h-3.5" />
                      Related Novel
                    </span>
                    <h3 className="text-lg sm:text-xl font-display font-bold text-white group-hover:text-madder-400 transition-colors">
                      Read {novel.title} on Sora
                    </h3>
                    <p className="text-xs text-slate-300 font-mono">
                      By {novel.author}
                      {novel.volumesCount > 0
                        ? ` · ${novel.volumesCount} ${novel.volumesCount === 1 ? 'Volume' : 'Volumes'}`
                        : ''}{' '}
                      · {novel.status} · ★ {novel.rating.toFixed(1)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onNavigate(`/novel/${novel.slug}`);
                    }}
                    className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                  >
                    <BookText className="w-4 h-4" />
                    <span>Read Novel</span>
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Episodes Section */}
        <section className="space-y-5">
          <div className="space-y-4 border-b border-emerald-400/15 pb-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <h2 className="font-display text-2xl font-semibold text-white">Episodes</h2>
                <span className="text-xs font-mono text-slate-400">
                  {currentSeasonObj?.episodes.length ?? 0} in {currentSeasonObj?.title || 'Season 1'}
                </span>
                {loadingLiveSeasons && (
                  <Loader2 className="w-4 h-4 text-madder-400 animate-spin" aria-label="Loading seasons" />
                )}
              </div>

              {/* Search & Sort Controls */}
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 sm:flex-none sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={episodeSearch}
                    onChange={(e) => setEpisodeSearch(e.target.value)}
                    placeholder="Search episode # or title..."
                    aria-label="Search episodes"
                    className="w-full pl-9 pr-8 py-1.5 rounded-lg bg-[#0C2E20] border border-emerald-400/20 focus:border-madder-500/70 focus:outline-none text-xs text-white placeholder:text-slate-500"
                  />
                  {episodeSearch && (
                    <button
                      type="button"
                      aria-label="Clear episode search"
                      onClick={() => setEpisodeSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setEpisodeSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0C2E20] border border-emerald-400/20 hover:border-madder-500/60 text-xs font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
                >
                  {episodeSortOrder === 'asc' ? (
                    <>
                      <ArrowUpNarrowWide className="w-3.5 h-3.5 text-madder-400" />
                      <span>Lowest → Highest</span>
                    </>
                  ) : (
                    <>
                      <ArrowDownWideNarrow className="w-3.5 h-3.5 text-madder-400" />
                      <span>Highest → Lowest</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Season Tabs */}
            {anime.seasons.length > 0 && (
              <div
                className="flex items-center gap-5 overflow-x-auto pb-1 no-scrollbar"
                role="tablist"
                aria-label="Seasons"
              >
                {anime.seasons.map((s) => (
                  <button
                    key={s.seasonNumber}
                    type="button"
                    role="tab"
                    aria-selected={s.seasonNumber === currentSeasonObj?.seasonNumber}
                    onClick={() => setSelectedSeason(s.seasonNumber)}
                    className={`shrink-0 p-0 pb-1.5 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      s.seasonNumber === currentSeasonObj?.seasonNumber
                        ? 'border-madder-500 text-madder-400'
                        : 'border-transparent text-slate-300 hover:text-white'
                    }`}
                  >
                    {s.title}{' '}
                    <span className="font-mono text-[11px] opacity-75">({s.episodes.length})</span>
                  </button>
                ))}
              </div>
            )}

            {/* Range Jumper for long-running seasons (>100 episodes) */}
            {episodeRanges.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto pt-1 pb-0.5 no-scrollbar">
                <span className="text-[11px] font-mono text-slate-500 shrink-0 mr-1">Range:</span>
                {episodeRanges.map((r, idx) => (
                  <button
                    key={r.label}
                    type="button"
                    onClick={() => setEpisodeRangeIndex(idx)}
                    className={`shrink-0 px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors cursor-pointer border ${
                      idx === episodeRangeIndex
                        ? 'bg-madder-600/20 border-madder-500 text-madder-300'
                        : 'bg-[#0C2E20] border-emerald-400/20 text-slate-400 hover:text-white'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {visibleSeasonEpisodes.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm text-slate-300">
                No episodes matched &ldquo;{episodeSearch}&rdquo; in {currentSeasonObj?.title || 'this season'}.
              </p>
              <button
                type="button"
                onClick={() => setEpisodeSearch('')}
                className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
              >
                Show all episodes
              </button>
            </div>
          ) : (
            <div className="max-h-[760px] overflow-y-auto pr-1">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {visibleSeasonEpisodes.map((ep) => {
                  const prog = getEpisodeProgress(anime.id, ep.id);
                  const pct =
                    prog && ep.durationSeconds > 0
                      ? Math.min(100, Math.round((prog.positionSeconds / ep.durationSeconds) * 100))
                      : 0;
                  const epOfflineKey = buildOfflineEpisodeKey(anime.slug, ep.id, 'sub');
                  const activeOffline = getActiveDownload(epOfflineKey);
                  const isSavedOffline = Boolean(getSavedEpisode(anime.slug, ep.id, 'sub'));

                  return (
                    <article
                      key={ep.id}
                      className="flex flex-col justify-between space-y-2.5"
                    >
                      <div>
                        <button
                          type="button"
                          onClick={() => onNavigate(`/watch/${anime.slug}/${ep.id}`)}
                          className="group/ep relative block w-full aspect-video rounded-lg bg-[#0C2E20] overflow-hidden border border-transparent hover:border-madder-500/60 transition-colors cursor-pointer text-left"
                        >
                          <img
                            src={ep.thumbnail}
                            alt={`Episode ${ep.episodeNumber}: ${ep.title}`}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              const img = e.currentTarget;
                              const fallback = anime.fallbackCoverImage || anime.posterImage;
                              if (fallback && img.src !== fallback) {
                                img.src = fallback;
                              }
                            }}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover/ep:scale-[1.03]"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                          <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-xs font-mono tabular-nums text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                            <span>Episode {ep.episodeNumber}</span>
                            <span>{formatDuration(ep.durationSeconds)}</span>
                          </div>
                          {pct > 0 && (
                            <div className="absolute inset-x-0 bottom-0 h-1 bg-white/15">
                              <div className="h-full bg-madder-500" style={{ width: `${pct}%` }} />
                            </div>
                          )}
                        </button>

                        <div className="pt-2.5 space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => onNavigate(`/watch/${anime.slug}/${ep.id}`)}
                              className="p-0 bg-transparent border-0 text-left font-display text-base font-semibold text-white hover:text-madder-300 transition-colors leading-snug cursor-pointer"
                            >
                              {ep.title}
                            </button>
                            {prog?.completed && (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-madder-400 shrink-0">
                                <Check className="w-3.5 h-3.5" />
                                <span>Watched</span>
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 line-clamp-2 leading-relaxed">
                            {ep.description}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono text-slate-500">{ep.airedDate}</span>
                        <div className="flex items-center gap-4">
                          <button
                            type="button"
                            onClick={() => void handleDownloadEpisode(ep)}
                            title={
                              activeOffline
                                ? 'Cancel offline download'
                                : isSavedOffline
                                  ? 'Saved offline — open Downloads'
                                  : 'Save episode offline to device'
                            }
                            className={`inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                              isSavedOffline
                                ? 'text-emerald-400 hover:text-emerald-300'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {activeOffline ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                                <span>
                                  {(() => {
                                    const epMb = formatMbSize(
                                      activeOffline.estimatedTotalBytes ||
                                        resolveEpisodeBytes(ep, activeOffline.quality || '720p')
                                    );
                                    if (activeOffline.phase === 'preparing') {
                                      return `Preparing · ${epMb}...`;
                                    }
                                    if (activeOffline.phase === 'paused') {
                                      return `Paused (${epMb}) · ${activeOffline.progress}%`;
                                    }
                                    return `Downloading ${epMb} · ${activeOffline.progress}%`;
                                  })()}
                                </span>
                              </>
                            ) : isSavedOffline ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>Saved</span>
                              </>
                            ) : (
                              <>
                                <Download className="w-3.5 h-3.5" />
                                <span>{formatMbSize(resolveEpisodeBytes(ep, '720p'))}</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => onNavigate(`/watch/${anime.slug}/${ep.id}`)}
                            className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            <span>
                              {prog && !prog.completed && prog.positionSeconds > 0
                                ? 'Resume Watching'
                                : 'Watch Episode'}
                            </span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Community Ratings & Reviews */}
        <section className="space-y-6" aria-label="Community ratings and reviews">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-emerald-400/15 pb-4">
            <div>
              <h2 className="font-display text-2xl font-semibold text-white">
                Community Ratings & Reviews
              </h2>
              <p className="text-xs sm:text-sm text-slate-400 mt-1 font-mono tabular-nums">
                {ratingStats.averageRating.toFixed(1)} / 10 average across{' '}
                {ratingStats.totalCount.toLocaleString()} ratings · {reviews.length} written{' '}
                {reviews.length === 1 ? 'review' : 'reviews'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="review-sort" className="text-xs text-slate-400">
                Sort:
              </label>
              <select
                id="review-sort"
                value={reviewSort}
                onChange={(e) => setReviewSort(e.target.value as 'newest' | 'highest')}
                className="px-0 py-1 rounded-none bg-transparent border-0 text-xs font-medium text-white focus:outline-none cursor-pointer"
              >
                <option value="newest" className="bg-[#082117]">Newest First</option>
                <option value="highest" className="bg-[#082117]">Highest Rated</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Write / Edit Review Form */}
            <div className="lg:col-span-5 space-y-4">
              {!firebaseUser ? (
                <div className="space-y-3">
                  <h3 className="font-display text-lg font-semibold text-white">
                    Share Your Rating
                  </h3>
                  <p className="text-sm text-slate-400">
                    Sign in to rate {anime.title} from 1 to 10 and publish your review to the community.
                  </p>
                  <button
                    type="button"
                    onClick={() => onNavigate('/login')}
                    className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                  >
                    Sign In to Review
                  </button>
                </div>
              ) : myReview && !isEditingReview ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-lg font-semibold text-white">Your Review</h3>
                    <span className="font-mono tabular-nums text-sm font-semibold text-sky-300">
                      {myReview.rating} / 10 ★
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-white">{myReview.title}</p>
                  <p className="text-sm text-slate-300 leading-relaxed">{myReview.body}</p>
                  <div className="flex items-center gap-4 pt-2">
                    <button
                      type="button"
                      onClick={() => setIsEditingReview(true)}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium text-madder-400 hover:text-madder-300 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit Review</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteReview}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium text-amber-400 hover:text-amber-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmitReview} className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-lg font-semibold text-white">
                      {myReview ? 'Edit Your Review' : `Rate & Review ${anime.title}`}
                    </h3>
                    {isEditingReview && (
                      <button
                        type="button"
                        onClick={() => setIsEditingReview(false)}
                        className="p-0 bg-transparent border-0 text-xs text-slate-400 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                  </div>

                  <div>
                    <span className="block text-xs text-slate-400 mb-2">
                      Your Score (1–10):{' '}
                      <strong className="text-sky-300 font-mono tabular-nums">
                        {reviewRating}/10
                      </strong>
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => setReviewRating(num)}
                          className={`p-0 bg-transparent border-0 text-xs font-mono tabular-nums font-semibold transition-colors cursor-pointer ${
                            reviewRating === num
                              ? 'text-madder-400 underline underline-offset-4'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {num}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="review-title" className="block text-xs text-slate-400 mb-1.5">
                      Headline
                    </label>
                    <input
                      id="review-title"
                      type="text"
                      value={reviewTitle}
                      onChange={(e) => setReviewTitle(e.target.value)}
                      placeholder="Summarize your impression..."
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
                    />
                  </div>

                  <div>
                    <label htmlFor="review-body" className="block text-xs text-slate-400 mb-1.5">
                      Review (minimum 10 characters)
                    </label>
                    <textarea
                      id="review-body"
                      rows={4}
                      value={reviewBody}
                      onChange={(e) => setReviewBody(e.target.value)}
                      placeholder="Share thoughts on animation, score, pacing, or direction..."
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
                    />
                  </div>

                  {reviewError && (
                    <p className="text-xs text-amber-400">
                      {reviewError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={submittingReview}
                    className="p-0 bg-transparent border-0 disabled:opacity-50 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                  >
                    {submittingReview
                      ? 'Saving...'
                      : myReview
                      ? 'Save Changes'
                      : 'Publish Review'}
                  </button>
                </form>
              )}
            </div>

            {/* Review Feed */}
            <div className="lg:col-span-7 divide-y divide-white/[0.06]">
              {sortedReviews.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="text-sm text-slate-400">
                    No written community reviews yet. Be the first member to review {anime.title}.
                  </p>
                </div>
              ) : (
                sortedReviews.map((rev) => (
                  <article
                    key={rev.id}
                    className="py-5 first:pt-0 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {rev.authorPhoto ? (
                          <img
                            src={rev.authorPhoto}
                            alt={rev.authorName}
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-full object-cover shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-madder-600/30 text-madder-200 flex items-center justify-center text-xs font-semibold shrink-0">
                            {rev.authorName.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-white truncate">
                            {rev.authorName}
                          </p>
                          <p className="text-xs text-slate-500 font-mono">
                            {new Date(rev.updatedAt).toLocaleDateString()}
                          </p>
                        </div>
                      </div>

                      <div className="inline-flex items-center gap-1 text-sm font-mono tabular-nums font-semibold text-sky-300 shrink-0">
                        <Star className="w-4 h-4 fill-current" />
                        <span>{rev.rating}/10</span>
                      </div>
                    </div>

                    <h3 className="font-display text-base font-semibold text-white">{rev.title}</h3>
                    <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line">
                      {rev.body}
                    </p>
                  </article>
                ))
              )}
            </div>
          </div>
        </section>

        {/* Similar Anime */}
        {similarAnime.length > 0 && (
          <HorizontalRail
            title="Similar Anime"
            subtitle={`More series and films like ${anime.title}`}
            items={similarAnime}
            onOpenDetails={(a) => onNavigate(`/anime/${a.slug}`)}
            onQuickPlay={(a) => {
              const ep = a.seasons[0]?.episodes[0];
              onNavigate(ep ? `/watch/${a.slug}/${ep.id}` : `/anime/${a.slug}`);
            }}
          />
        )}
      </div>
    </main>
  );
}
