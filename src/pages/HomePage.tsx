import React, { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { useNovel } from '../context/NovelContext';
import type { Anime } from '../types/anime';
import type { LightNovel } from '../types/novel';
import {
  buildHomeAllVideosList,
  getCatalogByDiscoverTab,
  getContinueWatchingItems,
  getPersonalizedRecommendations,
} from '../utils/catalogLogic';
import {
  mapAniListMediaToAnime,
  mergeAnimeSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { fetchAniListJson } from '../utils/anilistClientCache';
import { HeroBanner } from '../components/HeroBanner';
import { ContinueWatchingRail } from '../components/ContinueWatchingRail';
import { HorizontalRail } from '../components/HorizontalRail';
import { AnimePosterCard } from '../components/AnimePosterCard';

interface HomePageProps {
  onNavigate: (path: string) => void;
}

function NovelRailCard({
  novel,
  onOpen,
}: {
  novel: LightNovel;
  onOpen: (novel: LightNovel) => void;
}) {
  const [imgError, setImgError] = useState(false);
  const briefGenres = novel.genres.slice(0, 2).join(', ');
  const subLabel =
    novel.volumesCount > 0
      ? `${novel.volumesCount} ${novel.volumesCount === 1 ? 'Vol' : 'Vols'}${briefGenres ? ` · ${briefGenres}` : ''}`
      : `${novel.releaseYear}${briefGenres ? ` · ${briefGenres}` : ''}`;

  return (
    <article className="group flex flex-col shrink-0 w-[calc((100%-1rem)/3)] min-w-[92px] sm:w-[152px] lg:w-[172px]">
      <div className="relative aspect-[3/4] w-full rounded-lg overflow-hidden bg-white/[0.03] border border-white/[0.04] transition-all duration-200 lg:group-hover:-translate-y-0.5 lg:group-hover:border-white/[0.14]">
        {!imgError && novel.coverUrl ? (
          <img
            src={novel.coverUrl}
            alt={novel.title}
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover transition-transform duration-300 lg:group-hover:scale-[1.04]"
          />
        ) : (
          <div className="w-full h-full bg-white/[0.04] flex flex-col items-center justify-center p-3 text-center">
            <span className="font-display text-xs sm:text-sm font-semibold text-[#E5E7EB]">
              {novel.title}
            </span>
          </div>
        )}
        <button
          type="button"
          aria-label={`Read ${novel.title}`}
          onClick={() => onOpen(novel)}
          className="absolute inset-0 w-full h-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500"
        />
        <div className="pointer-events-none absolute top-1.5 inset-x-1.5 sm:top-2.5 sm:inset-x-2.5 flex items-start justify-between gap-1 z-10">
          <span
            className={`p-0 bg-transparent border-0 text-[8.5px] sm:text-[10px] font-bold tracking-wider uppercase truncate drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] ${
              novel.status === 'Ongoing' ? 'text-madder-400' : 'text-slate-100'
            }`}
          >
            {novel.status}
          </span>
        </div>
      </div>

      <div className="pt-1.5 sm:pt-2.5 space-y-0.5 sm:space-y-1">
        <button
          type="button"
          onClick={() => onOpen(novel)}
          className="text-left w-full font-display text-xs sm:text-[14px] font-semibold text-[#F2FAF6] hover:text-madder-300 transition-colors line-clamp-1 cursor-pointer"
        >
          {novel.title}
        </button>
        <p className="text-[10px] sm:text-xs text-[#98B5A8] font-mono tabular-nums truncate">
          {subLabel}
        </p>
      </div>
    </article>
  );
}

export function HomePage({ onNavigate }: HomePageProps) {
  const {
    catalog,
    allKnownAnime,
    heroFeaturedAnime,
    watchHistory,
    watchlist,
    deleteAnimeWatchHistory,
    fetchOrGetAnimeBySlug,
    cacheExternalAnime,
  } = useLibrary();
  const { novelCatalog } = useNovel();

  const [liveDiscoverPage, setLiveDiscoverPage] = useState(1);
  const [liveDiscoverVideos, setLiveDiscoverVideos] = useState<Anime[]>([]);
  const [hasMoreLiveVideos, setHasMoreLiveVideos] = useState(false);
  const [loadingLiveVideos, setLoadingLiveVideos] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoadingLiveVideos(true);

    const sp = new URLSearchParams({
      type: 'ANIME',
      discover: '1',
      page: String(liveDiscoverPage),
      perPage: '24',
      sort: 'POPULARITY_DESC',
    });

    void fetchAniListJson<{
      results?: AniListMediaResult[];
      pageInfo?: { hasNextPage?: boolean };
    }>(`/api/anilist/search?${sp.toString()}`, { signal: controller.signal })
      .then((result) => {
        if (!active || controller.signal.aborted || !result.ok || !result.data) return;
        const mapped = (result.data.results || []).map(mapAniListMediaToAnime);
        if (mapped.length > 0) {
          cacheExternalAnime(mapped);
          setLiveDiscoverVideos((prev) =>
            liveDiscoverPage > 1 ? mergeAnimeSearchResults(prev, mapped) : mapped
          );
        }
        setHasMoreLiveVideos(Boolean(result.data.pageInfo?.hasNextPage));
      })
      .catch(() => {
        // Non-fatal fallback to curated catalog
      })
      .finally(() => {
        if (active && !controller.signal.aborted) {
          setLoadingLiveVideos(false);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [liveDiscoverPage, cacheExternalAnime]);

  const attemptedAnimeHydrationRef = React.useRef<Set<string>>(new Set());

  React.useEffect(() => {
    const knownIds = new Set(allKnownAnime.map((a) => a.id));
    for (const h of watchHistory) {
      if (
        !knownIds.has(h.animeId) &&
        h.animeId.startsWith('anilist-') &&
        !attemptedAnimeHydrationRef.current.has(h.animeId)
      ) {
        attemptedAnimeHydrationRef.current.add(h.animeId);
        void fetchOrGetAnimeBySlug(h.animeId);
      }
    }
  }, [watchHistory, allKnownAnime, fetchOrGetAnimeBySlug]);

  const continueWatching = useMemo(
    () => getContinueWatchingItems(watchHistory, allKnownAnime, { includeCompleted: true }),
    [watchHistory, allKnownAnime]
  );

  const personalizedRecs = useMemo(
    () => getPersonalizedRecommendations(catalog, watchHistory, watchlist, 10),
    [catalog, watchHistory, watchlist]
  );


  const handleOpenDetails = (anime: Anime) => {
    onNavigate(`/anime/${anime.slug}`);
  };

  const handleQuickPlay = (anime: Anime) => {
    const firstEp = anime.seasons[0]?.episodes[0];
    if (firstEp) {
      onNavigate(`/watch/${anime.slug}/${firstEp.id}`);
    } else {
      onNavigate(`/anime/${anime.slug}`);
    }
  };

  const byCollection = (tag: Anime['collections'][number]) =>
    catalog.filter((a) => a.collections.includes(tag));

  const byGenres = (genres: string[]) =>
    catalog.filter((a) =>
      a.genres.some((g) => genres.some((target) => target.toLowerCase() === g.toLowerCase()))
    );

  const trendingAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'trending'), [catalog]);
  const popularAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'popular'), [catalog]);
  const recentlyAdded = useMemo(() => getCatalogByDiscoverTab(catalog, 'latest'), [catalog]);
  const topRatedAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'top_rated'), [catalog]);
  const mostWatchedAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'most_watched'), [catalog]);
  const animeSeries = useMemo(() => getCatalogByDiscoverTab(catalog, 'series'), [catalog]);
  const currentlyAiring = useMemo(
    () => catalog.filter((a) => a.airingStatus === 'Currently Airing'),
    [catalog]
  );
  const completedAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'completed'), [catalog]);
  const classicAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'classics'), [catalog]);
  const hiddenGems = useMemo(() => getCatalogByDiscoverTab(catalog, 'hidden_gems'), [catalog]);
  const dubbedAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'dubbed'), [catalog]);
  const allVideos = useMemo(
    () => buildHomeAllVideosList(catalog, liveDiscoverVideos),
    [catalog, liveDiscoverVideos]
  );

  return (
    <main className="min-h-screen bg-transparent overflow-x-clip">
      <HeroBanner
        featured={heroFeaturedAnime}
        onWatch={handleOpenDetails}
        onDetails={handleOpenDetails}
      />

      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 space-y-4 sm:space-y-6 pt-3 sm:pt-4 pb-18 lg:pb-10">

        {/* 1. Trending Anime */}
        <HorizontalRail
          title="Trending"
          items={trendingAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=trending')}
          homepageMode
        />

        {/* 2. Popular Anime */}
        <HorizontalRail
          title="Popular"
          items={popularAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=popular')}
          homepageMode
        />

        {/* 3. Recently Added */}
        <HorizontalRail
          title="Latest"
          items={recentlyAdded}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=latest')}
          homepageMode
        />

        {/* 4. Continue Watching */}
        <ContinueWatchingRail
          items={continueWatching}
          onResume={(slug, episodeId) => onNavigate(`/watch/${slug}/${episodeId}`)}
          onRemove={(animeId) => deleteAnimeWatchHistory(animeId)}
          onViewAll={() => onNavigate('/profile')}
        />

        {/* 5. Recommended For You (Personalized from Watch History & Watchlist) */}
        <HorizontalRail
          title="Recommended"
          items={personalizedRecs.items}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?sort=rating')}
          homepageMode
        />

        {/* 6. Top Rated Anime */}
        <HorizontalRail
          title="Top Rated"
          items={topRatedAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=top_rated')}
          homepageMode
        />

        {/* 7. New Episodes */}
        <HorizontalRail
          title="New Episodes"
          items={byCollection('new_episodes')}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=latest')}
          homepageMode
        />

        {/* 8. Currently Airing */}
        <HorizontalRail
          title="Airing"
          items={currentlyAiring}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?status=Currently+Airing')}
          homepageMode
        />

        {/* 9. Completed Anime */}
        <HorizontalRail
          title="Completed"
          items={completedAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=completed')}
          homepageMode
        />

        {/* 10. Anime Series */}
        <HorizontalRail
          title="Series"
          items={animeSeries}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/series')}
          homepageMode
        />

        {/* 11. Light Novels */}
        {novelCatalog.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-end justify-between gap-4">
              <div className="min-w-0">
                <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F2FAF6] truncate">
                  Novels
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('/novels')}
                className="text-xs sm:text-sm font-medium text-[#98B5A8] hover:text-madder-400 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                View All
              </button>
            </div>
            <div className="flex items-start gap-2 sm:gap-3 overflow-x-auto scrollbar-hide pb-1">
              {novelCatalog.map((novel) => (
                <NovelRailCard
                  key={novel.id}
                  novel={novel}
                  onOpen={(n) => onNavigate(`/novel/${n.slug}`)}
                />
              ))}
            </div>
          </section>
        )}

        {/* 12. Most Watched */}
        <HorizontalRail
          title="Most Watched"
          items={mostWatchedAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=most_watched')}
          homepageMode
        />

        {/* 13. Action Anime */}
        <HorizontalRail
          title="Action"
          items={byGenres(['Action'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Action')}
          homepageMode
        />

        {/* 14. Romance Anime */}
        <HorizontalRail
          title="Romance"
          items={byGenres(['Romance'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Romance')}
          homepageMode
        />

        {/* 15. Adventure Anime */}
        <HorizontalRail
          title="Adventure"
          items={byGenres(['Adventure'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Adventure')}
          homepageMode
        />

        {/* 16. Fantasy Anime */}
        <HorizontalRail
          title="Fantasy"
          items={byGenres(['Fantasy', 'Supernatural'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Fantasy')}
          homepageMode
        />

        {/* 17. Comedy Anime */}
        <HorizontalRail
          title="Comedy"
          items={byGenres(['Comedy'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Comedy')}
          homepageMode
        />

        {/* 18. Thriller and Mystery */}
        <HorizontalRail
          title="Mystery & Thriller"
          items={byGenres(['Thriller', 'Mystery'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Mystery')}
          homepageMode
        />

        {/* 19. Classic Anime */}
        <HorizontalRail
          title="Classics"
          items={classicAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=classics')}
          homepageMode
        />

        {/* 20. Hidden Gems */}
        <HorizontalRail
          title="Hidden Gems"
          items={hiddenGems}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=hidden_gems')}
          homepageMode
        />

        {/* 21. English Dubbed Anime */}
        <HorizontalRail
          title="Dubbed"
          items={dubbedAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=dubbed')}
          homepageMode
        />

        {/* 22. All Videos */}
        {allVideos.length > 0 && (
          <section
            aria-label="All Videos"
            className="pt-4 sm:pt-5 border-t border-white/[0.08] space-y-3"
          >
            <div className="flex items-end justify-between gap-4">
              <div className="min-w-0">
                <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F2FAF6] truncate">
                  All Videos{' '}
                  <span className="text-xs sm:text-sm font-mono font-normal text-[#98B5A8] tabular-nums ml-1">
                    ({allVideos.length})
                  </span>
                </h2>
              </div>

              <button
                type="button"
                onClick={() => onNavigate('/discover')}
                className="text-xs sm:text-sm font-medium text-[#98B5A8] hover:text-madder-400 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                View All
              </button>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2.5 sm:gap-4">
              {allVideos.map((anime) => (
                <AnimePosterCard
                  key={anime.id}
                  anime={anime}
                  onOpenDetails={handleOpenDetails}
                  onQuickPlay={handleQuickPlay}
                  homepageMode
                />
              ))}
            </div>

            {hasMoreLiveVideos && (
              <div className="flex justify-center pt-3">
                <button
                  type="button"
                  disabled={loadingLiveVideos}
                  onClick={() => setLiveDiscoverPage((p) => p + 1)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1C16] hover:bg-[#0F261E] border border-white/[0.1] hover:border-white/[0.22] text-xs sm:text-sm font-semibold text-[#F2FAF6] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {loadingLiveVideos && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                  )}
                  <span>{loadingLiveVideos ? 'Loading...' : 'Load More Videos'}</span>
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
