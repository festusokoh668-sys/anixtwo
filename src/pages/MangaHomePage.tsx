import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Flame,
  Info,
  Layers,
  Loader2,
  Search,
  Star,
  X,
} from 'lucide-react';
import { useManga } from '../context/MangaContext';
import { MangaPosterCard } from '../components/MangaPosterCard';
import { MediaCategorySwitcher } from '../components/MediaCategorySwitcher';
import { MANGA_GENRES } from '../data/mangaCatalog';
import type { Manga, MangaBrowseFilters, MangaDemographic, MangaPublicationStatus } from '../types/manga';
import {
  mapAniListMediaToManga,
  mergeMangaSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { fetchAniListJson } from '../utils/anilistClientCache';
import {
  DEFAULT_MANGA_FILTERS,
  filterAndSortManga,
  getMangaByCollection,
} from '../utils/mangaLogic';

interface MangaHomePageProps {
  onNavigate: (to: string) => void;
}

export function MangaHomePage({ onNavigate }: MangaHomePageProps) {
  const { mangaCatalog, allKnownManga, featuredManga, readingProgress, cacheExternalManga } =
    useManga();
  const [heroIndex, setHeroIndex] = useState(0);
  const heroTouchStartX = useRef<number | null>(null);
  const [filters, setFilters] = useState<MangaBrowseFilters>(DEFAULT_MANGA_FILTERS);
  const [liveMangaResults, setLiveMangaResults] = useState<Manga[]>([]);
  const [loadingLiveManga, setLoadingLiveManga] = useState(false);

  const activeHero = featuredManga[heroIndex] || mangaCatalog[0];
  const [heroImgSrc, setHeroImgSrc] = useState(
    activeHero ? activeHero.bannerImage || activeHero.coverImage : ''
  );

  useEffect(() => {
    if (activeHero) {
      setHeroImgSrc(activeHero.bannerImage || activeHero.coverImage);
    }
  }, [activeHero]);

  const continueReadingItems = useMemo(() => {
    return [...readingProgress]
      .sort((a, b) => b.lastReadAt - a.lastReadAt)
      .map((prog) => {
        const manga = allKnownManga.find((m) => m.id === prog.mangaId);
        if (!manga) return null;
        return { prog, manga };
      })
      .filter((item): item is { prog: (typeof readingProgress)[number]; manga: Manga } =>
        Boolean(item)
      )
      .slice(0, 8);
  }, [readingProgress, allKnownManga]);

  const hasActiveFilters = Boolean(
    filters.query.trim() ||
      filters.genre !== 'All' ||
      filters.status !== 'all' ||
      filters.demographic !== 'all' ||
      filters.sortBy !== 'popular'
  );

  useEffect(() => {
    if (!hasActiveFilters) {
      setLiveMangaResults([]);
      setLoadingLiveManga(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoadingLiveManga(true);
      try {
        const sp = new URLSearchParams({
          type: 'MANGA',
          discover: '1',
          perPage: '18',
        });
        if (filters.query.trim()) sp.set('q', filters.query.trim());
        if (filters.genre !== 'All') sp.set('genre', filters.genre);

        const statusMap: Record<string, string> = {
          Ongoing: 'RELEASING',
          Completed: 'FINISHED',
          Hiatus: 'HIATUS',
        };
        if (filters.status !== 'all' && statusMap[filters.status]) {
          sp.set('status', statusMap[filters.status]);
        }

        let sortParam = 'POPULARITY_DESC';
        if (filters.sortBy === 'rating') sortParam = 'SCORE_DESC';
        else if (filters.sortBy === 'latest') sortParam = 'START_DATE_DESC';
        else if (filters.sortBy === 'most_read') sortParam = 'FAVOURITES_DESC';
        sp.set('sort', sortParam);

        const result = await fetchAniListJson<{ results?: AniListMediaResult[] }>(
          `/api/anilist/search?${sp.toString()}`,
          { signal: controller.signal }
        );
        if (controller.signal.aborted || !result.ok || !result.data) return;
        const mapped = (result.data.results || []).map(mapAniListMediaToManga);
        cacheExternalManga(mapped);
        setLiveMangaResults(mapped);
      } catch {
        // Ignore transient/abort errors
      } finally {
        if (!controller.signal.aborted) {
          setLoadingLiveManga(false);
        }
      }
    }, 260);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [hasActiveFilters, filters.query, filters.genre, filters.status, filters.sortBy, cacheExternalManga]);

  const curatedFiltered = useMemo(() => {
    return filterAndSortManga(mangaCatalog, filters);
  }, [mangaCatalog, filters]);

  const filteredMangaList = useMemo(() => {
    const filteredLive =
      filters.demographic === 'all'
        ? liveMangaResults
        : liveMangaResults.filter((m) => m.demographic === filters.demographic);
    return mergeMangaSearchResults(curatedFiltered, filteredLive);
  }, [curatedFiltered, liveMangaResults, filters.demographic]);

  // Slices for rails
  const trendingList = useMemo(() => getMangaByCollection(mangaCatalog, 'trending'), [mangaCatalog]);
  const mostReadList = useMemo(() => getMangaByCollection(mangaCatalog, 'most_read'), [mangaCatalog]);
  const latestList = useMemo(() => getMangaByCollection(mangaCatalog, 'latest_chapters'), [mangaCatalog]);
  const completedList = useMemo(() => getMangaByCollection(mangaCatalog, 'completed'), [mangaCatalog]);
  const ongoingList = useMemo(() => getMangaByCollection(mangaCatalog, 'ongoing'), [mangaCatalog]);

  const openMangaDetails = (m: Manga) => {
    onNavigate(`/manga/${m.slug}`);
  };

  const quickReadManga = (m: Manga) => {
    const firstCh = m.chapters[0];
    if (firstCh) {
      onNavigate(`/read/${m.slug}/${firstCh.id}`);
    } else {
      onNavigate(`/manga/${m.slug}`);
    }
  };

  const clearFilters = () => {
    setFilters(DEFAULT_MANGA_FILTERS);
  };

  return (
    <div className="min-h-screen bg-[#04140E] text-slate-100 pb-20">
      {/* Hero Featured Manga Banner */}
      {!hasActiveFilters && activeHero && (
        <section
          className="relative w-full aspect-[16/9] sm:aspect-[21/9] lg:aspect-[24/9] max-h-[640px] overflow-hidden bg-[#082117]"
          onTouchStart={(e) => {
            heroTouchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (heroTouchStartX.current === null || featuredManga.length <= 1) return;
            const delta =
              (e.changedTouches[0]?.clientX ?? heroTouchStartX.current) - heroTouchStartX.current;
            heroTouchStartX.current = null;
            if (Math.abs(delta) > 40) {
              setHeroIndex((prev) =>
                delta < 0
                  ? (prev + 1) % featuredManga.length
                  : (prev - 1 + featuredManga.length) % featuredManga.length
              );
            }
          }}
        >
          <div className="absolute inset-0">
            <img
              src={heroImgSrc || activeHero.bannerImage || activeHero.coverImage}
              alt={activeHero.title}
              referrerPolicy="no-referrer"
              onError={() => {
                const fallback =
                  activeHero.fallbackBannerImage || activeHero.fallbackCoverImage || activeHero.coverImage;
                if (fallback && heroImgSrc !== fallback) {
                  setHeroImgSrc(fallback);
                }
              }}
              className="w-full h-full object-cover object-center filter brightness-[0.88] transition-transform duration-700 hover:scale-105"
            />
            {/* Film gradient overlays */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[#04140E] via-black/30 to-transparent" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/75 via-black/25 to-transparent w-full lg:w-3/4" />
          </div>

          <div className="relative h-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col justify-end pb-8 sm:pb-12 z-10">
            <div className="max-w-2xl space-y-3.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                <span className="p-0 bg-transparent border-0 font-bold text-xs tracking-wider uppercase text-madder-400 flex items-center gap-1.5">
                  <Flame className="w-3.5 h-3.5" />
                  Featured Manga
                </span>
                <span className="p-0 bg-transparent border-0 text-xs font-mono font-semibold text-slate-200">
                  {activeHero.demographic}
                </span>
                <span className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-mono font-semibold text-amber-300">
                  <Star className="w-3.5 h-3.5 fill-current" />
                  {activeHero.communityRating.toFixed(1)}
                </span>
                <span className="text-xs text-slate-300 font-mono">
                  {activeHero.totalChapters} Chapters · {activeHero.publicationStatus}
                </span>
              </div>

              <h1 className="text-2xl sm:text-4xl lg:text-5xl font-display font-extrabold tracking-tight text-white drop-shadow-md">
                {activeHero.title}
              </h1>

              {activeHero.alternativeTitle && (
                <p className="text-xs sm:text-sm text-madder-300 font-serif italic line-clamp-1">
                  {activeHero.alternativeTitle} · Story & Art by {activeHero.author}
                </p>
              )}

              <p className="text-xs sm:text-sm text-slate-200/90 leading-relaxed line-clamp-2 sm:line-clamp-3 max-w-xl">
                {activeHero.synopsis}
              </p>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                <button
                  type="button"
                  onClick={() => quickReadManga(activeHero)}
                  className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Start Reading</span>
                </button>

                <button
                  type="button"
                  onClick={() => openMangaDetails(activeHero)}
                  className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-white hover:text-madder-300 transition-colors cursor-pointer"
                >
                  <Info className="w-4 h-4" />
                  <span>Manga Details</span>
                </button>

                {activeHero.linkedAnimeSlug && (
                  <button
                    type="button"
                    onClick={() => onNavigate(`/anime/${activeHero.linkedAnimeSlug}`)}
                    className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-sky-400 hover:text-sky-300 transition-colors cursor-pointer"
                  >
                    <span>Watch Anime Adaptation</span>
                  </button>
                )}
              </div>
            </div>

            {/* Slide Dots */}
            <div className="absolute right-4 sm:right-8 bottom-8 flex items-center gap-1.5 px-2 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
              {featuredManga.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setHeroIndex(i)}
                  aria-label={`Go to slide ${i + 1}`}
                  className={`h-1.5 rounded-full transition-all ${
                    i === heroIndex ? 'w-6 bg-madder-500' : 'w-1.5 bg-white/30 hover:bg-white/60'
                  }`}
                />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Main Container */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 space-y-8">
        {/* Unified Content Switcher: Anime · Manga · Novels */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <MediaCategorySwitcher active="manga" onNavigate={onNavigate} />
          <span className="text-xs font-medium text-slate-400">
            Unified AniXTwo Library · Switch between Anime, Manga &amp; Novels
          </span>
        </div>

        {/* Section Heading & Filter Bar */}
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-2xl sm:text-3xl font-display font-bold text-white flex items-center gap-2.5">
                <BookOpen className="w-7 h-7 text-madder-400" />
                <span>Japanese Manga Library</span>
              </h2>
            </div>

            {/* Search Input */}
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-0 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={filters.query}
                onChange={(e) => setFilters((prev) => ({ ...prev, query: e.target.value }))}
                placeholder="Search manga or mangaka..."
                className="w-full pl-6 pr-6 py-1.5 rounded-none bg-transparent border-0 text-sm text-white placeholder-slate-400 focus:outline-none"
              />
              {filters.query && (
                <button
                  type="button"
                  onClick={() => setFilters((prev) => ({ ...prev, query: '' }))}
                  className="absolute right-0 top-1/2 -translate-y-1/2 p-0 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Clear search input"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Plain Unboxed Filter Controls */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 pt-1 pb-2">
            {/* Demographic */}
            <div className="flex items-center gap-4 text-xs">
              {(['all', 'Shonen', 'Seinen'] as Array<'all' | MangaDemographic>).map((demo) => (
                <button
                  key={demo}
                  type="button"
                  onClick={() => setFilters((prev) => ({ ...prev, demographic: demo }))}
                  className={`p-0 pb-0.5 bg-transparent border-0 border-b-2 font-medium transition-colors cursor-pointer ${
                    filters.demographic === demo
                      ? 'border-madder-500 text-madder-400'
                      : 'border-transparent text-slate-300 hover:text-white'
                  }`}
                >
                  {demo === 'all' ? 'All Demographics' : demo}
                </button>
              ))}
            </div>

            {/* Publication Status */}
            <select
              value={filters.status}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  status: e.target.value as 'all' | MangaPublicationStatus,
                }))
              }
              aria-label="Publication status"
              className="px-0 py-1 rounded-none bg-transparent border-0 text-xs text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="all" className="bg-[#082117]">All Status</option>
              <option value="Ongoing" className="bg-[#082117]">Ongoing</option>
              <option value="Completed" className="bg-[#082117]">Completed</option>
              <option value="Hiatus" className="bg-[#082117]">On Hiatus</option>
            </select>

            {/* Sort Selector */}
            <select
              value={filters.sortBy}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  sortBy: e.target.value as MangaBrowseFilters['sortBy'],
                }))
              }
              aria-label="Sort manga"
              className="px-0 py-1 rounded-none bg-transparent border-0 text-xs text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="popular" className="bg-[#082117]">Most Popular</option>
              <option value="rating" className="bg-[#082117]">Top Rated</option>
              <option value="most_read" className="bg-[#082117]">Most Read</option>
              <option value="latest" className="bg-[#082117]">Latest Releases</option>
              <option value="alphabetical" className="bg-[#082117]">A to Z</option>
            </select>

            {/* Genre Links */}
            <div className="flex items-center gap-4 overflow-x-auto py-1 max-w-full scrollbar-none">
              {MANGA_GENRES.slice(0, 9).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setFilters((prev) => ({ ...prev, genre: g }))}
                  className={`p-0 bg-transparent border-0 text-xs shrink-0 font-medium transition-colors cursor-pointer ${
                    filters.genre === g
                      ? 'text-madder-400 underline underline-offset-4'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-amber-400 hover:text-amber-300 text-xs font-semibold transition-colors ml-auto cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Reset Filters</span>
              </button>
            )}
          </div>
        </div>

        {/* Filtered Results Grid */}
        {hasActiveFilters ? (
          <section className="space-y-4">
            <div className="flex items-center justify-between text-xs text-slate-400 font-mono">
              <span>Found {filteredMangaList.length} matching Japanese manga</span>
              {loadingLiveManga && (
                <span className="inline-flex items-center gap-1.5 text-madder-300">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Searching our manga library...</span>
                </span>
              )}
            </div>

            {filteredMangaList.length === 0 && !loadingLiveManga ? (
              <div className="py-16 text-center space-y-3">
                <BookOpen className="w-12 h-12 text-slate-500 mx-auto" />
                <h3 className="text-lg font-semibold text-slate-300">No manga match your filters</h3>
                <p className="text-xs text-slate-400 max-w-sm mx-auto">
                  Try adjusting the query, selecting a different genre, or resetting filters.
                </p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                >
                  Clear all filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5 sm:gap-4">
                {filteredMangaList.map((manga) => (
                  <MangaPosterCard
                    key={manga.id}
                    manga={manga}
                    onOpenDetails={openMangaDetails}
                    onQuickRead={quickReadManga}
                  />
                ))}
              </div>
            )}
          </section>
        ) : (
          /* Default Horizontal Rails */
          <div className="space-y-12">
            {/* Continue Reading */}
            {continueReadingItems.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xl font-display font-bold text-white flex items-center gap-2">
                    <BookOpen className="w-5 h-5 text-madder-400" />
                    <span>Continue Reading</span>
                  </h3>
                  <span className="text-xs text-slate-400 font-mono">Pick up where you left off</span>
                </div>
                <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 pt-1 scrollbar-none">
                  {continueReadingItems.map(({ prog, manga }) => {
                    const pct =
                      prog.totalPages > 0
                        ? Math.min(100, Math.round((prog.currentPage / prog.totalPages) * 100))
                        : 0;
                    return (
                      <button
                        key={manga.id}
                        type="button"
                        onClick={() => onNavigate(`/read/${manga.slug}/${prog.chapterId}`)}
                        className="group w-40 sm:w-56 shrink-0 text-left bg-transparent border-0 p-0 cursor-pointer"
                      >
                        <div className="relative aspect-[16/10] rounded-lg bg-[#0C2E20] overflow-hidden">
                          <img
                            src={manga.bannerImage || manga.coverImage}
                            alt={manga.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              const img = e.currentTarget;
                              const fb = manga.fallbackCoverImage || manga.coverImage;
                              if (fb && img.src !== fb) img.src = fb;
                            }}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                          <span className="absolute bottom-2 left-2.5 text-[11px] font-mono font-semibold text-madder-200 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] p-0 bg-transparent border-0">
                            Ch. {prog.chapterNumber} · Pg {prog.currentPage}/{prog.totalPages}
                          </span>
                          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/15">
                            <div className="h-full bg-madder-500" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="pt-2 space-y-0.5">
                          <p className="text-sm font-semibold text-white truncate group-hover:text-madder-300 transition-colors">
                            {manga.title}
                          </p>
                          <p className="text-[11px] text-slate-400 truncate">
                            {prog.chapterTitle}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Trending Manga */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xl font-display font-bold text-white flex items-center gap-2">
                  <Flame className="w-5 h-5 text-amber-400" />
                  <span>Trending Manga</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">Popular this week</span>
              </div>
              <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 pt-1 scrollbar-none">
                {trendingList.map((m) => (
                  <MangaPosterCard
                    key={m.id}
                    manga={m}
                    compact
                    onOpenDetails={openMangaDetails}
                    onQuickRead={quickReadManga}
                  />
                ))}
              </div>
            </section>

            {/* Most Read Titles */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xl font-display font-bold text-white flex items-center gap-2">
                  <Layers className="w-5 h-5 text-madder-400" />
                  <span>Most Read Series</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">Millions of page turns</span>
              </div>
              <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 pt-1 scrollbar-none">
                {mostReadList.map((m) => (
                  <MangaPosterCard
                    key={m.id}
                    manga={m}
                    compact
                    onOpenDetails={openMangaDetails}
                    onQuickRead={quickReadManga}
                  />
                ))}
              </div>
            </section>

            {/* Latest Chapters */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xl font-display font-bold text-white flex items-center gap-2">
                  <span>Latest Chapters & Simulpub</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">Newly serialized updates</span>
              </div>
              <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 pt-1 scrollbar-none">
                {latestList.map((m) => (
                  <MangaPosterCard
                    key={m.id}
                    manga={m}
                    compact
                    onOpenDetails={openMangaDetails}
                    onQuickRead={quickReadManga}
                  />
                ))}
              </div>
            </section>

            {/* Ongoing Epics */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xl font-display font-bold text-white flex items-center gap-2">
                  <BookOpen className="w-5 h-5 text-madder-400" />
                  <span>Ongoing Epics</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">Active serialization</span>
              </div>
              <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 pt-1 scrollbar-none">
                {ongoingList.map((m) => (
                  <MangaPosterCard
                    key={m.id}
                    manga={m}
                    compact
                    onOpenDetails={openMangaDetails}
                    onQuickRead={quickReadManga}
                  />
                ))}
              </div>
            </section>

            {/* Completed Masterpieces */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xl font-display font-bold text-white flex items-center gap-2">
                  <Star className="w-5 h-5 text-amber-400" />
                  <span>Completed Masterpieces</span>
                </h3>
                <span className="text-xs text-slate-400 font-mono">Binge-read from start to finish</span>
              </div>
              <div className="flex gap-3 sm:gap-4 overflow-x-auto pb-3 pt-1 scrollbar-none">
                {completedList.map((m) => (
                  <MangaPosterCard
                    key={m.id}
                    manga={m}
                    compact
                    onOpenDetails={openMangaDetails}
                    onQuickRead={quickReadManga}
                  />
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
