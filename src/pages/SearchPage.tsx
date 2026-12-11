import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Clock, Download, Flame, Loader2, Search, X } from 'lucide-react';
import { POPULAR_ANIME_SEARCHES } from '../data/animeCatalog';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import type { Anime } from '../types/anime';
import {
  mapAniListMediaToAnime,
  mergeAnimeSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { fetchAniListJson } from '../utils/anilistClientCache';
import { filterAndSortAnime, getSearchSuggestions } from '../utils/catalogLogic';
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
  const [loadingLive, setLoadingLive] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = new URLSearchParams(initialSearch).get('q') || '';
    if (q) setQuery(q);
  }, [initialSearch]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setLiveResults([]);
      setLoadingLive(false);
      setLiveError(null);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoadingLive(true);
      setLiveError(null);
      try {
        const result = await fetchAniListJson<{
          results?: AniListMediaResult[];
          error?: string;
        }>(`/api/anilist/search?type=ANIME&perPage=18&q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!result.ok || !result.data) {
          setLiveError(
            result.error || 'Showing available library titles while search reconnects.'
          );
          return;
        }
        const mapped = (result.data.results || []).map(mapAniListMediaToAnime);
        cacheExternalAnime(mapped);
        setLiveResults(mapped);
        if (result.data.error) setLiveError(result.data.error);
      } catch {
        // Ignore transient or abort errors
      } finally {
        if (!controller.signal.aborted) {
          setLoadingLive(false);
        }
      }
    }, 260);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, cacheExternalAnime]);

  const curatedResults = useMemo(() => {
    if (!query.trim()) return [];
    return filterAndSortAnime(catalog, {
      query,
      genre: 'All',
      year: 'All',
      minRating: 0,
      popularityTier: 'all',
      type: 'all',
      airingStatus: 'all',
      sortBy: 'popular',
    });
  }, [catalog, query]);

  const results = useMemo(
    () => mergeAnimeSearchResults(curatedResults, liveResults),
    [curatedResults, liveResults]
  );

  const suggestions = useMemo(() => {
    const localSugs = getSearchSuggestions(catalog, query, 5);
    return mergeAnimeSearchResults(localSugs, liveResults).slice(0, 6);
  }, [catalog, query, liveResults]);

  const handleOpenDetails = (anime: Anime) => {
    if (query.trim()) addRecentSearch(query.trim());
    onNavigate(`/anime/${anime.slug}`);
  };

  const handleQuickPlay = (anime: Anime) => {
    if (query.trim()) addRecentSearch(query.trim());
    const ep = anime.seasons[0]?.episodes[0];
    onNavigate(ep ? `/watch/${anime.slug}/${ep.id}` : `/anime/${anime.slug}`);
  };

  const handleSelectTerm = (term: string) => {
    setQuery(term);
    addRecentSearch(term);
  };

  const handleBack = () => {
    if (onBack) {
      onBack();
    } else {
      onNavigate('/');
    }
  };

  return (
    <main className="min-h-screen bg-[#050706] pt-5 sm:pt-8 pb-12">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-6 sm:space-y-8">
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label="Go back"
                onClick={handleBack}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0A0F0D] border border-emerald-400/20 text-xs sm:text-sm font-semibold text-slate-200 hover:text-white hover:border-madder-400/50 transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Back</span>
              </button>
              <h1 className="font-display text-xl sm:text-3xl font-bold text-white">
                Search Anime
              </h1>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (query.trim()) addRecentSearch(query.trim());
            }}
            className="flex items-center gap-3 max-w-3xl border-b border-emerald-400/20 focus-within:border-madder-400 transition-colors pb-1"
          >
            <div className="relative flex-1">
              <Search className="w-5 h-5 text-madder-400 absolute left-0 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by anime title, Japanese title, genre, or studio..."
                aria-label="Search anime catalog"
                className="w-full pl-7 pr-8 py-2 rounded-none bg-transparent border-0 text-base text-white placeholder:text-slate-400 focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear search query"
                  onClick={() => setQuery('')}
                  className="absolute right-0 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </form>
        </div>

        {!query.trim() ? (
          <div className="space-y-8">
            {recentSearches.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between max-w-3xl">
                  <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-300 uppercase tracking-wider">
                    <Clock className="w-4 h-4 text-emerald-400" />
                    <span>Recent Searches</span>
                  </h2>
                  <button
                    type="button"
                    onClick={clearRecentSearches}
                    className="text-xs text-slate-400 hover:text-white"
                  >
                    Clear All
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  {recentSearches.map((term) => (
                    <div
                      key={term}
                      className="inline-flex items-center gap-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectTerm(term)}
                        className="p-0 bg-transparent border-0 text-sm text-slate-300 hover:text-madder-400 transition-colors cursor-pointer"
                      >
                        {term}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${term}`}
                        onClick={() => removeRecentSearch(term)}
                        className="p-0.5 bg-transparent border-0 text-slate-500 hover:text-white transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="space-y-3">
              <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-300 uppercase tracking-wider">
                <Flame className="w-4 h-4 text-madder-400" />
                <span>Popular Anime Searches</span>
              </h2>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                {POPULAR_ANIME_SEARCHES.map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => handleSelectTerm(term)}
                    className="p-0 bg-transparent border-0 text-sm text-slate-300 hover:text-madder-400 transition-colors cursor-pointer"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </section>

            <section className="space-y-4">
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-white">
                <span>Popular Right Now</span>
              </h2>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5 sm:gap-5">
                {catalog.slice(0, 6).map((anime) => (
                  <AnimePosterCard
                    key={anime.id}
                    anime={anime}
                    onOpenDetails={handleOpenDetails}
                    onQuickPlay={handleQuickPlay}
                  />
                ))}
              </div>
            </section>
          </div>
        ) : (
          <div className="space-y-6">
            {suggestions.length > 0 && (
              <div className="max-w-3xl divide-y divide-white/[0.06]">
                {suggestions.map((item) => (
                  <div
                    key={item.id}
                    className="w-full flex items-center justify-between gap-3 py-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => handleOpenDetails(item)}
                      className="flex items-center gap-3 min-w-0 flex-1 bg-transparent border-0 p-0 text-left hover:text-madder-300 transition-colors cursor-pointer"
                    >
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
                        className="w-9 h-12 rounded object-cover shrink-0 bg-[#121B16]"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">{item.title}</p>
                        <p className="text-xs text-slate-400 truncate">
                          {item.alternativeTitle} · {item.genres.join(', ')}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        aria-label={`Download ${item.title}`}
                        title={`Download ${item.title} episodes`}
                        onClick={() => {
                          if (query.trim()) addRecentSearch(query.trim());
                          openBatchDownloader(item);
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#121B16] hover:bg-madder-600 text-emerald-200 hover:text-white border border-emerald-400/30 transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <span className="text-xs font-mono text-amber-300 tabular-nums shrink-0">
                        {item.communityRating.toFixed(1)} ★
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-mono text-slate-400">
                  {results.length} Japanese anime {results.length === 1 ? 'match' : 'matches'} for &ldquo;{query.trim()}&rdquo;
                </p>
                {loadingLive && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-madder-300 font-mono">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Searching our library...</span>
                  </span>
                )}
              </div>
              {liveError && (
                <p className="text-xs text-amber-300/90">{liveError}</p>
              )}
              {results.length === 0 && !loadingLive ? (
                <div className="py-12 text-center space-y-3">
                  <h2 className="font-display text-xl font-semibold text-white">No anime found</h2>
                  <p className="text-sm text-slate-400 max-w-md mx-auto">
                    Try another English or Japanese title, genre, or anime studio name.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5 sm:gap-5">
                  {results.map((anime) => (
                    <AnimePosterCard
                      key={anime.id}
                      anime={anime}
                      onOpenDetails={handleOpenDetails}
                      onQuickPlay={handleQuickPlay}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
