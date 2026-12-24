import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Clock, Download, Flame, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { POPULAR_ANIME_SEARCHES } from '../data/animeCatalog';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import type { Anime } from '../types/anime';
import {
  mapAniListMediaToAnime,
  mergeAnimeSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { searchAniListWithFallback } from '../utils/anilistClientCache';
import { filterAndSortAnime, getSearchSuggestions } from '../utils/catalogLogic';
import { AnimePosterCard } from './AnimePosterCard';
import { AmbientLogoBackdrop } from './AmbientLogoBackdrop';
import { pickNonAiImageUrl } from '../utils/animeImageLogic';

interface SearchOverlayProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
}

export function SearchOverlay({ open, onClose, onNavigate }: SearchOverlayProps) {
  const {
    catalog,
    recentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
    cacheExternalAnime,
  } = useLibrary();
  const { openBatchDownloader } = useOffline();

  const [query, setQuery] = useState('');
  const [liveResults, setLiveResults] = useState<Anime[]>([]);
  const [resolvedQuery, setResolvedQuery] = useState('');
  const [loadingLive, setLoadingLive] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Lock background document scrolling while the overlay is open so mobile/desktop
  // scroll never chains onto the homepage underneath.
  useEffect(() => {
    if (!open || typeof window === 'undefined' || typeof document === 'undefined') return;

    const html = document.documentElement;
    const body = document.body;
    const savedY = window.scrollY || html.scrollTop || 0;

    const prevHtmlOverflow = html.style.overflow;
    const prevHtmlOverscroll = html.style.overscrollBehavior;
    const prevHtmlScrollBehavior = html.style.scrollBehavior;
    const prevBodyOverflow = body.style.overflow;
    const prevBodyOverscroll = body.style.overscrollBehavior;
    const prevBodyPosition = body.style.position;
    const prevBodyTop = body.style.top;
    const prevBodyLeft = body.style.left;
    const prevBodyRight = body.style.right;
    const prevBodyWidth = body.style.width;

    html.style.overflow = 'hidden';
    html.style.overscrollBehavior = 'none';
    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';
    body.style.position = 'fixed';
    body.style.top = `-${savedY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';

    return () => {
      html.style.overflow = prevHtmlOverflow;
      html.style.overscrollBehavior = prevHtmlOverscroll;
      body.style.overflow = prevBodyOverflow;
      body.style.overscrollBehavior = prevBodyOverscroll;
      body.style.position = prevBodyPosition;
      body.style.top = prevBodyTop;
      body.style.left = prevBodyLeft;
      body.style.right = prevBodyRight;
      body.style.width = prevBodyWidth;

      html.style.scrollBehavior = 'auto';
      window.scrollTo(0, savedY);
      window.setTimeout(() => {
        html.style.scrollBehavior = prevHtmlScrollBehavior;
      }, 0);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [open, query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const trimmedQuery = query.trim();

  useEffect(() => {
    if (!open || trimmedQuery.length < 2) {
      setLiveResults([]);
      setResolvedQuery('');
      setLoadingLive(false);
      setLiveError(null);
      return;
    }

    const controller = new AbortController();
    const activeQuery = trimmedQuery;
    const timer = window.setTimeout(async () => {
      setLoadingLive(true);
      setLiveError(null);
      try {
        const result = await searchAniListWithFallback<AniListMediaResult>(
          { q: activeQuery, type: 'ANIME', perPage: 24 },
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;
        if (!result.ok || !result.data) {
          setLiveResults([]);
          setResolvedQuery(activeQuery);
          setLiveError(result.error || 'Live search unavailable.');
          return;
        }
        const mapped = (result.data.results || []).map(mapAniListMediaToAnime);
        cacheExternalAnime(mapped);
        setLiveResults(mapped);
        setResolvedQuery(activeQuery);
        if (result.data.error) setLiveError(result.data.error);
      } catch {
        if (!controller.signal.aborted) {
          setLiveResults([]);
          setResolvedQuery(activeQuery);
          setLiveError('Live search unavailable.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingLive(false);
        }
      }
    }, 240);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, trimmedQuery, retryToken, cacheExternalAnime]);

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

  const instantResults = useMemo(
    () => mergeAnimeSearchResults(curatedResults, activeLiveResults),
    [curatedResults, activeLiveResults]
  );

  const suggestions = useMemo(
    () => mergeAnimeSearchResults(getSearchSuggestions(catalog, trimmedQuery, 5), activeLiveResults).slice(0, 6),
    [catalog, trimmedQuery, activeLiveResults]
  );

  const handleRetry = useCallback(() => {
    setRetryToken((n) => n + 1);
  }, []);

  if (!open) return null;

  const handleSearchTerm = (term: string) => {
    setQuery(term);
    addRecentSearch(term);
    inputRef.current?.blur();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = query.trim();
    if (!clean) return;
    addRecentSearch(clean);
    inputRef.current?.blur();
    onClose();
    onNavigate(`/search?q=${encodeURIComponent(clean)}`);
  };

  const openDetails = (anime: Anime) => {
    if (trimmedQuery) addRecentSearch(trimmedQuery);
    onClose();
    onNavigate(`/anime/${anime.slug}`);
  };

  const quickPlay = (anime: Anime) => {
    if (trimmedQuery) addRecentSearch(trimmedQuery);
    onClose();
    const ep = anime.seasons[0]?.episodes[0];
    onNavigate(ep ? `/watch/${anime.slug}/${ep.id}` : `/anime/${anime.slug}`);
  };

  const isWaitingForLive =
    trimmedQuery.length >= 2 && (loadingLive || resolvedQuery !== trimmedQuery);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search Sora Two anime catalog"
      className="fixed inset-0 z-[60] h-[100dvh] w-full flex flex-col bg-[#07130F] overscroll-contain overflow-hidden"
      onTouchMove={(e) => e.stopPropagation()}
    >
      <AmbientLogoBackdrop />

      {/* Fixed Header Search Bar */}
      <header className="relative z-10 shrink-0 w-full bg-[#071510]/82 backdrop-blur-xl border-b border-emerald-400/[0.14] px-3 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <form
          onSubmit={handleSubmit}
          className="max-w-[1440px] mx-auto flex items-center gap-2.5 sm:gap-3"
        >
          <button
            type="button"
            aria-label="Close search"
            onClick={onClose}
            className="inline-flex h-10 w-10 sm:w-auto sm:px-3 items-center justify-center gap-1.5 rounded-lg bg-[#0D211A]/85 border border-emerald-400/[0.16] text-sm font-medium text-[#F2FAF6] hover:bg-[#133025] hover:border-emerald-400/30 transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Back</span>
          </button>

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
              aria-label="Search anime"
              className="w-full h-10 pl-10 pr-9 rounded-lg bg-[#0B1C16] border border-white/[0.08] focus:border-madder-500/70 text-base sm:text-sm text-[#F2FAF6] placeholder:text-[#6B7280] focus:outline-none transition-colors"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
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
            className="h-10 px-4 rounded-lg bg-madder-500 hover:bg-madder-400 text-[#05110C] text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Search
          </button>
        </form>
      </header>

      {/* Isolated Inner Scroll Container */}
      <div
        ref={scrollRef}
        className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-y-contain [-webkit-overflow-scrolling:touch] pb-[max(2rem,env(safe-area-inset-bottom))]"
      >
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-5 sm:py-6 space-y-8">
          {!trimmedQuery ? (
            <div className="space-y-8">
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
                          onClick={() => handleSearchTerm(term)}
                          className="p-0 bg-transparent border-0 text-xs sm:text-sm text-[#F2FAF6] hover:text-madder-300 transition-colors cursor-pointer"
                        >
                          {term}
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${term} from recent searches`}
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
                      onClick={() => handleSearchTerm(term)}
                      className="rounded-md bg-[#0B1C16] border border-white/[0.08] hover:border-white/[0.18] px-3 py-1.5 text-xs sm:text-sm text-[#D1D5DB] hover:text-white transition-colors cursor-pointer"
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </section>

              <section className="space-y-4">
                <h2 className="font-display text-xs font-semibold text-[#98B5A8] uppercase tracking-[0.12em]">
                  Trending
                </h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
                  {catalog.slice(0, 8).map((anime) => (
                    <AnimePosterCard
                      key={anime.id}
                      anime={anime}
                      onOpenDetails={openDetails}
                      onQuickPlay={quickPlay}
                    />
                  ))}
                </div>
              </section>
            </div>
          ) : (
            <div className="space-y-6">
              {suggestions.length > 0 && (
                <div className="rounded-xl bg-[#0B1C16] border border-white/[0.08] divide-y divide-white/[0.06] overflow-hidden">
                  {suggestions.map((item) => {
                    const thumbSrc = pickNonAiImageUrl(item.posterImage, item.fallbackPosterImage);
                    const safeFallback = pickNonAiImageUrl(item.fallbackPosterImage);
                    return (
                    <div
                      key={item.id}
                      className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[#0F261E] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => openDetails(item)}
                        className="flex items-center gap-3 min-w-0 flex-1 bg-transparent border-0 p-0 text-left cursor-pointer"
                      >
                        {thumbSrc ? (
                          <img
                            src={thumbSrc}
                            alt={item.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (safeFallback && img.src !== safeFallback) {
                                img.src = safeFallback;
                              } else {
                                img.style.display = 'none';
                              }
                            }}
                            className="w-9 h-12 rounded-md object-cover shrink-0 bg-[#0F261E]"
                          />
                        ) : (
                          <div className="w-9 h-12 rounded-md shrink-0 bg-[#0F261E]" />
                        )}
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
                    );
                  })}
                </div>
              )}

              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-mono text-[#98B5A8] tabular-nums">
                    {instantResults.length} {instantResults.length === 1 ? 'result' : 'results'} for &ldquo;{trimmedQuery}&rdquo;
                  </p>
                  {isWaitingForLive && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-madder-400 font-mono">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Searching</span>
                    </span>
                  )}
                </div>

                {liveError && (
                  <div className="flex items-center justify-between gap-3 rounded-lg bg-[#0B1C16] border border-amber-400/25 px-3.5 py-2.5 text-xs text-amber-200">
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

                {instantResults.length === 0 && !isWaitingForLive ? (
                  <div className="py-12 text-center space-y-2 rounded-xl bg-[#0B1C16] border border-white/[0.06]">
                    <p className="font-display text-lg font-semibold text-[#F2FAF6]">No results</p>
                    <p className="text-sm text-[#98B5A8]">Try another title.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
                    {instantResults.map((anime) => (
                      <AnimePosterCard
                        key={anime.id}
                        anime={anime}
                        onOpenDetails={openDetails}
                        onQuickPlay={quickPlay}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
