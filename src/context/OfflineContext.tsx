import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAuth } from './AuthContext';
import { useLibrary } from './LibraryContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  cancelBackgroundFetchById,
  cleanupPartialEpisodeSegments,
  cleanupPartialMangaPages,
  clearAllOfflineMedia,
  clearDownloadQueueJobs,
  deleteOfflineEpisode,
  deleteOfflineMangaChapter,
  deleteOfflineNovelBook,
  deleteOfflineNovelChapter,
  downloadEpisodeForOffline,
  downloadMangaChapterForOffline,
  downloadNovelChapterForOffline,
  getActiveBackgroundFetchRegistration,
  getExistingEpisodeSegmentSummary,
  getOfflineNovelChapter,
  getOfflineStorageSummary,
  isIndexedDBAvailable,
  listDownloadQueueJobs,
  listOfflineEpisodes,
  listOfflineMangaChapters,
  listOfflineNovelChapters,
  removeDownloadQueueJob,
  triggerServiceWorkerDownloadPump,
  tryStartMangaBackgroundFetch,
  upsertDownloadQueueJob,
  type OfflineEpisodeRecord,
  type OfflineMangaChapterRecord,
  type OfflineNovelChapterRecord,
  type OfflineStorageSummary,
  type PersistedDownloadJob,
  type SaveOfflineEpisodeParams,
  type SaveOfflineMangaChapterParams,
  type SaveOfflineNovelChapterParams,
} from '../lib/offlineStorage';
import type { Anime } from '../types/anime';
import type { LightNovel } from '../types/novel';
import type { NovelChapterMeta } from '../lib/novels/types';
import { estimateEpisodeDownloadBytes } from '../utils/batchDownloadLogic';
import {
  buildNovelBatchDownloadKey,
  buildOfflineChapterKey,
  buildOfflineEpisodeKey,
  buildOfflineNovelChapterKey,
} from '../utils/offlineManifestLogic';
import {
  computeResumedProgress,
  hasBlockingActiveEpisode,
  hasEarlierPausedEpisode,
  isRetryableEpisodeDownloadError,
  isTransientBackgroundSuspensionError,
  mergeRestoredDownloadJobs,
  parseQueueJobsMirror,
  serializeQueueJobsMirror,
  shouldDeferAutoReloadForDownloads,
  sortEpisodeQueueItems,
  type DownloadQueuePhase,
} from '../utils/offlineDownloadResumeLogic';
import {
  computeEtaSeconds,
  computeNetworkFlowProfile,
  subscribeToNetworkFlowChanges,
} from '../utils/adaptiveNetworkDownloader';

export interface ActiveOfflineDownload {
  id: string;
  kind: 'episode' | 'manga' | 'novel' | 'novel_batch';
  animeSlug?: string;
  posterImage?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  audioTrack?: 'sub' | 'dub';
  quality?: string;
  title: string;
  subtitle: string;
  progress: number;
  phase: DownloadQueuePhase;
  errorMessage?: string;
  bgFetchId?: string;
  receivedBytes?: number;
  estimatedTotalBytes?: number;
  completedSegments?: number;
  totalSegments?: number;
  speedBytesPerSec?: number;
  etaSeconds?: number;
  networkLabel?: string;
  startedAt?: number;
}

export interface PWAGateState {
  open: boolean;
  reason: string;
  actionLabel: string;
}

export interface SaveNovelBatchParams {
  novel: LightNovel;
  chapters: NovelChapterMeta[];
  batchIndex: number;
  label: string;
  sourceId?: string;
}

interface OfflineContextValue {
  // PWA & Network status
  isOnline: boolean;
  isInstalled: boolean;
  isInstallable: boolean;
  isBackgroundFetchSupported: boolean;
  installAcceptedPending: boolean;
  clearInstallPending: () => void;
  isIOS: boolean;
  isAndroid: boolean;
  isInAppBrowser: boolean;
  installPWA: () => Promise<boolean>;

  // PWA Install Gate Modal state
  pwaGate: PWAGateState;
  openPWAGate: (reason?: string, onInstalled?: () => void) => void;
  closePWAGate: () => void;
  requirePWAForOffline: (reason: string, onInstalled?: () => void) => boolean;

  // Offline media catalog (100% local IndexedDB — zero Firestore usage)
  offlineEpisodes: OfflineEpisodeRecord[];
  offlineChapters: OfflineMangaChapterRecord[];
  offlineNovelChapters: OfflineNovelChapterRecord[];
  storageSummary: OfflineStorageSummary;
  activeDownloads: Record<string, ActiveOfflineDownload>;
  loadingOfflineIndex: boolean;

  // Lookup helpers
  getSavedEpisode: (
    animeSlug: string,
    episodeId: string,
    audioTrack?: 'sub' | 'dub'
  ) => OfflineEpisodeRecord | undefined;
  getSavedChapter: (
    mangaSlug: string,
    chapterId: string
  ) => OfflineMangaChapterRecord | undefined;
  getSavedNovelChapter: (
    novelSlug: string,
    chapterId: string,
    chapterNumber?: number
  ) => OfflineNovelChapterRecord | undefined;
  getSavedNovelChaptersForSlug: (novelSlug: string) => OfflineNovelChapterRecord[];
  getActiveDownload: (id: string) => ActiveOfflineDownload | undefined;

  // Batch episode download modal state
  batchModalAnime: Anime | null;
  openBatchDownloader: (anime: Anime) => void;
  closeBatchDownloader: () => void;

  // Actions
  saveEpisodeOffline: (params: Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>) => Promise<void>;
  queueEpisodeBatchOffline: (
    episodes: Array<Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>
  ) => void;
  retryOfflineDownload: (id: string) => void;
  resumeAllPausedDownloads: () => void;
  cancelAllActiveDownloads: () => void;
  saveChapterOffline: (params: Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>) => Promise<void>;
  saveNovelChapterOffline: (params: Omit<SaveOfflineNovelChapterParams, 'signal'>) => Promise<void>;
  saveNovelBatchOffline: (params: SaveNovelBatchParams) => Promise<void>;
  cancelOfflineDownload: (id: string) => void;
  removeOfflineEpisode: (id: string) => Promise<void>;
  removeOfflineChapter: (id: string) => Promise<void>;
  removeOfflineNovelChapter: (id: string) => Promise<void>;
  removeOfflineNovelBook: (novelSlug: string) => Promise<void>;
  clearAllOfflineDownloads: () => Promise<void>;
  refreshOfflineIndex: () => Promise<void>;
}

const EMPTY_SUMMARY: OfflineStorageSummary = {
  episodeCount: 0,
  mangaChapterCount: 0,
  novelChapterCount: 0,
  episodeBytes: 0,
  mangaBytes: 0,
  novelBytes: 0,
  partialOfflineBytes: 0,
  totalOfflineBytes: 0,
  browserUsageBytes: null,
  browserQuotaBytes: null,
  appCacheBytes: null,
  isStoragePersisted: null,
};

const OfflineContext = createContext<OfflineContextValue | null>(null);

function toPersistedJob(
  dl: ActiveOfflineDownload,
  payload: unknown,
  createdAt = Date.now()
): PersistedDownloadJob {
  return {
    id: dl.id,
    kind: dl.kind,
    phase: dl.phase,
    progress: dl.progress,
    title: dl.title,
    subtitle: dl.subtitle,
    animeSlug: dl.animeSlug,
    posterImage: dl.posterImage,
    seasonNumber: dl.seasonNumber,
    episodeNumber: dl.episodeNumber,
    audioTrack: dl.audioTrack,
    quality: dl.quality,
    receivedBytes: dl.receivedBytes,
    estimatedTotalBytes: dl.estimatedTotalBytes,
    completedSegments: dl.completedSegments,
    totalSegments: dl.totalSegments,
    errorMessage: dl.errorMessage,
    bgFetchId: dl.bgFetchId,
    payload,
    createdAt,
    updatedAt: Date.now(),
  };
}

interface InitialMirrorSnapshot {
  downloads: Record<string, ActiveOfflineDownload>;
  episodeParams: Map<string, Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>;
  mangaParams: Map<string, Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>>;
  novelParams: Map<string, Omit<SaveOfflineNovelChapterParams, 'signal'>>;
  novelBatchParams: Map<string, SaveNovelBatchParams>;
  episodeQueuedAt: Map<string, number>;
  episodeQueue: string[];
}

function loadInitialMirrorSnapshot(): InitialMirrorSnapshot {
  const snapshot: InitialMirrorSnapshot = {
    downloads: {},
    episodeParams: new Map(),
    mangaParams: new Map(),
    novelParams: new Map(),
    novelBatchParams: new Map(),
    episodeQueuedAt: new Map(),
    episodeQueue: [],
  };
  try {
    if (typeof localStorage === 'undefined') return snapshot;
    let mirrorJobs = parseQueueJobsMirror(
      localStorage.getItem('sora_offline_queue_jobs_v1')
    ) as PersistedDownloadJob[];
    if (mirrorJobs.length === 0) {
      mirrorJobs = parseQueueJobsMirror(
        localStorage.getItem('sora_offline_active_backup')
      ) as PersistedDownloadJob[];
    }
    if (mirrorJobs.length === 0) return snapshot;

    const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    const orderedJobs = mergeRestoredDownloadJobs([], mirrorJobs);
    for (const job of orderedJobs) {
      const wasTransientFailure =
        job.phase === 'failed' &&
        (job.kind === 'episode'
          ? isRetryableEpisodeDownloadError(job.errorMessage || '', {
              isHidden: false,
              isOnline: true,
              abortedByUser: false,
            })
          : isTransientBackgroundSuspensionError(job.errorMessage || '', {
              isHidden: false,
              isOnline: true,
              abortedByUser: false,
            }));

      const recoveredPhase: DownloadQueuePhase =
        job.phase === 'failed' && !wasTransientFailure
          ? 'failed'
          : onlineNow
          ? 'queued'
          : 'paused';

      snapshot.downloads[job.id] = {
        id: job.id,
        kind: job.kind,
        animeSlug: job.animeSlug,
        posterImage: job.posterImage,
        seasonNumber: job.seasonNumber,
        episodeNumber: job.episodeNumber,
        audioTrack: job.audioTrack,
        quality: job.quality,
        title: job.title,
        subtitle: job.subtitle,
        progress: job.progress,
        phase: recoveredPhase,
        receivedBytes: job.receivedBytes,
        estimatedTotalBytes: job.estimatedTotalBytes,
        completedSegments: job.completedSegments,
        totalSegments: job.totalSegments,
        errorMessage:
          recoveredPhase === 'failed'
            ? job.errorMessage
            : recoveredPhase === 'paused'
            ? 'Paused while offline — will auto-resume.'
            : undefined,
        startedAt: job.createdAt,
      };

      if (job.kind === 'episode' && job.payload) {
        snapshot.episodeParams.set(
          job.id,
          job.payload as Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>
        );
        snapshot.episodeQueuedAt.set(job.id, job.createdAt);
        if (recoveredPhase === 'queued') {
          snapshot.episodeQueue.push(job.id);
        }
      } else if (job.kind === 'manga' && job.payload) {
        snapshot.mangaParams.set(
          job.id,
          job.payload as Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>
        );
      } else if (job.kind === 'novel' && job.payload) {
        snapshot.novelParams.set(
          job.id,
          job.payload as Omit<SaveOfflineNovelChapterParams, 'signal'>
        );
      } else if (job.kind === 'novel_batch' && job.payload) {
        snapshot.novelBatchParams.set(job.id, job.payload as SaveNovelBatchParams);
      }
    }
    return snapshot;
  } catch {
    return snapshot;
  }
}

