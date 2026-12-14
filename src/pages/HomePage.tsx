import React, { useMemo } from 'react';
import { useLibrary } from '../context/LibraryContext';
import type { Anime } from '../types/anime';
import {
  getCatalogByDiscoverTab,
  getContinueWatchingItems,
  getPersonalizedRecommendations,
} from '../utils/catalogLogic';
import { HeroBanner } from '../components/HeroBanner';
import { ContinueWatchingRail } from '../components/ContinueWatchingRail';
import { HorizontalRail } from '../components/HorizontalRail';

interface HomePageProps {
  onNavigate: (path: string) => void;
}

export function HomePage({ onNavigate }: HomePageProps) {
  const {
    catalog,
    allKnownAnime,
    heroFeaturedAnime,
    watchHistory,
    watchlist,
    fetchOrGetAnimeBySlug,
  } = useLibrary();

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
  const animeMovies = useMemo(() => getCatalogByDiscoverTab(catalog, 'movies'), [catalog]);
  const animeSeries = useMemo(() => getCatalogByDiscoverTab(catalog, 'series'), [catalog]);
  const currentlyAiring = useMemo(
    () => catalog.filter((a) => a.airingStatus === 'Currently Airing'),
    [catalog]
  );
  const completedAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'completed'), [catalog]);
  const classicAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'classics'), [catalog]);
  const hiddenGems = useMemo(() => getCatalogByDiscoverTab(catalog, 'hidden_gems'), [catalog]);
  const dubbedAnime = useMemo(() => getCatalogByDiscoverTab(catalog, 'dubbed'), [catalog]);

  return (
    <main className="min-h-screen bg-[#050706] overflow-x-clip">
      <HeroBanner
        featured={heroFeaturedAnime}
        onWatch={handleOpenDetails}
        onDetails={handleOpenDetails}
      />

      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 space-y-4 sm:space-y-7 pt-3 sm:pt-5 pb-6">

        {/* 1. Trending Anime */}
        <HorizontalRail
          title="Trending Anime"
          items={trendingAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=trending')}
          homepageMode
        />

        {/* 2. Popular Anime */}
        <HorizontalRail
          title="Popular Anime"
          items={popularAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=popular')}
          homepageMode
        />

        {/* 3. Recently Added */}
        <HorizontalRail
          title="Recently Added"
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
          onViewAll={() => onNavigate('/profile')}
        />

        {/* 5. Recommended For You (Personalized from Watch History & Watchlist) */}
        <HorizontalRail
          title="Recommended For You"
          items={personalizedRecs.items}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?sort=rating')}
          homepageMode
        />

        {/* 6. Top Rated Anime */}
        <HorizontalRail
          title="Top Rated Anime"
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
          title="Currently Airing"
          items={currentlyAiring}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?status=Currently+Airing')}
          homepageMode
        />

        {/* 9. Completed Anime */}
        <HorizontalRail
          title="Completed Anime"
          items={completedAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=completed')}
          homepageMode
        />

        {/* 10. Anime Series */}
        <HorizontalRail
          title="Anime Series"
          items={animeSeries}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/series')}
          homepageMode
        />

        {/* 11. Anime Movies */}
        <HorizontalRail
          title="Anime Movies"
          items={animeMovies}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/movies')}
          homepageMode
        />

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
          title="Action Anime"
          items={byGenres(['Action'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Action')}
          homepageMode
        />

        {/* 14. Romance Anime */}
        <HorizontalRail
          title="Romance Anime"
          items={byGenres(['Romance'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Romance')}
          homepageMode
        />

        {/* 15. Adventure Anime */}
        <HorizontalRail
          title="Adventure Anime"
          items={byGenres(['Adventure'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Adventure')}
          homepageMode
        />

        {/* 16. Fantasy Anime */}
        <HorizontalRail
          title="Fantasy Anime"
          items={byGenres(['Fantasy', 'Supernatural'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Fantasy')}
          homepageMode
        />

        {/* 17. Comedy Anime */}
        <HorizontalRail
          title="Comedy Anime"
          items={byGenres(['Comedy'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Comedy')}
          homepageMode
        />

        {/* 18. Thriller and Mystery */}
        <HorizontalRail
          title="Thriller and Mystery"
          items={byGenres(['Thriller', 'Mystery'])}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?genre=Mystery')}
          homepageMode
        />

        {/* 19. Classic Anime */}
        <HorizontalRail
          title="Classic Anime"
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
          title="English Dubbed Anime"
          items={dubbedAnime}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover?tab=dubbed')}
          homepageMode
        />
      </div>
    </main>
  );
}
