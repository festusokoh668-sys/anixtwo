import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  BookText,
  ChevronDown,
  ChevronUp,
  Download,
  Film,
  HardDrive,
  Play,
  Smartphone,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { useOffline } from '../context/OfflineContext';
import type { OfflineNovelChapterRecord } from '../lib/offlineStorage';
import { formatOfflineBytes } from '../utils/offlineManifestLogic';

interface DownloadsPageProps {
  onNavigate: (path: string) => void;
}

interface GroupedOfflineNovel {
  novelSlug: string;
  novelTitle: string;
  author: string;
  coverUrl: string;
  chapters: OfflineNovelChapterRecord[];
  totalBytes: number;
}

export function DownloadsPage({ onNavigate }: DownloadsPageProps) {
  const {
    isOnline,
    isInstalled,
    isInstallable,
    installPWA,
    openPWAGate,
    requirePWAForOffline,
    offlineEpisodes,
    offlineChapters,
    offlineNovelChapters,
    storageSummary,
    activeDownloads,
    removeOfflineEpisode,
    removeOfflineChapter,
    removeOfflineNovelChapter,
    removeOfflineNovelBook,
    cancelOfflineDownload,
    clearAllOfflineDownloads,
  } = useOffline();

  const [tab, setTab] = useState<'episodes' | 'manga' | 'novels'>('episodes');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [expandedNovelSlugs, setExpandedNovelSlugs] = useState<Record<string, boolean>>({});

  const activeList = useMemo(() => Object.values(activeDownloads), [activeDownloads]);
  const totalSaved =
    offlineEpisodes.length + offlineChapters.length + offlineNovelChapters.length;

  const groupedNovels = useMemo<GroupedOfflineNovel[]>(() => {
    const map = new Map<string, GroupedOfflineNovel>();
    for (const ch of offlineNovelChapters) {
      const existing = map.get(ch.novelSlug);
      if (existing) {
        existing.chapters.push(ch);
        existing.totalBytes += ch.totalBytes || 0;
      } else {
        map.set(ch.novelSlug, {
          novelSlug: ch.novelSlug,
          novelTitle: ch.novelTitle,
          author: ch.author,
          coverUrl: ch.coverUrl,
          chapters: [ch],
          totalBytes: ch.totalBytes || 0,
        });
      }
    }
    return Array.from(map.values()).map((book) => ({
      ...book,
      chapters: book.chapters.sort((a, b) => a.chapterNumber - b.chapterNumber),
    }));
  }, [offlineNovelChapters]);

  const handleOpenEpisodeOffline = (
    animeSlug: string,
    episodeId: string,
    audioTrack: 'sub' | 'dub',
    title: string
  ) => {
    const targetUrl = `/watch/${encodeURIComponent(animeSlug)}/${encodeURIComponent(
      episodeId
    )}?offline=1&audio=${audioTrack}`;
    if (
      !requirePWAForOffline(
        `Install the AniXTwo app to watch "${title}" offline inside the app.`,
        () => onNavigate(targetUrl)
      )
    ) {
      return;
    }
    onNavigate(targetUrl);
  };

  const handleOpenChapterOffline = (
    mangaSlug: string,
    chapterId: string,
    title: string
  ) => {
    const targetUrl = `/read/${encodeURIComponent(mangaSlug)}/${encodeURIComponent(
      chapterId
    )}?offline=1`;
    if (
      !requirePWAForOffline(
        `Install the AniXTwo app to read "${title}" offline inside the app.`,
        () => onNavigate(targetUrl)
      )
    ) {
      return;
    }
    onNavigate(targetUrl);
  };

  const handleOpenNovelOffline = (
    novelSlug: string,
    chapterId: string,
    sourceId: string,
    title: string
  ) => {
    const srcPart = sourceId ? `&source=${encodeURIComponent(sourceId)}` : '';
    const targetUrl = `/read-novel/${encodeURIComponent(novelSlug)}/${encodeURIComponent(
      chapterId
    )}?offline=1${srcPart}`;
    if (
      !requirePWAForOffline(
        `Install the AniXTwo app to read "${title}" offline inside the app.`,
        () => onNavigate(targetUrl)
      )
    ) {
      return;
    }
    onNavigate(targetUrl);
  };

  return (
    <main className="min-h-screen bg-[#04140E] text-slate-100 pt-20 sm:pt-24 pb-24 px-4 sm:px-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header & Storage Summary */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-emerald-400/15 pb-5">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-mono text-madder-400">
              <HardDrive className="w-3.5 h-3.5" />
              <span>LOCAL DEVICE LIBRARY</span>
              {!isOnline && (
                <span className="inline-flex items-center gap-1 text-amber-300 ml-2">
                  <WifiOff className="w-3 h-3" />
                  <span>Offline</span>
                </span>
              )}
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
              Offline Downloads
            </h1>
            <p className="text-xs sm:text-sm text-slate-400">
              Stored locally on your device ({formatOfflineBytes(storageSummary.totalOfflineBytes)} used ·{' '}
              {storageSummary.episodeCount} episode{storageSummary.episodeCount === 1 ? '' : 's'} ·{' '}
              {storageSummary.mangaChapterCount} manga ch. ·{' '}
              {storageSummary.novelChapterCount} novel ch.)
            </p>
          </div>

          {totalSaved > 0 && (
            <div className="flex items-center gap-2">
              {confirmClearAll ? (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      setConfirmClearAll(false);
                      await clearAllOfflineDownloads();
                    }}
                    className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    Confirm Clear All
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="px-3 py-1.5 rounded-md border border-emerald-400/20 bg-transparent text-xs text-slate-300 hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-400/20 bg-transparent hover:border-amber-500/40 text-xs text-slate-400 hover:text-amber-300 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear Storage</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* PWA Install Prompt Banner (shown whenever not running as installed PWA) */}
        {!isInstalled && (
          <section className="rounded-xl border border-madder-500/35 bg-gradient-to-r from-madder-950/55 via-[#0C2E20] to-[#082117] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-lg bg-madder-600/20 border border-madder-500/35 flex items-center justify-center shrink-0 mt-0.5">
                <Smartphone className="w-4 h-4 text-madder-400" />
              </span>
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-white">
                  Install the AniXTwo App to Watch &amp; Read Offline
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed max-w-xl">
                  Offline anime episodes, manga chapters, and novels require the installed AniXTwo app so your device keeps cached segments and chapters ready without internet access.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (isInstallable) {
                  void installPWA();
                } else {
                  openPWAGate(
                    'Install the AniXTwo app on your device to save and enjoy anime, manga, and novels offline.'
                  );
                }
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 px-4 py-2 text-xs font-semibold text-white transition-colors shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install AniXTwo App</span>
            </button>
          </section>
        )}

        {/* Active Downloads Progress List */}
        {activeList.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="text-xs font-mono uppercase tracking-wider text-slate-400">
              Downloading ({activeList.length})
            </h2>
            <div className="space-y-2">
              {activeList.map((dl) => (
                <div
                  key={dl.id}
                  className="rounded-lg border border-emerald-400/20 bg-[#082117] px-4 py-3 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-white truncate">
                        {dl.title} — <span className="text-slate-400 font-normal">{dl.subtitle}</span>
                      </span>
                      <span className="font-mono text-madder-400 tabular-nums shrink-0">
                        {dl.phase === 'preparing' ? 'Preparing...' : `${dl.progress}%`}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-madder-500 transition-all duration-200"
                        style={{ width: `${Math.max(4, dl.progress)}%` }}
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => cancelOfflineDownload(dl.id)}
                    aria-label={`Cancel download for ${dl.title}`}
                    className="p-1.5 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section Tabs */}
        <div className="flex items-center gap-6 border-b border-emerald-400/15">
          <button
            type="button"
            onClick={() => setTab('episodes')}
            className={`inline-flex items-center gap-2 pb-2.5 px-0.5 bg-transparent border-0 border-b-2 text-sm font-medium transition-colors cursor-pointer ${
              tab === 'episodes'
                ? 'border-madder-500 text-white font-semibold'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <Film className="w-4 h-4" />
            <span>Episodes ({offlineEpisodes.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('manga')}
            className={`inline-flex items-center gap-2 pb-2.5 px-0.5 bg-transparent border-0 border-b-2 text-sm font-medium transition-colors cursor-pointer ${
              tab === 'manga'
                ? 'border-madder-500 text-white font-semibold'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <BookOpen className="w-4 h-4" />
            <span>Manga ({offlineChapters.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('novels')}
            className={`inline-flex items-center gap-2 pb-2.5 px-0.5 bg-transparent border-0 border-b-2 text-sm font-medium transition-colors cursor-pointer ${
              tab === 'novels'
                ? 'border-madder-500 text-white font-semibold'
                : 'border-transparent text-slate-400 hover:text-white'
            }`}
          >
            <BookText className="w-4 h-4" />
            <span>Novels ({offlineNovelChapters.length})</span>
          </button>
        </div>

        {/* Saved Episodes Grid */}
        {tab === 'episodes' ? (
          offlineEpisodes.length === 0 ? (
            <div className="py-16 text-center space-y-3">
              <Film className="w-10 h-10 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-white">No offline episodes saved yet</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Open any anime episode and tap <strong className="text-slate-200">Save Offline</strong> to cache video segments locally on your device.
              </p>
              {isOnline && (
                <button
                  type="button"
                  onClick={() => onNavigate('/anime')}
                  className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                >
                  Browse Anime
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {offlineEpisodes.map((ep) => (
                <div
                  key={ep.id}
                  className="rounded-xl border border-emerald-400/15 bg-[#082117] p-3.5 flex items-center gap-3.5"
                >
                  <div className="w-16 h-22 rounded-lg overflow-hidden bg-[#0C2E20] shrink-0">
                    {ep.posterImage ? (
                      <img
                        src={ep.posterImage}
                        alt={ep.animeTitle}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-600">
                        <Film className="w-5 h-5" />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="text-sm font-semibold text-white truncate">{ep.animeTitle}</h3>
                    <p className="text-xs text-slate-300 truncate">
                      S{ep.seasonNumber} · Ep {ep.episodeNumber}
                      {ep.episodeTitle ? ` — ${ep.episodeTitle}` : ''}
                    </p>
                    <p className="text-[11px] font-mono text-slate-400">
                      {ep.audioTrack.toUpperCase()} · {ep.quality} · {formatOfflineBytes(ep.totalBytes)}
                    </p>
                    <div className="pt-1.5 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenEpisodeOffline(
                            ep.animeSlug,
                            ep.episodeId,
                            ep.audioTrack,
                            `${ep.animeTitle} Ep ${ep.episodeNumber}`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Watch Offline</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeOfflineEpisode(ep.id)}
                        aria-label={`Remove ${ep.animeTitle} Episode ${ep.episodeNumber}`}
                        className="p-1.5 bg-transparent border-0 text-slate-400 hover:text-amber-400 cursor-pointer"
                        title="Remove from device"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : tab === 'manga' ? (
          offlineChapters.length === 0 ? (
            <div className="py-16 text-center space-y-3">
              <BookOpen className="w-10 h-10 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-white">No offline manga chapters saved yet</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Open any manga series or reader and tap <strong className="text-slate-200">Save Offline</strong> on a chapter to read it anywhere without internet.
              </p>
              {isOnline && (
                <button
                  type="button"
                  onClick={() => onNavigate('/manga')}
                  className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                >
                  Browse Manga
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {offlineChapters.map((ch) => (
                <div
                  key={ch.id}
                  className="rounded-xl border border-emerald-400/15 bg-[#082117] p-3.5 flex items-center gap-3.5"
                >
                  <div className="w-16 h-22 rounded-lg overflow-hidden bg-[#0C2E20] shrink-0">
                    {ch.coverImage ? (
                      <img
                        src={ch.coverImage}
                        alt={ch.mangaTitle}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-600">
                        <BookOpen className="w-5 h-5" />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="text-sm font-semibold text-white truncate">{ch.mangaTitle}</h3>
                    <p className="text-xs text-slate-300 truncate">
                      Chapter {ch.chapterNumber}
                      {ch.chapterTitle && ch.chapterTitle !== `Chapter ${ch.chapterNumber}`
                        ? ` — ${ch.chapterTitle}`
                        : ''}
                    </p>
                    <p className="text-[11px] font-mono text-slate-400">
                      {ch.pageCount} pages · {formatOfflineBytes(ch.totalBytes)}
                    </p>
                    <div className="pt-1.5 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenChapterOffline(
                            ch.mangaSlug,
                            ch.chapterId,
                            `${ch.mangaTitle} Ch. ${ch.chapterNumber}`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        <span>Read Offline</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeOfflineChapter(ch.id)}
                        aria-label={`Remove ${ch.mangaTitle} Chapter ${ch.chapterNumber}`}
                        className="p-1.5 bg-transparent border-0 text-slate-400 hover:text-amber-400 cursor-pointer"
                        title="Remove from device"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : groupedNovels.length === 0 ? (
          <div className="py-16 text-center space-y-3">
            <BookText className="w-10 h-10 text-slate-600 mx-auto" />
            <p className="text-sm font-semibold text-white">No offline novels saved yet</p>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Open any novel and download chapters in 100-chapter packs or individually to read completely offline.
            </p>
            {isOnline && (
              <button
                type="button"
                onClick={() => onNavigate('/novels')}
                className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
              >
                Browse Novels
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {groupedNovels.map((book) => {
              const first = book.chapters[0];
              const last = book.chapters[book.chapters.length - 1];
              const expanded = Boolean(expandedNovelSlugs[book.novelSlug]);

              return (
                <div
                  key={book.novelSlug}
                  className="rounded-xl border border-emerald-400/15 bg-[#082117] overflow-hidden"
                >
                  <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-14 h-20 rounded-lg overflow-hidden bg-[#0C2E20] shrink-0">
                        {book.coverUrl ? (
                          <img
                            src={book.coverUrl}
                            alt={book.novelTitle}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-slate-600">
                            <BookText className="w-5 h-5" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <h3 className="text-sm sm:text-base font-semibold text-white truncate">
                          {book.novelTitle}
                        </h3>
                        <p className="text-xs text-slate-400 truncate">
                          {book.author ? `${book.author} · ` : ''}
                          Ch. {first.chapterNumber}–{last.chapterNumber}
                        </p>
                        <p className="text-[11px] font-mono text-slate-400">
                          {book.chapters.length} chapter{book.chapters.length === 1 ? '' : 's'} saved ·{' '}
                          {formatOfflineBytes(book.totalBytes)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenNovelOffline(
                            book.novelSlug,
                            first.chapterId,
                            first.sourceId,
                            `${book.novelTitle} Ch. ${first.chapterNumber}`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        <span>Read Offline</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedNovelSlugs((prev) => ({
                            ...prev,
                            [book.novelSlug]: !prev[book.novelSlug],
                          }))
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-400/20 bg-[#0C2E20]/75 hover:bg-[#0F3827]/80 text-xs font-medium text-slate-200 cursor-pointer"
                      >
                        <span>Chapters</span>
                        {expanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void removeOfflineNovelBook(book.novelSlug)}
                        aria-label={`Remove all offline chapters for ${book.novelTitle}`}
                        title="Remove entire novel from device"
                        className="p-1.5 bg-transparent border-0 text-slate-400 hover:text-amber-400 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="border-t border-emerald-400/15 divide-y divide-white/[0.05] max-h-72 overflow-y-auto px-4 bg-[#082117]">
                      {book.chapters.map((ch) => (
                        <div
                          key={ch.id}
                          className="py-2.5 flex items-center justify-between gap-3 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              handleOpenNovelOffline(
                                ch.novelSlug,
                                ch.chapterId,
                                ch.sourceId,
                                `${ch.novelTitle} Ch. ${ch.chapterNumber}`
                              )
                            }
                            className="min-w-0 flex-1 text-left bg-transparent border-0 p-0 text-slate-200 hover:text-madder-300 cursor-pointer truncate"
                          >
                            <span className="font-mono font-semibold text-white mr-2">
                              Ch. {ch.chapterNumber}
                            </span>
                            <span className="text-slate-400">{ch.chapterTitle}</span>
                          </button>
                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-[11px] font-mono text-slate-500">
                              {formatOfflineBytes(ch.totalBytes)}
                            </span>
                            <button
                              type="button"
                              onClick={() => void removeOfflineNovelChapter(ch.id)}
                              aria-label={`Remove ${ch.novelTitle} Chapter ${ch.chapterNumber}`}
                              className="p-1 bg-transparent border-0 text-slate-500 hover:text-amber-400 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
