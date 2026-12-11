import React, { useMemo, useState } from 'react';
import { BookOpen, BookText, Bookmark, FolderPlus, Heart, Play, Trash2, Tv } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useManga } from '../context/MangaContext';
import { useNovel } from '../context/NovelContext';
import { MangaPosterCard } from '../components/MangaPosterCard';
import type { WatchlistStatus } from '../types/anime';
import type { Manga, MangaLibraryStatus } from '../types/manga';
import { computeUnreadChapterCount } from '../utils/mangaLogic';

interface MyListPageProps {
  onNavigate: (path: string) => void;
}

type ListTab = 'all' | 'favorites' | WatchlistStatus | `col:${string}`;
type MangaTab = 'all' | 'favorites' | MangaLibraryStatus;

const STATUS_TABS: Array<{ key: ListTab; label: string }> = [
  { key: 'all', label: 'All Titles' },
  { key: 'watching', label: 'Currently Watching' },
  { key: 'plan_to_watch', label: 'Plan to Watch' },
  { key: 'completed', label: 'Completed' },
  { key: 'on_hold', label: 'On Hold' },
  { key: 'dropped', label: 'Dropped' },
  { key: 'favorites', label: 'Favourites' },
];

const MANGA_STATUS_TABS: Array<{ key: MangaTab; label: string }> = [
  { key: 'all', label: 'All Manga' },
  { key: 'reading', label: 'Reading' },
  { key: 'plan_to_read', label: 'Plan to Read' },
  { key: 'completed', label: 'Completed' },
  { key: 'on_hold', label: 'On Hold' },
  { key: 'dropped', label: 'Dropped' },
  { key: 'favorites', label: 'Favourites' },
];

