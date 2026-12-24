import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Flame,
  Layers,
  Loader2,
  Search,
  Star,
  X,
} from 'lucide-react';
import { useManga } from '../context/MangaContext';
import { MangaPosterCard } from '../components/MangaPosterCard';
import { MediaHeroSlideshow, type MediaSlideItem } from '../components/MediaHeroSlideshow';
import { MANGA_GENRES } from '../data/mangaCatalog';
import type { Manga, MangaBrowseFilters, MangaDemographic, MangaPublicationStatus } from '../types/manga';
import {
  appendUnseenPreservingPrefix,
  mapAniListMediaToManga,
  mergeMangaSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { pickNonAiImageUrl } from '../utils/animeImageLogic';
import { fetchAniListJson } from '../utils/anilistClientCache';
import {
  DEFAULT_MANGA_FILTERS,
  filterAndSortManga,
  getMangaByCollection,
} from '../utils/mangaLogic';

interface MangaHomePageProps {
  onNavigate: (to: string) => void;
}

const MANGA_BATCH_SIZE = 28;

export function MangaHomePage({ onNavigate }: MangaHomePageProps) {
  const { mangaCatalog, allKnownManga, featuredManga, readingProgress, cacheExternalManga } =
    useManga();
  const [filters, setFilters] = useState<MangaBrowseFilters>(DEFAULT_MANGA_FILTERS);
  const [liveMangaResults, setLiveMangaResults] = useState<Manga[]>([]);
  const [loadingLiveManga, setLoadingLiveManga] = useState(false);
  const [liveFilterPage, setLiveFilterPage] = useState(1);
  const [hasMoreFilteredManga, setHasMoreFilteredManga] = useState(false);
  const [visibleFilteredCount, setVisibleFilteredCount] = useState(MANGA_BATCH_SIZE);

  const [liveDiscoverPage, setLiveDiscoverPage] = useState(1);
  const [liveDiscoverManga, setLiveDiscoverManga] = useState<Manga[]>([]);
  const [hasMoreLiveManga, setHasMoreLiveManga] = useState(false);
  const [loadingLiveDiscover, setLoadingLiveDiscover] = useState(false);
  const [visibleAllMangaCount, setVisibleAllMangaCount] = useState(MANGA_BATCH_SIZE);

  const heroSourceManga = useMemo(
    () => (featuredManga.length > 0 ? featuredManga : mangaCatalog.slice(0, 6)),
    [featuredManga, mangaCatalog]
  );

  const heroSlides = useMemo<MediaSlideItem[]>(
    () =>
      heroSourceManga.map((m) => ({
        id: m.id,
        slug: m.slug,
        title: m.title,
        coverImage: m.bannerImage || m.coverImage,
        posterImage: m.coverImage,
        fallbackCoverImage: m.fallbackBannerImage || m.fallbackCoverImage,
        fallbackPosterImage: m.fallbackCoverImage,
        summaryText:
          m.totalChapters > 0
            ? `${m.totalChapters} Chapters`
            : m.publicationStatus,
        genres: m.genres,
        linkedAnimeSlug: m.linkedAnimeSlug,
      })),
    [heroSourceManga]
  );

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

  // Discover all manga stream for the bottom "All Manga" grid (mirrors HomePage All Videos)
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoadingLiveDiscover(true);

    const sp = new URLSearchParams({
      type: 'MANGA',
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
        const mapped = (result.data.results || []).map(mapAniListMediaToManga);
        if (mapped.length > 0) {
          cacheExternalManga(mapped);
          setLiveDiscoverManga((prev) =>
            liveDiscoverPage > 1 ? mergeMangaSearchResults(prev, mapped) : mapped
          );
        }
        setHasMoreLiveManga(Boolean(result.data.pageInfo?.hasNextPage));
      })
      .catch(() => {
        // Non-fatal fallback to curated catalog
      })
      .finally(() => {
        if (active && !controller.signal.aborted) {
          setLoadingLiveDiscover(false);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [liveDiscoverPage, cacheExternalManga]);

  // Reset filtered pagination when filter inputs change
  useEffect(() => {
    setLiveFilterPage(1);
    setVisibleFilteredCount(MANGA_BATCH_SIZE);
    setHasMoreFilteredManga(false);
    setLiveMangaResults([]);
  }, [hasActiveFilters, filters.query, filters.genre, filters.status, filters.demographic, filters.sortBy]);

  useEffect(() => {
    if (!hasActiveFilters) {
      setLiveMangaResults([]);
      setLoadingLiveManga(false);
      return;
    }

    const controller = new AbortController();
    const delay = liveFilterPage > 1 ? 0 : 260;
    const timer = window.setTimeout(async () => {
      setLoadingLiveManga(true);
      try {
        const sp = new URLSearchParams({
          type: 'MANGA',
          discover: '1',
          page: String(liveFilterPage),
          perPage: '24',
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

        const result = await fetchAniListJson<{
          results?: AniListMediaResult[];
          pageInfo?: { hasNextPage?: boolean };
        }>(`/api/anilist/search?${sp.toString()}`, { signal: controller.signal });
        if (controller.signal.aborted || !result.ok || !result.data) return;
        const mapped = (result.data.results || []).map(mapAniListMediaToManga);
        cacheExternalManga(mapped);
        setLiveMangaResults((prev) =>
          liveFilterPage > 1 ? mergeMangaSearchResults(prev, mapped) : mapped
        );
        setHasMoreFilteredManga(Boolean(result.data.pageInfo?.hasNextPage));
      } catch {
        // Ignore transient/abort errors
      } finally {
        if (!controller.signal.aborted) {
          setLoadingLiveManga(false);
        }
      }
    }, delay);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [hasActiveFilters, filters.query, filters.genre, filters.status, filters.sortBy, liveFilterPage, cacheExternalManga]);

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

  const filterSignature = `${filters.query.trim().toLowerCase()}|${filters.genre}|${filters.status}|${filters.demographic}|${filters.sortBy}`;
  const lockedFilteredRef = useRef<{ sig: string; items: Manga[] }>({ sig: '', items: [] });

  const displayedFilteredManga = useMemo(() => {
    const prevPrefix =
      lockedFilteredRef.current.sig === filterSignature ? lockedFilteredRef.current.items : [];
    const next = appendUnseenPreservingPrefix(
      prevPrefix,
      filteredMangaList,
      visibleFilteredCount
    );
    lockedFilteredRef.current = { sig: filterSignature, items: next };
    return next;
  }, [filteredMangaList, visibleFilteredCount, filterSignature]);

  const allMangaList = useMemo(
    () => mergeMangaSearchResults(mangaCatalog, liveDiscoverManga),
    [mangaCatalog, liveDiscoverManga]
  );

  const lockedAllMangaRef = useRef<Manga[]>([]);
  const displayedAllManga = useMemo(() => {
    const next = appendUnseenPreservingPrefix(
      lockedAllMangaRef.current,
      allMangaList,
      visibleAllMangaCount
    );
    lockedAllMangaRef.current = next;
    return next;
  }, [allMangaList, visibleAllMangaCount]);

  const canLoadMoreAllManga =
    visibleAllMangaCount < allMangaList.length || hasMoreLiveManga;

  const handleLoadMoreAllManga = () => {
    const nextCount = visibleAllMangaCount + MANGA_BATCH_SIZE;
    setVisibleAllMangaCount(nextCount);
    if (nextCount >= allMangaList.length && hasMoreLiveManga && !loadingLiveDiscover) {
      setLiveDiscoverPage((p) => p + 1);
    }
  };

  const canLoadMoreFiltered =
    visibleFilteredCount < filteredMangaList.length || hasMoreFilteredManga;

  const handleLoadMoreFiltered = () => {
    const nextCount = visibleFilteredCount + MANGA_BATCH_SIZE;
    setVisibleFilteredCount(nextCount);
    if (nextCount >= filteredMangaList.length && hasMoreFilteredManga && !loadingLiveManga) {
      setLiveFilterPage((p) => p + 1);
    }
  };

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
    <div className="min-h-screen bg-transparent text-slate-100 pb-20">
      {/* Trending Manga Slideshow */}
      {!hasActiveFilters && heroSlides.length > 0 && (
        <MediaHeroSlideshow
          items={heroSlides}
          mediaKind="manga"
          storageKey="twintails_manga_hero_last_start_idx"
          ariaLabel="Trending manga slideshow"
          slideListLabel="Trending manga slides"
          onOpen={(slide) => onNavigate(`/manga/${slide.slug}`)}
          onPrimaryAction={(slide) => {
            const match = heroSourceManga.find((m) => m.id === slide.id || m.slug === slide.slug);
            if (match) {
              quickReadManga(match);
            } else {
              onNavigate(`/manga/${slide.slug}`);
            }
          }}
          onWatchAnime={(animeSlug) => onNavigate(`/anime/${animeSlug}`)}
        />
      )}

      {/* Main Container */}
      <div
        className={`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8 ${
          !hasActiveFilters && heroSlides.length > 0 ? 'pt-5' : 'pt-16 sm:pt-20'
        }`}
      >

        {/* Section Heading & Filter Bar */}
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-2xl sm:text-3xl font-display font-bold text-white flex items-center gap-2.5">
                <BookOpen className="w-7 h-7 text-madder-400" />
                <span>Manga</span>
              </h2>
            </div>

            {/* Search Input */}
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-0 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={filters.query}
                onChange={(e) => setFilters((prev) => ({ ...prev, query: e.target.value }))}
                placeholder="Search manga..."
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
                  {demo === 'all' ? 'All' : demo}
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
              <option value="all" className="bg-[#0B1C16]">All Status</option>
              <option value="Ongoing" className="bg-[#0B1C16]">Ongoing</option>
              <option value="Completed" className="bg-[#0B1C16]">Completed</option>
              <option value="Hiatus" className="bg-[#0B1C16]">Hiatus</option>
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
              <option value="popular" className="bg-[#0B1C16]">Popular</option>
              <option value="rating" className="bg-[#0B1C16]">Top Rated</option>
              <option value="most_read" className="bg-[#0B1C16]">Most Read</option>
              <option value="latest" className="bg-[#0B1C16]">Latest</option>
              <option value="alphabetical" className="bg-[#0B1C16]">A–Z</option>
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
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {/* Filtered Results Grid */}
        {hasActiveFilters ? (
          <section className="space-y-4">
            {loadingLiveManga && (
              <div className="flex items-center justify-end text-xs font-mono">
                <span className="inline-flex items-center gap-1.5 text-madder-300">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Searching...</span>
                </span>
              </div>
            )}

            {filteredMangaList.length === 0 && !loadingLiveManga ? (
              <div className="py-16 text-center space-y-3">
                <BookOpen className="w-12 h-12 text-slate-500 mx-auto" />
                <h3 className="text-lg font-semibold text-slate-300">No results</h3>
                <p className="text-xs text-slate-400 max-w-sm mx-auto">
                  Try another query or reset filters.
                </p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                >
                  Reset Filters
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2.5 sm:gap-4">
                  {displayedFilteredManga.map((manga) => (
                    <MangaPosterCard
                      key={manga.id}
                      manga={manga}
                      onOpenDetails={openMangaDetails}
                      onQuickRead={quickReadManga}
                    />
                  ))}
                </div>

                {canLoadMoreFiltered && (
                  <div className="flex justify-center pt-3">
                    <button
                      type="button"
                      disabled={loadingLiveManga}
                      onClick={handleLoadMoreFiltered}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1C16] hover:bg-[#0F261E] border border-white/[0.1] hover:border-white/[0.22] text-xs sm:text-sm font-semibold text-[#F2FAF6] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {loadingLiveManga && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                      )}
                      <span>{loadingLiveManga ? 'Loading...' : 'Load More Manga'}</span>
                    </button>
                  </div>
                )}
              </>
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
                        <div className="relative aspect-[16/10] rounded-lg bg-[#0F261E] overflow-hidden">
                          <img
                            src={pickNonAiImageUrl(manga.bannerImage, manga.coverImage)}
                            alt={manga.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              const img = e.currentTarget;
                              const fb = pickNonAiImageUrl(manga.fallbackCoverImage, manga.coverImage);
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
                  <span>Trending</span>
                </h3>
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
                  <span>Most Read</span>
                </h3>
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
                  <span>Latest Chapters</span>
                </h3>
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
                  <span>Ongoing</span>
                </h3>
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
                  <span>Completed</span>
                </h3>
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

            {/* All Manga Grid + Load More Manga */}
            {displayedAllManga.length > 0 && (
              <section
                aria-label="All Manga"
                className="pt-4 sm:pt-5 border-t border-white/[0.08] space-y-3"
              >
                <div className="flex items-end justify-between gap-4">
                  <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F2FAF6]">
                    All Manga
                  </h2>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2.5 sm:gap-4">
                  {displayedAllManga.map((m) => (
                    <MangaPosterCard
                      key={m.id}
                      manga={m}
                      onOpenDetails={openMangaDetails}
                      onQuickRead={quickReadManga}
                    />
                  ))}
                </div>

                {canLoadMoreAllManga && (
                  <div className="flex justify-center pt-3">
                    <button
                      type="button"
                      disabled={loadingLiveDiscover}
                      onClick={handleLoadMoreAllManga}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1C16] hover:bg-[#0F261E] border border-white/[0.1] hover:border-white/[0.22] text-xs sm:text-sm font-semibold text-[#F2FAF6] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {loadingLiveDiscover && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                      )}
                      <span>{loadingLiveDiscover ? 'Loading...' : 'Load More Manga'}</span>
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
