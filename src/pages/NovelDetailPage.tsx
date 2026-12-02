import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  Bookmark,
  BookOpen,
  BookText,
  Check,
  ChevronRight,
  Download,
  Globe,
  Heart,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNovel } from '../context/NovelContext';
import { useOffline } from '../context/OfflineContext';
import {
  buildNovelBatchDownloadKey,
  buildNovelChapterBatches,
  buildOfflineNovelChapterKey,
  isGuestChapterAllowedOnline,
  NOVEL_BATCH_SIZE,
} from '../utils/offlineManifestLogic';
import type { LightNovel, NovelLibraryStatus } from '../types/novel';
import type { NovelChapterMeta } from '../lib/novels/types';

interface NovelDetailPageProps {
  slug: string;
  onNavigate: (path: string) => void;
}

const LIBRARY_STATUS_OPTIONS: Array<{ value: NovelLibraryStatus; label: string }> = [
  { value: 'reading', label: 'Currently Reading' },
  { value: 'plan_to_read', label: 'Plan to Read' },
  { value: 'completed', label: 'Completed' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'dropped', label: 'Dropped' },
];

export function NovelDetailPage({ slug, onNavigate }: NovelDetailPageProps) {
  const { firebaseUser, openSignInGate } = useAuth();
  const {
    getNovelBySlug,
    fetchOrGetNovelBySlug,
    fetchChaptersForNovel,
    availableSources,
    getLibraryEntry,
    setLibraryStatus,
    toggleBookmark,
    toggleFavorite,
    getReadingProgress,
  } = useNovel();
  const {
    isOnline,
    getSavedNovelChapter,
    getSavedNovelChaptersForSlug,
    getActiveDownload,
    saveNovelChapterOffline,
    saveNovelBatchOffline,
    cancelOfflineDownload,
  } = useOffline();

  const cachedNovel = useMemo(() => getNovelBySlug(slug), [getNovelBySlug, slug]);
  const savedOfflineChapters = useMemo(
    () => getSavedNovelChaptersForSlug(slug),
    [getSavedNovelChaptersForSlug, slug]
  );

  const offlineFallbackNovel = useMemo<LightNovel | null>(() => {
    if (savedOfflineChapters.length === 0) return null;
    const first = savedOfflineChapters[0];
    return {
      id: first.novelId,
      slug: first.novelSlug,
      title: first.novelTitle,
      japaneseTitle: '',
      altTitles: [],
      author: first.author || 'Saved Offline',
      publisher: 'Saved Offline',
      synopsis: 'Saved locally on this device for offline reading.',
      coverUrl: first.coverUrl || '',
      bannerUrl: first.coverUrl || '',
      genres: [],
      status: 'Ongoing',
      rating: 0,
      viewsCount: 0,
      volumesCount: 0,
      chaptersCount: savedOfflineChapters.length,
      releaseYear: new Date(first.downloadedAt).getFullYear(),
      chapters: [],
    };
  }, [savedOfflineChapters]);

  const [resolvedNovel, setResolvedNovel] = useState<LightNovel | null>(cachedNovel || null);
  const [loadingNovel, setLoadingNovel] = useState<boolean>(!cachedNovel);

  const novel = cachedNovel || resolvedNovel || offlineFallbackNovel;

  const [chapters, setChapters] = useState<NovelChapterMeta[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string>('');
  const [selectedSourceOverride, setSelectedSourceOverride] = useState<string>('');
  const [loadingChapters, setLoadingChapters] = useState<boolean>(false);
  const [chaptersLoadedOnce, setChaptersLoadedOnce] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [chapterQuery, setChapterQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');

  useEffect(() => {
    if (cachedNovel) {
      setResolvedNovel(cachedNovel);
      setLoadingNovel(false);
      return;
    }
    if (!isOnline) {
      setLoadingNovel(false);
      return;
    }
    let cancelled = false;
    setLoadingNovel(true);
    fetchOrGetNovelBySlug(slug)
      .then((found) => {
        if (!cancelled) setResolvedNovel(found);
      })
      .finally(() => {
        if (!cancelled) setLoadingNovel(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, cachedNovel, isOnline, fetchOrGetNovelBySlug]);

  const offlineSynthesizedChapters = useMemo<NovelChapterMeta[]>(
    () =>
      savedOfflineChapters.map((c) => ({
        id: c.chapterId,
        number: c.chapterNumber,
        title: c.chapterTitle,
        url: c.chapterUrl,
        sourceId: c.sourceId,
      })),
    [savedOfflineChapters]
  );

  // Fetch real scraped chapters from /api/novels/chapters whenever novel or source changes
  useEffect(() => {
    if (!novel) return;
    if (!isOnline) {
      setChapters(offlineSynthesizedChapters);
      setActiveSourceId(savedOfflineChapters[0]?.sourceId || 'offline');
      setLoadingChapters(false);
      setChaptersLoadedOnce(true);
      return;
    }

    let cancelled = false;
    setLoadingChapters(true);
    setChapters([]);

    fetchChaptersForNovel(novel, selectedSourceOverride || undefined)
      .then((res) => {
        if (cancelled) return;
        const live = res.chapters || [];
        setChapters(live.length > 0 ? live : offlineSynthesizedChapters);
        setActiveSourceId(
          res.sourceUsed || selectedSourceOverride || res.availableSources?.[0]?.id || ''
        );
      })
      .catch(() => {
        if (!cancelled) {
          setChapters(offlineSynthesizedChapters);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingChapters(false);
          setChaptersLoadedOnce(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    novel?.id,
    novel?.title,
    selectedSourceOverride,
    reloadNonce,
    isOnline,
    offlineSynthesizedChapters,
    fetchChaptersForNovel,
  ]);

  const libraryEntry = novel ? getLibraryEntry(novel.id) : undefined;
  const progress = novel ? getReadingProgress(novel.id) : undefined;
  const completedSet = useMemo(
    () => new Set(progress?.completedChapterIds || []),
    [progress?.completedChapterIds]
  );

  const chapterBatches = useMemo(
    () => buildNovelChapterBatches(chapters, NOVEL_BATCH_SIZE),
    [chapters]
  );

  const filteredChapters = useMemo(() => {
    const q = chapterQuery.trim().toLowerCase();
    const list = q
      ? chapters.filter(
          (ch) =>
            ch.title.toLowerCase().includes(q) ||
            String(ch.number).includes(q) ||
            `chapter ${ch.number}`.includes(q)
        )
      : [...chapters];

    list.sort((a, b) => (sortOrder === 'asc' ? a.number - b.number : b.number - a.number));
    return list;
  }, [chapters, chapterQuery, sortOrder]);

  if (!novel && loadingNovel) {
    return (
      <main className="min-h-screen bg-[#04140E] pt-28 pb-16 px-4 flex items-center justify-center">
        <div className="text-center space-y-3">
          <Loader2 className="w-9 h-9 text-madder-400 animate-spin mx-auto" />
          <p className="text-sm font-mono text-slate-300">Loading novel metadata...</p>
        </div>
      </main>
    );
  }

  if (!novel) {
    return (
      <main className="min-h-screen bg-[#04140E] pt-28 pb-16 px-4 text-center space-y-4">
        <BookText className="w-10 h-10 text-slate-500 mx-auto" />
        <h1 className="font-display text-2xl font-bold text-white">Novel Not Found</h1>
        <p className="text-sm text-slate-400">
          We couldn&apos;t find this novel in the catalog.
        </p>
        <button
          type="button"
          onClick={() => onNavigate(isOnline ? '/novels' : '/downloads')}
          className="px-5 py-2.5 rounded-xl bg-madder-600 hover:bg-madder-500 text-sm font-semibold text-white cursor-pointer"
        >
          {isOnline ? 'Back to Novels' : 'Open Offline Downloads'}
        </button>
      </main>
    );
  }

  const openChapter = (ch: NovelChapterMeta) => {
    const savedOffline = getSavedNovelChapter(novel.slug, ch.id, ch.number);
    const allowed = isGuestChapterAllowedOnline({
      isAuthenticated: Boolean(firebaseUser),
      isOnline,
      isSavedOffline: Boolean(savedOffline),
      chapterNumber: ch.number,
    });
    const src = ch.sourceId || activeSourceId;
    const offlineFlag = !isOnline ? '&offline=1' : '';
    const qs = src ? `?source=${encodeURIComponent(src)}${offlineFlag}` : !isOnline ? '?offline=1' : '';
    const targetUrl = `/read-novel/${novel.slug}/${encodeURIComponent(ch.id)}${qs}`;

    if (!allowed) {
      openSignInGate('novel_ch1', { returnTo: targetUrl });
      return;
    }
    onNavigate(targetUrl);
  };

  const firstChapter = chapters[0] || null;
  const resumeChapter = progress
    ? chapters.find(
        (c) => c.id === progress.chapterId || c.number === progress.chapterNumber
      ) || firstChapter
    : firstChapter;

  const activeSourceName =
    availableSources.find((s) => s.id === activeSourceId)?.name ||
    (isOnline ? 'External Sources' : 'Offline Device Storage');

  return (
    <main className="min-h-screen bg-[#04140E] text-white pb-20">
      {/* Top Backdrop Banner */}
      <div className="relative pt-24 pb-10 border-b border-emerald-400/20 overflow-hidden">
        {novel.bannerUrl || novel.coverUrl ? (
          <img
            src={novel.bannerUrl || novel.coverUrl}
            alt={novel.title}
            className="absolute inset-0 w-full h-full object-cover opacity-20"
          />
        ) : null}
        <div className="absolute inset-0 bg-gradient-to-t from-[#04140E] via-black/40 to-black/20" />

        <div className="relative max-w-6xl mx-auto px-4 sm:px-8 space-y-6">
          <button
            type="button"
            onClick={() => onNavigate('/novels')}
            className="inline-flex items-center gap-2 text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Novels
          </button>

          <div className="flex flex-col md:flex-row gap-6 md:gap-8 items-start">
            {novel.coverUrl && (
              <img
                src={novel.coverUrl}
                alt={novel.title}
                className="w-40 sm:w-48 aspect-[2/3] object-cover rounded-2xl border border-emerald-400/20 shadow-2xl shrink-0"
              />
            )}

            <div className="flex-1 space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <span className="px-2.5 py-0.5 rounded-md bg-madder-600/20 border border-madder-500/35 text-madder-300 uppercase">
                  Novel
                </span>
                <span className="px-2.5 py-0.5 rounded-md bg-[#0C2E20]/75 border border-emerald-400/20 text-slate-300">
                  {novel.status}
                </span>
                {novel.rating > 0 && (
                  <span className="inline-flex items-center gap-1 text-amber-400">
                    <Star className="w-3.5 h-3.5 fill-amber-400" />
                    {novel.rating.toFixed(1)}
                  </span>
                )}
                <span className="text-slate-400">{novel.releaseYear}</span>
                {novel.volumesCount > 0 && (
                  <span className="text-slate-400">· {novel.volumesCount} Volumes</span>
                )}
                {savedOfflineChapters.length > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                    {savedOfflineChapters.length} Saved Offline
                  </span>
                )}
              </div>

              <div>
                <h1 className="font-display text-2xl sm:text-4xl font-bold text-white leading-tight">
                  {novel.title}
                </h1>
                {novel.japaneseTitle && novel.japaneseTitle !== novel.title && (
                  <p className="text-xs sm:text-sm text-slate-400 mt-1">{novel.japaneseTitle}</p>
                )}
              </div>

              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-300">
                <span>
                  <span className="text-slate-500">Author:</span> {novel.author}
                </span>
                {novel.illustrator && (
                  <span>
                    <span className="text-slate-500">Illustrator:</span> {novel.illustrator}
                  </span>
                )}
              </div>

              <p className="text-sm text-slate-300 leading-relaxed max-w-3xl whitespace-pre-line">
                {novel.synopsis}
              </p>

              <div className="flex flex-wrap gap-2">
                {novel.genres.map((genre) => (
                  <span
                    key={genre}
                    className="px-2.5 py-1 rounded-lg bg-[#0C2E20]/75 border border-emerald-400/20 text-xs text-slate-300"
                  >
                    {genre}
                  </span>
                ))}
              </div>

              {/* Action Row */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {resumeChapter ? (
                  <button
                    type="button"
                    onClick={() => openChapter(resumeChapter)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-madder-600 hover:bg-madder-500 text-white text-sm font-semibold shadow-lg shadow-madder-600/25 transition-all cursor-pointer"
                  >
                    <BookOpen className="w-4 h-4" />
                    {progress
                      ? `Resume Ch. ${resumeChapter.number}`
                      : `Start Reading Ch. ${resumeChapter.number}`}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={loadingChapters}
                    onClick={() => setReloadNonce((n) => n + 1)}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white/10 text-slate-200 text-sm font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    {loadingChapters ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Finding Chapters...
                      </>
                    ) : (
                      <>
                        <RefreshCw className="w-4 h-4" />
                        Retry Chapter Lookup
                      </>
                    )}
                  </button>
                )}

                <select
                  aria-label="Novel reading status"
                  value={libraryEntry?.status || ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      setLibraryStatus(novel.id, e.target.value as NovelLibraryStatus);
                    }
                  }}
                  className="px-3.5 py-2.5 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-xs font-semibold text-slate-200 focus:outline-none focus:border-madder-500 cursor-pointer"
                >
                  <option value="" className="bg-[#082117]">
                    + Add to Reading List
                  </option>
                  {LIBRARY_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value} className="bg-[#082117]">
                      {opt.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => toggleBookmark(novel.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    libraryEntry?.isBookmarked
                      ? 'bg-madder-600/20 border-madder-500/50 text-madder-300'
                      : 'bg-[#0C2E20]/75 border-emerald-400/20 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  <Bookmark
                    className={`w-4 h-4 ${libraryEntry?.isBookmarked ? 'fill-madder-400' : ''}`}
                  />
                  {libraryEntry?.isBookmarked ? 'Bookmarked' : 'Bookmark'}
                </button>

                <button
                  type="button"
                  onClick={() => toggleFavorite(novel.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    libraryEntry?.isFavorite
                      ? 'bg-madder-600/20 border-madder-500/50 text-madder-300'
                      : 'bg-[#0C2E20]/75 border-emerald-400/20 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  <Heart
                    className={`w-4 h-4 ${libraryEntry?.isFavorite ? 'fill-madder-400' : ''}`}
                  />
                  Favorite
                </button>

                {novel.linkedAnimeSlug && (
                  <button
                    type="button"
                    onClick={() => onNavigate(`/anime/${novel.linkedAnimeSlug}`)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#0C2E20]/75 hover:bg-white/10 border border-emerald-400/20 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Watch Anime
                  </button>
                )}

                {novel.linkedMangaSlug && (
                  <button
                    type="button"
                    onClick={() => onNavigate(`/manga/${novel.linkedMangaSlug}`)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#0C2E20]/75 hover:bg-white/10 border border-emerald-400/20 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    Read Manga
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Live Chapters List + 100-Chapter Batch Offline Downloads */}
      <section className="max-w-6xl mx-auto px-4 sm:px-8 pt-10 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
              <BookText className="w-5 h-5 text-madder-400" />
              Chapters
              {!loadingChapters && (
                <span className="text-xs font-mono font-normal text-slate-400 tabular-nums">
                  ({chapters.length} available)
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Source: <span className="text-slate-200 font-medium">{activeSourceName}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Source Switcher */}
            {isOnline && (
              <label className="relative inline-flex items-center">
                <Globe className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                <select
                  aria-label="Switch novel source"
                  value={selectedSourceOverride || activeSourceId}
                  onChange={(e) => setSelectedSourceOverride(e.target.value)}
                  className="pl-8 pr-6 py-2 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-xs font-semibold text-white focus:outline-none focus:border-madder-500 cursor-pointer"
                >
                  <option value="" className="bg-[#082117]">
                    Auto (Best Match)
                  </option>
                  {availableSources.map((src) => (
                    <option key={src.id} value={src.id} className="bg-[#082117]">
                      {src.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={chapterQuery}
                onChange={(e) => setChapterQuery(e.target.value)}
                placeholder="Filter chapters..."
                className="pl-8 pr-3 py-2 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-madder-500 w-44 sm:w-56"
              />
            </div>

            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0C2E20]/75 hover:bg-white/10 border border-emerald-400/20 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
            >
              {sortOrder === 'asc' ? (
                <>
                  <ArrowUpNarrowWide className="w-3.5 h-3.5" />
                  Ch. 1 First
                </>
              ) : (
                <>
                  <ArrowDownWideNarrow className="w-3.5 h-3.5" />
                  Latest First
                </>
              )}
            </button>
          </div>
        </div>

        {/* 100-Chapter Batch Offline Downloads Bar */}
        {!loadingChapters && chapterBatches.length > 0 && isOnline && (
          <div className="rounded-xl border border-emerald-400/20 bg-[#082117] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 text-madder-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                  Offline Novel Packs (100 Chapters per Batch)
                </h3>
              </div>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {savedOfflineChapters.length}/{chapters.length} chapters saved on device
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {chapterBatches.map((batch) => {
                const batchKey = buildNovelBatchDownloadKey(novel.slug, batch.batchIndex);
                const activeBatch = getActiveDownload(batchKey);
                const savedInBatch = batch.chapters.filter((ch) =>
                  Boolean(getSavedNovelChapter(novel.slug, ch.id, ch.number))
                ).length;
                const allSaved = savedInBatch >= batch.chapters.length;

                return (
                  <button
                    key={batch.batchIndex}
                    type="button"
                    onClick={() => {
                      if (activeBatch) {
                        cancelOfflineDownload(batchKey);
                        return;
                      }
                      if (allSaved) {
                        onNavigate('/downloads');
                        return;
                      }
                      void saveNovelBatchOffline({
                        novel,
                        chapters: batch.chapters,
                        batchIndex: batch.batchIndex,
                        label: batch.label,
                        sourceId: activeSourceId,
                      });
                    }}
                    title={
                      activeBatch
                        ? `Downloading ${batch.label} (${activeBatch.progress}%) — click to cancel`
                        : allSaved
                          ? `${batch.label} saved offline — open Downloads`
                          : `Download ${batch.label} (${batch.chapters.length} chapters) for offline reading`
                    }
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                      activeBatch
                        ? 'border-madder-500 bg-madder-600/20 text-madder-200'
                        : allSaved
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                          : 'border-emerald-400/20 bg-[#0C2E20]/75 text-slate-200 hover:border-madder-500/60 hover:text-white'
                    }`}
                  >
                    {activeBatch ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                        <span>
                          {batch.label} · {activeBatch.progress}%
                        </span>
                        <X className="w-3 h-3 text-slate-400" />
                      </>
                    ) : allSaved ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>{batch.label} Saved</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 text-madder-400" />
                        <span>
                          {batch.label}
                          {savedInBatch > 0 ? ` (${savedInBatch}/${batch.chapters.length})` : ''}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Loading Skeleton */}
        {loadingChapters && (
          <div className="divide-y divide-white/[0.06] rounded-xl border border-emerald-400/20 bg-[#082117] animate-pulse">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="h-14 px-4 flex items-center justify-between">
                <div className="h-4 w-48 bg-white/10 rounded" />
                <div className="h-4 w-16 bg-white/10 rounded" />
              </div>
            ))}
          </div>
        )}

        {/* Graceful Error/Empty State — ZERO mock chapters */}
        {!loadingChapters && chaptersLoadedOnce && chapters.length === 0 && (
          <div className="rounded-2xl border border-emerald-400/20 bg-[#082117] p-8 sm:p-10 text-center space-y-4">
            <AlertCircle className="w-9 h-9 text-madder-400 mx-auto" />
            <div className="space-y-1.5">
              <h3 className="font-display text-lg font-bold text-white">
                Chapter currently unavailable from external sources
              </h3>
              <p className="text-sm text-slate-400 max-w-md mx-auto">
                No verified chapters were found on {activeSourceName} for this title. Switch to
                another external source below or retry.
              </p>
            </div>
            {isOnline && (
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <select
                  aria-label="Switch source"
                  value={selectedSourceOverride || activeSourceId}
                  onChange={(e) => setSelectedSourceOverride(e.target.value)}
                  className="px-3.5 py-2 rounded-xl bg-[#0C2E20]/75 border border-emerald-400/20 text-xs font-semibold text-white focus:outline-none focus:border-madder-500"
                >
                  <option value="" className="bg-[#082117]">
                    Auto (All Sources)
                  </option>
                  {availableSources.map((src) => (
                    <option key={src.id} value={src.id} className="bg-[#082117]">
                      Switch Source: {src.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry
                </button>
              </div>
            )}
          </div>
        )}

        {/* Clean Vertical Chapter List (Ch. 1, Ch. 2, Ch. 3...) */}
        {!loadingChapters && filteredChapters.length > 0 && (
          <div className="divide-y divide-white/[0.06] rounded-xl border border-emerald-400/20 bg-[#082117]/80 max-h-[680px] overflow-y-auto px-3 sm:px-5">
            {filteredChapters.map((ch) => {
              const isCompleted = completedSet.has(ch.id);
              const isCurrent = progress?.chapterId === ch.id;
              const chOfflineKey = buildOfflineNovelChapterKey(novel.slug, ch.id);
              const savedOffline = getSavedNovelChapter(novel.slug, ch.id, ch.number);
              const activeDownload = getActiveDownload(chOfflineKey);

              return (
                <div
                  key={ch.id}
                  onClick={() => openChapter(ch)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openChapter(ch);
                    }
                  }}
                  className="group flex items-center justify-between gap-3 py-3 cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`shrink-0 flex items-center justify-center ${
                        isCompleted ? 'text-emerald-400' : 'text-slate-600'
                      }`}
                      aria-hidden="true"
                    >
                      <Check className="w-4 h-4" />
                    </span>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`font-mono font-bold text-sm tabular-nums ${
                            isCurrent ? 'text-madder-300' : 'text-white'
                          }`}
                        >
                          Ch. {ch.number}
                        </span>
                        {ch.releaseDate && (
                          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                            {ch.releaseDate}
                          </span>
                        )}
                        {isCurrent && (
                          <span className="px-1.5 py-0.5 rounded bg-madder-600/25 text-madder-200 text-[10px] font-mono">
                            Last Read
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-300 truncate mt-0.5 group-hover:text-white transition-colors">
                        {ch.title}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 sm:gap-4 shrink-0">
                    {isOnline && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (activeDownload) {
                            cancelOfflineDownload(chOfflineKey);
                            return;
                          }
                          if (savedOffline) {
                            onNavigate('/downloads');
                            return;
                          }
                          void saveNovelChapterOffline({
                            novel,
                            chapter: ch,
                            sourceId: activeSourceId,
                          });
                        }}
                        title={
                          activeDownload
                            ? `Saving Chapter ${ch.number} — click to cancel`
                            : savedOffline
                              ? `Chapter ${ch.number} saved offline`
                              : `Save Chapter ${ch.number} offline`
                        }
                        className={`inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                          activeDownload
                            ? 'text-madder-300'
                            : savedOffline
                              ? 'text-emerald-400 hover:text-emerald-300'
                              : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {activeDownload ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : savedOffline ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Saved</span>
                          </>
                        ) : (
                          <>
                            <Download className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Save</span>
                          </>
                        )}
                      </button>
                    )}

                    <span className="text-xs font-semibold text-madder-400 group-hover:text-madder-300 transition-colors flex items-center gap-1">
                      <span>Read</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
