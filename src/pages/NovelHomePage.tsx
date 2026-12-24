import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookText,
  Clock,
  Filter,
  Loader2,
  Search,
} from 'lucide-react';
import { useNovel } from '../context/NovelContext';
import { MediaHeroSlideshow, type MediaSlideItem } from '../components/MediaHeroSlideshow';
import {
  ALL_NOVEL_GENRES,
  appendUnseenNovelsPreservingPrefix,
  filterAndSortNovels,
  mergeNovelLists,
} from '../data/novelCatalog';
import { sanitizeRealImageUrl } from '../utils/animeImageLogic';
import type {
  LightNovel,
  NovelBrowseFilters,
  NovelPublicationStatus,
  NovelSortOption,
} from '../types/novel';

interface NovelHomePageProps {
  onNavigate: (path: string) => void;
}

function NovelPosterTile({
  novel,
  resumeChapterNumber,
  onOpen,
}: {
  novel: LightNovel;
  resumeChapterNumber?: number;
  onOpen: (novel: LightNovel) => void;
}) {
  const [imgError, setImgError] = useState(false);
  const safeCoverUrl = sanitizeRealImageUrl(novel.coverUrl);

  const briefGenres = novel.genres.slice(0, 2).join(', ');
  const metaLine = resumeChapterNumber
    ? `Ch. ${resumeChapterNumber}`
    : novel.volumesCount > 0
      ? `${novel.volumesCount} ${novel.volumesCount === 1 ? 'Vol' : 'Vols'}${briefGenres ? ` · ${briefGenres}` : ''}`
      : `${novel.releaseYear}${briefGenres ? ` · ${briefGenres}` : ''}`;

  return (
    <article className="group flex flex-col w-full">
      <div className="relative aspect-[3/4] w-full rounded-lg overflow-hidden bg-white/[0.03] border border-white/[0.04] transition-all duration-200 lg:group-hover:-translate-y-0.5 lg:group-hover:border-white/[0.14]">
        {!imgError && safeCoverUrl ? (
          <img
            src={safeCoverUrl}
            alt={novel.title}
            loading="lazy"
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
          aria-label={`View details for ${novel.title}`}
          onClick={() => onOpen(novel)}
          className="absolute inset-0 w-full h-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500"
        />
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
          {metaLine}
        </p>
      </div>
    </article>
  );
}

const NOVELS_BATCH_SIZE = 28;

export function NovelHomePage({ onNavigate }: NovelHomePageProps) {
  const {
    novelCatalog,
    loadingCatalog,
    hasMoreCatalogNovels,
    loadingMoreCatalog,
    loadMoreCatalogNovels,
    novelProgress,
    searchRemoteNovels,
  } = useNovel();

  const [filters, setFilters] = useState<NovelBrowseFilters>({
    query: '',
    genre: 'All',
    status: 'All',
    sortBy: 'popularity',
  });
  const [visibleNovelCount, setVisibleNovelCount] = useState(NOVELS_BATCH_SIZE);
  const [remoteResults, setRemoteResults] = useState<LightNovel[] | null>(null);
  const [remotePage, setRemotePage] = useState(1);
  const [remoteHasNext, setRemoteHasNext] = useState(false);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [loadingMoreRemote, setLoadingMoreRemote] = useState(false);

  const hasActiveRemoteQuery = Boolean(
    filters.query.trim() ||
      filters.genre !== 'All' ||
      (filters.status !== 'All' && filters.status !== 'all') ||
      filters.sortBy !== 'popularity'
  );

  useEffect(() => {
    setVisibleNovelCount(NOVELS_BATCH_SIZE);
    setRemotePage(1);
    setRemoteHasNext(false);
    if (!hasActiveRemoteQuery) {
      setRemoteResults(null);
      setSearchingRemote(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearchingRemote(true);
      searchRemoteNovels({
        q: filters.query.trim() || undefined,
        genre: filters.genre !== 'All' ? filters.genre : undefined,
        status: filters.status !== 'All' && filters.status !== 'all' ? filters.status : undefined,
        sort: filters.sortBy,
        page: 1,
      })
        .then((res) => {
          if (!cancelled) {
            setRemoteResults(res.novels);
            setRemoteHasNext(Boolean(res.hasNextPage));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setRemoteResults(null);
            setRemoteHasNext(false);
          }
        })
        .finally(() => {
          if (!cancelled) setSearchingRemote(false);
        });
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [filters, hasActiveRemoteQuery, searchRemoteNovels]);

  const featuredNovels = useMemo(() => {
    const curated = novelCatalog.filter((n) => n.isFeatured || n.isTrending);
    const pool = curated.length > 0 ? curated : novelCatalog;
    return pool.slice(0, 6);
  }, [novelCatalog]);

  const novelSlides = useMemo<MediaSlideItem[]>(
    () =>
      featuredNovels.map((n) => ({
        id: n.id,
        slug: n.slug,
        title: n.title,
        coverImage: n.bannerUrl || n.coverUrl,
        posterImage: n.coverUrl,
        summaryText: n.volumesCount > 0 ? `${n.volumesCount} Volumes` : n.status,
        genres: n.genres,
        linkedAnimeSlug: n.linkedAnimeSlug,
      })),
    [featuredNovels]
  );

  const continueReadingList = useMemo(() => {
    return Object.values(novelProgress)
      .sort((a, b) => b.lastReadAt - a.lastReadAt)
      .map((prog) => {
        const novel = novelCatalog.find((n) => n.id === prog.novelId || n.slug === prog.novelSlug);
        if (!novel) return null;
        return { progress: prog, novel };
      })
      .filter(
        (
          item
        ): item is {
          progress: (typeof novelProgress)[string];
          novel: LightNovel;
        } => Boolean(item)
      );
  }, [novelCatalog, novelProgress]);

  const filteredNovels = useMemo(() => {
    if (hasActiveRemoteQuery && remoteResults !== null) {
      return remoteResults;
    }
    return filterAndSortNovels(novelCatalog, filters);
  }, [novelCatalog, filters, hasActiveRemoteQuery, remoteResults]);

  const filterSignature = `${filters.query.trim().toLowerCase()}|${filters.genre}|${filters.status}|${filters.sortBy}`;
  const lockedNovelsRef = useRef<{ sig: string; items: LightNovel[] }>({ sig: '', items: [] });

  const displayedNovels = useMemo(() => {
    const prevPrefix =
      lockedNovelsRef.current.sig === filterSignature ? lockedNovelsRef.current.items : [];
    const next = appendUnseenNovelsPreservingPrefix(
      prevPrefix,
      filteredNovels,
      visibleNovelCount
    );
    lockedNovelsRef.current = { sig: filterSignature, items: next };
    return next;
  }, [filteredNovels, visibleNovelCount, filterSignature]);

  const canLoadMoreNovels =
    visibleNovelCount < filteredNovels.length ||
    (hasActiveRemoteQuery ? remoteHasNext : hasMoreCatalogNovels);

  const isLoadingMore = hasActiveRemoteQuery ? loadingMoreRemote : loadingMoreCatalog;

  const handleLoadMoreNovels = async () => {
    const nextVisible = visibleNovelCount + NOVELS_BATCH_SIZE;
    setVisibleNovelCount(nextVisible);

    if (hasActiveRemoteQuery) {
      if (nextVisible >= filteredNovels.length && remoteHasNext && !loadingMoreRemote) {
        setLoadingMoreRemote(true);
        const nextPage = remotePage + 1;
        try {
          const res = await searchRemoteNovels({
            q: filters.query.trim() || undefined,
            genre: filters.genre !== 'All' ? filters.genre : undefined,
            status:
              filters.status !== 'All' && filters.status !== 'all' ? filters.status : undefined,
            sort: filters.sortBy,
            page: nextPage,
          });
          setRemotePage(nextPage);
          setRemoteHasNext(Boolean(res.hasNextPage));
          setRemoteResults((prev) => mergeNovelLists(prev || [], res.novels));
        } catch {
          // keep current results
        } finally {
          setLoadingMoreRemote(false);
        }
      }
      return;
    }

    if (nextVisible >= filteredNovels.length && hasMoreCatalogNovels && !loadingMoreCatalog) {
      await loadMoreCatalogNovels();
    }
  };

  return (
    <main className="min-h-screen bg-transparent text-white pb-20 lg:pb-10 overflow-x-clip">
      {/* Featured Light Novels Slideshow matching Home Hero style */}
      {novelSlides.length > 0 && (
        <MediaHeroSlideshow
          items={novelSlides}
          mediaKind="novel"
          storageKey="twintails_novel_hero_last_start_idx"
          ariaLabel="Trending light novels slideshow"
          slideListLabel="Trending novel slides"
          onOpen={(slide) => onNavigate(`/novel/${slide.slug}`)}
          onPrimaryAction={(slide) => onNavigate(`/novel/${slide.slug}`)}
          onWatchAnime={(animeSlug) => onNavigate(`/anime/${animeSlug}`)}
        />
      )}

      <div
        className={`max-w-[1440px] mx-auto px-3 sm:px-6 space-y-4 sm:space-y-5 ${
          novelSlides.length > 0 ? 'pt-3 sm:pt-4' : 'pt-16 sm:pt-20'
        }`}
      >
        {(loadingCatalog || searchingRemote) && (
          <div className="flex items-center justify-end">
            <span className="inline-flex items-center gap-1.5 text-xs font-mono text-madder-300">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Loading...</span>
            </span>
          </div>
        )}

        {/* Continue Reading Rail */}
        {continueReadingList.length > 0 && (
          <section className="space-y-2">
            <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F2FAF6] flex items-center gap-2">
              <Clock className="w-4 h-4 text-madder-400" />
              <span>Continue Reading</span>
            </h2>

            <div className="flex items-start gap-2.5 sm:gap-3 overflow-x-auto scrollbar-hide pb-1">
              {continueReadingList.map(({ novel, progress }) => (
                <button
                  key={novel.id}
                  type="button"
                  onClick={() => onNavigate(`/read-novel/${novel.slug}/${progress.chapterId}`)}
                  className="group w-64 sm:w-72 shrink-0 text-left bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.06] rounded-lg p-2.5 flex items-center gap-3 transition-colors cursor-pointer"
                >
                  {sanitizeRealImageUrl(novel.coverUrl) ? (
                    <img
                      src={sanitizeRealImageUrl(novel.coverUrl)}
                      alt={novel.title}
                      referrerPolicy="no-referrer"
                      className="w-12 h-16 rounded object-cover shrink-0 bg-white/[0.04]"
                    />
                  ) : (
                    <div className="w-12 h-16 rounded shrink-0 bg-white/[0.04] flex items-center justify-center p-1 text-center">
                      <span className="text-[10px] font-semibold text-[#98B5A8] line-clamp-2">
                        {novel.title}
                      </span>
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs sm:text-sm font-semibold text-white truncate group-hover:text-madder-300 transition-colors">
                      {novel.title}
                    </p>
                    <p className="text-[11px] text-[#98B5A8] truncate">
                      Ch. {progress.chapterNumber}: {progress.chapterTitle}
                    </p>
                    <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-madder-500 rounded-full"
                        style={{ width: `${Math.max(8, progress.scrollPercentage)}%` }}
                      />
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Search & Filter Toolbar */}
        <section className="space-y-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-[#98B5A8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={filters.query}
              onChange={(e) => setFilters((prev) => ({ ...prev, query: e.target.value }))}
              placeholder="Search novels..."
              aria-label="Search novels"
              className="w-full h-11 pl-10 pr-4 rounded-lg bg-[#0B1C16] border border-white/[0.08] focus:border-madder-500/70 text-base sm:text-sm text-[#F2FAF6] placeholder:text-[#6B7280] focus:outline-none transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pb-1.5 border-b border-white/[0.06]">
            <div className="flex items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-[#98B5A8] shrink-0" />
              <select
                aria-label="Filter by genre"
                value={filters.genre}
                onChange={(e) => setFilters((prev) => ({ ...prev, genre: e.target.value }))}
                className="px-0 py-1 rounded-none bg-transparent border-0 text-xs sm:text-sm font-medium text-slate-200 focus:outline-none cursor-pointer"
              >
                <option value="All" className="bg-[#0B1C16]">
                  All Genres
                </option>
                {ALL_NOVEL_GENRES.map((genre) => (
                  <option key={genre} value={genre} className="bg-[#0B1C16]">
                    {genre}
                  </option>
                ))}
              </select>
            </div>

            <select
              aria-label="Filter by publication status"
              value={filters.status}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  status: e.target.value as 'All' | NovelPublicationStatus,
                }))
              }
              className="px-0 py-1 rounded-none bg-transparent border-0 text-xs sm:text-sm font-medium text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="All" className="bg-[#0B1C16]">
                All Status
              </option>
              <option value="Ongoing" className="bg-[#0B1C16]">
                Ongoing
              </option>
              <option value="Completed" className="bg-[#0B1C16]">
                Completed
              </option>
              <option value="Hiatus" className="bg-[#0B1C16]">
                Hiatus
              </option>
            </select>

            <select
              aria-label="Sort novels"
              value={filters.sortBy}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, sortBy: e.target.value as NovelSortOption }))
              }
              className="px-0 py-1 rounded-none bg-transparent border-0 text-xs sm:text-sm font-medium text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="popularity" className="bg-[#0B1C16]">
                Popular
              </option>
              <option value="rating" className="bg-[#0B1C16]">
                Top Rated
              </option>
              <option value="newest" className="bg-[#0B1C16]">
                Newest
              </option>
              <option value="title" className="bg-[#0B1C16]">
                A–Z
              </option>
            </select>
          </div>
        </section>

        {/* Novels Catalog Grid (3-up on mobile, minimalistic frame background) */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F2FAF6]">
              All Novels
            </h2>
          </div>

          {filteredNovels.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <BookText className="w-10 h-10 text-slate-500 mx-auto" />
              <p className="text-base font-semibold text-white">No results</p>
              <button
                type="button"
                onClick={() =>
                  setFilters({ query: '', genre: 'All', status: 'All', sortBy: 'popularity' })
                }
                className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
              >
                Reset
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 gap-2.5 sm:gap-3.5">
                {displayedNovels.map((novel) => {
                  const prog = novelProgress[novel.id];
                  return (
                    <NovelPosterTile
                      key={novel.id}
                      novel={novel}
                      resumeChapterNumber={prog?.chapterNumber}
                      onOpen={(n) => onNavigate(`/novel/${n.slug}`)}
                    />
                  );
                })}
              </div>

              {canLoadMoreNovels && (
                <div className="flex justify-center pt-3">
                  <button
                    type="button"
                    disabled={isLoadingMore}
                    onClick={() => {
                      void handleLoadMoreNovels();
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1C16] hover:bg-[#0F261E] border border-white/[0.1] hover:border-white/[0.22] text-xs sm:text-sm font-semibold text-[#F2FAF6] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {isLoadingMore && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                    )}
                    <span>{isLoadingMore ? 'Loading...' : 'Load More Novels'}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
