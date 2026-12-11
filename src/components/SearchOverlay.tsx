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
import { AnimePosterCard } from './AnimePosterCard';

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
  const [loadingLive, setLoadingLive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || trimmed.length < 2) {
      setLiveResults([]);
      setLoadingLive(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoadingLive(true);
      try {
        const result = await fetchAniListJson<{ results?: AniListMediaResult[] }>(
          `/api/anilist/search?type=ANIME&perPage=12&q=${encodeURIComponent(trimmed)}`,
          { signal: controller.signal }
        );
        if (controller.signal.aborted || !result.ok || !result.data) return;
        const mapped = (result.data.results || []).map(mapAniListMediaToAnime);
        cacheExternalAnime(mapped);
        setLiveResults(mapped);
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
  }, [open, query, cacheExternalAnime]);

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

  const instantResults = useMemo(
    () => mergeAnimeSearchResults(curatedResults, liveResults),
    [curatedResults, liveResults]
  );

  const suggestions = useMemo(
    () => mergeAnimeSearchResults(getSearchSuggestions(catalog, query, 5), liveResults).slice(0, 6),
    [catalog, query, liveResults]
  );

  if (!open) return null;

  const handleSearchTerm = (term: string) => {
    setQuery(term);
    addRecentSearch(term);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = query.trim();
    if (!clean) return;
    addRecentSearch(clean);
    onClose();
    onNavigate(`/search?q=${encodeURIComponent(clean)}`);
  };

  const openDetails = (anime: Anime) => {
    if (query.trim()) addRecentSearch(query.trim());
    onClose();
    onNavigate(`/anime/${anime.slug}`);
  };

  const quickPlay = (anime: Anime) => {
    if (query.trim()) addRecentSearch(query.trim());
    onClose();
    const ep = anime.seasons[0]?.episodes[0];
    onNavigate(ep ? `/watch/${anime.slug}/${ep.id}` : `/anime/${anime.slug}`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search Sora Two anime catalog"
      className="fixed inset-0 z-[60] bg-[#050706] overflow-y-auto"
    >
      <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 sm:py-10 space-y-8">
        {/* Top Search Bar */}
        <form onSubmit={handleSubmit} className="flex items-center gap-3 border-b border-emerald-400/20 focus-within:border-madder-400 transition-colors pb-1">
          <div className="relative flex-1">
            <Search className="w-5 h-5 text-madder-400 absolute left-0 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search anime titles, Japanese titles, genres, or studios..."
              aria-label="Search anime"
              className="w-full pl-7 pr-8 py-2 rounded-none bg-transparent border-0 text-base text-white placeholder:text-slate-400 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery('')}
                className="absolute right-0 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button
            type="submit"
            className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Search
          </button>
          <button
            type="button"
            aria-label="Close search"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0A0F0D] border border-emerald-400/20 text-xs sm:text-sm font-semibold text-slate-200 hover:text-white hover:border-madder-400/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back</span>
          </button>
        </form>

        {/* Empty State: Recent & Popular Anime Searches */}
        {!query.trim() ? (
          <div className="space-y-8">
            {recentSearches.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between">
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
                        onClick={() => handleSearchTerm(term)}
                        className="p-0 bg-transparent border-0 text-sm text-slate-300 hover:text-madder-400 transition-colors cursor-pointer"
                      >
                        {term}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${term} from recent searches`}
                        onClick={() => removeRecentSearch(term)}
                        className="p-0.5 bg-transparent border-0 text-slate-500 hover:text-white transition-colors cursor-pointer"
                      >
                        <X className="w-3 h-3" />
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
                    onClick={() => handleSearchTerm(term)}
                    className="p-0 bg-transparent border-0 text-sm text-slate-300 hover:text-madder-400 transition-colors cursor-pointer"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </section>

            <section className="space-y-4">
              <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-300 uppercase tracking-wider">
                <span>Trending Now</span>
              </h2>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5 sm:gap-4">
                {catalog.slice(0, 4).map((anime) => (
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
              <div className="divide-y divide-white/[0.06]">
                {suggestions.map((item) => (
                  <div
                    key={item.id}
                    className="w-full flex items-center justify-between gap-3 py-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => openDetails(item)}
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
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-mono text-slate-400">
                  {instantResults.length} {instantResults.length === 1 ? 'result' : 'results'} for &ldquo;{query.trim()}&rdquo;
                </p>
                {loadingLive && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-madder-300 font-mono">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Searching our library...</span>
                  </span>
                )}
              </div>
              {instantResults.length === 0 && !loadingLive ? (
                <div className="py-10 text-center space-y-3">
                  <p className="font-display text-lg font-semibold text-white">
                    No matching anime titles
                  </p>
                  <p className="text-sm text-slate-400">
                    Try searching by alternative Japanese title, genre, or studio name.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-3 md:grid-cols-4 gap-2.5 sm:gap-4">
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
  );
}
