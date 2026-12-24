import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutGrid, List, Loader2, Play, RotateCcw, Search, X } from 'lucide-react';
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
  appendUnseenPreservingPrefix,
  mapAniListMediaToAnime,
  mergeAnimeSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { pickNonAiImageUrl } from '../utils/animeImageLogic';
import { searchAniListWithFallback } from '../utils/anilistClientCache';
import {
  DEFAULT_BROWSE_FILTERS,
  filterAndSortAnime,
  getSearchSuggestions,
} from '../utils/catalogLogic';
import { AnimePosterCard } from '../components/AnimePosterCard';

interface BrowsePageProps {
  mode?: 'discover' | 'browse' | 'series' | 'genres';
  initialSearch?: string;
  onNavigate: (path: string) => void;
}

const PAGE_SIZE = 48;

const DISCOVER_TABS: Array<{ id: DiscoverCategoryTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'trending', label: 'Trending' },
  { id: 'popular', label: 'Popular' },
  { id: 'latest', label: 'Latest' },
  { id: 'completed', label: 'Completed' },
  { id: 'dubbed', label: 'Dub' },
  { id: 'classics', label: 'Classics' },
  { id: 'hidden_gems', label: 'Hidden Gems' },
  { id: 'series', label: 'Series' },
  { id: 'top_rated', label: 'Top Rated' },
  { id: 'most_watched', label: 'Most Watched' },
  { id: 'upcoming', label: 'Upcoming' },
];

const SECONDARY_DISCOVER_TABS = DISCOVER_TABS.filter((tab) => tab.id !== 'all');

