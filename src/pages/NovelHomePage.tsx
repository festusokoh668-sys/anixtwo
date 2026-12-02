import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  BookText,
  ChevronRight,
  Clock,
  Filter,
  Loader2,
  Play,
  Search,
  Star,
} from 'lucide-react';
import { useNovel } from '../context/NovelContext';
import { MediaCategorySwitcher } from '../components/MediaCategorySwitcher';
import { ALL_NOVEL_GENRES, filterAndSortNovels } from '../data/novelCatalog';
import type { LightNovel, NovelBrowseFilters, NovelPublicationStatus, NovelSortOption } from '../types/novel';

interface NovelHomePageProps {
  onNavigate: (path: string) => void;
}

export function NovelHomePage({ onNavigate }: NovelHomePageProps) {
  const {
    novelCatalog,
    loadingCatalog,
    novelProgress,
    searchRemoteNovels,
  } = useNovel();

  const [filters, setFilters] = useState<NovelBrowseFilters>({
    query: '',
    genre: 'All',
    status: 'All',
    sortBy: 'popularity',
  });
  const [remoteResults, setRemoteResults] = useState<LightNovel[] | null>(null);
  const [searchingRemote, setSearchingRemote] = useState(false);

  const hasActiveRemoteQuery = Boolean(
    filters.query.trim() ||
      filters.genre !== 'All' ||
      (filters.status !== 'All' && filters.status !== 'all') ||
      filters.sortBy !== 'popularity'
  );

  useEffect(() => {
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
          }
        })
        .catch(() => {
          if (!cancelled) setRemoteResults(null);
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

  const featuredNovel = useMemo(
    () => novelCatalog.find((n) => n.slug === 'solo-leveling-novel') || novelCatalog[0],
    [novelCatalog]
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

  return (
    <main className="min-h-screen bg-[#04140E] text-white pb-20">
      {/* Category Switcher Bar */}
      <div className="pt-24 pb-4 px-4 sm:px-8 max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <MediaCategorySwitcher active="novels" onNavigate={onNavigate} />
        <p className="text-xs font-mono uppercase tracking-[0.2em] text-slate-400">
          Novels · Live Multi-Source Reader
        </p>
      </div>

      {/* Featured Novel Hero */}
      {featuredNovel && (
        <section className="max-w-7xl mx-auto px-4 sm:px-8 mb-10">
          <div className="relative rounded-3xl overflow-hidden border border-emerald-400/20 bg-[#082117] shadow-2xl">
            <img
              src={featuredNovel.bannerUrl || featuredNovel.coverUrl}
              alt={featuredNovel.title}
              className="absolute inset-0 w-full h-full object-cover opacity-35"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#082117] via-black/45 to-transparent" />
            <div className="relative p-6 sm:p-10 flex flex-col md:flex-row items-start md:items-center gap-6 md:gap-8">
              <img
                src={featuredNovel.coverUrl}
                alt={featuredNovel.title}
                className="w-32 sm:w-40 aspect-[2/3] object-cover rounded-2xl border border-emerald-400/20 shadow-2xl shrink-0"
              />
              <div className="space-y-4 max-w-2xl">
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-madder-400">
                  <span className="uppercase tracking-[0.2em] font-semibold">Featured Novel</span>
                  <span className="text-slate-600">·</span>
                  <span className="text-slate-300">{featuredNovel.status}</span>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1 text-amber-400">
                    <Star className="w-3.5 h-3.5 fill-amber-400" />
                    {featuredNovel.rating.toFixed(1)}
                  </span>
                </div>

                <div>
                  <h1 className="font-display text-2xl sm:text-4xl font-bold text-white leading-tight">
                    {featuredNovel.title}
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-400 mt-1">
                    By {featuredNovel.author}
                    {featuredNovel.volumesCount > 0
                      ? ` · ${featuredNovel.volumesCount} Volumes`
                      : ''}
                  </p>
                </div>

                <p className="text-sm text-slate-300 leading-relaxed line-clamp-3">
                  {featuredNovel.synopsis}
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => onNavigate(`/novel/${featuredNovel.slug}`)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-madder-600 hover:bg-madder-500 text-white text-sm font-semibold shadow-lg shadow-madder-600/25 transition-all"
                  >
                    <BookOpen className="w-4 h-4" />
                    Read Chapters
                  </button>
                  {featuredNovel.linkedAnimeSlug && (
                    <button
                      type="button"
                      onClick={() => onNavigate(`/anime/${featuredNovel.linkedAnimeSlug}`)}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0C2E20]/75 hover:bg-white/10 border border-emerald-400/20 text-sm font-medium text-slate-200 transition-colors"
                    >
                      <Play className="w-4 h-4" />
                      Anime Adaptation
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Continue Reading Rail */}
      {continueReadingList.length > 0 && (
        <section className="max-w-7xl mx-auto px-4 sm:px-8 mb-10">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-lg sm:text-xl font-bold text-white flex items-center gap-2">
              <Clock className="w-5 h-5 text-madder-400" />
              Continue Reading
            </h2>
          </div>

          <div className="flex items-start gap-4 overflow-x-auto scrollbar-hide pb-2">
            {continueReadingList.map(({ novel, progress }) => (
              <button
                key={novel.id}
                type="button"
                onClick={() => onNavigate(`/read-novel/${novel.slug}/${progress.chapterId}`)}
                className="group w-72 sm:w-80 shrink-0 text-left rounded-2xl border border-emerald-400/20 bg-[#082117] hover:border-madder-500/40 p-3.5 flex items-center gap-3.5 transition-all"
              >
                <img
                  src={novel.coverUrl}
                  alt={novel.title}
                  className="w-16 h-24 rounded-xl object-cover border border-emerald-400/20 shrink-0"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="text-sm font-semibold text-white truncate group-hover:text-madder-300 transition-colors">
                    {novel.title}
                  </p>
                  <p className="text-xs text-slate-400 truncate">
                    Ch. {progress.chapterNumber}: {progress.chapterTitle}
                  </p>
                  <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-madder-500 rounded-full"
                      style={{ width: `${Math.max(8, progress.scrollPercentage)}%` }}
                    />
                  </div>
                  <p className="text-[11px] font-mono text-slate-500">
                    {progress.scrollPercentage}% read
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Search & Filter Toolbar */}
      <section className="max-w-7xl mx-auto px-4 sm:px-8 mb-8">
        <div className="rounded-2xl border border-emerald-400/20 bg-[#082117] p-4 space-y-4">
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filters.query}
                onChange={(e) => setFilters((prev) => ({ ...prev, query: e.target.value }))}
                placeholder="Search novels by title, author, or keyword..."
                className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-madder-500"
              />
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-400 shrink-0" />
                <select
                  aria-label="Filter by genre"
                  value={filters.genre}
                  onChange={(e) => setFilters((prev) => ({ ...prev, genre: e.target.value }))}
                  className="px-3 py-2.5 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-xs font-medium text-slate-200 focus:outline-none focus:border-madder-500"
                >
                  <option value="All" className="bg-[#082117]">
                    All Genres
                  </option>
                  {ALL_NOVEL_GENRES.map((genre) => (
                    <option key={genre} value={genre} className="bg-[#082117]">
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
                className="px-3 py-2.5 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-xs font-medium text-slate-200 focus:outline-none focus:border-madder-500"
              >
                <option value="All" className="bg-[#082117]">
                  All Status
                </option>
                <option value="Ongoing" className="bg-[#082117]">
                  Ongoing
                </option>
                <option value="Completed" className="bg-[#082117]">
                  Completed
                </option>
                <option value="Hiatus" className="bg-[#082117]">
                  Hiatus
                </option>
              </select>

              <select
                aria-label="Sort novels"
                value={filters.sortBy}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, sortBy: e.target.value as NovelSortOption }))
                }
                className="px-3 py-2.5 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-xs font-medium text-slate-200 focus:outline-none focus:border-madder-500"
              >
                <option value="popularity" className="bg-[#082117]">
                  Most Popular
                </option>
                <option value="rating" className="bg-[#082117]">
                  Highest Rated
                </option>
                <option value="newest" className="bg-[#082117]">
                  Newest Release
                </option>
                <option value="title" className="bg-[#082117]">
                  Title A–Z
                </option>
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* Novels Catalog Grid */}
      <section className="max-w-7xl mx-auto px-4 sm:px-8">
        <div className="flex items-center justify-between mb-5">
          <h2 className="font-display text-lg sm:text-xl font-bold text-white flex items-center gap-2">
            <BookText className="w-5 h-5 text-madder-400" />
            Novels Catalog
            <span className="text-xs font-mono font-normal text-slate-400 ml-1">
              ({filteredNovels.length})
            </span>
          </h2>
          {(loadingCatalog || searchingRemote) && (
            <span className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
              Syncing catalog...
            </span>
          )}
        </div>

        {filteredNovels.length === 0 ? (
          <div className="rounded-2xl border border-emerald-400/20 bg-[#082117] p-12 text-center space-y-3">
            <BookText className="w-10 h-10 text-slate-500 mx-auto" />
            <p className="text-base font-semibold text-white">No novels match your filter</p>
            <p className="text-sm text-slate-400">
              Try clearing your search query or selecting a broader genre.
            </p>
            <button
              type="button"
              onClick={() =>
                setFilters({ query: '', genre: 'All', status: 'All', sortBy: 'popularity' })
              }
              className="mt-2 px-4 py-2 rounded-xl bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white transition-colors"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 sm:gap-5">
            {filteredNovels.map((novel) => {
              const prog = novelProgress[novel.id];
              return (
                <button
                  key={novel.id}
                  type="button"
                  onClick={() => onNavigate(`/novel/${novel.slug}`)}
                  className="group text-left flex flex-col rounded-2xl border border-emerald-400/20 bg-[#082117] overflow-hidden hover:border-madder-500/45 hover:-translate-y-1 transition-all duration-200"
                >
                  <div className="relative aspect-[2/3] w-full overflow-hidden bg-[#0C2E20]/75">
                    <img
                      src={novel.coverUrl}
                      alt={novel.title}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-transparent" />
                    <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-[#020B08]/80 backdrop-blur-sm text-[10px] font-mono uppercase text-slate-200 border border-emerald-400/20">
                      {novel.status}
                    </div>
                    <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md bg-[#020B08]/80 backdrop-blur-sm text-[11px] font-mono text-amber-400 inline-flex items-center gap-1 border border-emerald-400/20">
                      <Star className="w-3 h-3 fill-amber-400" />
                      {novel.rating.toFixed(1)}
                    </div>
                    <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between text-[11px] text-slate-300">
                      <span className="truncate">{novel.releaseYear}</span>
                      <span className="inline-flex items-center gap-0.5 text-madder-300 font-medium shrink-0">
                        Read
                        <ChevronRight className="w-3 h-3" />
                      </span>
                    </div>
                  </div>
                  <div className="p-3.5 space-y-1.5 flex-1 flex flex-col justify-between">
                    <div>
                      <h3 className="font-display text-sm font-bold text-white line-clamp-2 group-hover:text-madder-300 transition-colors">
                        {novel.title}
                      </h3>
                      <p className="text-xs text-slate-400 truncate mt-0.5">{novel.author}</p>
                    </div>
                    {prog ? (
                      <p className="text-[11px] font-mono text-madder-400 truncate pt-1">
                        Resume Ch. {prog.chapterNumber}
                      </p>
                    ) : (
                      <p className="text-[11px] text-slate-500 truncate pt-1">
                        {novel.genres.slice(0, 2).join(' · ') || 'Novel'}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