export function OfflineProvider({ children }: { children: React.ReactNode }) {
  const { firebaseUser, openSignInGate } = useAuth();
  const { notify } = useLibrary();
  const isOnline = useOnlineStatus();
  const {
    isInstalled,
    isInstallable,
    installAcceptedPending,
    clearInstallPending,
    isIOS,
    isAndroid,
    isInAppBrowser,
    install,
  } = usePWAInstall();

  const isBackgroundFetchSupported = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(
      'BackgroundFetchManager' in window &&
        'serviceWorker' in navigator &&
        window.top === window.self
    );
  }, []);

  const initialMirrorRef = useRef<InitialMirrorSnapshot | null>(null);
  if (!initialMirrorRef.current) {
    initialMirrorRef.current = loadInitialMirrorSnapshot();
  }
  const initialMirror = initialMirrorRef.current;

  const [offlineEpisodes, setOfflineEpisodes] = useState<OfflineEpisodeRecord[]>([]);
  const [offlineChapters, setOfflineChapters] = useState<OfflineMangaChapterRecord[]>([]);
  const [offlineNovelChapters, setOfflineNovelChapters] = useState<OfflineNovelChapterRecord[]>([]);
  const [storageSummary, setStorageSummary] = useState<OfflineStorageSummary>(EMPTY_SUMMARY);
  const [loadingOfflineIndex, setLoadingOfflineIndex] = useState<boolean>(true);
  const [activeDownloads, setActiveDownloads] = useState<Record<string, ActiveOfflineDownload>>(
    () => ({ ...initialMirror.downloads })
  );
  const [batchModalAnime, setBatchModalAnime] = useState<Anime | null>(null);

  const [pwaGate, setPwaGate] = useState<PWAGateState>({
    open: false,
    reason: 'Install the Sora app to download and watch episodes or read manga & novels offline.',
    actionLabel: 'Install Sora App',
  });

  const pendingActionRef = useRef<(() => void) | null>(null);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const userCancelledIdsRef = useRef<Set<string>>(new Set());
  const episodeParamsByIdRef = useRef<
    Map<string, Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>
  >(new Map(initialMirror.episodeParams));
  const mangaParamsByIdRef = useRef<
    Map<string, Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>>
  >(new Map(initialMirror.mangaParams));
  const novelParamsByIdRef = useRef<
    Map<string, Omit<SaveOfflineNovelChapterParams, 'signal'>>
  >(new Map(initialMirror.novelParams));
  const novelBatchParamsByIdRef = useRef<Map<string, SaveNovelBatchParams>>(
    new Map(initialMirror.novelBatchParams)
  );

  const episodeQueueRef = useRef<string[]>([...initialMirror.episodeQueue]);
  const episodeQueuedAtRef = useRef<Map<string, number>>(new Map(initialMirror.episodeQueuedAt));
  const runningEpisodesCountRef = useRef<number>(0);
  const bgListenersAttachedRef = useRef<Set<string>>(new Set());
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const prevActiveFlagRef = useRef<boolean>(false);
  const lastSavedPctRef = useRef<Map<string, number>>(new Map());
  const hydratedQueueRef = useRef<boolean>(false);
  const activeDownloadsRef = useRef<Record<string, ActiveOfflineDownload>>({
    ...initialMirror.downloads,
  });
  const isOnlineRef = useRef<boolean>(isOnline);
  isOnlineRef.current = isOnline;
  const latestThroughputRef = useRef<number>(0);

  const lastMirrorFlushAtRef = useRef<number>(0);
  const lastMirrorSignatureRef = useRef<string>('');

  const flushQueueMirrorToLocalStorage = useCallback(
    (downloads: Record<string, ActiveOfflineDownload>, force = false) => {
      try {
        if (typeof localStorage === 'undefined') return;
        const items = Object.values(downloads);
        if (items.length === 0) {
          lastMirrorSignatureRef.current = '';
          lastMirrorFlushAtRef.current = Date.now();
          localStorage.removeItem('sora_offline_queue_jobs_v1');
          localStorage.removeItem('sora_offline_active_backup');
          return;
        }
        const signature = items.map((d) => `${d.id}:${d.phase}`).sort().join('|');
        const now = Date.now();
        if (
          !force &&
          signature === lastMirrorSignatureRef.current &&
          now - lastMirrorFlushAtRef.current < 1500
        ) {
          return;
        }
        const jobs: PersistedDownloadJob[] = items.map((dl) => {
          let payload: unknown = null;
          if (dl.kind === 'episode') {
            payload = episodeParamsByIdRef.current.get(dl.id) ?? null;
          } else if (dl.kind === 'manga') {
            payload = mangaParamsByIdRef.current.get(dl.id) ?? null;
          } else if (dl.kind === 'novel') {
            payload = novelParamsByIdRef.current.get(dl.id) ?? null;
          } else if (dl.kind === 'novel_batch') {
            payload = novelBatchParamsByIdRef.current.get(dl.id) ?? null;
          }
          return toPersistedJob(dl, payload, dl.startedAt || now);
        });
        localStorage.setItem('sora_offline_queue_jobs_v1', serializeQueueJobsMirror(jobs));
        localStorage.removeItem('sora_offline_active_backup');
        lastMirrorSignatureRef.current = signature;
        lastMirrorFlushAtRef.current = now;
      } catch {
        // Ignore quota / private mode localStorage errors
      }
    },
    []
  );

  const updateActiveDownloadsSync = useCallback(
    (
      updater: (prev: Record<string, ActiveOfflineDownload>) => Record<string, ActiveOfflineDownload>
    ) => {
      const next = updater(activeDownloadsRef.current);
      if (next === activeDownloadsRef.current) return;
      activeDownloadsRef.current = next;
      setActiveDownloads(next);
      flushQueueMirrorToLocalStorage(next);
    },
    [flushQueueMirrorToLocalStorage]
  );

  const refreshOfflineIndex = useCallback(async () => {
    if (!isIndexedDBAvailable()) {
      setLoadingOfflineIndex(false);
      return;
    }
    try {
      const [episodes, chapters, novelChapters, summary] = await Promise.all([
        listOfflineEpisodes(),
        listOfflineMangaChapters(),
        listOfflineNovelChapters(),
        getOfflineStorageSummary(),
      ]);
      setOfflineEpisodes(episodes);
      setOfflineChapters(chapters);
      setOfflineNovelChapters(novelChapters);
      setStorageSummary(summary);
    } catch {
      // Ignore transient storage errors
    } finally {
      setLoadingOfflineIndex(false);
    }
  }, []);

  useEffect(() => {
    void refreshOfflineIndex();
  }, [refreshOfflineIndex]);

  // Synchronize global auto-reload deferral flag + screen Wake Lock while foreground downloads run
  useEffect(() => {
    const phases = Object.values(activeDownloads).map((d) => d.phase);
    const hasActiveForeground = shouldDeferAutoReloadForDownloads(phases);
    const win = window as Window & { __soraHasActiveDownloads?: boolean };
    win.__soraHasActiveDownloads = hasActiveForeground;

    if (prevActiveFlagRef.current && !hasActiveForeground) {
      window.dispatchEvent(new Event('sora-downloads-idle'));
    }
    prevActiveFlagRef.current = hasActiveForeground;

    const acquireWakeLock = async () => {
      if (!hasActiveForeground || document.visibilityState !== 'visible') {
        if (wakeLockRef.current) {
          await wakeLockRef.current.release().catch(() => {});
          wakeLockRef.current = null;
        }
        return;
      }
      if (!wakeLockRef.current && 'wakeLock' in navigator) {
        try {
          const wl = await (
            navigator as Navigator & {
              wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
            }
          ).wakeLock?.request('screen');
          if (wl) wakeLockRef.current = wl;
        } catch {
          // Wake lock optional
        }
      }
    };

    void acquireWakeLock();
  }, [activeDownloads]);

  // Warn gently if closing tab mid-download (browser native behavior) and cleanup controllers on unmount
  useEffect(() => {
    return () => {
      for (const ctrl of abortControllersRef.current.values()) {
        ctrl.abort();
      }
      abortControllersRef.current.clear();
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, []);

  const persistJobSnapshot = useCallback((dl: ActiveOfflineDownload, payload: unknown) => {
    if (!payload || !isIndexedDBAvailable()) return;
    void upsertDownloadQueueJob(toPersistedJob(dl, payload, dl.startedAt || Date.now())).catch(() => {});
  }, []);

  const attachBgFetchProgressTracker = useCallback(
    async (jobId: string, bgFetchId: string, totalSegments: number) => {
      if (bgListenersAttachedRef.current.has(bgFetchId)) return;
      const reg = await getActiveBackgroundFetchRegistration(bgFetchId);
      if (!reg) return;

      bgListenersAttachedRef.current.add(bgFetchId);

      const syncRegProgress = () => {
        if (reg.result === 'success') {
          bgListenersAttachedRef.current.delete(bgFetchId);
          void removeDownloadQueueJob(jobId).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[jobId]) return prev;
            const next = { ...prev };
            delete next[jobId];
            return next;
          });
          void refreshOfflineIndex();
          return;
        }
        if (reg.result === 'failure') {
          bgListenersAttachedRef.current.delete(bgFetchId);
          return;
        }
        const downloaded = reg.downloaded || 0;
        const total = reg.downloadTotal || 0;
        const pct = total > 0 ? Math.min(98, Math.max(4, Math.round((downloaded / total) * 98))) : 15;
        updateActiveDownloadsSync((prev) => {
          const existing = prev[jobId];
          if (!existing) return prev;
          return {
            ...prev,
            [jobId]: {
              ...existing,
              phase: 'background',
              bgFetchId,
              progress: pct,
              receivedBytes: downloaded > 0 ? downloaded : existing.receivedBytes,
              estimatedTotalBytes: total > 0 ? total : existing.estimatedTotalBytes,
              totalSegments: totalSegments || existing.totalSegments,
            },
          };
        });
      };

      reg.addEventListener('progress', syncRegProgress);
      syncRegProgress();
    },
    [refreshOfflineIndex, updateActiveDownloadsSync]
  );

  // Listen to Service Worker & BroadcastChannel completion messages from OS Background Fetch
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleSwMessage = (data: Record<string, unknown> | null | undefined) => {
      if (!data || typeof data !== 'object') return;
      const type = String(data.type || '');
      const queueJobId = String(data.queueJobId || '');
      if ((type === 'bg_fetch_complete' || type === 'sw_download_complete') && queueJobId) {
        episodeParamsByIdRef.current.delete(queueJobId);
        episodeQueuedAtRef.current.delete(queueJobId);
        mangaParamsByIdRef.current.delete(queueJobId);
        lastSavedPctRef.current.delete(queueJobId);
        updateActiveDownloadsSync((prev) => {
          if (!prev[queueJobId]) return prev;
          const next = { ...prev };
          delete next[queueJobId];
          return next;
        });
        void refreshOfflineIndex();
      } else if (type === 'sw_download_progress' && queueJobId) {
        updateActiveDownloadsSync((prev) => {
          const existing = prev[queueJobId];
          if (!existing) return prev;
          const nextPhase = (data.phase as DownloadQueuePhase) || existing.phase;
          const nextPct =
            typeof data.progress === 'number' ? data.progress : existing.progress;
          return {
            ...prev,
            [queueJobId]: {
              ...existing,
              phase: nextPhase,
              progress: nextPct,
              bgFetchId:
                typeof data.bgFetchId === 'string' ? data.bgFetchId : existing.bgFetchId,
              receivedBytes:
                typeof data.receivedBytes === 'number'
                  ? data.receivedBytes
                  : existing.receivedBytes,
              estimatedTotalBytes:
                typeof data.estimatedTotalBytes === 'number'
                  ? data.estimatedTotalBytes
                  : existing.estimatedTotalBytes,
              completedSegments:
                typeof data.completedSegments === 'number'
                  ? data.completedSegments
                  : existing.completedSegments,
              totalSegments:
                typeof data.totalSegments === 'number'
                  ? data.totalSegments
                  : existing.totalSegments,
              speedBytesPerSec:
                typeof data.speedBytesPerSec === 'number' && data.speedBytesPerSec > 0
                  ? data.speedBytesPerSec
                  : existing.speedBytesPerSec,
              etaSeconds:
                typeof data.etaSeconds === 'number' && data.etaSeconds > 0
                  ? data.etaSeconds
                  : existing.etaSeconds,
              networkLabel:
                typeof data.networkLabel === 'string' && data.networkLabel
                  ? data.networkLabel
                  : existing.networkLabel,
              errorMessage: undefined,
            },
          };
        });
      } else if ((type === 'bg_fetch_paused' || type === 'sw_download_paused') && queueJobId) {
        updateActiveDownloadsSync((prev) => {
          const existing = prev[queueJobId];
          if (!existing) return prev;
          return {
            ...prev,
            [queueJobId]: {
              ...existing,
              phase: 'paused',
              bgFetchId: undefined,
              errorMessage:
                typeof data.errorMessage === 'string' && data.errorMessage
                  ? data.errorMessage
                  : 'Paused while away — auto-resuming...',
            },
          };
        });
      } else if (type === 'bg_fetch_aborted' && queueJobId) {
        if (userCancelledIdsRef.current.has(queueJobId)) {
          episodeParamsByIdRef.current.delete(queueJobId);
          episodeQueuedAtRef.current.delete(queueJobId);
          mangaParamsByIdRef.current.delete(queueJobId);
          lastSavedPctRef.current.delete(queueJobId);
          updateActiveDownloadsSync((prev) => {
            if (!prev[queueJobId]) return prev;
            const next = { ...prev };
            delete next[queueJobId];
            return next;
          });
        } else {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[queueJobId];
            if (!existing) return prev;
            return {
              ...prev,
              [queueJobId]: {
                ...existing,
                phase: 'paused',
                bgFetchId: undefined,
              },
            };
          });
        }
      }
    };

    let channel: BroadcastChannel | null = null;
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel('sora_download_channel');
      channel.onmessage = (ev) => handleSwMessage(ev.data as Record<string, unknown>);
    }

    const onSwMessage = (ev: MessageEvent) => handleSwMessage(ev.data as Record<string, unknown>);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }

    return () => {
      channel?.close();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [refreshOfflineIndex, updateActiveDownloadsSync]);

  const openPWAGate = useCallback((reason?: string, onInstalled?: () => void) => {
    pendingActionRef.current = onInstalled || null;
    setPwaGate({
      open: true,
      reason:
        reason ||
        'Install the Sora app on your device to download and watch episodes or read manga & novels offline.',
      actionLabel: 'Install Sora App',
    });
  }, []);

  const closePWAGate = useCallback(() => {
    pendingActionRef.current = null;
    clearInstallPending();
    setPwaGate((prev) => ({ ...prev, open: false }));
  }, [clearInstallPending]);

  const installPWA = useCallback(async (): Promise<boolean> => {
    const accepted = await install();
    if (accepted) {
      if (isAndroid) {
        setPwaGate({
          open: true,
          reason:
            'Sora was sent to your device installer. If you do not see the icon on your Home screen yet, follow the quick steps below.',
          actionLabel: 'Install Sora App',
        });
      } else {
        setPwaGate((prev) => ({ ...prev, open: false }));
        notify('success', 'Sora app installed! Offline downloads are now unlocked.');
        const nextAction = pendingActionRef.current;
        pendingActionRef.current = null;
        if (nextAction) {
          window.setTimeout(() => nextAction(), 150);
        }
      }
    }
    return accepted;
  }, [install, isAndroid, notify]);

  useEffect(() => {
    if (isInstalled && pwaGate.open && !installAcceptedPending) {
      setPwaGate((prev) => ({ ...prev, open: false }));
      const nextAction = pendingActionRef.current;
      pendingActionRef.current = null;
      if (nextAction) {
        window.setTimeout(() => nextAction(), 150);
      }
    }
  }, [isInstalled, pwaGate.open, installAcceptedPending]);

  const requirePWAForOffline = useCallback(
    (reason: string, onInstalled?: () => void): boolean => {
      if (isInstalled) return true;
      openPWAGate(reason, onInstalled);
      return false;
    },
    [isInstalled, openPWAGate]
  );

  const getSavedEpisode = useCallback(
    (animeSlug: string, episodeId: string, audioTrack?: 'sub' | 'dub') => {
      if (audioTrack) {
        const key = buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack);
        const exact = offlineEpisodes.find((e) => e.id === key);
        if (exact) return exact;
      }
      return offlineEpisodes.find(
        (e) => e.animeSlug === animeSlug && e.episodeId === episodeId
      );
    },
    [offlineEpisodes]
  );

  const getSavedChapter = useCallback(
    (mangaSlug: string, chapterId: string) => {
      const key = buildOfflineChapterKey(mangaSlug, chapterId);
      return offlineChapters.find((c) => c.id === key);
    },
    [offlineChapters]
  );

  const getSavedNovelChapter = useCallback(
    (novelSlug: string, chapterId: string, chapterNumber?: number) => {
      const key = buildOfflineNovelChapterKey(novelSlug, chapterId);
      const exact = offlineNovelChapters.find((c) => c.id === key);
      if (exact) return exact;
      if (typeof chapterNumber === 'number' && Number.isFinite(chapterNumber)) {
        return offlineNovelChapters.find(
          (c) => c.novelSlug === novelSlug && c.chapterNumber === chapterNumber
        );
      }
      return undefined;
    },
    [offlineNovelChapters]
  );

  const getSavedNovelChaptersForSlug = useCallback(
    (novelSlug: string) =>
      offlineNovelChapters
        .filter((c) => c.novelSlug === novelSlug)
        .sort((a, b) => a.chapterNumber - b.chapterNumber),
    [offlineNovelChapters]
  );

  const getActiveDownload = useCallback(
    (id: string) => activeDownloads[id],
    [activeDownloads]
  );

  const openBatchDownloader = useCallback((anime: Anime) => {
    setBatchModalAnime(anime);
  }, []);

  const closeBatchDownloader = useCallback(() => {
    setBatchModalAnime(null);
  }, []);

  const cancelOfflineDownload = useCallback((id: string) => {
    userCancelledIdsRef.current.add(id);
    episodeQueueRef.current = episodeQueueRef.current.filter((queuedId) => queuedId !== id);
    episodeParamsByIdRef.current.delete(id);
    episodeQueuedAtRef.current.delete(id);
    mangaParamsByIdRef.current.delete(id);
    novelParamsByIdRef.current.delete(id);
    novelBatchParamsByIdRef.current.delete(id);
    lastSavedPctRef.current.delete(id);

    const ctrl = abortControllersRef.current.get(id);
    if (ctrl) {
      ctrl.abort();
      abortControllersRef.current.delete(id);
    }

    updateActiveDownloadsSync((prev) => {
      const existing = prev[id];
      if (existing?.bgFetchId) {
        void cancelBackgroundFetchById(existing.bgFetchId);
      }
      if (existing?.kind === 'episode') {
        void cleanupPartialEpisodeSegments(id).then(() => refreshOfflineIndex());
      } else if (existing?.kind === 'manga') {
        void cleanupPartialMangaPages(id).then(() => refreshOfflineIndex());
      }
      if (!existing) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    void removeDownloadQueueJob(id).catch(() => {});
  }, [refreshOfflineIndex, updateActiveDownloadsSync]);

  const cancelAllActiveDownloads = useCallback(() => {
    for (const id of Object.keys(activeDownloadsRef.current)) {
      userCancelledIdsRef.current.add(id);
    }
    const cleanups: Promise<void>[] = [];
    for (const dl of Object.values(activeDownloadsRef.current)) {
      if (dl.bgFetchId) void cancelBackgroundFetchById(dl.bgFetchId);
      if (dl.kind === 'episode') cleanups.push(cleanupPartialEpisodeSegments(dl.id));
      else if (dl.kind === 'manga') cleanups.push(cleanupPartialMangaPages(dl.id));
    }
    if (cleanups.length > 0) {
      void Promise.all(cleanups).then(() => refreshOfflineIndex());
    }

    episodeQueueRef.current = [];
    episodeParamsByIdRef.current.clear();
    episodeQueuedAtRef.current.clear();
    mangaParamsByIdRef.current.clear();
    novelParamsByIdRef.current.clear();
    novelBatchParamsByIdRef.current.clear();
    lastSavedPctRef.current.clear();
    for (const ctrl of abortControllersRef.current.values()) {
      ctrl.abort();
    }
    abortControllersRef.current.clear();
    runningEpisodesCountRef.current = 0;
    updateActiveDownloadsSync(() => ({}));
    void clearDownloadQueueJobs().catch(() => {});
    notify('info', 'Cancelled all active and queued downloads.');
  }, [notify, refreshOfflineIndex, updateActiveDownloadsSync]);

  const executeQueuedEpisode = useCallback(
    async (id: string, suppressIndividualToast = false) => {
      const params = episodeParamsByIdRef.current.get(id);
      if (!params) return;
      userCancelledIdsRef.current.delete(id);

      if (!isOnlineRef.current) {
        updateActiveDownloadsSync((prev) => {
          const existing = prev[id];
          if (!existing) return prev;
          const paused: ActiveOfflineDownload = {
            ...existing,
            phase: 'paused',
            errorMessage: 'Waiting for internet connection — will resume automatically.',
          };
          persistJobSnapshot(paused, params);
          return { ...prev, [id]: paused };
        });
        return;
      }

      const audioTrack = params.audioTrack || 'sub';
      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);
      const startedAt = Date.now();
      const initialEstBytes =
        params.estimatedTotalBytes ||
        estimateEpisodeDownloadBytes(
          { durationSeconds: params.durationSeconds },
          params.quality || '720p'
        );

      const preparingSnapshot: ActiveOfflineDownload = {
        id,
        kind: 'episode',
        animeSlug: params.animeSlug,
        posterImage: params.posterImage,
        seasonNumber: params.seasonNumber,
        episodeNumber: params.episodeNumber,
        audioTrack,
        quality: params.quality || '720p',
        title: params.animeTitle,
        subtitle: `S${params.seasonNumber} · Ep ${params.episodeNumber} (${audioTrack.toUpperCase()})`,
        progress: 2,
        phase: 'preparing',
        estimatedTotalBytes: initialEstBytes,
        startedAt,
        errorMessage: undefined,
      };
      updateActiveDownloadsSync((prev) => ({
        ...prev,
        [id]: {
          ...(prev[id] || preparingSnapshot),
          ...preparingSnapshot,
          estimatedTotalBytes:
            prev[id]?.estimatedTotalBytes || initialEstBytes,
          progress: Math.max(2, prev[id]?.progress || 2),
        },
      }));
      persistJobSnapshot(preparingSnapshot, {
        ...params,
        estimatedTotalBytes: initialEstBytes,
      });

      try {
        // Run resumable in-app adaptive downloader directly so queue concurrency advances
        // deterministically without stalling extra episodes in browser BackgroundFetch limits.
        const maxTransientInlineRetries = 3;
        for (let attempt = 0; attempt <= maxTransientInlineRetries; attempt += 1) {
          try {
            await downloadEpisodeForOffline({
              ...params,
              audioTrack,
              initialSpeedBytesPerSec:
                latestThroughputRef.current > 0 ? latestThroughputRef.current : undefined,
              signal: controller.signal,
              onProgress: (percent, phase, details) => {
                if (details?.speedBytesPerSec && details.speedBytesPerSec > 0) {
                  latestThroughputRef.current = details.speedBytesPerSec;
                }
                updateActiveDownloadsSync((prev) => {
                  const existing = prev[id];
                  if (!existing) return prev;
                  const receivedBytes = details?.receivedBytes ?? existing.receivedBytes;
                  const estTotal = details?.estimatedTotalBytes ?? existing.estimatedTotalBytes;
                  const speedBytesPerSec =
                    details?.speedBytesPerSec && details.speedBytesPerSec > 0
                      ? details.speedBytesPerSec
                      : existing.speedBytesPerSec;
                  const remainingBytes =
                    estTotal && receivedBytes && estTotal > receivedBytes
                      ? estTotal - receivedBytes
                      : undefined;
                  const etaSeconds =
                    details?.etaSeconds ?? computeEtaSeconds(remainingBytes, speedBytesPerSec);
                  const networkLabel =
                    details?.networkLabel ||
                    computeNetworkFlowProfile({ observedBytesPerSec: speedBytesPerSec }).label;

                  const updated: ActiveOfflineDownload = {
                    ...existing,
                    progress: percent,
                    phase,
                    receivedBytes,
                    estimatedTotalBytes: estTotal,
                    completedSegments: details?.completedSegments ?? existing.completedSegments,
                    totalSegments: details?.totalSegments ?? existing.totalSegments,
                    speedBytesPerSec,
                    etaSeconds,
                    networkLabel,
                  };
                  const lastPct = lastSavedPctRef.current.get(id) ?? -10;
                  if (percent - lastPct >= 10 || phase === 'saving') {
                    lastSavedPctRef.current.set(id, percent);
                    persistJobSnapshot(updated, params);
                  }
                  return { ...prev, [id]: updated };
                });
              },
            });
            break;
          } catch (attemptErr) {
            if (userCancelledIdsRef.current.has(id) || controller.signal.aborted) {
              throw attemptErr;
            }
            const isHidden =
              typeof document !== 'undefined' && document.visibilityState === 'hidden';
            const canRetry =
              attempt < maxTransientInlineRetries &&
              !isHidden &&
              isOnlineRef.current &&
              isRetryableEpisodeDownloadError(attemptErr, {
                isHidden: false,
                isOnline: true,
                abortedByUser: false,
              });
            if (!canRetry) {
              throw attemptErr;
            }
            await new Promise<void>((resolve, reject) => {
              const delayMs = 1200 * (attempt + 1);
              const timer = window.setTimeout(() => {
                controller.signal.removeEventListener('abort', onAbort);
                resolve();
              }, delayMs);
              const onAbort = () => {
                window.clearTimeout(timer);
                reject(new Error('Download cancelled.'));
              };
              controller.signal.addEventListener('abort', onAbort, { once: true });
            });
          }
        }

        // Remove completed episode synchronously BEFORE refreshing index or returning
        // so the .finally() queue pump starts the next episode instantaneously.
        episodeParamsByIdRef.current.delete(id);
        episodeQueuedAtRef.current.delete(id);
        lastSavedPctRef.current.delete(id);
        updateActiveDownloadsSync((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        void removeDownloadQueueJob(id).catch(() => {});
        void refreshOfflineIndex();

        if (!suppressIndividualToast) {
          notify(
            'success',
            `Saved ${params.animeTitle} Ep ${params.episodeNumber} for offline viewing.`
          );
        }
      } catch (err) {
        const userAborted = userCancelledIdsRef.current.has(id);
        if (userAborted) {
          userCancelledIdsRef.current.delete(id);
          episodeParamsByIdRef.current.delete(id);
          episodeQueuedAtRef.current.delete(id);
          lastSavedPctRef.current.delete(id);
          void removeDownloadQueueJob(id).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[id]) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
          return;
        }

        const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const transient = isTransientBackgroundSuspensionError(err, {
          isHidden,
          isOnline: isOnlineRef.current,
          abortedByUser: false,
        });

        if (transient) {
          // If Chrome's suspended socket rejected right AFTER foreground visibility returned,
          // re-queue immediately instead of leaving the episode paused in limbo.
          const canResumeImmediately = !isHidden && isOnlineRef.current;
          if (canResumeImmediately) {
            if (!episodeQueueRef.current.includes(id)) {
              episodeQueueRef.current.unshift(id);
            }
            updateActiveDownloadsSync((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              const requeued: ActiveOfflineDownload = {
                ...existing,
                phase: 'queued',
                errorMessage: undefined,
              };
              persistJobSnapshot(requeued, params);
              return { ...prev, [id]: requeued };
            });
          } else {
            updateActiveDownloadsSync((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              const paused: ActiveOfflineDownload = {
                ...existing,
                phase: 'paused',
                errorMessage: 'Paused while away — will auto-resume when you return.',
              };
              persistJobSnapshot(paused, params);
              return { ...prev, [id]: paused };
            });
          }
        } else {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to save this episode offline right now.';
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const failed: ActiveOfflineDownload = {
              ...existing,
              phase: 'failed',
              errorMessage: message,
            };
            persistJobSnapshot(failed, params);
            return { ...prev, [id]: failed };
          });
          if (!suppressIndividualToast) {
            notify('error', message);
          }
        }
      } finally {
        abortControllersRef.current.delete(id);
      }
    },
    [notify, persistJobSnapshot, refreshOfflineIndex, updateActiveDownloadsSync]
  );

  const sortPendingEpisodeQueue = useCallback(() => {
    if (episodeQueueRef.current.length <= 1) return;
    const deduped = Array.from(new Set(episodeQueueRef.current));
    const sorted = sortEpisodeQueueItems(
      deduped.map((queuedId) => {
        const params = episodeParamsByIdRef.current.get(queuedId);
        const dl = activeDownloadsRef.current[queuedId];
        return {
          id: queuedId,
          animeSlug: params?.animeSlug || dl?.animeSlug,
          seasonNumber: params?.seasonNumber ?? dl?.seasonNumber ?? 1,
          episodeNumber: params?.episodeNumber ?? dl?.episodeNumber ?? 0,
          createdAt:
            episodeQueuedAtRef.current.get(queuedId) ??
            dl?.startedAt ??
            Number.MAX_SAFE_INTEGER,
        };
      })
    );
    episodeQueueRef.current = sorted.map((item) => item.id);
  }, []);

  const pumpEpisodeQueue = useCallback(
    (suppressIndividualToast = false) => {
      if (!isOnlineRef.current) return;
      sortPendingEpisodeQueue();
      // Always execute 1 episode at a time strictly sequentially (1 -> 2 -> ... -> 10)
      // while adaptive HLS segment concurrency inside that episode uses full network speed.
      const maxConcurrent = 1;
      const activeEpisodeList = Object.values(activeDownloadsRef.current).filter(
        (d) => d.kind === 'episode'
      );
      if (hasBlockingActiveEpisode(activeEpisodeList)) {
        return;
      }

      while (
        runningEpisodesCountRef.current < maxConcurrent &&
        episodeQueueRef.current.length > 0
      ) {
        const nextId = episodeQueueRef.current[0];
        if (!nextId) break;
        const candidateDl = activeDownloadsRef.current[nextId];
        const candidateParams = episodeParamsByIdRef.current.get(nextId);
        if (!candidateParams) {
          episodeQueueRef.current.shift();
          continue;
        }
        const candidateMeta = {
          id: nextId,
          animeSlug: candidateParams.animeSlug,
          seasonNumber: candidateParams.seasonNumber,
          episodeNumber: candidateParams.episodeNumber,
          phase: (candidateDl?.phase || 'queued') as DownloadQueuePhase,
        };
        if (hasEarlierPausedEpisode(candidateMeta, activeEpisodeList)) {
          // Never skip ahead to Ep 5 while Ep 1..4 is still paused — wait for head episode to resume
          break;
        }
        episodeQueueRef.current.shift();
        runningEpisodesCountRef.current += 1;
        const suppressNextToast = suppressIndividualToast || episodeQueueRef.current.length > 0;
        void executeQueuedEpisode(nextId, suppressNextToast).finally(() => {
          runningEpisodesCountRef.current = Math.max(0, runningEpisodesCountRef.current - 1);
          pumpEpisodeQueue(suppressIndividualToast || episodeQueueRef.current.length > 0);
        });
      }
    },
    [executeQueuedEpisode, sortPendingEpisodeQueue]
  );

  // Safety watcher: if a running episode completes via any path and queued episodes remain, start immediately
  useEffect(() => {
    if (
      isOnlineRef.current &&
      runningEpisodesCountRef.current === 0 &&
      episodeQueueRef.current.length > 0
    ) {
      pumpEpisodeQueue(episodeQueueRef.current.length > 1);
    }
  }, [activeDownloads, pumpEpisodeQueue]);

  // React to live network bandwidth / online transitions and widen or resume queue immediately
  useEffect(() => {
    return subscribeToNetworkFlowChanges(() => {
      if (isOnlineRef.current && episodeQueueRef.current.length > 0) {
        pumpEpisodeQueue(episodeQueueRef.current.length > 1);
      }
    });
  }, [pumpEpisodeQueue]);

  const runChapterDownload = useCallback(
    async (params: Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>) => {
      const id = buildOfflineChapterKey(params.manga.slug, params.chapter.id);
      mangaParamsByIdRef.current.set(id, params);
      userCancelledIdsRef.current.delete(id);

      if (!isOnlineRef.current) {
        const paused: ActiveOfflineDownload = {
          id,
          kind: 'manga',
          title: params.manga.title,
          subtitle: `Chapter ${params.chapter.chapterNumber}`,
          posterImage: params.manga.coverImage,
          progress: 0,
          phase: 'paused',
          errorMessage: 'Waiting for internet connection — will resume automatically.',
        };
        updateActiveDownloadsSync((prev) => ({ ...prev, [id]: paused }));
        persistJobSnapshot(paused, params);
        return;
      }
      if (abortControllersRef.current.has(id)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      const preparing: ActiveOfflineDownload = {
        id,
        kind: 'manga',
        title: params.manga.title,
        subtitle: `Chapter ${params.chapter.chapterNumber}`,
        posterImage: params.manga.coverImage,
        progress: 2,
        phase: 'preparing',
        startedAt: Date.now(),
      };
      updateActiveDownloadsSync((prev) => ({ ...prev, [id]: preparing }));
      persistJobSnapshot(preparing, params);

      try {
        if (isBackgroundFetchSupported) {
          const bgStarted = await tryStartMangaBackgroundFetch({
            ...params,
            queueJobId: id,
            signal: controller.signal,
          }).catch(() => null);

          if (bgStarted) {
            const bgDl: ActiveOfflineDownload = {
              ...preparing,
              phase: 'background',
              bgFetchId: bgStarted.bgFetchId,
              totalSegments: bgStarted.totalPages,
              progress: 5,
            };
            updateActiveDownloadsSync((prev) => ({ ...prev, [id]: bgDl }));
            persistJobSnapshot(bgDl, params);
            void attachBgFetchProgressTracker(id, bgStarted.bgFetchId, bgStarted.totalPages);
            return;
          }
        }

        await downloadMangaChapterForOffline({
          ...params,
          signal: controller.signal,
          onProgress: (percent, phase) => {
            updateActiveDownloadsSync((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              const updated = { ...existing, progress: percent, phase };
              const lastPct = lastSavedPctRef.current.get(id) ?? -10;
              if (percent - lastPct >= 15 || phase === 'saving') {
                lastSavedPctRef.current.set(id, percent);
                persistJobSnapshot(updated, params);
              }
              return { ...prev, [id]: updated };
            });
          },
        });
        await refreshOfflineIndex();
        mangaParamsByIdRef.current.delete(id);
        lastSavedPctRef.current.delete(id);
        void removeDownloadQueueJob(id).catch(() => {});
        updateActiveDownloadsSync((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        notify(
          'success',
          `Saved ${params.manga.title} Ch. ${params.chapter.chapterNumber} for offline reading.`
        );
      } catch (err) {
        const userAborted = userCancelledIdsRef.current.has(id);
        if (userAborted) {
          userCancelledIdsRef.current.delete(id);
          mangaParamsByIdRef.current.delete(id);
          lastSavedPctRef.current.delete(id);
          void removeDownloadQueueJob(id).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[id]) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
          return;
        }

        const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (
          isTransientBackgroundSuspensionError(err, {
            isHidden,
            isOnline: isOnlineRef.current,
            abortedByUser: false,
          })
        ) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              errorMessage: 'Paused while away — will auto-resume when you return.',
            };
            persistJobSnapshot(paused, params);
            return { ...prev, [id]: paused };
          });
        } else {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to save this chapter offline right now.';
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const failed: ActiveOfflineDownload = {
              ...existing,
              phase: 'failed',
              errorMessage: message,
            };
            persistJobSnapshot(failed, params);
            return { ...prev, [id]: failed };
          });
          notify('error', message);
        }
      } finally {
        abortControllersRef.current.delete(id);
      }
    },
    [
      attachBgFetchProgressTracker,
      isBackgroundFetchSupported,
      notify,
      persistJobSnapshot,
      refreshOfflineIndex,
      updateActiveDownloadsSync,
    ]
  );

  const runNovelChapterDownload = useCallback(
    async (params: Omit<SaveOfflineNovelChapterParams, 'signal'>) => {
      const id = buildOfflineNovelChapterKey(params.novel.slug, params.chapter.id);
      novelParamsByIdRef.current.set(id, params);
      userCancelledIdsRef.current.delete(id);

      if (!isOnlineRef.current) {
        const paused: ActiveOfflineDownload = {
          id,
          kind: 'novel',
          title: params.novel.title,
          subtitle: `Chapter ${params.chapter.number}`,
          posterImage: params.novel.coverUrl,
          progress: 0,
          phase: 'paused',
          errorMessage: 'Waiting for internet connection — will resume automatically.',
        };
        updateActiveDownloadsSync((prev) => ({ ...prev, [id]: paused }));
        persistJobSnapshot(paused, params);
        return;
      }
      if (abortControllersRef.current.has(id)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      const initial: ActiveOfflineDownload = {
        id,
        kind: 'novel',
        title: params.novel.title,
        subtitle: `Chapter ${params.chapter.number}`,
        posterImage: params.novel.coverUrl,
        progress: 15,
        phase: 'downloading',
        startedAt: Date.now(),
      };
      updateActiveDownloadsSync((prev) => ({ ...prev, [id]: initial }));
      persistJobSnapshot(initial, params);

      try {
        await downloadNovelChapterForOffline({
          ...params,
          signal: controller.signal,
        });
        await refreshOfflineIndex();
        novelParamsByIdRef.current.delete(id);
        void removeDownloadQueueJob(id).catch(() => {});
        updateActiveDownloadsSync((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        notify(
          'success',
          `Saved ${params.novel.title} Ch. ${params.chapter.number} for offline reading.`
        );
      } catch (err) {
        const userAborted = userCancelledIdsRef.current.has(id);
        if (userAborted) {
          userCancelledIdsRef.current.delete(id);
          novelParamsByIdRef.current.delete(id);
          void removeDownloadQueueJob(id).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[id]) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
          return;
        }

        const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (
          isTransientBackgroundSuspensionError(err, {
            isHidden,
            isOnline: isOnlineRef.current,
            abortedByUser: false,
          })
        ) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              errorMessage: 'Paused while away — will auto-resume when you return.',
            };
            persistJobSnapshot(paused, params);
            return { ...prev, [id]: paused };
          });
        } else {
          notify(
            'error',
            err instanceof Error
              ? err.message
              : 'Unable to save this novel chapter offline right now.'
          );
          novelParamsByIdRef.current.delete(id);
          void removeDownloadQueueJob(id).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[id]) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
        }
      } finally {
        abortControllersRef.current.delete(id);
      }
    },
    [notify, persistJobSnapshot, refreshOfflineIndex, updateActiveDownloadsSync]
  );

  const runNovelBatchDownload = useCallback(
    async (params: SaveNovelBatchParams) => {
      if (params.chapters.length === 0) return;
      const batchKey = buildNovelBatchDownloadKey(params.novel.slug, params.batchIndex);
      novelBatchParamsByIdRef.current.set(batchKey, params);
      userCancelledIdsRef.current.delete(batchKey);

      if (!isOnlineRef.current) {
        const paused: ActiveOfflineDownload = {
          id: batchKey,
          kind: 'novel_batch',
          title: params.novel.title,
          subtitle: `${params.label}`,
          posterImage: params.novel.coverUrl,
          progress: 0,
          phase: 'paused',
          errorMessage: 'Waiting for internet connection — will resume automatically.',
        };
        updateActiveDownloadsSync((prev) => ({ ...prev, [batchKey]: paused }));
        persistJobSnapshot(paused, params);
        return;
      }
      if (abortControllersRef.current.has(batchKey)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(batchKey, controller);

      const total = params.chapters.length;
      const initial: ActiveOfflineDownload = {
        id: batchKey,
        kind: 'novel_batch',
        title: params.novel.title,
        subtitle: `${params.label} (0/${total})`,
        posterImage: params.novel.coverUrl,
        progress: 2,
        phase: 'preparing',
        startedAt: Date.now(),
      };
      updateActiveDownloadsSync((prev) => ({ ...prev, [batchKey]: initial }));
      persistJobSnapshot(initial, params);

      let completed = 0;
      let savedNow = 0;
      let failed = 0;
      let transientInterrupted = false;
      let cursor = 0;

      const updateBatchProgress = () => {
        const pct = Math.min(99, Math.max(2, Math.round((completed / total) * 100)));
        updateActiveDownloadsSync((prev) => {
          const existing = prev[batchKey];
          if (!existing) return prev;
          const updated: ActiveOfflineDownload = {
            ...existing,
            subtitle: `${params.label} (${completed}/${total})`,
            progress: pct,
            phase: 'downloading',
          };
          if (completed % 5 === 0) {
            persistJobSnapshot(updated, params);
          }
          return { ...prev, [batchKey]: updated };
        });
      };

      const worker = async () => {
        while (!controller.signal.aborted && !transientInterrupted) {
          const idx = cursor;
          cursor += 1;
          if (idx >= total) return;

          const ch = params.chapters[idx];
          try {
            const alreadySaved = await getOfflineNovelChapter(params.novel.slug, ch.id);
            if (!alreadySaved) {
              await downloadNovelChapterForOffline({
                novel: params.novel,
                chapter: ch,
                sourceId: ch.sourceId || params.sourceId,
                signal: controller.signal,
              });
              savedNow += 1;
            }
          } catch (err) {
            if (!controller.signal.aborted) {
              const isHidden =
                typeof document !== 'undefined' && document.visibilityState === 'hidden';
              if (
                isTransientBackgroundSuspensionError(err, {
                  isHidden,
                  isOnline: isOnlineRef.current,
                  abortedByUser: false,
                })
              ) {
                transientInterrupted = true;
                return;
              }
              failed += 1;
            }
          } finally {
            completed += 1;
            updateBatchProgress();
            if (completed % 5 === 0) {
              void refreshOfflineIndex();
            }
          }
        }
      };

      try {
        await Promise.all([worker(), worker()]);
        await refreshOfflineIndex();

        if (userCancelledIdsRef.current.has(batchKey)) {
          userCancelledIdsRef.current.delete(batchKey);
          novelBatchParamsByIdRef.current.delete(batchKey);
          void removeDownloadQueueJob(batchKey).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[batchKey]) return prev;
            const next = { ...prev };
            delete next[batchKey];
            return next;
          });
          return;
        }

        if (transientInterrupted) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[batchKey];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              errorMessage: 'Paused while away — remaining chapters will auto-resume.',
            };
            persistJobSnapshot(paused, params);
            return { ...prev, [batchKey]: paused };
          });
          return;
        }

        novelBatchParamsByIdRef.current.delete(batchKey);
        void removeDownloadQueueJob(batchKey).catch(() => {});
        updateActiveDownloadsSync((prev) => {
          if (!prev[batchKey]) return prev;
          const next = { ...prev };
          delete next[batchKey];
          return next;
        });

        if (failed === 0) {
          notify(
            'success',
            `Saved ${params.novel.title} (${params.label}) for offline reading.`
          );
        } else if (savedNow > 0 || completed > failed) {
          notify(
            'info',
            `Saved ${total - failed} of ${total} chapters in ${params.label}. ${failed} unavailable from source.`
          );
        } else {
          notify('error', `Could not download chapters in ${params.label} from external sources.`);
        }
      } finally {
        abortControllersRef.current.delete(batchKey);
      }
    },
    [notify, persistJobSnapshot, refreshOfflineIndex, updateActiveDownloadsSync]
  );

  const retryOfflineDownload = useCallback(
    (id: string) => {
      if (episodeParamsByIdRef.current.has(id)) {
        if (episodeQueueRef.current.includes(id) || abortControllersRef.current.has(id)) return;
        episodeQueueRef.current.push(id);
        updateActiveDownloadsSync((prev) => {
          const existing = prev[id];
          if (!existing) return prev;
          const queued: ActiveOfflineDownload = {
            ...existing,
            phase: 'queued',
            errorMessage: undefined,
          };
          persistJobSnapshot(queued, episodeParamsByIdRef.current.get(id));
          return { ...prev, [id]: queued };
        });
        pumpEpisodeQueue(false);
        return;
      }

      const mangaParams = mangaParamsByIdRef.current.get(id);
      if (mangaParams) {
        void runChapterDownload(mangaParams);
        return;
      }

      const novelParams = novelParamsByIdRef.current.get(id);
      if (novelParams) {
        void runNovelChapterDownload(novelParams);
        return;
      }

      const novelBatchParams = novelBatchParamsByIdRef.current.get(id);
      if (novelBatchParams) {
        void runNovelBatchDownload(novelBatchParams);
      }
    },
    [
      persistJobSnapshot,
      pumpEpisodeQueue,
      runChapterDownload,
      runNovelBatchDownload,
      runNovelChapterDownload,
      updateActiveDownloadsSync,
    ]
  );

  const resumeAllPausedDownloads = useCallback(() => {
    if (!isOnlineRef.current) return;

    const currentItems = Object.values(activeDownloadsRef.current);
    let resumedAnyEpisode = false;

    for (const item of currentItems) {
      const canRetryFailedEpisode =
        item.kind === 'episode' &&
        item.phase === 'failed' &&
        isRetryableEpisodeDownloadError(item.errorMessage || '', {
          isHidden: false,
          isOnline: isOnlineRef.current,
          abortedByUser: false,
        });
      if (item.phase !== 'paused' && item.phase !== 'queued' && !canRetryFailedEpisode) continue;
      if (item.kind === 'episode' && episodeParamsByIdRef.current.has(item.id)) {
        if (
          !episodeQueueRef.current.includes(item.id) &&
          !abortControllersRef.current.has(item.id)
        ) {
          episodeQueueRef.current.push(item.id);
          resumedAnyEpisode = true;
          updateActiveDownloadsSync((prev) => {
            const existing = prev[item.id];
            if (!existing) return prev;
            return {
              ...prev,
              [item.id]: {
                ...existing,
                phase: 'queued',
                errorMessage: undefined,
              },
            };
          });
        }
      } else if (item.kind === 'manga' && item.phase === 'paused') {
        const params = mangaParamsByIdRef.current.get(item.id);
        if (params && !abortControllersRef.current.has(item.id)) {
          void runChapterDownload(params);
        }
      } else if (item.kind === 'novel' && item.phase === 'paused') {
        const params = novelParamsByIdRef.current.get(item.id);
        if (params && !abortControllersRef.current.has(item.id)) {
          void runNovelChapterDownload(params);
        }
      } else if (item.kind === 'novel_batch' && item.phase === 'paused') {
        const params = novelBatchParamsByIdRef.current.get(item.id);
        if (params && !abortControllersRef.current.has(item.id)) {
          void runNovelBatchDownload(params);
        }
      }
    }

    if (resumedAnyEpisode || episodeQueueRef.current.length > 0) {
      sortPendingEpisodeQueue();
      pumpEpisodeQueue(episodeQueueRef.current.length > 1);
    }
  }, [
    pumpEpisodeQueue,
    runChapterDownload,
    runNovelBatchDownload,
    runNovelChapterDownload,
    sortPendingEpisodeQueue,
    updateActiveDownloadsSync,
  ]);

  // Hydrate persisted download queue from IndexedDB + localStorage mirror on initial app mount
  useEffect(() => {
    if (hydratedQueueRef.current) return;
    hydratedQueueRef.current = true;

    const restoreQueue = async () => {
      try {
        const idbAvailable = isIndexedDBAvailable();
        let idbJobsFailed = !idbAvailable;
        let idbEpisodesFailed = !idbAvailable;

        const [idbJobs, episodes, chapters] = idbAvailable
          ? await Promise.all([
              listDownloadQueueJobs().catch(() => {
                idbJobsFailed = true;
                return [];
              }),
              listOfflineEpisodes().catch(() => {
                idbEpisodesFailed = true;
                return [];
              }),
              listOfflineMangaChapters().catch(() => []),
            ])
          : [[], [], []];

        let mirrorJobs: PersistedDownloadJob[] = [];
        try {
          if (typeof localStorage !== 'undefined') {
            mirrorJobs = parseQueueJobsMirror(
              localStorage.getItem('sora_offline_queue_jobs_v1')
            ) as PersistedDownloadJob[];
            if (mirrorJobs.length === 0) {
              mirrorJobs = parseQueueJobsMirror(
                localStorage.getItem('sora_offline_active_backup')
              ) as PersistedDownloadJob[];
            }
          }
        } catch {
          mirrorJobs = [];
        }

        const orderedJobs = mergeRestoredDownloadJobs(idbJobs, mirrorJobs);
        if (!orderedJobs.length) {
          if (
            !idbJobsFailed &&
            !idbEpisodesFailed &&
            Object.keys(activeDownloadsRef.current).length === 0
          ) {
            flushQueueMirrorToLocalStorage({});
          } else if (episodeQueueRef.current.length > 0 && runningEpisodesCountRef.current === 0) {
            sortPendingEpisodeQueue();
            pumpEpisodeQueue(episodeQueueRef.current.length > 1);
          }
          return;
        }

        const idbById = new Map(idbJobs.map((j) => [j.id, j]));
        const savedEpIds = new Set(episodes.map((e) => e.id));
        const savedChIds = new Set(chapters.map((c) => c.id));
        const restoredMap: Record<string, ActiveOfflineDownload> = {};
        const episodesToPump: string[] = [];

        for (const job of orderedJobs) {
          if (job.kind === 'episode' && savedEpIds.has(job.id)) {
            if (idbAvailable) {
              await removeDownloadQueueJob(job.id).catch(() => {});
            }
            continue;
          }
          if (job.kind === 'manga' && savedChIds.has(job.id)) {
            if (idbAvailable) {
              await removeDownloadQueueJob(job.id).catch(() => {});
            }
            continue;
          }

          // Recover any previously stalled OS BackgroundFetch jobs back into the resumable adaptive queue
          if (job.bgFetchId) {
            void cancelBackgroundFetchById(job.bgFetchId);
          }

          let recoveredProgress = job.progress;
          let recoveredBytes = job.receivedBytes;
          let recoveredCompletedSegs = job.completedSegments;
          const recoveredTotalSegs = job.totalSegments;
          let recoveredEstBytes = job.estimatedTotalBytes;

          if (idbAvailable && job.kind === 'episode') {
            const segSummary = await getExistingEpisodeSegmentSummary(job.id).catch(() => null);
            if (segSummary && segSummary.totalBytes > 0) {
              recoveredBytes = Math.max(recoveredBytes || 0, segSummary.totalBytes);
              if (recoveredTotalSegs && recoveredTotalSegs > 0) {
                recoveredCompletedSegs = Math.max(
                  recoveredCompletedSegs || 0,
                  segSummary.segIndices.size
                );
                const computed = computeResumedProgress(
                  recoveredCompletedSegs,
                  recoveredTotalSegs,
                  recoveredBytes
                );
                recoveredProgress = Math.max(recoveredProgress || 0, computed.progress);
                recoveredEstBytes = computed.estimatedTotalBytes || recoveredEstBytes;
              }
            }
          }

          const wasTransientFailure =
            job.phase === 'failed' &&
            (job.kind === 'episode'
              ? isRetryableEpisodeDownloadError(job.errorMessage || '', {
                  isHidden: false,
                  isOnline: true,
                  abortedByUser: false,
                })
              : isTransientBackgroundSuspensionError(job.errorMessage || '', {
                  isHidden: false,
                  isOnline: true,
                  abortedByUser: false,
                }));

          // Any job interrupted mid-run or paused/queued becomes queued/paused to resume cleanly
          const recoveredPhase: DownloadQueuePhase =
            job.phase === 'failed' && !wasTransientFailure
              ? 'failed'
              : isOnlineRef.current
              ? 'queued'
              : 'paused';

          restoredMap[job.id] = {
            id: job.id,
            kind: job.kind,
            animeSlug: job.animeSlug,
            posterImage: job.posterImage,
            seasonNumber: job.seasonNumber,
            episodeNumber: job.episodeNumber,
            audioTrack: job.audioTrack,
            quality: job.quality,
            title: job.title,
            subtitle: job.subtitle,
            progress: recoveredProgress,
            phase: recoveredPhase,
            receivedBytes: recoveredBytes,
            estimatedTotalBytes: recoveredEstBytes,
            completedSegments: recoveredCompletedSegs,
            totalSegments: recoveredTotalSegs,
            errorMessage:
              recoveredPhase === 'failed'
                ? job.errorMessage
                : recoveredPhase === 'paused'
                ? 'Paused while offline — will auto-resume.'
                : undefined,
            startedAt: job.createdAt,
          };

          if (idbAvailable && job.payload && !idbById.has(job.id)) {
            void upsertDownloadQueueJob(
              toPersistedJob(restoredMap[job.id], job.payload, job.createdAt)
            ).catch(() => {});
          }

          if (job.kind === 'episode' && job.payload) {
            const p = job.payload as Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>;
            episodeParamsByIdRef.current.set(job.id, p);
            episodeQueuedAtRef.current.set(job.id, job.createdAt);
            if (recoveredPhase === 'queued') {
              episodesToPump.push(job.id);
              if (
                !episodeQueueRef.current.includes(job.id) &&
                !abortControllersRef.current.has(job.id)
              ) {
                episodeQueueRef.current.push(job.id);
              }
            }
          } else if (job.kind === 'manga' && job.payload) {
            const p = job.payload as Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>;
            mangaParamsByIdRef.current.set(job.id, p);
            if (recoveredPhase === 'queued' && !abortControllersRef.current.has(job.id)) {
              void runChapterDownload(p);
            }
          } else if (job.kind === 'novel' && job.payload) {
            const p = job.payload as Omit<SaveOfflineNovelChapterParams, 'signal'>;
            novelParamsByIdRef.current.set(job.id, p);
            if (recoveredPhase === 'queued' && !abortControllersRef.current.has(job.id)) {
              void runNovelChapterDownload(p);
            }
          } else if (job.kind === 'novel_batch' && job.payload) {
            const p = job.payload as SaveNovelBatchParams;
            novelBatchParamsByIdRef.current.set(job.id, p);
            if (recoveredPhase === 'queued' && !abortControllersRef.current.has(job.id)) {
              void runNovelBatchDownload(p);
            }
          }
        }

        updateActiveDownloadsSync((prev) => {
          const next: Record<string, ActiveOfflineDownload> = { ...prev };
          for (const [id, restoredItem] of Object.entries(restoredMap)) {
            const current = next[id];
            if (!current) {
              next[id] = restoredItem;
            } else {
              next[id] = {
                ...current,
                progress: Math.max(current.progress || 0, restoredItem.progress || 0),
                receivedBytes:
                  Math.max(current.receivedBytes || 0, restoredItem.receivedBytes || 0) ||
                  undefined,
                estimatedTotalBytes: restoredItem.estimatedTotalBytes || current.estimatedTotalBytes,
                completedSegments:
                  Math.max(current.completedSegments || 0, restoredItem.completedSegments || 0) ||
                  undefined,
                totalSegments: restoredItem.totalSegments || current.totalSegments,
                phase:
                  current.phase === 'downloading' ||
                  current.phase === 'preparing' ||
                  current.phase === 'saving'
                    ? current.phase
                    : restoredItem.phase,
              };
            }
          }
          for (const savedId of savedEpIds) {
            delete next[savedId];
          }
          for (const savedChId of savedChIds) {
            delete next[savedChId];
          }
          return next;
        });

        if (
          Object.keys(activeDownloadsRef.current).length === 0 &&
          !idbJobsFailed &&
          !idbEpisodesFailed
        ) {
          flushQueueMirrorToLocalStorage({});
        }
        if (episodeQueueRef.current.length > 0 && runningEpisodesCountRef.current === 0) {
          sortPendingEpisodeQueue();
          pumpEpisodeQueue(episodeQueueRef.current.length > 1 || episodesToPump.length > 1);
        }
      } catch {
        // Ignore transient restore error without clearing localStorage mirror
      }
    };

    void restoreQueue();
  }, [
    attachBgFetchProgressTracker,
    flushQueueMirrorToLocalStorage,
    pumpEpisodeQueue,
    runChapterDownload,
    runNovelBatchDownload,
    runNovelChapterDownload,
    sortPendingEpisodeQueue,
    updateActiveDownloadsSync,
  ]);

  // Automatically resume paused downloads & reconcile completed Background Fetch jobs when returning to Sora
  useEffect(() => {
    const syncAndResumeOnReturn = async () => {
      if (document.visibilityState === 'hidden' || !isOnlineRef.current) return;
      await refreshOfflineIndex();

      // Reconcile any BackgroundFetch jobs that completed while away; recover stalled ones into queue
      const freshEpisodes = await listOfflineEpisodes().catch(() => []);
      const savedEpisodeKeys = new Set(freshEpisodes.map((e) => e.id));
      const items = Object.values(activeDownloadsRef.current);
      for (const dl of items) {
        if (dl.phase === 'background') {
          const bgReg = dl.bgFetchId
            ? await getActiveBackgroundFetchRegistration(dl.bgFetchId)
            : null;
          if (savedEpisodeKeys.has(dl.id) || bgReg?.result === 'success') {
            await refreshOfflineIndex();
            await removeDownloadQueueJob(dl.id).catch(() => {});
            updateActiveDownloadsSync((prev) => {
              if (!prev[dl.id]) return prev;
              const next = { ...prev };
              delete next[dl.id];
              return next;
            });
          } else {
            if (dl.bgFetchId) void cancelBackgroundFetchById(dl.bgFetchId);
            updateActiveDownloadsSync((prev) => {
              const existing = prev[dl.id];
              if (!existing) return prev;
              return {
                ...prev,
                [dl.id]: {
                  ...existing,
                  phase: 'paused',
                  bgFetchId: undefined,
                },
              };
            });
          }
        }
      }

      resumeAllPausedDownloads();
    };

    const handoffToServiceWorker = () => {
      const items = Object.values(activeDownloadsRef.current);
      if (items.length === 0) return;

      flushQueueMirrorToLocalStorage(activeDownloadsRef.current, true);

      for (const dl of items) {
        if (dl.phase === 'failed') continue;
        if (dl.kind === 'episode') {
          const payload = episodeParamsByIdRef.current.get(dl.id);
          if (payload) persistJobSnapshot(dl, payload);
        } else if (dl.kind === 'manga') {
          const payload = mangaParamsByIdRef.current.get(dl.id);
          if (payload) persistJobSnapshot(dl, payload);
        } else if (dl.kind === 'novel') {
          const payload = novelParamsByIdRef.current.get(dl.id);
          if (payload) persistJobSnapshot(dl, payload);
        } else if (dl.kind === 'novel_batch') {
          const payload = novelBatchParamsByIdRef.current.get(dl.id);
          if (payload) persistJobSnapshot(dl, payload);
        }
      }
      void triggerServiceWorkerDownloadPump();
    };

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') {
        handoffToServiceWorker();
      } else if (document.visibilityState === 'visible') {
        void syncAndResumeOnReturn();
      }
    };
    const onPageHide = () => {
      handoffToServiceWorker();
    };
    const onOnline = () => {
      void syncAndResumeOnReturn();
    };

    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    window.addEventListener('pageshow', onVisibilityOrFocus);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    window.addEventListener('online', onOnline);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.removeEventListener('pageshow', onVisibilityOrFocus);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      window.removeEventListener('online', onOnline);
    };
  }, [
    flushQueueMirrorToLocalStorage,
    persistJobSnapshot,
    refreshOfflineIndex,
    resumeAllPausedDownloads,
    updateActiveDownloadsSync,
  ]);

  const queueEpisodeBatchOffline = useCallback(
    (episodes: Array<Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download episodes.');
        return;
      }
      if (!episodes.length) return;

      const sortedEpisodes = sortEpisodeQueueItems(
        episodes.map((ep, idx) => ({
          ...ep,
          id: buildOfflineEpisodeKey(ep.animeSlug, ep.episodeId, ep.audioTrack || 'sub'),
          createdAt: idx,
        }))
      );

      const addedIds: string[] = [];
      const initialActive: Record<string, ActiveOfflineDownload> = {};
      const baseCreatedAt = Date.now();

      sortedEpisodes.forEach((params, idx) => {
        const audioTrack = params.audioTrack || 'sub';
        const id = buildOfflineEpisodeKey(params.animeSlug, params.episodeId, audioTrack);
        const alreadySaved = offlineEpisodes.some((ep) => ep.id === id);
        if (alreadySaved) return;
        if (
          abortControllersRef.current.has(id) ||
          episodeQueueRef.current.includes(id) ||
          activeDownloadsRef.current[id]?.phase === 'background'
        ) {
          return;
        }

        const estBytes =
          params.estimatedTotalBytes ||
          estimateEpisodeDownloadBytes(
            { durationSeconds: params.durationSeconds },
            params.quality || '720p'
          );
        const fullParams = { ...params, audioTrack, estimatedTotalBytes: estBytes };
        const startedAt = baseCreatedAt + idx;
        episodeParamsByIdRef.current.set(id, fullParams);
        episodeQueuedAtRef.current.set(id, startedAt);
        episodeQueueRef.current.push(id);
        addedIds.push(id);
        const dl: ActiveOfflineDownload = {
          id,
          kind: 'episode',
          animeSlug: params.animeSlug,
          posterImage: params.posterImage,
          seasonNumber: params.seasonNumber,
          episodeNumber: params.episodeNumber,
          audioTrack,
          quality: params.quality || '720p',
          title: params.animeTitle,
          subtitle: `S${params.seasonNumber} · Ep ${params.episodeNumber} (${audioTrack.toUpperCase()})`,
          progress: 0,
          phase: 'queued',
          estimatedTotalBytes: estBytes,
          startedAt,
        };
        initialActive[id] = dl;
        persistJobSnapshot(dl, fullParams);
      });

      if (addedIds.length === 0) {
        notify('info', 'Selected episodes are already saved or downloading.');
        return;
      }

      updateActiveDownloadsSync((prev) => ({ ...prev, ...initialActive }));
      sortPendingEpisodeQueue();
      notify(
        'success',
        addedIds.length === 1
          ? `Added Episode ${sortedEpisodes[0].episodeNumber} to Downloads.`
          : `Queued ${addedIds.length} episodes.`
      );
      pumpEpisodeQueue(addedIds.length > 1);
    },
    [
      isOnline,
      notify,
      offlineEpisodes,
      persistJobSnapshot,
      pumpEpisodeQueue,
      sortPendingEpisodeQueue,
      updateActiveDownloadsSync,
    ]
  );

  const saveEpisodeOffline = useCallback(
    async (params: Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download new episodes.');
        return;
      }
      const audioTrack = params.audioTrack || 'sub';
      const id = buildOfflineEpisodeKey(params.animeSlug, params.episodeId, audioTrack);
      if (
        abortControllersRef.current.has(id) ||
        episodeQueueRef.current.includes(id) ||
        activeDownloadsRef.current[id]?.phase === 'background'
      ) {
        return;
      }

      const estBytes =
        params.estimatedTotalBytes ||
        estimateEpisodeDownloadBytes(
          { durationSeconds: params.durationSeconds },
          params.quality || '720p'
        );
      const fullParams = { ...params, audioTrack, estimatedTotalBytes: estBytes };
      const startedAt = Date.now();
      episodeParamsByIdRef.current.set(id, fullParams);
      episodeQueuedAtRef.current.set(id, startedAt);
      episodeQueueRef.current.push(id);
      const dl: ActiveOfflineDownload = {
        id,
        kind: 'episode',
        animeSlug: params.animeSlug,
        posterImage: params.posterImage,
        seasonNumber: params.seasonNumber,
        episodeNumber: params.episodeNumber,
        audioTrack,
        quality: params.quality || '720p',
        title: params.animeTitle,
        subtitle: `S${params.seasonNumber} · Ep ${params.episodeNumber} (${audioTrack.toUpperCase()})`,
        progress: 1,
        phase: 'queued',
        estimatedTotalBytes: estBytes,
        startedAt,
      };
      updateActiveDownloadsSync((prev) => ({ ...prev, [id]: dl }));
      persistJobSnapshot(dl, fullParams);
      sortPendingEpisodeQueue();
      pumpEpisodeQueue(false);
    },
    [
      isOnline,
      notify,
      persistJobSnapshot,
      pumpEpisodeQueue,
      sortPendingEpisodeQueue,
      updateActiveDownloadsSync,
    ]
  );

  const saveChapterOffline = useCallback(
    async (params: Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>) => {
      if (!firebaseUser) {
        openSignInGate('offline_download');
        return;
      }
      if (
        !requirePWAForOffline(
          `Install the Sora app to save "${params.manga.title} · Chapter ${params.chapter.chapterNumber}" for offline reading.`,
          () => {
            void runChapterDownload(params);
          }
        )
      ) {
        return;
      }
      await runChapterDownload(params);
    },
    [firebaseUser, openSignInGate, requirePWAForOffline, runChapterDownload]
  );

  const saveNovelChapterOffline = useCallback(
    async (params: Omit<SaveOfflineNovelChapterParams, 'signal'>) => {
      if (!firebaseUser) {
        openSignInGate('offline_download');
        return;
      }
      if (
        !requirePWAForOffline(
          `Install the Sora app to save "${params.novel.title} · Chapter ${params.chapter.number}" for offline reading.`,
          () => {
            void runNovelChapterDownload(params);
          }
        )
      ) {
        return;
      }
      await runNovelChapterDownload(params);
    },
    [firebaseUser, openSignInGate, requirePWAForOffline, runNovelChapterDownload]
  );

  const saveNovelBatchOffline = useCallback(
    async (params: SaveNovelBatchParams) => {
      if (!firebaseUser) {
        openSignInGate('offline_download');
        return;
      }
      if (
        !requirePWAForOffline(
          `Install the Sora app to download "${params.novel.title} (${params.label})" for offline reading.`,
          () => {
            void runNovelBatchDownload(params);
          }
        )
      ) {
        return;
      }
      await runNovelBatchDownload(params);
    },
    [firebaseUser, openSignInGate, requirePWAForOffline, runNovelBatchDownload]
  );

  const removeOfflineEpisode = useCallback(
    async (id: string) => {
      await deleteOfflineEpisode(id);
      await refreshOfflineIndex();
      notify('info', 'Removed offline episode from device storage.');
    },
    [notify, refreshOfflineIndex]
  );

  const removeOfflineChapter = useCallback(
    async (id: string) => {
      await deleteOfflineMangaChapter(id);
      await refreshOfflineIndex();
      notify('info', 'Removed offline manga chapter from device storage.');
    },
    [notify, refreshOfflineIndex]
  );

  const removeOfflineNovelChapter = useCallback(
    async (id: string) => {
      await deleteOfflineNovelChapter(id);
      await refreshOfflineIndex();
      notify('info', 'Removed offline novel chapter from device storage.');
    },
    [notify, refreshOfflineIndex]
  );

  const removeOfflineNovelBook = useCallback(
    async (novelSlug: string) => {
      await deleteOfflineNovelBook(novelSlug);
      await refreshOfflineIndex();
      notify('info', 'Removed offline novel chapters from device storage.');
    },
    [notify, refreshOfflineIndex]
  );

  const clearAllOfflineDownloads = useCallback(async () => {
    for (const id of Object.keys(activeDownloadsRef.current)) {
      userCancelledIdsRef.current.add(id);
    }
    for (const dl of Object.values(activeDownloadsRef.current)) {
      if (dl.bgFetchId) void cancelBackgroundFetchById(dl.bgFetchId);
    }
    for (const ctrl of abortControllersRef.current.values()) {
      ctrl.abort();
    }
    abortControllersRef.current.clear();
    runningEpisodesCountRef.current = 0;
    episodeQueueRef.current = [];
    episodeParamsByIdRef.current.clear();
    episodeQueuedAtRef.current.clear();
    mangaParamsByIdRef.current.clear();
    novelParamsByIdRef.current.clear();
    novelBatchParamsByIdRef.current.clear();
    lastSavedPctRef.current.clear();
    updateActiveDownloadsSync(() => ({}));
    await clearDownloadQueueJobs().catch(() => {});
    await clearAllOfflineMedia();
    await refreshOfflineIndex();
    notify('info', 'Cleared all offline downloads from this device.');
  }, [notify, refreshOfflineIndex, updateActiveDownloadsSync]);

  const value = useMemo<OfflineContextValue>(
    () => ({
      isOnline,
      isInstalled,
      isInstallable,
      isBackgroundFetchSupported,
      installAcceptedPending,
      clearInstallPending,
      isIOS,
      isAndroid,
      isInAppBrowser,
      installPWA,
      pwaGate,
      openPWAGate,
      closePWAGate,
      requirePWAForOffline,
      offlineEpisodes,
      offlineChapters,
      offlineNovelChapters,
      storageSummary,
      activeDownloads,
      loadingOfflineIndex,
      batchModalAnime,
      openBatchDownloader,
      closeBatchDownloader,
      getSavedEpisode,
      getSavedChapter,
      getSavedNovelChapter,
      getSavedNovelChaptersForSlug,
      getActiveDownload,
      saveEpisodeOffline,
      queueEpisodeBatchOffline,
      retryOfflineDownload,
      resumeAllPausedDownloads,
      cancelAllActiveDownloads,
      saveChapterOffline,
      saveNovelChapterOffline,
      saveNovelBatchOffline,
      cancelOfflineDownload,
      removeOfflineEpisode,
      removeOfflineChapter,
      removeOfflineNovelChapter,
      removeOfflineNovelBook,
      clearAllOfflineDownloads,
      refreshOfflineIndex,
    }),
    [
      isOnline,
      isInstalled,
      isInstallable,
      isBackgroundFetchSupported,
      installAcceptedPending,
      clearInstallPending,
      isIOS,
      isAndroid,
      isInAppBrowser,
      installPWA,
      pwaGate,
      openPWAGate,
      closePWAGate,
      requirePWAForOffline,
      offlineEpisodes,
      offlineChapters,
      offlineNovelChapters,
      storageSummary,
      activeDownloads,
      loadingOfflineIndex,
      batchModalAnime,
      openBatchDownloader,
      closeBatchDownloader,
      getSavedEpisode,
      getSavedChapter,
      getSavedNovelChapter,
      getSavedNovelChaptersForSlug,
      getActiveDownload,
      saveEpisodeOffline,
      queueEpisodeBatchOffline,
      retryOfflineDownload,
      resumeAllPausedDownloads,
      cancelAllActiveDownloads,
      saveChapterOffline,
      saveNovelChapterOffline,
      saveNovelBatchOffline,
      cancelOfflineDownload,
      removeOfflineEpisode,
      removeOfflineChapter,
      removeOfflineNovelChapter,
      removeOfflineNovelBook,
      clearAllOfflineDownloads,
      refreshOfflineIndex,
    ]
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineContextValue {
  const ctx = useContext(OfflineContext);
  if (!ctx) {
    throw new Error('useOffline must be used within an OfflineProvider');
  }
  return ctx;
}