export function MyListPage({ onNavigate }: MyListPageProps) {
  const { firebaseUser, loading } = useAuth();
  const {
    allKnownAnime,
    watchlist,
    customCollections,
    setWatchlistStatus,
    setWatchlistCollection,
    toggleFavorite,
    removeFromWatchlist,
    fetchOrGetAnimeBySlug,
  } = useLibrary();

  const {
    allKnownManga,
    mangaLibrary,
    readingProgress,
    setLibraryStatus,
    removeFromLibrary,
    toggleFavoriteManga,
    fetchOrGetMangaBySlug,
  } = useManga();

  const {
    novelCatalog,
    novelLibrary,
    novelProgress,
    toggleFavorite: toggleFavoriteNovel,
    removeFromLibrary: removeNovelFromLibrary,
  } = useNovel();

  const [activeMediaSection, setActiveMediaSection] = useState<'anime' | 'manga' | 'novels'>('anime');
  const [activeTab, setActiveTab] = useState<ListTab>('all');
  const [activeMangaTab, setActiveMangaTab] = useState<MangaTab>('all');
  const [collectionDrafts, setCollectionDrafts] = useState<Record<string, string>>({});
  const [editingCollectionId, setEditingCollectionId] = useState<string | null>(null);

  const attemptedAnimeHydrationRef = React.useRef<Set<string>>(new Set());
  const attemptedMangaHydrationRef = React.useRef<Set<string>>(new Set());

  React.useEffect(() => {
    const animeMap = new Map(allKnownAnime.map((a) => [a.id, a]));
    for (const entry of watchlist) {
      if (
        !animeMap.has(entry.animeId) &&
        entry.animeId.startsWith('anilist-') &&
        !attemptedAnimeHydrationRef.current.has(entry.animeId)
      ) {
        attemptedAnimeHydrationRef.current.add(entry.animeId);
        void fetchOrGetAnimeBySlug(entry.animeId);
      }
    }
  }, [watchlist, allKnownAnime, fetchOrGetAnimeBySlug]);

  React.useEffect(() => {
    const mMap = new Map(allKnownManga.map((m) => [m.id, m]));
    for (const entry of mangaLibrary) {
      if (
        !mMap.has(entry.mangaId) &&
        entry.mangaId.startsWith('anilist-') &&
        !attemptedMangaHydrationRef.current.has(entry.mangaId)
      ) {
        attemptedMangaHydrationRef.current.add(entry.mangaId);
        void fetchOrGetMangaBySlug(entry.mangaId);
      }
    }
  }, [mangaLibrary, allKnownManga, fetchOrGetMangaBySlug]);

  // Anime Entries
  const entriesWithAnime = useMemo(() => {
    const map = new Map(allKnownAnime.map((a) => [a.id, a]));
    return watchlist
      .map((entry) => ({ entry, anime: map.get(entry.animeId) }))
      .filter(
        (pair): pair is { entry: typeof pair.entry; anime: NonNullable<typeof pair.anime> } =>
          Boolean(pair.anime)
      )
      .sort((a, b) => b.entry.updatedAt - a.entry.updatedAt);
  }, [allKnownAnime, watchlist]);

  const filteredAnime = useMemo(() => {
    if (activeTab === 'all') return entriesWithAnime;
    if (activeTab === 'favorites') return entriesWithAnime.filter((x) => x.entry.isFavorite);
    if (activeTab.startsWith('col:')) {
      const targetCol = activeTab.slice(4);
      return entriesWithAnime.filter(
        (x) => (x.entry.customCollection || '').trim() === targetCol
      );
    }
    return entriesWithAnime.filter((x) => x.entry.status === activeTab);
  }, [entriesWithAnime, activeTab]);

  // Manga Entries
  const entriesWithManga = useMemo(() => {
    const map = new Map(allKnownManga.map((m) => [m.id, m]));
    return mangaLibrary
      .map((entry) => ({ entry, manga: map.get(entry.mangaId) }))
      .filter(
        (pair): pair is { entry: typeof pair.entry; manga: NonNullable<typeof pair.manga> } =>
          Boolean(pair.manga)
      )
      .sort((a, b) => b.entry.updatedAt - a.entry.updatedAt);
  }, [allKnownManga, mangaLibrary]);

  const filteredManga = useMemo(() => {
    if (activeMangaTab === 'all') return entriesWithManga;
    if (activeMangaTab === 'favorites') return entriesWithManga.filter((x) => x.entry.isFavorite);
    return entriesWithManga.filter((x) => x.entry.status === activeMangaTab);
  }, [entriesWithManga, activeMangaTab]);

  // Novel Entries
  const entriesWithNovels = useMemo(() => {
    const map = new Map(novelCatalog.map((n) => [n.id, n]));
    return Object.values(novelLibrary)
      .filter((entry) => entry.isBookmarked || entry.isFavorite || Boolean(entry.status))
      .map((entry) => ({ entry, novel: map.get(entry.novelId) }))
      .filter(
        (pair): pair is { entry: typeof pair.entry; novel: NonNullable<typeof pair.novel> } =>
          Boolean(pair.novel)
      )
      .sort((a, b) => b.entry.updatedAt - a.entry.updatedAt);
  }, [novelCatalog, novelLibrary]);

  if (!loading && !firebaseUser) {
    return (
      <main className="min-h-screen bg-[#050706] pt-28 pb-20 px-4">
        <div className="max-w-lg mx-auto py-8 text-center space-y-4">
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Your Personal Library
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed">
            Sign in to save anime and manga, mark favourites, track reading and watching progress, and organize your collection across devices.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-5 pt-2">
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/register')}
              className="p-0 bg-transparent border-0 text-sm font-medium text-white hover:text-madder-300 cursor-pointer"
            >
              Create Account
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#050706] pt-20 sm:pt-24 pb-20 lg:pb-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-8">
        {/* Top Header & Media Section Toggle */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
              My Saved Library
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              {entriesWithAnime.length} anime saved · {entriesWithManga.length} manga titles ·{' '}
              {entriesWithNovels.length} novels in library
            </p>
          </div>

          {/* Media Switcher: Anime vs Manga vs Novels */}
          <div className="flex flex-wrap items-center gap-5 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setActiveMediaSection('anime')}
              className={`inline-flex items-center gap-2 p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                activeMediaSection === 'anime'
                  ? 'border-madder-500 text-madder-400'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              <Tv className="w-3.5 h-3.5" />
              <span>Anime Watchlist ({entriesWithAnime.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveMediaSection('manga')}
              className={`inline-flex items-center gap-2 p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                activeMediaSection === 'manga'
                  ? 'border-madder-500 text-madder-400'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Manga Library ({entriesWithManga.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveMediaSection('novels')}
              className={`inline-flex items-center gap-2 p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                activeMediaSection === 'novels'
                  ? 'border-madder-500 text-madder-400'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              <BookText className="w-3.5 h-3.5" />
              <span>Novels ({entriesWithNovels.length})</span>
            </button>
          </div>
        </div>

        {/* ========================================================= */}
        {/* NOVELS SECTION                                            */}
        {/* ========================================================= */}
        {activeMediaSection === 'novels' ? (
          <div className="space-y-6">
            {entriesWithNovels.length === 0 ? (
              <div className="py-12 text-center space-y-4">
                <BookText className="w-12 h-12 text-slate-500 mx-auto" />
                <h2 className="font-display text-xl font-semibold text-white">
                  No novels in your library yet
                </h2>
                <p className="text-sm text-slate-400 max-w-md mx-auto">
                  Explore the Sora Two Novels library or discover related novels from your favorite anime pages and bookmark them here.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('/novels')}
                  className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                >
                  Browse Novels
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {entriesWithNovels.map(({ entry, novel }) => {
                  const prog = novelProgress[novel.id];
                  const firstCh = novel.chapters[0];
                  return (
                    <article
                      key={novel.id}
                      className="flex gap-4 py-3 border-b border-emerald-400/15"
                    >
                      <img
                        src={novel.coverUrl}
                        alt={novel.title}
                        referrerPolicy="no-referrer"
                        className="w-24 h-34 rounded-xl object-cover shrink-0 cursor-pointer"
                        onClick={() => onNavigate(`/novel/${novel.slug}`)}
                      />

                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-2.5">
                        <div>
                          <button
                            type="button"
                            onClick={() => onNavigate(`/novel/${novel.slug}`)}
                            className="p-0 bg-transparent border-0 font-display text-base font-semibold text-white hover:text-madder-300 text-left truncate block w-full cursor-pointer"
                          >
                            {novel.title}
                          </button>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                            {novel.author} · {novel.volumesCount} Vol. · {novel.status}
                          </p>

                          {prog && (
                            <div className="mt-2 space-y-1">
                              <div className="flex items-center justify-between text-[11px] font-mono text-slate-300">
                                <span>Ch. {prog.chapterNumber}</span>
                                <span>{prog.scrollPercentage}% read</span>
                              </div>
                              <div className="h-1.5 w-full bg-white/10 rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-madder-500 rounded-full"
                                  style={{
                                    width: `${Math.max(8, prog.scrollPercentage)}%`,
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-4 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              if (prog?.chapterId) {
                                onNavigate(`/read-novel/${novel.slug}/${prog.chapterId}`);
                              } else if (firstCh) {
                                onNavigate(`/read-novel/${novel.slug}/${firstCh.id}`);
                              } else {
                                onNavigate(`/novel/${novel.slug}`);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                          >
                            <BookText className="w-3.5 h-3.5" />
                            <span>{prog ? `Continue Ch. ${prog.chapterNumber}` : 'Read'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => toggleFavoriteNovel(novel.id)}
                            className={`p-0 bg-transparent border-0 transition-colors cursor-pointer ${
                              entry.isFavorite
                                ? 'text-amber-400'
                                : 'text-slate-400 hover:text-white'
                            }`}
                            aria-label="Toggle favourite novel"
                          >
                            <Heart className={`w-3.5 h-3.5 ${entry.isFavorite ? 'fill-current' : ''}`} />
                          </button>

                          <button
                            type="button"
                            onClick={() => void removeNovelFromLibrary(novel.id)}
                            className="p-0 bg-transparent border-0 text-slate-400 hover:text-amber-300 transition-colors ml-auto cursor-pointer"
                            aria-label="Remove novel from library"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ) : activeMediaSection === 'manga' ? (
          <div className="space-y-6">
            {/* Manga Tabs */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2" role="tablist">
              {MANGA_STATUS_TABS.map((tab) => {
                const count =
                  tab.key === 'all'
                    ? entriesWithManga.length
                    : tab.key === 'favorites'
                    ? entriesWithManga.filter((x) => x.entry.isFavorite).length
                    : entriesWithManga.filter((x) => x.entry.status === tab.key).length;

                const active = activeMangaTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveMangaTab(tab.key)}
                    className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-madder-500 text-madder-400 font-semibold'
                        : 'border-transparent text-slate-300 hover:text-white'
                    }`}
                  >
                    {tab.label} <span className="font-mono tabular-nums opacity-75 ml-1">({count})</span>
                  </button>
                );
              })}
            </div>

            {filteredManga.length === 0 ? (
              <div className="py-12 text-center space-y-4">
                <BookOpen className="w-12 h-12 text-slate-500 mx-auto" />
                <h2 className="font-display text-xl font-semibold text-white">
                  No manga in this list yet
                </h2>
                <p className="text-sm text-slate-400 max-w-md mx-auto">
                  Browse the Sora Two Japanese manga catalog and add series to track unread chapters and save favorites.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('/manga')}
                  className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                >
                  Browse Manga Catalog
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredManga.map(({ entry, manga }) => {
                  const prog = readingProgress.find((p) => p.mangaId === manga.id);
                  const unreadCount = computeUnreadChapterCount(
                    manga,
                    prog?.completedChapterIds || []
                  );

                  return (
                    <article
                      key={manga.id}
                      className="flex gap-4 py-3 border-b border-emerald-400/15"
                    >
                      <img
                        src={manga.coverImage}
                        alt={manga.title}
                        referrerPolicy="no-referrer"
                        className="w-24 h-34 rounded-xl object-cover shrink-0 cursor-pointer"
                        onClick={() => onNavigate(`/manga/${manga.slug}`)}
                      />

                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-2.5">
                        <div>
                          <button
                            type="button"
                            onClick={() => onNavigate(`/manga/${manga.slug}`)}
                            className="p-0 bg-transparent border-0 font-display text-base font-semibold text-white hover:text-madder-300 text-left truncate block w-full cursor-pointer"
                          >
                            {manga.title}
                          </button>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                            {manga.author} · {manga.demographic} · {manga.publicationStatus}
                          </p>

                          {/* Reading Progress Indicator */}
                          {prog && (
                            <div className="mt-2 space-y-1">
                              <div className="flex items-center justify-between text-[11px] font-mono text-slate-300">
                                <span>Ch. {prog.chapterNumber}</span>
                                <span>Page {prog.currentPage}/{prog.totalPages}</span>
                              </div>
                              <div className="h-1.5 w-full bg-white/10 rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-madder-500 rounded-full"
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.round((prog.currentPage / (prog.totalPages || 1)) * 100)
                                    )}%`,
                                  }}
                                />
                              </div>
                            </div>
                          )}

                          {unreadCount > 0 && (
                            <span className="inline-block mt-1.5 text-[10px] font-bold uppercase tracking-wider text-madder-400">
                              {unreadCount} unread chapters
                            </span>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-4 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              if (prog?.chapterId) {
                                onNavigate(`/read/${manga.slug}/${prog.chapterId}`);
                              } else {
                                const ch1 = manga.chapters[0];
                                if (ch1) onNavigate(`/read/${manga.slug}/${ch1.id}`);
                                else onNavigate(`/manga/${manga.slug}`);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>{prog ? 'Continue' : 'Read'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => toggleFavoriteManga(manga.id)}
                            className={`p-0 bg-transparent border-0 transition-colors cursor-pointer ${
                              entry.isFavorite
                                ? 'text-amber-400'
                                : 'text-slate-400 hover:text-white'
                            }`}
                            aria-label="Toggle favourite"
                          >
                            <Heart className={`w-3.5 h-3.5 ${entry.isFavorite ? 'fill-current' : ''}`} />
                          </button>

                          <button
                            type="button"
                            onClick={() => removeFromLibrary(manga.id)}
                            className="p-0 bg-transparent border-0 text-slate-400 hover:text-amber-300 transition-colors ml-auto cursor-pointer"
                            aria-label="Remove from library"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* ========================================================= */
          /* ANIME WATCHLIST SECTION                                   */
          /* ========================================================= */
          <div className="space-y-6">
            {/* Status + Custom Collection Tabs */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2" role="tablist">
              {STATUS_TABS.map((tab) => {
                const count =
                  tab.key === 'all'
                    ? entriesWithAnime.length
                    : tab.key === 'favorites'
                    ? entriesWithAnime.filter((x) => x.entry.isFavorite).length
                    : entriesWithAnime.filter((x) => x.entry.status === tab.key).length;

                const active = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.key)}
                    className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-madder-500 text-madder-400 font-semibold'
                        : 'border-transparent text-slate-300 hover:text-white'
                    }`}
                  >
                    {tab.label} <span className="font-mono tabular-nums opacity-75 ml-1">({count})</span>
                  </button>
                );
              })}

              {customCollections.map((col) => {
                const key: ListTab = `col:${col}`;
                const count = entriesWithAnime.filter(
                  (x) => (x.entry.customCollection || '').trim() === col
                ).length;
                const active = activeTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(key)}
                    className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-emerald-400 text-emerald-300 font-semibold'
                        : 'border-transparent text-emerald-400/80 hover:text-emerald-200'
                    }`}
                  >
                    {col} <span className="font-mono tabular-nums opacity-75 ml-1">({count})</span>
                  </button>
                );
              })}
            </div>

            {filteredAnime.length === 0 ? (
              <div className="py-12 text-center space-y-4">
                <h2 className="font-display text-xl font-semibold text-white">
                  No titles in this collection yet
                </h2>
                <p className="text-sm text-slate-400 max-w-md mx-auto">
                  Explore the Sora Two anime catalog and save series or films to track your episodes and custom collections.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('/discover')}
                  className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                >
                  Discover Anime
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {filteredAnime.map(({ entry, anime }) => {
                  const firstEp = anime.seasons[0]?.episodes[0];
                  const isEditingCol = editingCollectionId === anime.id;
                  const colValue =
                    collectionDrafts[anime.id] !== undefined
                      ? collectionDrafts[anime.id]
                      : entry.customCollection || '';

                  return (
                    <article
                      key={anime.id}
                      className="flex gap-4 py-3 border-b border-emerald-400/15"
                    >
                      <img
                        src={anime.posterImage}
                        alt={anime.title}
                        referrerPolicy="no-referrer"
                        className="w-24 h-34 rounded-xl object-cover shrink-0 cursor-pointer"
                        onClick={() => onNavigate(`/anime/${anime.slug}`)}
                      />

                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
                        <div>
                          <button
                            type="button"
                            onClick={() => onNavigate(`/anime/${anime.slug}`)}
                            className="p-0 bg-transparent border-0 font-display text-lg font-semibold text-white hover:text-madder-300 text-left truncate block w-full cursor-pointer"
                          >
                            {anime.title}
                          </button>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                            {anime.releaseYear} · {anime.type} · {anime.communityRating.toFixed(1)} ★
                          </p>
                          {entry.customCollection && !isEditingCol && (
                            <p className="text-xs text-emerald-300 mt-1">
                              Collection: {entry.customCollection}
                            </p>
                          )}
                        </div>

                        {isEditingCol && (
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              await setWatchlistCollection(anime.id, colValue);
                              setEditingCollectionId(null);
                            }}
                            className="flex items-center gap-3"
                          >
                            <input
                              type="text"
                              value={colValue}
                              onChange={(e) =>
                                setCollectionDrafts((prev) => ({
                                  ...prev,
                                  [anime.id]: e.target.value,
                                }))
                              }
                              placeholder="Collection name"
                              aria-label={`Custom collection name for ${anime.title}`}
                              className="flex-1 min-w-0 px-0 py-1 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-white focus:outline-none focus:border-madder-500"
                            />
                            <button
                              type="submit"
                              className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 shrink-0 cursor-pointer"
                            >
                              Save
                            </button>
                          </form>
                        )}

                        <div className="flex flex-wrap items-center gap-4">
                          {firstEp && (
                            <button
                              type="button"
                              onClick={() => onNavigate(`/watch/${anime.slug}/${firstEp.id}`)}
                              className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>Watch</span>
                            </button>
                          )}

                          <select
                            value={entry.status}
                            onChange={(e) =>
                              void setWatchlistStatus(anime.id, e.target.value as WatchlistStatus)
                            }
                            aria-label={`Watch status for ${anime.title}`}
                            className="px-0 py-1 rounded-none bg-transparent border-0 text-xs text-slate-200 focus:outline-none cursor-pointer"
                          >
                            <option value="watching" className="bg-[#0A0F0D]">Currently Watching</option>
                            <option value="plan_to_watch" className="bg-[#0A0F0D]">Plan to Watch</option>
                            <option value="completed" className="bg-[#0A0F0D]">Completed</option>
                            <option value="on_hold" className="bg-[#0A0F0D]">On Hold</option>
                            <option value="dropped" className="bg-[#0A0F0D]">Dropped</option>
                          </select>

                          <button
                            type="button"
                            onClick={() => toggleFavorite(anime.id)}
                            className={`p-0 bg-transparent border-0 transition-colors cursor-pointer ${
                              entry.isFavorite
                                ? 'text-amber-400'
                                : 'text-slate-400 hover:text-white'
                            }`}
                            aria-label="Toggle favourite"
                          >
                            <Heart className={`w-3.5 h-3.5 ${entry.isFavorite ? 'fill-current' : ''}`} />
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setEditingCollectionId(isEditingCol ? null : anime.id)
                            }
                            className="p-0 bg-transparent border-0 text-slate-400 hover:text-white transition-colors cursor-pointer"
                            aria-label="Edit custom collection"
                          >
                            <FolderPlus className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => void removeFromWatchlist(anime.id)}
                            className="p-0 bg-transparent border-0 text-slate-400 hover:text-amber-300 transition-colors ml-auto cursor-pointer"
                            aria-label="Remove from My List"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
