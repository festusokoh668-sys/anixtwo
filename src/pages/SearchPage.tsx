import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Clock, Download, Flame, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { POPULAR_ANIME_SEARCHES } from '../data/animeCatalog';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import type { Anime } from '../types/anime';
import {
  appendUnseenPreservingPrefix,
  mapAniListMediaToAnime,
  mergeAnimeSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { pickNonAiImageUrl } from '../utils/animeImageLogic';
import { searchAniListWithFallback } from '../utils/anilistClientCache';
import {
  buildHomeAllVideosList,
  filterAndSortAnime,
  getSearchSuggestions,
} from '../utils/catalogLogic';
import { AnimePosterCard } from '../components/AnimePosterCard';

interface SearchPageProps {
  initialSearch?: string;
  onNavigate: (path: string) => void;
  onBack?: () => void;
}

export function SearchPage({ initialSearch = '', onNavigate, onBack }: SearchPageProps) {
  const {
    catalog,
    recentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
    cacheExternalAnime,
  } = useLibrary();
  const { openBatchDownloader } = useOffline();

  const [query, setQuery] = useState(() => new URLSearchParams(initialSearch).get('q') || '');
  const [liveResults, setLiveResults] = useState<Anime[]>([]);
  const [resolvedQuery, setResolvedQuery] = useState('');
  const [loadingLive, setLoadingLive] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [searchPage, setSearchPage] = useState(1);
  const [searchHasNext, setSearchHasNext] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  const [discoverVideos, setDiscoverVideos] = useState<Anime[]>([]);
  const [discoverBatchPage, setDiscoverBatchPage] = useState(1);
  const [hasMoreDiscover, setHasMoreDiscover] = useState(false);
  const [loadingDiscover, setLoadingDiscover] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = new URLSearchParams(initialSearch).get('q') || '';
    if (q) setQuery(q);
  }, [initialSearch]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const trimmedQuery = query.trim();

  useEffect(() => {
    setSearchPage(1);
    setSearchHasNext(false);
    setLiveResults([]);
  }, [trimmedQuery, retryToken]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoadingDiscover(true);

    const pagesToFetch = discoverBatchPage === 1 ? [1, 2] : [discoverBatchPage + 1];

    Promise.all(
      pagesToFetch.map((pageNum) =>
        searchAniListWithFallback<AniListMediaResult>(
          {
            type: 'ANIME',
            discover: true,
            page: pageNum,
            perPage: 24,
            sort: 'POPULARITY_DESC',
          },
          { signal: controller.signal }
        )
      )
    )
      .then((responses) => {
        if (!active || controller.signal.aborted) return;
        let combined: Anime[] = [];
        let nextAvailable = false;
        for (const res of responses) {
          if (res.ok && res.data) {
            const mapped = (res.data.results || []).map(mapAniListMediaToAnime);
            combined = mergeAnimeSearchResults(combined, mapped);
            nextAvailable = Boolean(res.data.pageInfo?.hasNextPage);
          }
        }
        if (combined.length > 0) {
          cacheExternalAnime(combined);
          setDiscoverVideos((prev) =>
            discoverBatchPage > 1 ? mergeAnimeSearchResults(prev, combined) : combined
          );
        }
        setHasMoreDiscover(nextAvailable);
      })
      .catch(() => {
        // Non-fatal fallback to curated catalog
      })
      .finally(() => {
        if (active && !controller.signal.aborted) {
          setLoadingDiscover(false);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [discoverBatchPage, cacheExternalAnime]);

  useEffect(() => {
    if (!trimmedQuery) {
      setLiveResults([]);
      setResolvedQuery('');
      setLoadingLive(false);
      setLiveError(null);
      setSearchHasNext(false);
      return;
    }

    const controller = new AbortController();
    const activeQuery = trimmedQuery;
    const activePage = searchPage;
    const timer = window.setTimeout(async () => {
      setLoadingLive(true);
      setLiveError(null);
      try {
        const result = await searchAniListWithFallback<AniListMediaResult>(
          { q: activeQuery, type: 'ANIME', page: activePage, perPage: 24 },
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;
        if (!result.ok || !result.data) {
          if (activePage === 1) setLiveResults([]);
          setResolvedQuery(activeQuery);
          setSearchHasNext(false);
          setLiveError(result.error || 'Live search unavailable.');
          return;
        }
        const mapped = (result.data.results || []).map(mapAniListMediaToAnime);
        cacheExternalAnime(mapped);
        setLiveResults((prev) =>
          activePage > 1 ? mergeAnimeSearchResults(prev, mapped) : mapped
        );
        setSearchHasNext(Boolean(result.data.pageInfo?.hasNextPage));
        setResolvedQuery(activeQuery);
        if (result.data.error) setLiveError(result.data.error);
      } catch {
        if (!controller.signal.aborted) {
          if (activePage === 1) setLiveResults([]);
          setResolvedQuery(activeQuery);
          setSearchHasNext(false);
          setLiveError('Live search unavailable.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingLive(false);
        }
      }
    }, activePage > 1 ? 0 : 240);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [trimmedQuery, searchPage, retryToken, cacheExternalAnime]);

  const activeLiveResults = useMemo(
    () => (resolvedQuery === trimmedQuery ? liveResults : []),
    [liveResults, resolvedQuery, trimmedQuery]
  );

  const curatedResults = useMemo(() => {
    if (!trimmedQuery) return [];
    return filterAndSortAnime(catalog, {
      query: trimmedQuery,
      genre: 'All',
      year: 'All',
      minRating: 0,
      popularityTier: 'all',
      type: 'all',
      airingStatus: 'all',
      sortBy: 'popular',
    });
  }, [catalog, trimmedQuery]);

  const lockedSearchResultsRef = useRef<{ q: string; items: Anime[] }>({ q: '', items: [] });
  const results = useMemo(() => {
    const merged = mergeAnimeSearchResults(curatedResults, activeLiveResults);
    const prevPrefix =
      lockedSearchResultsRef.current.q === trimmedQuery ? lockedSearchResultsRef.current.items : [];
    const next = appendUnseenPreservingPrefix(prevPrefix, merged);
    lockedSearchResultsRef.current = { q: trimmedQuery, items: next };
    return next;
  }, [curatedResults, activeLiveResults, trimmedQuery]);

  const lockedBrowseVideosRef = useRef<Anime[]>([]);
  const initialBrowseVideos = useMemo(() => {
    const built = buildHomeAllVideosList(catalog, discoverVideos);
    const next = appendUnseenPreservingPrefix(lockedBrowseVideosRef.current, built);
    lockedBrowseVideosRef.current = next;
    return next;
  }, [catalog, discoverVideos]);

  const suggestions = useMemo(() => {
    const localSugs = getSearchSuggestions(catalog, trimmedQuery, 5);
    return mergeAnimeSearchResults(localSugs, activeLiveResults).slice(0, 6);
  }, [catalog, trimmedQuery, activeLiveResults]);

  const handleRetry = useCallback(() => {
    setRetryToken((n) => n + 1);
  }, []);

  const handleOpenDetails = (anime: Anime) => {
    if (trimmedQuery) addRecentSearch(trimmedQuery);
    onNavigate(`/anime/${anime.slug}`);
  };

  const handleQuickPlay = (anime: Anime) => {
    if (trimmedQuery) addRecentSearch(trimmedQuery);
    const ep = anime.seasons[0]?.episodes[0];
    onNavigate(ep ? `/watch/${anime.slug}/${ep.id}` : `/anime/${anime.slug}`);
  };

  const handleSelectTerm = (term: string) => {
    setQuery(term);
    addRecentSearch(term);
    inputRef.current?.blur();
  };

  const handleBack = () => {
    if (onBack) {
      onBack();
    } else {
      onNavigate('/');
    }
  };

  const isWaitingForLive =
    trimmedQuery.length >= 1 && (loadingLive || resolvedQuery !== trimmedQuery);

  return (
    <main className="min-h-screen w-full bg-transparent pb-12">
      {/* Full-Width Sticky Search Header */}
      <header className="sticky top-0 z-30 w-full bg-[#071510]/86 backdrop-blur-xl border-b border-emerald-400/[0.14] pt-[max(0.6rem,env(safe-area-inset-top))] pb-2.5">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 space-y-2">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              aria-label="Go back"
              onClick={handleBack}
              className="inline-flex h-10 w-10 sm:w-auto sm:px-3 items-center justify-center gap-1.5 rounded-lg bg-[#0D211A]/85 border border-emerald-400/[0.16] text-sm font-medium text-[#F2FAF6] hover:bg-[#133025] hover:border-emerald-400/30 transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Back</span>
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (trimmedQuery) {
                  addRecentSearch(trimmedQuery);
                  setRetryToken((n) => n + 1);
                }
                inputRef.current?.blur();
              }}
              className="flex flex-1 min-w-0 items-center gap-2 sm:gap-2.5"
            >
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-[#98B5A8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={inputRef}
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search anime..."
                  aria-label="Search anime catalog"
                  className="w-full h-10 sm:h-11 pl-10 pr-10 rounded-lg bg-[#0B1C16] border border-white/[0.08] focus:border-madder-500/70 text-base sm:text-sm text-[#F2FAF6] placeholder:text-[#6B7280] focus:outline-none transition-colors"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search query"
                    onClick={() => {
                      setQuery('');
                      inputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-[#98B5A8] hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="h-10 sm:h-11 px-4 sm:px-5 rounded-lg bg-madder-500 hover:bg-madder-400 text-[#05110C] text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Search
              </button>
            </form>
          </div>
        </div>
      </header>

      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 pt-3.5 sm:pt-4 space-y-4 sm:space-y-5">

        {!trimmedQuery ? (
          <div className="space-y-5">
            {recentSearches.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="flex items-center gap-2 font-display text-xs font-semibold text-[#98B5A8] uppercase tracking-[0.12em]">
                    <Clock className="w-3.5 h-3.5 text-madder-400" />
                    <span>Recent</span>
                  </h2>
                  <button
                    type="button"
                    onClick={clearRecentSearches}
                    className="text-xs text-[#98B5A8] hover:text-white transition-colors cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {recentSearches.map((term) => (
                    <div
                      key={term}
                      className="inline-flex items-center gap-1 rounded-md bg-[#0B1C16] border border-white/[0.08] hover:border-white/[0.16] px-2.5 py-1.5 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectTerm(term)}
                        className="p-0 bg-transparent border-0 text-xs sm:text-sm text-[#F2FAF6] hover:text-madder-300 transition-colors cursor-pointer"
                      >
                        {term}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${term}`}
                        onClick={() => removeRecentSearch(term)}
                        className="p-0.5 bg-transparent border-0 text-[#6B7280] hover:text-white transition-colors cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="space-y-3">
              <h2 className="flex items-center gap-2 font-display text-xs font-semibold text-[#98B5A8] uppercase tracking-[0.12em]">
                <Flame className="w-3.5 h-3.5 text-madder-400" />
                <span>Popular</span>
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {POPULAR_ANIME_SEARCHES.map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => handleSelectTerm(term)}
                    className="rounded-md bg-[#0B1C16] border border-white/[0.08] hover:border-white/[0.18] px-3 py-1.5 text-xs sm:text-sm text-[#D1D5DB] hover:text-white transition-colors cursor-pointer"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </section>

            <section className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-xs font-semibold text-[#98B5A8] uppercase tracking-[0.12em]">
                  All Videos{' '}
                  <span className="font-mono font-normal opacity-75 ml-1">
                    ({initialBrowseVideos.length})
                  </span>
                </h2>
                {loadingDiscover && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-madder-400 font-mono">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading</span>
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2.5 sm:gap-4">
                {initialBrowseVideos.map((anime) => (
                  <AnimePosterCard
                    key={anime.id}
                    anime={anime}
                    onOpenDetails={handleOpenDetails}
                    onQuickPlay={handleQuickPlay}
                  />
                ))}
              </div>
              {hasMoreDiscover && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    disabled={loadingDiscover}
                    onClick={() => setDiscoverBatchPage((p) => p + 1)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1C16] hover:bg-[#0F261E] border border-white/[0.1] hover:border-white/[0.22] text-xs sm:text-sm font-semibold text-[#F2FAF6] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {loadingDiscover && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                    )}
                    <span>{loadingDiscover ? 'Loading...' : 'Load More Videos'}</span>
                  </button>
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="space-y-6">
            {suggestions.length > 0 && (
              <div className="w-full rounded-xl bg-[#0B1C16] border border-white/[0.08] divide-y divide-white/[0.06] overflow-hidden">
                {suggestions.map((item) => (
                  <div
                    key={item.id}
                    className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[#0F261E] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => handleOpenDetails(item)}
                      className="flex items-center gap-3 min-w-0 flex-1 bg-transparent border-0 p-0 text-left cursor-pointer"
                    >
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
                        className="w-9 h-12 rounded-md object-cover shrink-0 bg-[#0F261E]"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#F2FAF6] truncate">{item.title}</p>
                        <p className="text-xs text-[#98B5A8] truncate">
                          {item.alternativeTitle} · {item.genres.join(', ')}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        aria-label={`Download ${item.title}`}
                        title={`Download ${item.title}`}
                        onClick={() => {
                          if (trimmedQuery) addRecentSearch(trimmedQuery);
                          openBatchDownloader(item);
                        }}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F261E] hover:bg-madder-500 text-[#D1D5DB] hover:text-[#05110C] border border-white/[0.08] transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <span className="text-xs font-mono text-amber-300 tabular-nums shrink-0">
                        {item.communityRating.toFixed(1)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-mono text-[#98B5A8] tabular-nums">
                  {results.length} {results.length === 1 ? 'result' : 'results'} for &ldquo;{trimmedQuery}&rdquo;
                </p>
                {isWaitingForLive && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-madder-400 font-mono">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Searching</span>
                  </span>
                )}
              </div>

              {liveError && (
                <div className="w-full flex items-center justify-between gap-3 rounded-lg bg-[#0B1C16] border border-amber-400/25 px-3.5 py-2.5 text-xs text-amber-200">
                  <span>{liveError}</span>
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-400/10 hover:bg-amber-400/20 text-amber-200 font-medium transition-colors cursor-pointer shrink-0"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              )}

              {results.length === 0 && !isWaitingForLive ? (
                <div className="py-14 text-center space-y-2 rounded-xl bg-[#0B1C16] border border-white/[0.06]">
                  <h2 className="font-display text-xl font-semibold text-[#F2FAF6]">No results</h2>
                  <p className="text-sm text-[#98B5A8] max-w-md mx-auto">Try another title.</p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2.5 sm:gap-4">
                    {results.map((anime) => (
                      <AnimePosterCard
                        key={anime.id}
                        anime={anime}
                        onOpenDetails={handleOpenDetails}
                        onQuickPlay={handleQuickPlay}
                      />
                    ))}
                  </div>
                  {searchHasNext && (
                    <div className="flex justify-center pt-2">
                      <button
                        type="button"
                        disabled={loadingLive}
                        onClick={() => setSearchPage((p) => p + 1)}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1C16] hover:bg-[#0F261E] border border-white/[0.1] hover:border-white/[0.22] text-xs sm:text-sm font-semibold text-[#F2FAF6] disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        {loadingLive && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                        )}
                        <span>{loadingLive ? 'Loading...' : 'Load More Videos'}</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
