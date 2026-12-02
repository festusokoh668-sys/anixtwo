import React, { useEffect, useMemo, useState } from 'react';
import { LayoutGrid, List, Loader2, Play, RotateCcw, Search } from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import type {
  AiringStatus,
  Anime,
  AnimeType,
  AudioFilter,
  BrowseFilters,
  DiscoverCategoryTab,
  SortOption,
} from '../types/anime';
import {
  mapAniListMediaToAnime,
  mergeAnimeSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { fetchAniListJson } from '../utils/anilistClientCache';
import {
  DEFAULT_BROWSE_FILTERS,
  filterAndSortAnime,
  getSearchSuggestions,
} from '../utils/catalogLogic';
import { AnimePosterCard } from '../components/AnimePosterCard';
import { MediaCategorySwitcher } from '../components/MediaCategorySwitcher';

interface BrowsePageProps {
  mode?: 'discover' | 'browse' | 'movies' | 'series' | 'genres';
  initialSearch?: string;
  onNavigate: (path: string) => void;
}

const PAGE_SIZE = 12;

const DISCOVER_TABS: Array<{ id: DiscoverCategoryTab; label: string }> = [
  { id: 'all', label: 'All Anime' },
  { id: 'trending', label: 'Trending' },
  { id: 'popular', label: 'Popular' },
  { id: 'latest', label: 'Latest Releases' },
  { id: 'completed', label: 'Completed' },
  { id: 'dubbed', label: 'English Dub' },
  { id: 'classics', label: 'Classic Anime' },
  { id: 'hidden_gems', label: 'Hidden Gems' },
  { id: 'movies', label: 'Anime Movies' },
  { id: 'series', label: 'Anime Series' },
  { id: 'top_rated', label: 'Top Rated' },
  { id: 'most_watched', label: 'Most Watched' },
  { id: 'upcoming', label: 'Upcoming' },
];

export function BrowsePage({ mode = 'discover', initialSearch = '', onNavigate }: BrowsePageProps) {
  const { catalog, activeGenres, addRecentSearch, cacheExternalAnime } = useLibrary();

  const resolveInitialCategoryTab = (params: URLSearchParams): DiscoverCategoryTab => {
    const tabParam = params.get('tab') as DiscoverCategoryTab | null;
    if (tabParam && DISCOVER_TABS.some((t) => t.id === tabParam)) return tabParam;
    if (mode === 'movies') return 'movies';
    if (mode === 'series') return 'series';
    return 'all';
  };

  const [filters, setFilters] = useState<BrowseFilters>(() => {
    const params = new URLSearchParams(initialSearch);
    const catTab = resolveInitialCategoryTab(params);
    return {
      ...DEFAULT_BROWSE_FILTERS,
      query: params.get('q') || '',
      genre: params.get('genre') || 'All',
      sortBy: (params.get('sort') as SortOption) || 'popular',
      type:
        mode === 'movies'
          ? 'Movie'
          : mode === 'series'
          ? 'series'
          : ((params.get('type') as AnimeType | 'series' | 'all') || 'all'),
      airingStatus: (params.get('status') as AiringStatus | 'all') || 'all',
      audioFilter: (params.get('audio') as AudioFilter) || 'all',
      categoryTab: catTab,
    };
  });

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [page, setPage] = useState(1);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const [liveAniListItems, setLiveAniListItems] = useState<Anime[]>([]);
  const [anilistPage, setAnilistPage] = useState(1);
  const [anilistHasNext, setAnilistHasNext] = useState(false);
  const [loadingAniList, setLoadingAniList] = useState(false);
  const [anilistNotice, setAnilistNotice] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(initialSearch);
    const catTab = resolveInitialCategoryTab(params);
    setFilters((prev) => ({
      ...prev,
      query: params.get('q') ?? (mode === 'genres' ? prev.query : ''),
      genre: params.get('genre') ?? (mode === 'genres' ? prev.genre : 'All'),
      type:
        mode === 'movies'
          ? 'Movie'
          : mode === 'series'
          ? 'series'
          : ((params.get('type') as AnimeType | 'series' | 'all') || 'all'),
      airingStatus: (params.get('status') as AiringStatus | 'all') || 'all',
      audioFilter: (params.get('audio') as AudioFilter) || 'all',
      sortBy: (params.get('sort') as SortOption) || 'popular',
      categoryTab: catTab,
    }));
    setPage(1);
    setAnilistPage(1);
  }, [mode, initialSearch]);

  // Fetch live AniList discovery / filtered results when querying or browsing categories/genres
  useEffect(() => {
    if (filters.audioFilter === 'dub') {
      setLiveAniListItems([]);
      setAnilistHasNext(false);
      setAnilistNotice(null);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoadingAniList(true);
      setAnilistNotice(null);
      try {
        const sp = new URLSearchParams({
          type: 'ANIME',
          discover: '1',
          page: String(anilistPage),
          perPage: '18',
        });
        if (filters.query.trim()) sp.set('q', filters.query.trim());
        if (filters.genre && filters.genre !== 'All') sp.set('genre', filters.genre);

        const formatMap: Record<string, string> = {
          Movie: 'MOVIE',
          'TV Series': 'TV',
          OVA: 'OVA',
          series: 'TV',
        };
        const mappedFormat = formatMap[filters.type];
        if (mappedFormat) sp.set('format', mappedFormat);

        const statusMap: Record<string, string> = {
          'Currently Airing': 'RELEASING',
          'Finished Airing': 'FINISHED',
          Upcoming: 'NOT_YET_RELEASED',
        };
        const mappedStatus =
          statusMap[filters.airingStatus] ||
          (filters.categoryTab === 'upcoming'
            ? 'NOT_YET_RELEASED'
            : filters.categoryTab === 'completed'
            ? 'FINISHED'
            : '');
        if (mappedStatus) sp.set('status', mappedStatus);

        if (filters.year !== 'All' && filters.year !== 'Classic') {
          sp.set('year', filters.year);
        }

        let sortParam = 'POPULARITY_DESC';
        if (filters.categoryTab === 'trending') sortParam = 'TRENDING_DESC';
        else if (filters.categoryTab === 'top_rated' || filters.sortBy === 'rating')
          sortParam = 'SCORE_DESC';
        else if (filters.categoryTab === 'latest' || filters.sortBy === 'newest')
          sortParam = 'START_DATE_DESC';
        else if (filters.sortBy === 'most_watched') sortParam = 'FAVOURITES_DESC';
        sp.set('sort', sortParam);

        const result = await fetchAniListJson<{
          results?: AniListMediaResult[];
          pageInfo?: { hasNextPage?: boolean };
        }>(`/api/anilist/search?${sp.toString()}`, { signal: controller.signal });

        if (controller.signal.aborted) return;

        if (!result.ok || !result.data) {
          setAnilistNotice(
            result.error || 'Showing available library titles while catalog reconnects.'
          );
          return;
        }

        const mapped = (result.data.results || []).map(mapAniListMediaToAnime);
        cacheExternalAnime(mapped);
        setLiveAniListItems((prev) =>
          anilistPage > 1 ? mergeAnimeSearchResults(prev, mapped) : mapped
        );
        setAnilistHasNext(Boolean(result.data.pageInfo?.hasNextPage));
      } catch {
        // Ignore transient abort errors
      } finally {
        if (!controller.signal.aborted) {
          setLoadingAniList(false);
        }
      }
    }, 260);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    filters.query,
    filters.genre,
    filters.type,
    filters.airingStatus,
    filters.audioFilter,
    filters.year,
    filters.sortBy,
    filters.categoryTab,
    anilistPage,
    cacheExternalAnime,
  ]);

  const curatedFiltered = useMemo(() => filterAndSortAnime(catalog, filters), [catalog, filters]);
  const liveFiltered = useMemo(() => {
    if (liveAniListItems.length === 0) return [];
    return liveAniListItems.filter((item) => {
      if (filters.minRating > 0 && item.communityRating < filters.minRating) return false;
      if (filters.year === 'Classic' && item.releaseYear >= 2020) return false;
      return true;
    });
  }, [liveAniListItems, filters.minRating, filters.year]);

  const filtered = useMemo(
    () => mergeAnimeSearchResults(curatedFiltered, liveFiltered),
    [curatedFiltered, liveFiltered]
  );

  const suggestions = useMemo(
    () =>
      mergeAnimeSearchResults(
        getSearchSuggestions(catalog, filters.query, 5),
        liveAniListItems
      ).slice(0, 6),
    [catalog, filters.query, liveAniListItems]
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = useMemo(
    () => filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filtered, safePage]
  );

  const updateFilter = <K extends keyof BrowseFilters>(key: K, value: BrowseFilters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
    setAnilistPage(1);
  };

  const handleCategoryTabClick = (tabId: DiscoverCategoryTab) => {
    setFilters((prev) => ({
      ...prev,
      categoryTab: tabId,
      type: tabId === 'movies' ? 'Movie' : tabId === 'series' ? 'series' : 'all',
    }));
    setPage(1);
    setAnilistPage(1);
  };

  const handleClearFilters = () => {
    setFilters({
      ...DEFAULT_BROWSE_FILTERS,
      type: mode === 'movies' ? 'Movie' : mode === 'series' ? 'series' : 'all',
      categoryTab: mode === 'movies' ? 'movies' : mode === 'series' ? 'series' : 'all',
    });
    setPage(1);
    setAnilistPage(1);
  };

  const handleOpenDetails = (anime: Anime) => {
    if (filters.query.trim()) addRecentSearch(filters.query.trim());
    onNavigate(`/anime/${anime.slug}`);
  };
  const handleQuickPlay = (anime: Anime) => {
    if (filters.query.trim()) addRecentSearch(filters.query.trim());
    const ep = anime.seasons[0]?.episodes[0];
    onNavigate(ep ? `/watch/${anime.slug}/${ep.id}` : `/anime/${anime.slug}`);
  };

  const pageHeading =
    mode === 'movies'
      ? 'Anime Movies'
      : mode === 'series'
      ? 'Anime Series & OVAs'
      : mode === 'genres'
      ? 'Anime by Genre'
      : 'Discover Anime';

  return (
    <main className="min-h-screen bg-[#04140E] pt-20 sm:pt-24 pb-20 lg:pb-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-6 sm:space-y-8">
        {/* Unified Content Switcher: Anime · Manga · Novels */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <MediaCategorySwitcher active="anime" onNavigate={onNavigate} />
          <span className="text-xs font-medium text-slate-400">
            Unified AniXTwo Library · Switch between Anime, Manga &amp; Novels
          </span>
        </div>

        {/* Header Row */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
              {pageHeading}
            </h1>
            <p className="text-sm text-slate-400 mt-1 flex items-center gap-2">
              <span>
                {filtered.length} Japanese anime {filtered.length === 1 ? 'title' : 'titles'}
              </span>
              {loadingAniList && (
                <span className="inline-flex items-center gap-1 text-xs text-madder-300 font-mono">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Loading library...</span>
                </span>
              )}
            </p>
          </div>

          <div className="flex items-center gap-4">
            <button
              type="button"
              aria-label="Grid view"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
              className={`p-1 bg-transparent border-0 transition-colors cursor-pointer ${
                viewMode === 'grid'
                  ? 'text-madder-400'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="List view"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              className={`p-1 bg-transparent border-0 transition-colors cursor-pointer ${
                viewMode === 'list'
                  ? 'text-madder-400'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Discovery Category Bar */}
        <div
          className="flex items-center gap-x-5 gap-y-2 overflow-x-auto scrollbar-hide pb-1"
          role="tablist"
          aria-label="Discover anime categories"
        >
          {DISCOVER_TABS.map((tab) => {
            const active = (filters.categoryTab || 'all') === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleCategoryTabClick(tab.id)}
                className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'border-madder-500 text-madder-400'
                    : 'border-transparent text-slate-300 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Search & Multi-Criteria Filter Controls */}
        <section className="space-y-4">
          {/* Search Input with Live Suggestions */}
          <div className="relative">
            <Search className="w-4 h-4 text-madder-400 absolute left-0 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={filters.query}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => window.setTimeout(() => setShowSuggestions(false), 180)}
              onChange={(e) => {
                updateFilter('query', e.target.value);
                setShowSuggestions(true);
              }}
              placeholder="Search by anime title, Japanese alternative title, or studio..."
              aria-label="Search anime titles"
              className="w-full pl-6 pr-4 py-2 rounded-none bg-transparent border-0 text-sm text-white placeholder:text-slate-400 focus:outline-none"
            />

            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 mt-2 bg-[#04140E]/95 backdrop-blur-md divide-y divide-white/[0.06] z-30">
                <div className="py-2 text-xs font-medium text-slate-400">
                  Instant Title Suggestions
                </div>
                {suggestions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onMouseDown={() => handleOpenDetails(item)}
                    className="w-full flex items-center justify-between gap-3 py-2.5 bg-transparent border-0 hover:text-madder-300 text-left transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={item.posterImage || item.fallbackPosterImage || ''}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (item.fallbackPosterImage && img.src !== item.fallbackPosterImage) {
                            img.src = item.fallbackPosterImage;
                          } else {
                            img.style.display = 'none';
                          }
                        }}
                        className="w-8 h-11 rounded object-cover shrink-0 bg-[#0C2E20]"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-white truncate">{item.title}</p>
                        <p className="text-xs text-slate-400 truncate">{item.alternativeTitle}</p>
                      </div>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-amber-300 shrink-0">
                      {item.communityRating.toFixed(1)} ★
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Genre Filter Tabs */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label="Filter by genre">
            {activeGenres.map((genre) => {
              const active = filters.genre === genre;
              return (
                <button
                  key={genre}
                  type="button"
                  onClick={() => updateFilter('genre', genre)}
                  className={`p-0 bg-transparent border-0 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'text-madder-400 underline underline-offset-4'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {genre}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={handleClearFilters}
              className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-madder-400 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Filters</span>
            </button>
          </div>
        </section>

        {anilistNotice && (
          <div
            role="status"
            className="text-xs text-amber-300"
          >
            {anilistNotice}
          </div>
        )}

        {/* Results */}
        {paginated.length === 0 ? (
          <div className="py-12 text-center space-y-3">
            <h2 className="font-display text-xl font-semibold text-white">No matching anime found</h2>
            <p className="text-sm text-slate-400 max-w-md mx-auto">
              Try adjusting your search keywords or resetting the active category, genre, year, or rating filters.
            </p>
            <button
              type="button"
              onClick={handleClearFilters}
              className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
            >
              Reset All Filters
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5 sm:gap-5">
            {paginated.map((anime) => (
              <AnimePosterCard
                key={anime.id}
                anime={anime}
                onOpenDetails={handleOpenDetails}
                onQuickPlay={handleQuickPlay}
              />
            ))}
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {paginated.map((anime) => (
              <article
                key={anime.id}
                className="flex flex-col sm:flex-row items-start sm:items-center gap-4 py-4"
              >
                <img
                  src={anime.posterImage || anime.fallbackPosterImage || ''}
                  alt={anime.title}
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (anime.fallbackPosterImage && img.src !== anime.fallbackPosterImage) {
                      img.src = anime.fallbackPosterImage;
                    } else {
                      img.style.visibility = 'hidden';
                    }
                  }}
                  className="w-20 h-28 rounded-lg object-cover shrink-0 bg-[#0C2E20]"
                />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <button
                      type="button"
                      onClick={() => handleOpenDetails(anime)}
                      className="p-0 bg-transparent border-0 font-display text-lg font-semibold text-white hover:text-madder-300 text-left cursor-pointer"
                    >
                      {anime.title}
                    </button>
                    <span className="text-xs text-slate-400">{anime.alternativeTitle}</span>
                  </div>
                  <p className="text-xs text-slate-400 font-mono tabular-nums">
                    {anime.releaseYear} · {anime.type} · {anime.airingStatus} ·{' '}
                    {anime.communityRating.toFixed(1)} ★ · {anime.genres.join(' / ')}
                  </p>
                  <p className="text-sm text-slate-300 line-clamp-2">{anime.synopsis}</p>
                </div>
                <div className="flex items-center gap-4 shrink-0 self-end sm:self-center">
                  <button
                    type="button"
                    onClick={() => handleQuickPlay(anime)}
                    className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Watch</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenDetails(anime)}
                    className="p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
                  >
                    Details
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}

        {/* Pagination */}
        {filtered.length > 0 && (
          <div className="space-y-4 pt-2">
            <p className="text-center text-xs font-mono text-slate-400 tabular-nums">
              Showing {(safePage - 1) * PAGE_SIZE + 1}–
              {Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length} anime titles
            </p>
            {totalPages > 1 && (
              <nav
                aria-label="Catalog pagination"
                className="flex flex-wrap items-center justify-center gap-4"
              >
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="p-0 bg-transparent border-0 text-sm text-slate-300 disabled:opacity-40 hover:text-white cursor-pointer"
                >
                  Previous
                </button>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPage(p)}
                    aria-current={p === safePage ? 'page' : undefined}
                    className={`p-0 bg-transparent border-0 text-sm font-mono tabular-nums transition-colors cursor-pointer ${
                      p === safePage
                        ? 'text-madder-400 font-semibold underline underline-offset-4'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="p-0 bg-transparent border-0 text-sm text-slate-300 disabled:opacity-40 hover:text-white cursor-pointer"
                >
                  Next
                </button>
              </nav>
            )}
          </div>
        )}

        {anilistHasNext && safePage >= totalPages && (
          <div className="flex justify-center pt-2">
            <button
              type="button"
              disabled={loadingAniList}
              onClick={() => setAnilistPage((p) => p + 1)}
              className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {loadingAniList && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Load More Anime</span>
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