export function BrowsePage({ mode = 'discover', initialSearch = '', onNavigate }: BrowsePageProps) {
  const { catalog, activeGenres, addRecentSearch, cacheExternalAnime } = useLibrary();

  const resolveInitialCategoryTab = (params: URLSearchParams): DiscoverCategoryTab => {
    const tabParam = params.get('tab') as DiscoverCategoryTab | null;
    if (tabParam && DISCOVER_TABS.some((t) => t.id === tabParam)) return tabParam;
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
      type: (params.get('type') as AnimeType | 'series' | 'all') || 'all',
      airingStatus: (params.get('status') as AiringStatus | 'all') || 'all',
      audioFilter: (params.get('audio') as AudioFilter) || 'all',
      categoryTab: catTab,
    };
  });

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [page, setPage] = useState(1);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showSuggestions) return;
    const handleOutside = (e: PointerEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSuggestions(false);
    };
    document.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('keydown', handleKey);
    };
  }, [showSuggestions]);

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
      type: (params.get('type') as AnimeType | 'series' | 'all') || 'all',
      airingStatus: (params.get('status') as AiringStatus | 'all') || 'all',
      audioFilter: (params.get('audio') as AudioFilter) || 'all',
      sortBy: (params.get('sort') as SortOption) || 'popular',
      categoryTab: catTab,
    }));
    setPage(1);
    setAnilistPage(1);
    setLiveAniListItems([]);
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

        const pagesToFetch = anilistPage === 1 ? [1, 2] : [anilistPage + 1];

        const responses = await Promise.all(
          pagesToFetch.map((pageNum) =>
            searchAniListWithFallback<AniListMediaResult>(
              {
                type: 'ANIME',
                discover: true,
                page: pageNum,
                perPage: 24,
                q: filters.query.trim() || undefined,
                genre: filters.genre && filters.genre !== 'All' ? filters.genre : undefined,
                format: mappedFormat || undefined,
                status: mappedStatus || undefined,
                year:
                  filters.year !== 'All' && filters.year !== 'Classic' ? filters.year : undefined,
                sort: sortParam,
              },
              { signal: controller.signal }
            )
          )
        );

        if (controller.signal.aborted) return;

        let combined: Anime[] = [];
        let hasValidResponse = false;
        let lastError: string | undefined;
        let hasNext = false;

        for (const result of responses) {
          if (result.ok && result.data) {
            hasValidResponse = true;
            const mapped = (result.data.results || []).map(mapAniListMediaToAnime);
            combined = mergeAnimeSearchResults(combined, mapped);
            hasNext = Boolean(result.data.pageInfo?.hasNextPage);
          } else if (result.error) {
            lastError = result.error;
          }
        }

        if (!hasValidResponse) {
          setAnilistNotice(
            lastError || 'Showing available library titles while catalog reconnects.'
          );
          return;
        }

        cacheExternalAnime(combined);
        setLiveAniListItems((prev) =>
          anilistPage > 1 ? mergeAnimeSearchResults(prev, combined) : combined
        );
        setAnilistHasNext(hasNext);
      } catch {
        // Ignore transient abort errors
      } finally {
        if (!controller.signal.aborted) {
          setLoadingAniList(false);
        }
      }
    }, 220);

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

  const browseFilterSignature = `${filters.query.trim().toLowerCase()}|${filters.genre}|${filters.type}|${filters.airingStatus}|${filters.audioFilter}|${filters.year}|${filters.minRating}|${filters.sortBy}|${filters.categoryTab || 'all'}`;
  const lockedBrowseRef = useRef<{ sig: string; items: Anime[] }>({ sig: '', items: [] });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = useMemo(() => {
    const prevPrefix =
      lockedBrowseRef.current.sig === browseFilterSignature ? lockedBrowseRef.current.items : [];
    const next = appendUnseenPreservingPrefix(prevPrefix, filtered, safePage * PAGE_SIZE);
    lockedBrowseRef.current = { sig: browseFilterSignature, items: next };
    return next;
  }, [filtered, safePage, browseFilterSignature]);

  const updateFilter = <K extends keyof BrowseFilters>(key: K, value: BrowseFilters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
    setAnilistPage(1);
    setLiveAniListItems([]);
  };

  const genreFilters = useMemo(
    () => activeGenres.filter((g) => g.toLowerCase() !== 'all'),
    [activeGenres]
  );

  const isAllActive =
    filters.genre === 'All' &&
    (filters.categoryTab || 'all') === 'all';

  const handleSelectAll = () => {
    setFilters((prev) => ({
      ...prev,
      categoryTab: 'all',
      type: 'all',
      genre: 'All',
    }));
    setPage(1);
    setAnilistPage(1);
    setLiveAniListItems([]);
  };

  const handleCategoryTabClick = (tabId: DiscoverCategoryTab) => {
    setFilters((prev) => ({
      ...prev,
      categoryTab: tabId,
      type: tabId === 'series' ? 'series' : 'all',
    }));
    setPage(1);
    setAnilistPage(1);
    setLiveAniListItems([]);
  };

  const handleClearFilters = () => {
    setFilters({
      ...DEFAULT_BROWSE_FILTERS,
      type: 'all',
      categoryTab: 'all',
    });
    setPage(1);
    setAnilistPage(1);
    setLiveAniListItems([]);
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

  return (
    <main className="min-h-screen bg-transparent pt-16 sm:pt-20 pb-20 lg:pb-10">
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 space-y-3.5 sm:space-y-4">
        {/* View Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-xl sm:text-2xl font-bold text-white">Series</h1>

          <div className="flex items-center gap-4">
            {loadingAniList && (
              <span className="inline-flex items-center gap-1 text-xs text-madder-300 font-mono">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Loading...</span>
              </span>
            )}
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

        {/* Search Input with Live Suggestions */}
        <section className="space-y-3">
          <div className="relative" ref={searchBoxRef}>
            <Search className="w-4 h-4 text-[#98B5A8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={filters.query}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => window.setTimeout(() => setShowSuggestions(false), 180)}
              onChange={(e) => {
                updateFilter('query', e.target.value);
                setShowSuggestions(true);
              }}
              placeholder="Search anime..."
              aria-label="Search anime titles"
              className="w-full h-11 pl-10 pr-4 rounded-lg bg-[#0B1C16] border border-white/[0.08] focus:border-madder-500/70 text-base sm:text-sm text-[#F2FAF6] placeholder:text-[#6B7280] focus:outline-none transition-colors"
            />

            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 mt-2 rounded-xl border border-white/[0.1] bg-[#0B1C16]/98 backdrop-blur-xl shadow-2xl px-3.5 divide-y divide-white/[0.06] z-30">
                <div className="py-2 flex items-center justify-between text-xs font-medium text-slate-400">
                  <span>Suggestions</span>
                  <button
                    type="button"
                    aria-label="Close suggestions"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setShowSuggestions(false);
                    }}
                    onClick={() => setShowSuggestions(false)}
                    className="p-0.5 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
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
                        src={pickNonAiImageUrl(item.posterImage, item.fallbackPosterImage)}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const img = e.currentTarget;
                          const fb = pickNonAiImageUrl(item.fallbackPosterImage);
                          if (fb && img.src !== fb) {
                            img.src = fb;
                          } else {
                            img.style.display = 'none';
                          }
                        }}
                        className="w-8 h-11 rounded object-cover shrink-0 bg-[#0F261E]"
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

          {/* Merged Categories & Genres Filter Strip (Single All) */}
          <div
            className="flex flex-wrap items-center gap-x-4 sm:gap-x-5 gap-y-2 pb-1.5 border-b border-white/[0.06]"
            role="group"
            aria-label="Filter series by category or genre"
          >
            <button
              type="button"
              onClick={handleSelectAll}
              className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                isAllActive
                  ? 'border-madder-500 text-madder-400'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              All
            </button>

            {SECONDARY_DISCOVER_TABS.map((tab) => {
              const active = (filters.categoryTab || 'all') === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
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

            <button
              type="button"
              onClick={() => onNavigate('/novels')}
              className="p-0 pb-1 bg-transparent border-0 border-b-2 border-transparent text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              Novels
            </button>

            {genreFilters.map((genre) => {
              const active = filters.genre === genre;
              return (
                <button
                  key={genre}
                  type="button"
                  onClick={() => updateFilter('genre', active ? 'All' : genre)}
                  className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'border-madder-500 text-madder-400 font-semibold'
                      : 'border-transparent text-slate-300 hover:text-white'
                  }`}
                >
                  {genre}
                </button>
              );
            })}

            {(filters.query.trim() || !isAllActive) && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="inline-flex items-center gap-1.5 p-0 pb-1 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-madder-400 transition-colors cursor-pointer shrink-0 ml-auto"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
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
            <h2 className="font-display text-xl font-semibold text-white">No results</h2>
            <p className="text-sm text-slate-400 max-w-md mx-auto">
              Try another query or reset filters.
            </p>
            <button
              type="button"
              onClick={handleClearFilters}
              className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2.5 sm:gap-3.5">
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
                className="flex flex-col sm:flex-row items-start sm:items-center gap-3.5 py-3"
              >
                <img
                  src={pickNonAiImageUrl(anime.posterImage, anime.fallbackPosterImage)}
                  alt={anime.title}
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const img = e.currentTarget;
                    const fb = pickNonAiImageUrl(anime.fallbackPosterImage);
                    if (fb && img.src !== fb) {
                      img.src = fb;
                    } else {
                      img.style.visibility = 'hidden';
                    }
                  }}
                  className="w-16 h-22 rounded-lg object-cover shrink-0 bg-[#0F261E]"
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

        {/* Continuous Load More Videos Footer */}
        {filtered.length > 0 && (paginated.length < filtered.length || anilistHasNext) && (
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              disabled={loadingAniList}
              onClick={() => {
                if (paginated.length < filtered.length) {
                  setPage((p) => p + 1);
                }
                if (anilistHasNext) {
                  setAnilistPage((p) => p + 1);
                }
              }}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1C16] hover:bg-[#0F261E] border border-white/[0.1] hover:border-white/[0.22] text-xs sm:text-sm font-semibold text-[#F2FAF6] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {loadingAniList && <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />}
              <span>{loadingAniList ? 'Loading...' : 'Load More Videos'}</span>
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
