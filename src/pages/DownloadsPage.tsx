import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  BookText,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Film,
  HardDrive,
  ListChecks,
  Loader2,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  RotateCcw,
  Send,
  Smartphone,
  Star,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { QrVideoShareModal } from '../components/QrVideoShareModal';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import type { Anime } from '../types/anime';
import type { OfflineEpisodeRecord, OfflineNovelChapterRecord } from '../lib/offlineStorage';
import {
  buildDiscoveryQuerySpec,
  formatDownloadSpeed,
  formatMbSize,
  getAnimeDedupeKeys,
  pickFreshDownloadableAnimeBatch,
} from '../utils/batchDownloadLogic';
import {
  calculateDeviceStorageBreakdown,
  sortEpisodeQueueItems,
} from '../utils/offlineDownloadResumeLogic';
import { formatOfflineBytes } from '../utils/offlineManifestLogic';
import { formatEtaDuration } from '../utils/adaptiveNetworkDownloader';
import { buildQrShareUrl, parseQrShareCode } from '../utils/qrVideoShareLogic';
import { buildImageProxyFallbackUrl, pickNonAiImageUrl } from '../utils/animeImageLogic';
import {
  mapAniListMediaToAnime,
  mergeAnimeSearchResults,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { fetchAniListJson } from '../utils/anilistClientCache';

interface DownloadsPageProps {
  onNavigate: (path: string) => void;
  initialSearch?: string;
  onBack?: () => void;
}

interface GroupedOfflineNovel {
  novelSlug: string;
  novelTitle: string;
  author: string;
  coverUrl: string;
  chapters: OfflineNovelChapterRecord[];
  totalBytes: number;
}

function SendQrGlyph({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="3" y="3" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.75" />
      <rect x="5" y="5" width="2" height="2" fill="currentColor" />
      <rect x="3" y="15" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.75" />
      <rect x="5" y="17" width="2" height="2" fill="currentColor" />
      <rect x="15" y="15" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.75" />
      <rect x="17" y="17" width="2" height="2" fill="currentColor" />
      <rect x="11" y="11" width="2.2" height="2.2" fill="currentColor" />
      <path
        d="M14 10L21 3M21 3H16M21 3V8"
        stroke="#34d399"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ReceiveQrGlyph({ className = 'w-7 h-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="3" y="3" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.75" />
      <rect x="5" y="5" width="2" height="2" fill="currentColor" />
      <rect x="3" y="15" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.75" />
      <rect x="5" y="17" width="2" height="2" fill="currentColor" />
      <rect x="15" y="15" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.75" />
      <rect x="17" y="17" width="2" height="2" fill="currentColor" />
      <rect x="11" y="11" width="2.2" height="2.2" fill="currentColor" />
      <path
        d="M18 3V10.5M18 10.5L15 7.5M18 10.5L21 7.5"
        stroke="#fb7185"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function resolveEpisodeIdFromQueueItem(id: string, explicitEpisodeId?: string): string {
  if (explicitEpisodeId) return explicitEpisodeId;
  const parts = id.split('::');
  if (parts.length >= 4 && parts[0] === 'ep') {
    return parts.slice(2, parts.length - 1).join('::');
  }
  return '';
}

export function DownloadsPage({ onNavigate, initialSearch, onBack }: DownloadsPageProps) {
  const handleBack = () => {
    if (onBack) {
      onBack();
    } else {
      onNavigate('/');
    }
  };
  const { catalog, liveSyncState, cacheExternalAnime } = useLibrary();
  const {
    isOnline,
    isInstalled,
    requestPWAInstall,
    offlineEpisodes,
    offlineChapters,
    offlineNovelChapters,
    storageSummary,
    activeDownloads,
    openBatchDownloader,
    retryOfflineDownload,
    pauseOfflineDownload,
    pauseAllActiveDownloads,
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
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [expandedNovelSlugs, setExpandedNovelSlugs] = useState<Record<string, boolean>>({});
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [liveDiscoverPool, setLiveDiscoverPool] = useState<Anime[]>([]);
  const [displayedOtherAnime, setDisplayedOtherAnime] = useState<Anime[] | null>(null);
  const [isRefreshingOtherAnime, setIsRefreshingOtherAnime] = useState(false);
  const [multiShareMode, setMultiShareMode] = useState(false);
  const [selectedShareIds, setSelectedShareIds] = useState<string[]>([]);
  const [qrModalState, setQrModalState] = useState<{
    open: boolean;
    mode: 'send' | 'receive';
    episode?: OfflineEpisodeRecord | null;
    selectedEpisodeIds?: string[];
    initialCode?: string | null;
  }>({ open: false, mode: 'receive', episode: null, selectedEpisodeIds: undefined, initialCode: null });

  useEffect(() => {
    const searchStr =
      initialSearch !== undefined
        ? initialSearch
        : typeof window !== 'undefined'
        ? window.location.search
        : '';
    if (!searchStr) return;
    const params = new URLSearchParams(searchStr);
    const parsed = parseQrShareCode(params.get('receive'));
    const relayParam = params.get('relay');
    if (parsed) {
      const origin =
        typeof window !== 'undefined' ? window.location.origin : 'https://sora.local';
      const initialTarget = relayParam
        ? buildQrShareUrl(origin, parsed, relayParam)
        : parsed;
      setQrModalState({
        open: true,
        mode: 'receive',
        episode: null,
        initialCode: initialTarget,
      });
      if (typeof window !== 'undefined' && window.location.search.indexOf('receive=') !== -1) {
        window.history.replaceState(window.history.state, '', '/downloads');
      }
    }
  }, [initialSearch]);

  const activeList = useMemo(() => {
    const orderRank: Record<string, number> = {
      background: 0,
      downloading: 0,
      saving: 0,
      preparing: 0,
      paused: 1,
      failed: 1,
      queued: 1,
    };
    const sequenced = sortEpisodeQueueItems(
      Object.values(activeDownloads).map((item) => ({
        ...item,
        createdAt: item.startedAt,
      }))
    );
    const indexMap = new Map(sequenced.map((item, idx) => [item.id, idx]));
    return [...sequenced].sort((a, b) => {
      const rankDiff = (orderRank[a.phase] ?? 2) - (orderRank[b.phase] ?? 2);
      if (rankDiff !== 0) return rankDiff;
      return (indexMap.get(a.id) ?? 0) - (indexMap.get(b.id) ?? 0);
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

  const liveDiscoverPoolRef = useRef<Anime[]>([]);
  liveDiscoverPoolRef.current = liveDiscoverPool;
  const discoverStepRef = useRef<number>(0);
  const discoverInFlightRef = useRef<Promise<Anime[]> | null>(null);
  const seenOtherKeysRef = useRef<Set<string>>(new Set());
  const lastBatchKeysRef = useRef<Set<string>>(new Set());
  const refreshTimerRef = useRef<number | null>(null);

  const initialOtherAnime = useMemo(
    () =>
      pickFreshDownloadableAnimeBatch({
        pool: catalog,
        savedSlugs: savedAnimeSlugs,
        activeSlugs: activeAnimeSlugs,
        seenKeys: new Set(),
        limit: 8,
      }).items,
    [catalog, savedAnimeSlugs, activeAnimeSlugs]
  );

  const otherAnimeToDownload = displayedOtherAnime ?? initialOtherAnime;

  const fetchMoreDiscoveryAnime = async (batches: number = 1): Promise<Anime[]> => {
    if (discoverInFlightRef.current) {
      return discoverInFlightRef.current;
    }
    const run = (async (): Promise<Anime[]> => {
      let mergedLive = liveDiscoverPoolRef.current;
      for (let b = 0; b < batches; b += 1) {
        const step = discoverStepRef.current;
        discoverStepRef.current = step + 1;
        const spec = buildDiscoveryQuerySpec(step);
        const sp = new URLSearchParams({
          type: 'ANIME',
          discover: '1',
          page: String(spec.page),
          perPage: String(spec.perPage),
          sort: spec.sort,
        });
        if (spec.genre) sp.set('genre', spec.genre);
        if (spec.format) sp.set('format', spec.format);

        const res = await fetchAniListJson<{ results?: AniListMediaResult[] }>(
          `/api/anilist/search?${sp.toString()}`
        );
        if (res.ok && res.data && Array.isArray(res.data.results)) {
          const mapped = res.data.results.map(mapAniListMediaToAnime);
          if (mapped.length > 0) {
            cacheExternalAnime(mapped);
            mergedLive = mergeAnimeSearchResults(mergedLive, mapped);
          }
        }
      }
      if (mergedLive !== liveDiscoverPoolRef.current) {
        liveDiscoverPoolRef.current = mergedLive;
        setLiveDiscoverPool(mergedLive);
      }
      return mergeAnimeSearchResults(catalog, mergedLive);
    })().finally(() => {
      discoverInFlightRef.current = null;
    });

    discoverInFlightRef.current = run;
    return run;
  };

  useEffect(() => {
    if (!isOnline) return;
    if (liveDiscoverPoolRef.current.length === 0) {
      void fetchMoreDiscoveryAnime(1);
    }
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, [isOnline]);

  const handleRefreshOtherAnime = async () => {
    if (isRefreshingOtherAnime) return;
    setIsRefreshingOtherAnime(true);
    const startedAt = Date.now();

    const currentlyShown = displayedOtherAnime ?? initialOtherAnime;
    const nextLastKeys = new Set<string>();
    for (let i = 0; i < currentlyShown.length; i += 1) {
      const keys = getAnimeDedupeKeys(currentlyShown[i]);
      for (let k = 0; k < keys.length; k += 1) {
        seenOtherKeysRef.current.add(keys[k]);
        nextLastKeys.add(keys[k]);
      }
    }
    lastBatchKeysRef.current = nextLastKeys;

    let workingPool = mergeAnimeSearchResults(catalog, liveDiscoverPoolRef.current);
    let pick = pickFreshDownloadableAnimeBatch({
      pool: workingPool,
      savedSlugs: savedAnimeSlugs,
      activeSlugs: activeAnimeSlugs,
      seenKeys: seenOtherKeysRef.current,
      lastBatchKeys: lastBatchKeysRef.current,
      limit: 8,
    });

    if (isOnline && (pick.resetSeenKeys || pick.items.length < 8)) {
      workingPool = await fetchMoreDiscoveryAnime(2);
      pick = pickFreshDownloadableAnimeBatch({
        pool: workingPool,
        savedSlugs: savedAnimeSlugs,
        activeSlugs: activeAnimeSlugs,
        seenKeys: seenOtherKeysRef.current,
        lastBatchKeys: lastBatchKeysRef.current,
        limit: 8,
      });
    } else if (isOnline && pick.unseenRemainingCount < 16) {
      void fetchMoreDiscoveryAnime(1);
    }

    if (pick.resetSeenKeys) {
      seenOtherKeysRef.current = new Set(nextLastKeys);
    }
    for (let i = 0; i < pick.items.length; i += 1) {
      const keys = getAnimeDedupeKeys(pick.items[i]);
      for (let k = 0; k < keys.length; k += 1) {
        seenOtherKeysRef.current.add(keys[k]);
      }
    }

    setDisplayedOtherAnime(pick.items);

    const elapsed = Date.now() - startedAt;
    const minSpinMs = 300;
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    if (elapsed >= minSpinMs) {
      setIsRefreshingOtherAnime(false);
    } else {
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        setIsRefreshingOtherAnime(false);
      }, minSpinMs - elapsed);
    }
  };

  const activeRunningOrFailed = useMemo(
    () => activeList.filter((d) => d.phase !== 'queued'),
    [activeList]
  );

  const queuedOnlyList = useMemo(
    () => activeList.filter((d) => d.phase === 'queued'),
    [activeList]
  );

  const hasPausableDownloads = useMemo(
    () =>
      activeList.some(
        (d) =>
          d.phase === 'queued' ||
          d.phase === 'preparing' ||
          d.phase === 'downloading' ||
          d.phase === 'saving' ||
          d.phase === 'background'
      ),
    [activeList]
  );

  const hasPausedDownloads = useMemo(
    () => activeList.some((d) => d.phase === 'paused'),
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
    <main className="min-h-screen w-full bg-transparent text-slate-100 pb-12">
      {/* Full-Width Sticky Header matching SearchPage */}
      <header className="sticky top-0 z-30 w-full bg-[#071510]/86 backdrop-blur-xl border-b border-emerald-400/[0.14] pt-[max(0.6rem,env(safe-area-inset-top))] pb-2.5">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 flex items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              aria-label="Go back"
              onClick={handleBack}
              className="inline-flex h-10 w-10 sm:w-auto sm:px-3 items-center justify-center gap-1.5 rounded-lg bg-[#0D211A]/85 border border-emerald-400/[0.16] text-sm font-medium text-[#F2FAF6] hover:bg-[#133025] hover:border-emerald-400/30 transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Back</span>
            </button>

            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <h1 className="font-display text-lg sm:text-2xl font-bold text-white tracking-tight truncate">
                  Downloads
                </h1>
                {!isOnline && (
                  <span className="inline-flex items-center gap-1 text-xs font-mono text-amber-300 shrink-0">
                    <WifiOff className="w-3.5 h-3.5" />
                    <span>Offline</span>
                  </span>
                )}
              </div>
              <p className="text-[11px] sm:text-xs text-slate-400 font-mono truncate">
                {formatOfflineBytes(storageSummary.totalOfflineBytes)} · {storageSummary.episodeCount}{' '}
                ep · {storageSummary.mangaChapterCount} manga · {storageSummary.novelChapterCount}{' '}
                novel
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() =>
                setQrModalState({
                  open: true,
                  mode: 'send',
                  episode: null,
                  initialCode: null,
                })
              }
              aria-label="Send episode via QR code"
              title="Send video via QR"
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center p-1 bg-transparent border-0 text-slate-200 hover:text-emerald-300 transition-colors cursor-pointer"
            >
              <SendQrGlyph className="w-6 h-6 sm:w-7 sm:h-7" />
            </button>

            <button
              type="button"
              onClick={() =>
                setQrModalState({
                  open: true,
                  mode: 'receive',
                  episode: null,
                  initialCode: null,
                })
              }
              aria-label="Receive episode via QR code"
              title="Receive video via QR"
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center p-1 bg-transparent border-0 text-slate-200 hover:text-madder-300 transition-colors cursor-pointer"
            >
              <ReceiveQrGlyph className="w-6 h-6 sm:w-7 sm:h-7" />
            </button>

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
                      className="min-h-[40px] px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearAll(false)}
                      className="min-h-[40px] px-2 py-1.5 bg-transparent border-0 text-xs text-slate-300 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="min-h-[40px] inline-flex items-center gap-1.5 px-1 py-1.5 bg-transparent border-0 text-xs text-slate-400 hover:text-amber-300 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Clear All</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 pt-3.5 sm:pt-4 space-y-4">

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
            <div className="pb-3 border-b border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <HardDrive className="w-5 h-5 text-emerald-400 shrink-0" />
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold text-white">Storage</h2>
                  <p className="text-xs text-slate-300">
                    {ds.hasDeviceQuota && ds.availableBytes !== null ? (
                      <>
                        <span className="text-emerald-300 font-semibold">
                          {formatOfflineBytes(ds.availableBytes)} free
                        </span>
                        {' · '}
                        {formatOfflineBytes(ds.effectiveUsageBytes ?? liveOfflineBytes)} /{' '}
                        {formatOfflineBytes(storageSummary.browserQuotaBytes || 0)}
                      </>
                    ) : (
                      <span className="text-emerald-300 font-semibold">
                        {formatOfflineBytes(liveOfflineBytes)} used
                      </span>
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
                  <div className="h-1.5 w-full rounded-full bg-emerald-950 overflow-hidden">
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

        {/* PWA Install / Installed App Status Row */}
        {isInstalled ? (
          <section className="pb-3 border-b border-emerald-500/25 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-emerald-300">
              <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="font-semibold">Sora Installed · Standalone App Active</span>
            </div>
          </section>
        ) : (
          <section className="pb-3 border-b border-madder-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Smartphone className="w-4 h-4 text-madder-400 shrink-0" />
              <h2 className="text-sm font-semibold text-white">Install Sora</h2>
            </div>
            <button
              type="button"
              onClick={() => void requestPWAInstall('Install Sora to watch offline.')}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 px-4 py-2 text-xs font-semibold text-white transition-colors shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Install Sora</span>
            </button>
          </section>
        )}

        {/* Active Downloads Progress & Queue Details */}
        {activeList.length > 0 && (
          <section className="space-y-2" aria-label="Active downloads queue">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-white/[0.08]">
              <div className="flex flex-wrap items-center gap-3">
                {hasPausableDownloads && (
                  <button
                    type="button"
                    onClick={pauseAllActiveDownloads}
                    aria-label="Pause all downloads"
                    className="inline-flex items-center gap-1.5 min-h-[40px] pr-1 bg-transparent border-0 text-xs font-semibold text-amber-300 hover:text-amber-200 cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5 fill-current" />
                    <span>Pause All</span>
                  </button>
                )}
                <h2 className="text-xs font-mono uppercase tracking-wider text-madder-300 font-semibold">
                  Queue ({activeList.length})
                </h2>
                {(() => {
                  let totalActiveSpeed = 0;
                  let liveNetworkLabel = '';
                  for (const item of activeList) {
                    if (
                      item.phase === 'downloading' ||
                      item.phase === 'background' ||
                      item.phase === 'preparing' ||
                      item.phase === 'saving'
                    ) {
                      if (item.speedBytesPerSec && item.speedBytesPerSec > 0) {
                        totalActiveSpeed += item.speedBytesPerSec;
                      }
                      if (!liveNetworkLabel && item.networkLabel) {
                        liveNetworkLabel = item.networkLabel;
                      }
                    }
                  }
                  const aggSpeedLabel = formatDownloadSpeed(totalActiveSpeed);
                  if (!aggSpeedLabel && !liveNetworkLabel) return null;
                  return (
                    <span className="text-[11px] font-mono tabular-nums text-emerald-300/90">
                      {liveNetworkLabel && aggSpeedLabel
                        ? `${liveNetworkLabel} · ${aggSpeedLabel}`
                        : aggSpeedLabel || liveNetworkLabel}
                    </span>
                  );
                })()}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {hasPausedDownloads && isOnline && (
                  <button
                    type="button"
                    onClick={resumeAllPausedDownloads}
                    className="inline-flex items-center gap-1 min-h-[40px] text-xs font-semibold text-madder-400 hover:text-madder-300 bg-transparent border-0 p-0 cursor-pointer"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>Resume All</span>
                  </button>
                )}
                {activeList.length > 1 && (
                  <button
                    type="button"
                    onClick={cancelAllActiveDownloads}
                    className="min-h-[40px] text-xs font-medium text-slate-400 hover:text-amber-300 bg-transparent border-0 p-0 cursor-pointer"
                  >
                    Cancel All
                  </button>
                )}
              </div>
            </div>

            <div className="divide-y divide-white/[0.06]">
              {visibleQueueList.map((dl) => {
                const speedLabel = formatDownloadSpeed(dl.speedBytesPerSec);
                const etaLabel = formatEtaDuration(dl.etaSeconds);
                const receivedLabel = dl.receivedBytes ? formatOfflineBytes(dl.receivedBytes) : '';
                const totalEstLabel = dl.estimatedTotalBytes
                  ? formatOfflineBytes(dl.estimatedTotalBytes)
                  : '';
                const canPauseItem =
                  dl.phase === 'queued' ||
                  dl.phase === 'preparing' ||
                  dl.phase === 'downloading' ||
                  dl.phase === 'saving' ||
                  dl.phase === 'background';
                const targetEpisodeId = resolveEpisodeIdFromQueueItem(dl.id, dl.episodeId);
                const canWatchPartial =
                  dl.kind === 'episode' &&
                  Boolean(dl.animeSlug) &&
                  Boolean(targetEpisodeId) &&
                  (dl.receivedBytes || 0) > 0;

                return (
                  <div
                    key={dl.id}
                    className={`py-2.5 flex items-center justify-between gap-2.5 ${
                      dl.phase === 'queued' ? 'opacity-90' : ''
                    }`}
                  >
                    <div
                      onClick={
                        canWatchPartial
                          ? () =>
                              handleOpenEpisodeOffline(
                                dl.animeSlug!,
                                targetEpisodeId,
                                dl.audioTrack || 'sub'
                              )
                          : undefined
                      }
                      onKeyDown={
                        canWatchPartial
                          ? (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleOpenEpisodeOffline(
                                  dl.animeSlug!,
                                  targetEpisodeId,
                                  dl.audioTrack || 'sub'
                                );
                              }
                            }
                          : undefined
                      }
                      role={canWatchPartial ? 'button' : undefined}
                      tabIndex={canWatchPartial ? 0 : undefined}
                      title={canWatchPartial ? 'Watch while downloading' : undefined}
                      className={`min-w-0 flex-1 flex items-center gap-2.5 ${
                        canWatchPartial ? 'cursor-pointer group/watch' : ''
                      }`}
                    >
                      {/* Thumbnail */}
                      <div className="w-10 h-14 rounded-md overflow-hidden bg-[#0F261E] shrink-0 hidden xs:block sm:block">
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

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-start justify-between gap-2 text-xs">
                          <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span
                              className={`font-semibold text-white truncate max-w-full ${
                                canWatchPartial ? 'group-hover/watch:text-emerald-300 transition-colors' : ''
                              }`}
                            >
                              {dl.title}
                            </span>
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
                              ? `Preparing ${dl.progress}%`
                              : dl.phase === 'saving'
                              ? 'Saving'
                              : dl.phase === 'paused'
                              ? `Paused · ${dl.progress}%`
                              : dl.phase === 'failed'
                              ? 'Failed'
                              : dl.phase === 'background'
                              ? `Background · ${dl.progress}%`
                              : `${dl.progress}%`}
                          </span>
                        </div>

                        {(() => {
                          const isActivelyFlowing =
                            dl.phase === 'downloading' ||
                            dl.phase === 'background' ||
                            dl.phase === 'preparing' ||
                            dl.phase === 'saving';
                          const rawPct =
                            dl.phase === 'queued'
                              ? 0
                              : Math.max(0, Math.min(100, dl.smoothProgress ?? dl.progress));
                          const progressRatio = rawPct / 100;
                          const speedBps = dl.speedBytesPerSec || 0;
                          const sheenDuration =
                            speedBps >= 4 * 1024 * 1024
                              ? '0.95s'
                              : speedBps >= 1.5 * 1024 * 1024
                              ? '1.35s'
                              : speedBps >= 400 * 1024
                              ? '1.9s'
                              : '2.6s';
                          const rightInsetPct = Math.max(0, (1 - progressRatio) * 100);
                          return (
                            <div className="relative h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                              <div
                                className={`h-full w-full origin-left transition-transform duration-200 ease-linear will-change-transform ${
                                  dl.phase === 'failed' || dl.phase === 'paused'
                                    ? 'bg-amber-500'
                                    : dl.phase === 'queued'
                                    ? 'bg-slate-500/40'
                                    : 'bg-gradient-to-r from-madder-600 via-madder-500 to-emerald-400'
                                }`}
                                style={{
                                  transform: `scaleX(${progressRatio})`,
                                }}
                              />
                              {isActivelyFlowing && progressRatio > 0.01 && (
                                <div
                                  aria-hidden="true"
                                  className="pointer-events-none absolute inset-0 overflow-hidden rounded-full transition-[clip-path] duration-200 ease-linear"
                                  style={{
                                    clipPath: `inset(0 ${rightInsetPct}% 0 0 round 9999px)`,
                                  }}
                                >
                                  <div
                                    className="sora-dl-flow-sheen"
                                    style={{ animationDuration: sheenDuration }}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {/* Detailed Telemetry Row */}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400">
                          {dl.phase === 'failed' || dl.phase === 'paused' ? (
                            <span className="inline-flex items-center gap-1 text-amber-300/90 truncate">
                              <AlertCircle className="w-3 h-3 shrink-0" />
                              <span className="truncate">
                                {dl.errorMessage || (dl.phase === 'paused' ? 'Paused' : 'Interrupted')}
                              </span>
                            </span>
                          ) : dl.phase === 'queued' ? (
                            <span className="inline-flex items-center gap-1 text-slate-400">
                              <Clock className="w-3 h-3" />
                              <span>
                                Queued
                                {dl.estimatedTotalBytes ? ` · ${formatMbSize(dl.estimatedTotalBytes)}` : ''}
                              </span>
                            </span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
                              {receivedLabel ? (
                                <span>
                                  {receivedLabel}
                                  {totalEstLabel ? ` / ${totalEstLabel}` : ''}
                                </span>
                              ) : dl.estimatedTotalBytes ? (
                                <span className="text-emerald-300">
                                  {formatMbSize(dl.estimatedTotalBytes)}
                                </span>
                              ) : null}
                              {speedLabel && <span className="text-emerald-300">{speedLabel}</span>}
                              {etaLabel && <span>{etaLabel}</span>}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right-hand side Pause/Resume + Cancel controls (single Play/Pause toggle) */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      {canPauseItem ? (
                        <button
                          type="button"
                          onClick={() => pauseOfflineDownload(dl.id)}
                          aria-label={`Pause download for ${dl.title}`}
                          title="Pause download"
                          className="min-w-[38px] min-h-[40px] inline-flex items-center justify-center bg-transparent border-0 text-slate-300 hover:text-amber-300 cursor-pointer"
                        >
                          <Pause className="w-4 h-4 fill-current" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => retryOfflineDownload(dl.id)}
                          aria-label={`${dl.phase === 'paused' ? 'Resume' : 'Retry'} download for ${dl.title}`}
                          title={dl.phase === 'paused' ? 'Resume download' : 'Retry download'}
                          className="min-w-[38px] min-h-[40px] inline-flex items-center justify-center bg-transparent border-0 text-amber-300 hover:text-amber-200 cursor-pointer"
                        >
                          {dl.phase === 'paused' ? (
                            <Play className="w-4 h-4 fill-current" />
                          ) : (
                            <RotateCcw className="w-4 h-4" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => cancelOfflineDownload(dl.id)}
                        aria-label={`Cancel download for ${dl.title}`}
                        title="Remove from queue"
                        className="min-w-[38px] min-h-[40px] inline-flex items-center justify-center bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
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
                className="w-full py-2 bg-transparent border-0 text-xs font-medium text-emerald-300 hover:text-white transition-colors cursor-pointer"
              >
                {showAllQueue
                  ? 'Show Less'
                  : `Show All (${queuedOnlyList.length})`}
              </button>
            )}
          </section>
        )}

        {/* Section Tabs */}
        <div className="flex items-center gap-6 border-b border-white/[0.08]">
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
            <div className="py-14 text-center space-y-3">
              <Film className="w-10 h-10 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-white">No saved episodes</p>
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
            <div className="space-y-3">
              {offlineEpisodes.length > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[0.06]">
                  {multiShareMode ? (
                    <>
                      <div className="flex items-center gap-2 text-xs font-mono text-emerald-300">
                        <ListChecks className="w-4 h-4 shrink-0" />
                        <span>
                          {selectedShareIds.length} selected ·{' '}
                          {formatOfflineBytes(
                            offlineEpisodes
                              .filter((ep) => selectedShareIds.indexOf(ep.id) !== -1)
                              .reduce((sum, ep) => sum + (ep.totalBytes || 0), 0)
                          )}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedShareIds.length === offlineEpisodes.length) {
                              setSelectedShareIds([]);
                            } else {
                              setSelectedShareIds(offlineEpisodes.map((ep) => ep.id));
                            }
                          }}
                          className="min-h-[34px] px-3 py-1 rounded-md bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
                        >
                          {selectedShareIds.length === offlineEpisodes.length
                            ? 'Clear'
                            : 'Select All'}
                        </button>
                        <button
                          type="button"
                          disabled={selectedShareIds.length === 0}
                          onClick={() => {
                            const chosen = selectedShareIds.slice();
                            setMultiShareMode(false);
                            setSelectedShareIds([]);
                            setQrModalState({
                              open: true,
                              mode: 'send',
                              episode: null,
                              selectedEpisodeIds: chosen,
                              initialCode: null,
                            });
                          }}
                          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Share ({selectedShareIds.length}) via QR</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMultiShareMode(false);
                            setSelectedShareIds([]);
                          }}
                          className="min-h-[34px] px-2.5 py-1 rounded-md bg-transparent border border-white/15 hover:bg-white/10 text-xs font-semibold text-slate-300 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="text-xs text-slate-400">
                        Pick multiple videos to share at once via QR
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedShareIds([]);
                          setMultiShareMode(true);
                        }}
                        className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-white/[0.08] hover:bg-emerald-500/20 border border-white/[0.1] text-xs font-semibold text-emerald-200 cursor-pointer"
                      >
                        <ListChecks className="w-3.5 h-3.5" />
                        <span>Multi-Share</span>
                      </button>
                    </>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {offlineEpisodes.map((ep) => {
                  const isSelected = selectedShareIds.indexOf(ep.id) !== -1;
                  return (
                    <div
                      key={ep.id}
                      onClick={() => {
                        if (!multiShareMode) return;
                        setSelectedShareIds((prev) =>
                          prev.indexOf(ep.id) !== -1
                            ? prev.filter((id) => id !== ep.id)
                            : [...prev, ep.id]
                        );
                      }}
                      className={`pb-3 border-b border-white/[0.06] flex items-center gap-3 ${
                        multiShareMode ? 'cursor-pointer rounded-lg px-2 py-2 bg-white/[0.02]' : ''
                      } ${isSelected ? 'ring-1 ring-emerald-400/50 bg-emerald-500/10' : ''}`}
                    >
                      {multiShareMode && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          aria-label={`Select ${ep.animeTitle} Episode ${ep.episodeNumber}`}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() =>
                            setSelectedShareIds((prev) =>
                              prev.indexOf(ep.id) !== -1
                                ? prev.filter((id) => id !== ep.id)
                                : [...prev, ep.id]
                            )
                          }
                          className="w-4 h-4 accent-emerald-400 rounded shrink-0 cursor-pointer"
                        />
                      )}
                      <div className="w-14 h-20 rounded-lg overflow-hidden bg-[#0F261E] shrink-0">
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
                        {!multiShareMode && (
                          <div className="pt-1 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                handleOpenEpisodeOffline(
                                  ep.animeSlug,
                                  ep.episodeId,
                                  ep.audioTrack
                                )
                              }
                              className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>Watch</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setQrModalState({
                                  open: true,
                                  mode: 'send',
                                  episode: ep,
                                  selectedEpisodeIds: undefined,
                                  initialCode: null,
                                })
                              }
                              aria-label={`Share ${ep.animeTitle} Episode ${ep.episodeNumber} via QR`}
                              title="Send via QR"
                              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center p-1 bg-transparent border-0 text-emerald-300 hover:text-white cursor-pointer"
                            >
                              <SendQrGlyph className="w-5 h-5" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === ep.id}
                              onClick={async () => {
                                setDeletingId(ep.id);
                                try {
                                  await removeOfflineEpisode(ep.id);
                                } finally {
                                  setDeletingId((prev) => (prev === ep.id ? null : prev));
                                }
                              }}
                              aria-label={`Delete ${ep.animeTitle} Episode ${ep.episodeNumber}`}
                              className="min-h-[40px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-transparent border border-white/10 hover:border-red-400/40 hover:bg-red-500/10 text-xs font-medium text-slate-300 hover:text-red-300 transition-colors cursor-pointer disabled:opacity-50"
                              title="Delete from device"
                            >
                              {deletingId === ep.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                              <span>Delete</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )
        ) : tab === 'manga' ? (
          offlineChapters.length === 0 ? (
            <div className="py-14 text-center space-y-3">
              <BookOpen className="w-10 h-10 text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-white">No saved manga</p>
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {offlineChapters.map((ch) => (
                <div
                  key={ch.id}
                  className="pb-4 border-b border-white/[0.06] flex items-center gap-3.5"
                >
                  <div className="w-16 h-22 rounded-lg overflow-hidden bg-[#0F261E] shrink-0">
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
                        <span>Read</span>
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === ch.id}
                        onClick={async () => {
                          setDeletingId(ch.id);
                          try {
                            await removeOfflineChapter(ch.id);
                          } finally {
                            setDeletingId((prev) => (prev === ch.id ? null : prev));
                          }
                        }}
                        aria-label={`Delete ${ch.mangaTitle} Chapter ${ch.chapterNumber}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-transparent border border-white/10 hover:border-red-400/40 hover:bg-red-500/10 text-xs font-medium text-slate-300 hover:text-red-300 transition-colors cursor-pointer disabled:opacity-50"
                        title="Delete from device"
                      >
                        {deletingId === ch.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : groupedNovels.length === 0 ? (
          <div className="py-14 text-center space-y-3">
            <BookText className="w-10 h-10 text-slate-600 mx-auto" />
            <p className="text-sm font-semibold text-white">No saved novels</p>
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
                  className="pb-4 border-b border-white/[0.06]"
                >
                  <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-14 h-20 rounded-lg overflow-hidden bg-[#0F261E] shrink-0">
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
                        <span>Read</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedNovelSlugs((prev) => ({
                            ...prev,
                            [book.novelSlug]: !prev[book.novelSlug],
                          }))
                        }
                        className="inline-flex items-center gap-1 px-1 py-1.5 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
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
                        disabled={deletingId === `novel::${book.novelSlug}`}
                        onClick={async () => {
                          const key = `novel::${book.novelSlug}`;
                          setDeletingId(key);
                          try {
                            await removeOfflineNovelBook(book.novelSlug);
                          } finally {
                            setDeletingId((prev) => (prev === key ? null : prev));
                          }
                        }}
                        aria-label={`Delete all offline chapters for ${book.novelTitle}`}
                        title="Delete entire novel from device"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-transparent border border-white/10 hover:border-red-400/40 hover:bg-red-500/10 text-xs font-medium text-slate-300 hover:text-red-300 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {deletingId === `novel::${book.novelSlug}` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="border-t border-white/[0.08] divide-y divide-white/[0.05] max-h-72 overflow-y-auto px-4 bg-[#0B1C16]">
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
                              disabled={deletingId === ch.id}
                              onClick={async () => {
                                setDeletingId(ch.id);
                                try {
                                  await removeOfflineNovelChapter(ch.id);
                                } finally {
                                  setDeletingId((prev) => (prev === ch.id ? null : prev));
                                }
                              }}
                              aria-label={`Delete ${ch.novelTitle} Chapter ${ch.chapterNumber}`}
                              className="p-1 bg-transparent border-0 text-slate-400 hover:text-red-400 cursor-pointer disabled:opacity-50"
                            >
                              {deletingId === ch.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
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
          <section className="pt-4 border-t border-white/[0.08] space-y-4" aria-label="Other anime you can download">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                More to Download
              </h2>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleRefreshOtherAnime}
                  aria-label="Refresh more anime to download"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0F261E] hover:bg-emerald-500/20 active:scale-[0.98] border border-white/[0.12] hover:border-emerald-400/60 text-xs font-semibold text-white transition-all shadow-sm cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-emerald-300 ${
                      isRefreshingOtherAnime ? 'animate-spin' : ''
                    }`}
                  />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/series')}
                  className="text-xs font-semibold text-madder-400 hover:text-madder-300 bg-transparent border-0 p-0 cursor-pointer"
                >
                  Browse All →
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2.5 sm:gap-4">
              {otherAnimeToDownload.map((anime) => {
                const posterSrc = pickNonAiImageUrl(anime.posterImage, anime.fallbackPosterImage);
                const safeFallbackPoster = pickNonAiImageUrl(anime.fallbackPosterImage);
                return (
                <article
                  key={anime.id}
                  className="flex flex-col"
                >
                  <div className="relative aspect-[3/4] w-full bg-white/[0.03] border border-white/[0.04] overflow-hidden rounded-lg">
                    <button
                      type="button"
                      onClick={() => onNavigate(`/anime/${anime.slug}`)}
                      aria-label={`Open ${anime.title}`}
                      className="w-full h-full block p-0 border-0 bg-transparent cursor-pointer"
                    >
                      {posterSrc ? (
                        <img
                          src={posterSrc}
                          alt={anime.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            const img = e.currentTarget;
                            const triedProxy = img.getAttribute('data-proxy-tried') === '1';
                            const proxied = !triedProxy
                              ? buildImageProxyFallbackUrl(posterSrc)
                              : null;
                            if (proxied) {
                              img.setAttribute('data-proxy-tried', '1');
                              img.src = proxied;
                            } else if (
                              safeFallbackPoster &&
                              img.getAttribute('data-fallback-tried') !== '1'
                            ) {
                              img.setAttribute('data-fallback-tried', '1');
                              img.src = safeFallbackPoster;
                            } else {
                              img.style.display = 'none';
                            }
                          }}
                          className="w-full h-full object-cover hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full bg-gradient-to-br from-[#122D23] to-[#0A1A14] flex items-center justify-center p-2 text-center">
                          <span className="font-display text-xs font-semibold text-[#F2FAF6] line-clamp-3">
                            {anime.title}
                          </span>
                        </div>
                      )}
                    </button>

                    <div className="pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-1.5 z-10">
                      <button
                        type="button"
                        aria-label={`Download ${anime.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openBatchDownloader(anime);
                        }}
                        className="pointer-events-auto inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/45 hover:bg-madder-600 text-emerald-200 hover:text-white border border-white/[0.1] cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-mono font-semibold text-amber-300 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                        <Star className="w-3 h-3 fill-current" />
                        {anime.communityRating.toFixed(1)}
                      </span>
                    </div>
                  </div>

                  <div className="pt-2 flex-1 flex flex-col justify-between gap-1.5">
                    <div className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => onNavigate(`/anime/${anime.slug}`)}
                        className="text-left w-full p-0 bg-transparent border-0 text-xs sm:text-sm font-semibold text-white hover:text-madder-300 truncate cursor-pointer"
                      >
                        {anime.title}
                      </button>
                      <p className="text-[10px] sm:text-[11px] font-mono text-slate-400 truncate">
                        {anime.type === 'Movie' ? 'Movie' : `${anime.episodeCount} Eps`}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => openBatchDownloader(anime)}
                      className="inline-flex items-center gap-1.5 bg-transparent border-0 p-0 text-xs font-semibold text-emerald-300 hover:text-madder-300 transition-colors cursor-pointer self-start"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>
                  </div>
                </article>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <QrVideoShareModal
        open={qrModalState.open}
        mode={qrModalState.mode}
        episode={qrModalState.episode}
        availableEpisodes={offlineEpisodes}
        initialSelectedEpisodeIds={qrModalState.selectedEpisodeIds}
        initialCode={qrModalState.initialCode}
        fallbackRelayOrigin={liveSyncState?.mainWebUrl}
        onSelectEpisode={(ep) =>
          setQrModalState((prev) => ({
            ...prev,
            episode: ep,
          }))
        }
        onClose={() =>
          setQrModalState({
            open: false,
            mode: 'receive',
            episode: null,
            selectedEpisodeIds: undefined,
            initialCode: null,
          })
        }
        onReceiveComplete={async () => {
          await refreshOfflineIndex();
        }}
        onWatchOffline={(ep) =>
          handleOpenEpisodeOffline(ep.animeSlug, ep.episodeId, ep.audioTrack)
        }
      />
    </main>
  );
}
