import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  BookText,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Film,
  HardDrive,
  Play,
  RotateCcw,
  Smartphone,
  Star,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import type { OfflineNovelChapterRecord } from '../lib/offlineStorage';
import {
  formatDownloadSpeed,
  formatMbSize,
  pickOtherDownloadableAnime,
} from '../utils/batchDownloadLogic';
import {
  calculateDeviceStorageBreakdown,
  sortEpisodeQueueItems,
} from '../utils/offlineDownloadResumeLogic';
import { formatOfflineBytes } from '../utils/offlineManifestLogic';
import {
  computeNetworkFlowProfile,
  formatEtaDuration,
  subscribeToNetworkFlowChanges,
} from '../utils/adaptiveNetworkDownloader';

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
  const { catalog } = useLibrary();
  const {
    isOnline,
    isInstalled,
    isInstallable,
    isBackgroundFetchSupported,
    installPWA,
    openPWAGate,
    offlineEpisodes,
    offlineChapters,
    offlineNovelChapters,
    storageSummary,
    activeDownloads,
    openBatchDownloader,
    retryOfflineDownload,
    resumeAllPausedDownloads,
    cancelAllActiveDownloads,
    removeOfflineEpisode,
    removeOfflineChapter,
    removeOfflineNovelChapter,
    removeOfflineNovelBook,
    cancelOfflineDownload,
    clearAllOfflineDownloads,
    refreshOfflineIndex,
  } = useOffline();

  const [tab, setTab] = useState<'episodes' | 'manga' | 'novels'>('episodes');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [expandedNovelSlugs, setExpandedNovelSlugs] = useState<Record<string, boolean>>({});
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [networkTick, setNetworkTick] = useState(0);

  useEffect(() => {
    void refreshOfflineIndex();
  }, [refreshOfflineIndex]);

  useEffect(() => {
    return subscribeToNetworkFlowChanges(() => setNetworkTick((n) => n + 1));
  }, []);

  const networkFlow = useMemo(() => computeNetworkFlowProfile(), [networkTick]);

  const activeList = useMemo(() => {
    const orderRank: Record<string, number> = {
      background: 0,
      downloading: 0,
      saving: 0,
      preparing: 0,
      paused: 1,
      queued: 1,
      failed: 2,
    };
    const sequenced = sortEpisodeQueueItems(
      Object.values(activeDownloads).map((item) => ({
        ...item,
        createdAt: item.startedAt,
      }))
    );
    return sequenced.sort((a, b) => {
      const rankDiff = (orderRank[a.phase] ?? 3) - (orderRank[b.phase] ?? 3);
      if (rankDiff !== 0) return rankDiff;
      return 0;
    });
  }, [activeDownloads]);

  const savedAnimeSlugs = useMemo(
    () => new Set(offlineEpisodes.map((ep) => ep.animeSlug)),
    [offlineEpisodes]
  );

  const activeAnimeSlugs = useMemo(
    () =>
      new Set(
        activeList
          .map((dl) => dl.animeSlug)
          .filter((slug): slug is string => Boolean(slug))
      ),
    [activeList]
  );

  const otherAnimeToDownload = useMemo(
    () => pickOtherDownloadableAnime(catalog, savedAnimeSlugs, activeAnimeSlugs, 8),
    [catalog, savedAnimeSlugs, activeAnimeSlugs]
  );

  const activeRunningOrFailed = useMemo(
    () => activeList.filter((d) => d.phase !== 'queued'),
    [activeList]
  );

  const queuedOnlyList = useMemo(
    () => activeList.filter((d) => d.phase === 'queued'),
    [activeList]
  );

  const visibleQueueList = useMemo(() => {
    if (showAllQueue || queuedOnlyList.length <= 4) return activeList;
    return [...activeRunningOrFailed, ...queuedOnlyList.slice(0, 4)];
  }, [activeList, activeRunningOrFailed, queuedOnlyList, showAllQueue]);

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
    audioTrack: 'sub' | 'dub'
  ) => {
    const targetUrl = `/watch/${encodeURIComponent(animeSlug)}/${encodeURIComponent(
      episodeId
    )}?offline=1&audio=${audioTrack}`;
    onNavigate(targetUrl);
  };

  const handleOpenChapterOffline = (
    mangaSlug: string,
    chapterId: string
  ) => {
    const targetUrl = `/read/${encodeURIComponent(mangaSlug)}/${encodeURIComponent(
      chapterId
    )}?offline=1`;
    onNavigate(targetUrl);
  };

  const handleOpenNovelOffline = (
    novelSlug: string,
    chapterId: string,
    sourceId: string
  ) => {
    const srcPart = sourceId ? `&source=${encodeURIComponent(sourceId)}` : '';
    const targetUrl = `/read-novel/${encodeURIComponent(novelSlug)}/${encodeURIComponent(
      chapterId
    )}?offline=1${srcPart}`;
    onNavigate(targetUrl);
  };

  return (
    <main className="min-h-screen bg-[#050706] text-slate-100 pt-20 sm:pt-24 pb-24 px-4 sm:px-8">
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

        {/* App & Device Storage Remaining Card */}
        {(() => {
          const activeReceivedBytes = Object.values(activeDownloads).reduce(
            (sum, dl) => sum + (dl.receivedBytes || 0),
            0
          );
          const liveOfflineBytes = Math.max(
            storageSummary.totalOfflineBytes,
            storageSummary.totalOfflineBytes -
              storageSummary.partialOfflineBytes +
              activeReceivedBytes
          );
          const ds = calculateDeviceStorageBreakdown(
            storageSummary.browserQuotaBytes,
            storageSummary.browserUsageBytes,
            liveOfflineBytes
          );
          return (
            <div className="rounded-xl border border-emerald-500/25 bg-[#0A0F0D]/80 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                  <HardDrive className="w-5 h-5 text-emerald-400" />
                </span>
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold text-white">App Storage Remaining</h2>
                  <p className="text-xs text-slate-300">
                    {ds.hasDeviceQuota && ds.availableBytes !== null ? (
                      <>
                        <span className="text-emerald-300 font-semibold">
                          {formatOfflineBytes(ds.availableBytes)} available
                        </span>{' '}
                        ({formatOfflineBytes(ds.effectiveUsageBytes ?? liveOfflineBytes)} used of{' '}
                        {formatOfflineBytes(storageSummary.browserQuotaBytes || 0)} app quota
                        {liveOfflineBytes > 0
                          ? ` · ${formatOfflineBytes(liveOfflineBytes)} Sora offline`
                          : ''}
                        )
                      </>
                    ) : (
                      <>
                        Sora Two local library usage:{' '}
                        <span className="text-emerald-300 font-semibold">
                          {formatOfflineBytes(liveOfflineBytes)}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>
              {ds.hasDeviceQuota && ds.usedPercent !== null && (
                <div className="w-full sm:w-48 space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-400 font-mono">
                    <span>Used</span>
                    <span>{ds.usedPercent}%</span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-emerald-950 overflow-hidden border border-emerald-500/20">
                    <div
                      className="h-full bg-gradient-to-r from-emerald-500 to-madder-500 rounded-full transition-all duration-500"
                      style={{
                        width: `${Math.min(100, Math.max(2, ds.usedPercent))}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* PWA Install Prompt Banner (shown whenever not running as installed PWA) */}
        {!isInstalled && (
          <section className="rounded-xl border border-madder-500/35 bg-gradient-to-r from-madder-950/55 via-[#121B16] to-[#0A0F0D] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-lg bg-madder-600/20 border border-madder-500/35 flex items-center justify-center shrink-0 mt-0.5">
                <Smartphone className="w-4 h-4 text-madder-400" />
              </span>
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-white">
                  Install the Sora App to Watch &amp; Read Offline
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed max-w-xl">
                  Offline anime episodes, manga chapters, and novels require the installed Sora Two app so your device keeps cached segments and chapters ready without internet access.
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
                    'Install the Sora Two app on your device to save and enjoy anime, manga, and novels offline.'
                  );
                }
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 px-4 py-2 text-xs font-semibold text-white transition-colors shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install Sora Two App</span>
            </button>
          </section>
        )}

        {/* Active Downloads Progress & Queue Details */}
        {activeList.length > 0 && (
          <section className="space-y-3" aria-label="Active downloads queue">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xs font-mono uppercase tracking-wider text-madder-300 font-semibold">
                  Download Queue ({activeList.length})
                </h2>
                <span className="text-[11px] font-mono text-slate-400">
                  {activeList.filter((d) => d.phase === 'background' || d.phase === 'downloading' || d.phase === 'preparing' || d.phase === 'saving').length} active
                  {' · '}
                  {activeList.filter((d) => d.phase === 'queued').length} queued
                  {activeList.some((d) => d.phase === 'paused')
                    ? ` · ${activeList.filter((d) => d.phase === 'paused').length} paused`
                    : ''}
                </span>
              </div>
              <div className="flex items-center gap-3">
                {activeList.some((d) => d.phase === 'paused') && isOnline && (
                  <button
                    type="button"
                    onClick={resumeAllPausedDownloads}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-madder-400 hover:text-madder-300 bg-transparent border-0 p-0 cursor-pointer"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>Resume All</span>
                  </button>
                )}
                {activeList.length > 1 && (
                  <button
                    type="button"
                    onClick={cancelAllActiveDownloads}
                    className="text-xs font-medium text-slate-400 hover:text-amber-300 bg-transparent border-0 p-0 cursor-pointer"
                  >
                    Cancel All
                  </button>
                )}
              </div>
            </div>

            <p className="text-[11px] text-slate-400">
              {`Sequential adaptive queue · Downloads 1-by-1 in episode order (${networkFlow.label}, ${networkFlow.segmentConcurrency || 1} streams)`}
            </p>

            <div className="space-y-2.5">
              {visibleQueueList.map((dl) => {
                const speedLabel = formatDownloadSpeed(dl.speedBytesPerSec);
                const etaLabel = formatEtaDuration(dl.etaSeconds);
                const receivedLabel = dl.receivedBytes ? formatOfflineBytes(dl.receivedBytes) : '';
                const totalEstLabel = dl.estimatedTotalBytes
                  ? formatOfflineBytes(dl.estimatedTotalBytes)
                  : '';
                const segmentLabel =
                  dl.totalSegments && dl.totalSegments > 1
                    ? `${dl.completedSegments ?? 0}/${dl.totalSegments} segments`
                    : '';

                return (
                  <div
                    key={dl.id}
                    className={`rounded-xl border px-3.5 py-3 flex items-center justify-between gap-3.5 bg-[#0A0F0D] ${
                      dl.phase === 'failed' || dl.phase === 'paused'
                        ? 'border-amber-500/35'
                        : dl.phase === 'queued'
                        ? 'border-emerald-400/15 opacity-90'
                        : 'border-emerald-400/30'
                    }`}
                  >
                    {/* Thumbnail */}
                    <div className="w-11 h-15 rounded-lg overflow-hidden bg-[#121B16] shrink-0 hidden xs:block sm:block">
                      {dl.posterImage ? (
                        <img
                          src={dl.posterImage}
                          alt={dl.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-500">
                          <Film className="w-4 h-4" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-semibold text-white truncate max-w-full">{dl.title}</span>
                          <span className="text-slate-400 font-mono text-[11px] shrink-0">
                            {dl.subtitle}
                            {dl.quality ? ` · ${dl.quality}` : ''}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-[11px] tabular-nums shrink-0 font-semibold ${
                            dl.phase === 'failed' || dl.phase === 'paused'
                              ? 'text-amber-300'
                              : dl.phase === 'queued'
                              ? 'text-slate-400'
                              : 'text-madder-400'
                          }`}
                        >
                          {dl.phase === 'queued'
                            ? 'Queued'
                            : dl.phase === 'preparing'
                            ? 'Preparing...'
                            : dl.phase === 'saving'
                            ? 'Saving...'
                            : dl.phase === 'paused'
                            ? `Paused · ${dl.progress}%`
                            : dl.phase === 'failed'
                            ? 'Failed'
                            : dl.phase === 'background'
                            ? `Background · ${dl.progress}%`
                            : `${dl.progress}%`}
                        </span>
                      </div>

                      <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                        <div
                          className={`h-full transition-all duration-200 ${
                            dl.phase === 'failed' || dl.phase === 'paused'
                              ? 'bg-amber-500'
                              : dl.phase === 'queued'
                              ? 'bg-slate-500/40'
                              : 'bg-madder-500'
                          }`}
                          style={{
                            width: `${dl.phase === 'queued' ? 0 : Math.max(4, dl.progress)}%`,
                          }}
                        />
                      </div>

                      {/* Detailed Telemetry Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                        {dl.phase === 'failed' || dl.phase === 'paused' ? (
                          <span className="inline-flex items-center gap-1 text-amber-300/90 truncate">
                            <AlertCircle className="w-3 h-3 shrink-0" />
                            <span className="truncate">
                              {dl.errorMessage ||
                                (dl.phase === 'paused'
                                  ? 'Paused while away — auto-resumes on return.'
                                  : 'Download interrupted.')}
                            </span>
                          </span>
                        ) : dl.phase === 'queued' ? (
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <Clock className="w-3 h-3" />
                            <span>
                              Waiting in background queue
                              {dl.estimatedTotalBytes ? ` · ${formatMbSize(dl.estimatedTotalBytes)}` : ''}
                            </span>
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                            {dl.phase === 'background' && (
                              <span className="text-emerald-300">Active in background</span>
                            )}
                            {receivedLabel ? (
                              <span>
                                {receivedLabel}
                                {totalEstLabel ? ` / ~${totalEstLabel}` : ''}
                              </span>
                            ) : dl.estimatedTotalBytes ? (
                              <span className="text-emerald-300">
                                {formatMbSize(dl.estimatedTotalBytes)}
                              </span>
                            ) : null}
                            {segmentLabel && <span>{segmentLabel}</span>}
                            {speedLabel && <span className="text-emerald-300">{speedLabel}</span>}
                            {etaLabel && <span>{etaLabel}</span>}
                            {dl.networkLabel && (
                              <span className="text-slate-500">· {dl.networkLabel}</span>
                            )}
                            {!receivedLabel && !segmentLabel && dl.phase !== 'background' && (
                              <span>Connecting to media stream...</span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {(dl.phase === 'failed' || dl.phase === 'paused') && (
                        <button
                          type="button"
                          onClick={() => retryOfflineDownload(dl.id)}
                          aria-label={`${dl.phase === 'paused' ? 'Resume' : 'Retry'} download for ${dl.title}`}
                          title={dl.phase === 'paused' ? 'Resume download' : 'Retry download'}
                          className="p-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/30 border border-amber-400/30 text-amber-300 cursor-pointer"
                        >
                          {dl.phase === 'paused' ? (
                            <Play className="w-3.5 h-3.5 fill-current" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => cancelOfflineDownload(dl.id)}
                        aria-label={`Cancel download for ${dl.title}`}
                        title="Remove from queue"
                        className="p-1.5 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            {queuedOnlyList.length > 4 && (
              <button
                type="button"
                onClick={() => setShowAllQueue((prev) => !prev)}
                className="w-full py-2 rounded-lg border border-emerald-400/20 bg-[#0A0F0D] hover:bg-[#121B16] text-xs font-medium text-emerald-200 hover:text-white transition-colors cursor-pointer"
              >
                {showAllQueue
                  ? 'Show Fewer Queued Episodes'
                  : `Show All ${queuedOnlyList.length} Queued Episodes`}
              </button>
            )}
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
                  className="rounded-xl border border-emerald-400/15 bg-[#0A0F0D] p-3.5 flex items-center gap-3.5"
                >
                  <div className="w-16 h-22 rounded-lg overflow-hidden bg-[#121B16] shrink-0">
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
                            ep.audioTrack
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
                  className="rounded-xl border border-emerald-400/15 bg-[#0A0F0D] p-3.5 flex items-center gap-3.5"
                >
                  <div className="w-16 h-22 rounded-lg overflow-hidden bg-[#121B16] shrink-0">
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
                            ch.chapterId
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
                  className="rounded-xl border border-emerald-400/15 bg-[#0A0F0D] overflow-hidden"
                >
                  <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-14 h-20 rounded-lg overflow-hidden bg-[#121B16] shrink-0">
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
                            first.sourceId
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
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-400/20 bg-[#121B16]/75 hover:bg-[#0F3827]/80 text-xs font-medium text-slate-200 cursor-pointer"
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
                    <div className="border-t border-emerald-400/15 divide-y divide-white/[0.05] max-h-72 overflow-y-auto px-4 bg-[#0A0F0D]">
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
                                ch.sourceId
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
        {/* Other Anime You Can Download */}
        {isOnline && otherAnimeToDownload.length > 0 && (
          <section className="pt-4 border-t border-emerald-400/15 space-y-4" aria-label="Other anime you can download">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                  Other Anime to Download
                </h2>
                <p className="text-xs text-slate-400">
                  Pick any title below to download episodes in 50-episode packs (1–50, 51–100)
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('/anime')}
                className="text-xs font-semibold text-madder-400 hover:text-madder-300 bg-transparent border-0 p-0 cursor-pointer"
              >
                Explore All Anime →
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
              {otherAnimeToDownload.map((anime) => (
                <article
                  key={anime.id}
                  className="rounded-xl border border-emerald-400/15 bg-[#0A0F0D] overflow-hidden flex flex-col"
                >
                  <div className="relative aspect-[3/4] w-full bg-[#121B16] overflow-hidden">
                    <button
                      type="button"
                      onClick={() => onNavigate(`/anime/${anime.slug}`)}
                      aria-label={`Open ${anime.title}`}
                      className="w-full h-full block p-0 border-0 bg-transparent cursor-pointer"
                    >
                      <img
                        src={anime.posterImage || anime.fallbackPosterImage || ''}
                        alt={anime.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover hover:scale-105 transition-transform duration-300"
                      />
                    </button>

                    <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1.5 z-10">
                      <button
                        type="button"
                        aria-label={`Download ${anime.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openBatchDownloader(anime);
                        }}
                        className="pointer-events-auto inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#050706]/85 hover:bg-madder-600 text-emerald-200 hover:text-white border border-emerald-400/35 cursor-pointer shadow-md"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-mono font-semibold text-amber-300 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                        <Star className="w-3 h-3 fill-current" />
                        {anime.communityRating.toFixed(1)}
                      </span>
                    </div>
                  </div>

                  <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
                    <div className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => onNavigate(`/anime/${anime.slug}`)}
                        className="text-left w-full p-0 bg-transparent border-0 text-sm font-semibold text-white hover:text-madder-300 truncate cursor-pointer"
                      >
                        {anime.title}
                      </button>
                      <p className="text-[11px] font-mono text-slate-400 truncate">
                        {anime.type === 'Movie' ? 'Movie' : `${anime.episodeCount} Eps`} ·{' '}
                        {anime.genres.slice(0, 2).join(', ')}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => openBatchDownloader(anime)}
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#121B16] hover:bg-madder-600 border border-emerald-400/25 hover:border-madder-500 py-1.5 text-xs font-semibold text-emerald-200 hover:text-white transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
