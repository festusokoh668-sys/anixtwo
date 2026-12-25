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
import {
  usePWAInstall,
  type PWABrowserKind,
  type PWAOSKind,
} from '../hooks/usePWAInstall';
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
  requestPersistentStorage,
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
import { settleAll } from '../lib/portableFetch';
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
  buildSafeLocalStorageQueueMirror,
  computePerEpisodeSegmentCap,
  computeResumedProgress,
  getAutoRequeueDelayMs,
  isRetryableEpisodeDownloadError,
  isTransientBackgroundSuspensionError,
  mergeRestoredDownloadJobs,
  parseMultiDownloadPreference,
  parseQueueJobsMirror,
  resolveMultiDownloadConcurrencyLimit,
  shouldDeferAutoReloadForDownloads,
  sortEpisodeQueueItems,
  type DownloadQueuePhase,
  type MultiDownloadPreference,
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
  episodeId?: string;
  posterImage?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  audioTrack?: 'sub' | 'dub';
  quality?: string;
  title: string;
  subtitle: string;
  progress: number;
  /** High-precision floating progress (0..100) for silky-smooth compositor bar transitions. */
  smoothProgress?: number;
  phase: DownloadQueuePhase;
  errorMessage?: string;
  pausedByUser?: boolean;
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
  installDismissed: boolean;
  clearInstallPending: () => void;
  waitingForInstallPrompt: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isDesktop: boolean;
  isEmbedded: boolean;
  isInAppBrowser: boolean;
  browserKind: PWABrowserKind;
  osKind: PWAOSKind;
  supportsNativeInstallPrompt: boolean;
  installPWA: () => Promise<boolean>;
  requestPWAInstall: (reason?: string, onInstalled?: () => void) => Promise<boolean>;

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
  isBatchModalMinimized: boolean;
  openBatchDownloader: (anime: Anime) => void;
  minimizeBatchDownloader: () => void;
  restoreBatchDownloader: () => void;
  closeBatchDownloader: () => void;

  // Multi-download concurrency control
  multiDownloadPreference: MultiDownloadPreference;
  effectiveMaxConcurrent: number;
  setMultiDownloadPreference: (pref: MultiDownloadPreference) => void;

  // Actions
  saveEpisodeOffline: (params: Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>) => Promise<void>;
  queueEpisodeBatchOffline: (
    episodes: Array<Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>
  ) => void;
  retryOfflineDownload: (id: string) => void;
  pauseOfflineDownload: (id: string) => void;
  pauseAllActiveDownloads: () => void;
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
    pausedByUser: dl.pausedByUser ? true : undefined,
    bgFetchId: dl.bgFetchId,
    payload,
    createdAt,
    updatedAt: Date.now(),
  };
}

const MULTI_DL_PREF_KEY = 'sora_multi_download_limit';
const SAVED_CATALOG_MIRROR_KEY = 'sora_offline_saved_catalog_v1';

interface SavedCatalogMirror {
  episodes: OfflineEpisodeRecord[];
  chapters: OfflineMangaChapterRecord[];
  novels: OfflineNovelChapterRecord[];
}

function loadInitialSavedCatalogMirror(): SavedCatalogMirror {
  const empty: SavedCatalogMirror = { episodes: [], chapters: [], novels: [] };
  try {
    if (typeof localStorage === 'undefined') return empty;
    const raw = localStorage.getItem(SAVED_CATALOG_MIRROR_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<SavedCatalogMirror> | null;
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      episodes: Array.isArray(parsed.episodes) ? parsed.episodes : [],
      chapters: Array.isArray(parsed.chapters) ? parsed.chapters : [],
      novels: Array.isArray(parsed.novels) ? parsed.novels : [],
    };
  } catch {
    return empty;
  }
}

function persistSavedCatalogMirror(
  episodes: readonly OfflineEpisodeRecord[],
  chapters: readonly OfflineMangaChapterRecord[],
  novels: readonly OfflineNovelChapterRecord[]
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (episodes.length === 0 && chapters.length === 0 && novels.length === 0) {
      localStorage.removeItem(SAVED_CATALOG_MIRROR_KEY);
      return;
    }
    const completedEpisodes = episodes.filter((ep) => ep.status !== 'partial');
    const slimEpisodes: OfflineEpisodeRecord[] = completedEpisodes.map((ep) => ({
      ...ep,
      manifestText: undefined,
      entryUrl: undefined,
      keyUrls: undefined,
      mapUrls: undefined,
      segmentUrls: undefined,
      subtitles: [],
    }));
    const slimNovels: OfflineNovelChapterRecord[] = novels.map((nv) => ({
      ...nv,
      paragraphs: [],
      contentText: '',
    }));
    localStorage.setItem(
      SAVED_CATALOG_MIRROR_KEY,
      JSON.stringify({
        episodes: slimEpisodes,
        chapters,
        novels: slimNovels,
      })
    );
  } catch {
    // Non-fatal
  }
}

function getDeviceMemoryGb(): number | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof mem === 'number' && Number.isFinite(mem) && mem > 0 ? mem : undefined;
}

interface InitialMirrorSnapshot {
  downloads: Record<string, ActiveOfflineDownload>;
  episodeParams: Map<string, Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>;
  mangaParams: Map<string, Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>>;
  novelParams: Map<string, Omit<SaveOfflineNovelChapterParams, 'signal'>>;
  novelBatchParams: Map<string, SaveNovelBatchParams>;
  episodeQueuedAt: Map<string, number>;
  episodeQueue: string[];
  userPausedIds: Set<string>;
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
    userPausedIds: new Set(),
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

      const pausedByUser = Boolean(job.pausedByUser);
      const recoveredPhase: DownloadQueuePhase = pausedByUser
        ? 'paused'
        : job.phase === 'failed' && !wasTransientFailure
        ? 'failed'
        : onlineNow
        ? 'queued'
        : 'paused';

      if (pausedByUser) {
        snapshot.userPausedIds.add(job.id);
      }

      snapshot.downloads[job.id] = {
        id: job.id,
        kind: job.kind,
        animeSlug: job.animeSlug,
        episodeId:
          job.kind === 'episode' && job.payload
            ? (job.payload as { episodeId?: string }).episodeId
            : undefined,
        posterImage: job.posterImage,
        seasonNumber: job.seasonNumber,
        episodeNumber: job.episodeNumber,
        audioTrack: job.audioTrack,
        quality: job.quality,
        title: job.title,
        subtitle: job.subtitle,
        progress: job.progress,
        phase: recoveredPhase,
        pausedByUser: pausedByUser || undefined,
        receivedBytes: job.receivedBytes,
        estimatedTotalBytes: job.estimatedTotalBytes,
        completedSegments: job.completedSegments,
        totalSegments: job.totalSegments,
        errorMessage:
          pausedByUser
            ? 'Paused'
            : recoveredPhase === 'failed'
            ? job.errorMessage
            : recoveredPhase === 'paused'
            ? 'Paused'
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
    installedInSession,
    isInstallable,
    installAcceptedPending,
    installDismissed,
    clearInstallPending,
    waitingForPrompt: waitingForInstallPrompt,
    isIOS,
    isAndroid,
    isDesktop,
    isEmbedded,
    isInAppBrowser,
    browserKind,
    osKind,
    supportsNativeInstallPrompt,
    installWithOutcome,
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

  const initialCatalogRef = useRef<SavedCatalogMirror | null>(null);
  if (!initialCatalogRef.current) {
    initialCatalogRef.current = loadInitialSavedCatalogMirror();
  }
  const initialCatalog = initialCatalogRef.current;

  const [offlineEpisodes, setOfflineEpisodes] = useState<OfflineEpisodeRecord[]>(
    () => initialCatalog.episodes
  );
  const [offlineChapters, setOfflineChapters] = useState<OfflineMangaChapterRecord[]>(
    () => initialCatalog.chapters
  );
  const [offlineNovelChapters, setOfflineNovelChapters] = useState<OfflineNovelChapterRecord[]>(
    () => initialCatalog.novels
  );
  const [storageSummary, setStorageSummary] = useState<OfflineStorageSummary>(EMPTY_SUMMARY);
  const [loadingOfflineIndex, setLoadingOfflineIndex] = useState<boolean>(true);
  const [activeDownloads, setActiveDownloads] = useState<Record<string, ActiveOfflineDownload>>(
    () => ({ ...initialMirror.downloads })
  );
  const [batchModalAnime, setBatchModalAnime] = useState<Anime | null>(null);
  const [isBatchModalMinimized, setIsBatchModalMinimized] = useState<boolean>(false);
  const batchModalAnimeRef = useRef<Anime | null>(null);
  const isBatchModalMinimizedRef = useRef<boolean>(false);

  const [pwaGate, setPwaGate] = useState<PWAGateState>({
    open: false,
    reason: 'Install Sora to download and watch offline.',
    actionLabel: 'Install App',
  });

  const pendingActionRef = useRef<(() => void) | null>(null);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const userCancelledIdsRef = useRef<Set<string>>(new Set());
  const userPausedIdsRef = useRef<Set<string>>(new Set(initialMirror.userPausedIds));
  const autoRetryCountByIdRef = useRef<Map<string, number>>(new Map());
  const retryTimersRef = useRef<Map<string, number>>(new Map());
  const pumpEpisodeQueueRef = useRef<(suppressToast?: boolean) => void>(() => {});
  const handingOffToSwRef = useRef<boolean>(false);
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
  const speedByEpisodeRef = useRef<Map<string, { bytesPerSec: number; updatedAt: number }>>(new Map());
  const latestCatalogRef = useRef<SavedCatalogMirror>(initialCatalog);

  const computeAggregateThroughput = useCallback((now = Date.now()): number => {
    let sum = 0;
    const staleBefore = now - 4500;
    speedByEpisodeRef.current.forEach((entry, key) => {
      if (entry.updatedAt < staleBefore) {
        speedByEpisodeRef.current.delete(key);
      } else if (entry.bytesPerSec > 0) {
        sum += entry.bytesPerSec;
      }
    });
    if (sum > 0) {
      latestThroughputRef.current = sum;
    }
    return sum > 0 ? sum : latestThroughputRef.current;
  }, []);

  const [multiDownloadPreference, setMultiDownloadPrefState] = useState<MultiDownloadPreference>(() => {
    try {
      return parseMultiDownloadPreference(
        typeof localStorage !== 'undefined' ? localStorage.getItem(MULTI_DL_PREF_KEY) : null
      );
    } catch {
      return 'auto';
    }
  });
  const multiDownloadPrefRef = useRef<MultiDownloadPreference>(multiDownloadPreference);
  multiDownloadPrefRef.current = multiDownloadPreference;

  const getEffectiveMaxConcurrent = useCallback(() => {
    const profile = computeNetworkFlowProfile({
      observedBytesPerSec:
        latestThroughputRef.current > 0 ? latestThroughputRef.current : undefined,
    });
    return resolveMultiDownloadConcurrencyLimit(multiDownloadPrefRef.current, {
      online: isOnlineRef.current,
      profileEpisodeConcurrency: profile.episodeConcurrency,
      effectiveMbps: profile.effectiveMbps,
      deviceMemoryGb: getDeviceMemoryGb(),
    });
  }, []);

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
        localStorage.setItem(
          'sora_offline_queue_jobs_v1',
          buildSafeLocalStorageQueueMirror(jobs)
        );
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

  const indexRetryTimerRef = useRef<number | null>(null);
  const refreshOfflineIndex = useCallback(async (retryAttempt = 0) => {
    try {
      const results = await settleAll([
        listOfflineEpisodes(),
        listOfflineMangaChapters(),
        listOfflineNovelChapters(),
        getOfflineStorageSummary(),
      ]);

      let hadFailure = false;
      let nextEps = latestCatalogRef.current.episodes;
      let nextChs = latestCatalogRef.current.chapters;
      let nextNovels = latestCatalogRef.current.novels;

      if (results[0].status === 'fulfilled') {
        nextEps = results[0].value.filter((ep) => ep.status !== 'partial');
        setOfflineEpisodes(nextEps);
      } else {
        hadFailure = true;
      }

      if (results[1].status === 'fulfilled') {
        nextChs = results[1].value;
        setOfflineChapters(nextChs);
      } else {
        hadFailure = true;
      }

      if (results[2].status === 'fulfilled') {
        nextNovels = results[2].value;
        setOfflineNovelChapters(nextNovels);
      } else {
        hadFailure = true;
      }

      latestCatalogRef.current = {
        episodes: nextEps,
        chapters: nextChs,
        novels: nextNovels,
      };
      persistSavedCatalogMirror(nextEps, nextChs, nextNovels);

      if (results[3].status === 'fulfilled') {
        setStorageSummary(results[3].value);
      } else {
        hadFailure = true;
      }

      if (hadFailure && retryAttempt < 2 && typeof window !== 'undefined') {
        if (indexRetryTimerRef.current !== null) {
          window.clearTimeout(indexRetryTimerRef.current);
        }
        const delayMs = retryAttempt === 0 ? 1000 : 2600;
        indexRetryTimerRef.current = window.setTimeout(() => {
          indexRetryTimerRef.current = null;
          void refreshOfflineIndex(retryAttempt + 1);
        }, delayMs);
      }
    } catch {
      // Ignore transient storage errors
    } finally {
      setLoadingOfflineIndex(false);
    }
  }, []);

  useEffect(() => {
    void requestPersistentStorage();
    void refreshOfflineIndex(0);
    return () => {
      if (indexRetryTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(indexRetryTimerRef.current);
      }
    };
  }, [refreshOfflineIndex]);

  const isMobileDevice = isAndroid || isIOS;
  const isMobileDeviceRef = useRef<boolean>(isMobileDevice);
  isMobileDeviceRef.current = isMobileDevice;
  const bgWebLockReleaseRef = useRef<(() => void) | null>(null);

  // Synchronize global auto-reload deferral flag, screen Wake Lock, and background Web Lock
  // so Chromium desktop/laptops never freeze in-flight tab fetches when switching tabs.
  useEffect(() => {
    const phases = Object.values(activeDownloads).map((d) => d.phase);
    const hasActiveForeground = shouldDeferAutoReloadForDownloads(phases);
    const win = window as Window & { __soraHasActiveDownloads?: boolean };
    win.__soraHasActiveDownloads = hasActiveForeground;

    if (prevActiveFlagRef.current && !hasActiveForeground) {
      window.dispatchEvent(new Event('sora-downloads-idle'));
    }
    prevActiveFlagRef.current = hasActiveForeground;

    if (hasActiveForeground) {
      if (
        !bgWebLockReleaseRef.current &&
        typeof navigator !== 'undefined' &&
        'locks' in navigator &&
        typeof (navigator as Navigator & { locks?: { request?: unknown } }).locks?.request === 'function'
      ) {
        let lockReleased = false;
        let resolveLock!: () => void;
        bgWebLockReleaseRef.current = () => {
          if (!lockReleased) {
            lockReleased = true;
            resolveLock();
          }
        };
        const holdPromise = new Promise<void>((res) => {
          resolveLock = res;
        });
        void (
          navigator as Navigator & {
            locks: { request: (name: string, cb: () => Promise<void>) => Promise<void> };
          }
        ).locks
          .request('sora-active-downloads', () => holdPromise)
          .catch(() => {});
      }
    } else if (bgWebLockReleaseRef.current) {
      bgWebLockReleaseRef.current();
      bgWebLockReleaseRef.current = null;
    }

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

  useEffect(() => {
    return () => {
      for (const timer of retryTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      retryTimersRef.current.clear();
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
    if (!payload) return;
    void upsertDownloadQueueJob(toPersistedJob(dl, payload, dl.startedAt || Date.now())).catch(() => {});
  }, []);

  const attachBgFetchProgressTracker = useCallback(
    async (jobId: string, bgFetchId: string, totalSegments: number) => {
      if (bgListenersAttachedRef.current.has(bgFetchId)) return;
      const reg = await getActiveBackgroundFetchRegistration(bgFetchId);
      if (!reg) return;

      bgListenersAttachedRef.current.add(bgFetchId);

      let lastDownloaded = reg.downloaded || 0;
      let lastTickAt = Date.now();
      let smoothedSpeed = 0;

      const syncRegProgress = () => {
        if (reg.result === 'success') {
          bgListenersAttachedRef.current.delete(bgFetchId);
          speedByEpisodeRef.current.delete(jobId);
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
          speedByEpisodeRef.current.delete(jobId);
          return;
        }
        const now = Date.now();
        const downloaded = reg.downloaded || 0;
        const dtSec = Math.max(0.2, (now - lastTickAt) / 1000);
        const deltaBytes = downloaded - lastDownloaded;
        if (deltaBytes > 0) {
          const sample = deltaBytes / dtSec;
          smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.6 + sample * 0.4 : sample;
          lastDownloaded = downloaded;
          lastTickAt = now;
          speedByEpisodeRef.current.set(jobId, { bytesPerSec: smoothedSpeed, updatedAt: now });
          computeAggregateThroughput();
        }
        updateActiveDownloadsSync((prev) => {
          const existing = prev[jobId];
          if (!existing) return prev;
          const total = reg.downloadTotal > 0 ? reg.downloadTotal : existing.estimatedTotalBytes || 0;
          const rawPct = total > 0 ? Math.min(98, (downloaded / total) * 98) : existing.progress || 10;
          const pct = total > 0 ? Math.min(98, Math.max(existing.progress || 1, Math.round(rawPct))) : Math.max(existing.progress || 1, 10);
          const smoothPct = Math.max(existing.smoothProgress ?? existing.progress ?? 0, rawPct);
          const remainingBytes = total > downloaded ? total - downloaded : undefined;
          return {
            ...prev,
            [jobId]: {
              ...existing,
              phase: 'background',
              bgFetchId,
              progress: pct,
              smoothProgress: smoothPct,
              receivedBytes: downloaded > 0 ? downloaded : existing.receivedBytes,
              estimatedTotalBytes: total > 0 ? total : existing.estimatedTotalBytes,
              totalSegments: totalSegments || existing.totalSegments,
              speedBytesPerSec: smoothedSpeed > 0 ? smoothedSpeed : existing.speedBytesPerSec,
              etaSeconds:
                smoothedSpeed > 0 ? computeEtaSeconds(remainingBytes, smoothedSpeed) : existing.etaSeconds,
              networkLabel: existing.networkLabel || 'Background Fetch',
            },
          };
        });
      };

      reg.addEventListener('progress', syncRegProgress);
      syncRegProgress();
    },
    [computeAggregateThroughput, refreshOfflineIndex, updateActiveDownloadsSync]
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
        speedByEpisodeRef.current.delete(queueJobId);
        updateActiveDownloadsSync((prev) => {
          if (!prev[queueJobId]) return prev;
          const next = { ...prev };
          delete next[queueJobId];
          return next;
        });
        void refreshOfflineIndex();
      } else if (type === 'sw_download_progress' && queueJobId) {
        if (typeof data.speedBytesPerSec === 'number' && Number.isFinite(data.speedBytesPerSec)) {
          if (data.speedBytesPerSec > 0) {
            speedByEpisodeRef.current.set(queueJobId, {
              bytesPerSec: data.speedBytesPerSec,
              updatedAt: Date.now(),
            });
          } else {
            speedByEpisodeRef.current.delete(queueJobId);
          }
          computeAggregateThroughput();
        }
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
              smoothProgress:
                typeof data.smoothProgress === 'number'
                  ? Math.max(existing.smoothProgress ?? existing.progress ?? 0, data.smoothProgress)
                  : existing.smoothProgress,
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
                typeof data.speedBytesPerSec === 'number' && Number.isFinite(data.speedBytesPerSec)
                  ? data.speedBytesPerSec > 0
                    ? data.speedBytesPerSec
                    : undefined
                  : existing.speedBytesPerSec,
              etaSeconds:
                typeof data.etaSeconds === 'number' && data.etaSeconds > 0
                  ? data.etaSeconds
                  : data.speedBytesPerSec === 0
                  ? undefined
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
  }, [computeAggregateThroughput, refreshOfflineIndex, updateActiveDownloadsSync]);

  const openPWAGate = useCallback((reason?: string, onInstalled?: () => void) => {
    pendingActionRef.current = onInstalled || null;
    setPwaGate({
      open: true,
      reason: reason || 'Install Sora to download and watch offline.',
      actionLabel: 'Install Sora',
    });
  }, []);

  const closePWAGate = useCallback(() => {
    pendingActionRef.current = null;
    clearInstallPending();
    setPwaGate((prev) => ({ ...prev, open: false }));
  }, [clearInstallPending]);

  const handlePromptAccepted = useCallback(() => {
    setPwaGate((prev) => ({ ...prev, open: false }));
    notify('info', 'Starting Sora installation...');
  }, [notify]);

  const installPWA = useCallback(async (): Promise<boolean> => {
    const outcome = await installWithOutcome(0);
    if (outcome === 'accepted') {
      handlePromptAccepted();
      return true;
    }
    if (outcome === 'dismissed') {
      pendingActionRef.current = null;
      notify('info', 'Installation cancelled.');
      setPwaGate((prev) => ({ ...prev, open: false }));
    }
    return false;
  }, [handlePromptAccepted, installWithOutcome, notify]);

  const requestPWAInstall = useCallback(
    async (reason?: string, onInstalled?: () => void): Promise<boolean> => {
      if (isInstalled) {
        onInstalled?.();
        return true;
      }
      if (onInstalled) {
        pendingActionRef.current = onInstalled;
      }
      // If browser prompt is ready right now, launch native prompt with zero extra dialog
      if (isInstallable) {
        const outcome = await installWithOutcome(0);
        if (outcome === 'accepted') {
          handlePromptAccepted();
          return true;
        }
        if (outcome === 'dismissed') {
          pendingActionRef.current = null;
          notify('info', 'Installation cancelled.');
          return false;
        }
      }
      // Give Chromium desktop/phone a brief moment if SW is still activating
      if (supportsNativeInstallPrompt && !isEmbedded) {
        const outcome = await installWithOutcome(1200);
        if (outcome === 'accepted') {
          handlePromptAccepted();
          return true;
        }
        if (outcome === 'dismissed') {
          pendingActionRef.current = null;
          notify('info', 'Installation cancelled.');
          return false;
        }
      }
      openPWAGate(reason, onInstalled);
      return false;
    },
    [
      handlePromptAccepted,
      installWithOutcome,
      isEmbedded,
      isInstallable,
      isInstalled,
      notify,
      openPWAGate,
      supportsNativeInstallPrompt,
    ]
  );

  useEffect(() => {
    if (!installedInSession) return;
    notify('success', 'Sora installed on your device.');
    setPwaGate((prev) => ({ ...prev, open: false }));
    const nextAction = pendingActionRef.current;
    pendingActionRef.current = null;
    if (nextAction) {
      window.setTimeout(() => nextAction(), 150);
    }
  }, [installedInSession, notify]);

  useEffect(() => {
    if (typeof window === 'undefined' || isInstalled) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('install') !== '1') return;
    params.delete('install');
    const cleanQuery = params.toString();
    const nextUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
    openPWAGate('Install Sora on this device for offline viewing and standalone launch.');
  }, [isInstalled, openPWAGate]);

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

  useEffect(() => {
    batchModalAnimeRef.current = batchModalAnime;
    isBatchModalMinimizedRef.current = isBatchModalMinimized;
  }, [batchModalAnime, isBatchModalMinimized]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      if (batchModalAnimeRef.current && !isBatchModalMinimizedRef.current) {
        isBatchModalMinimizedRef.current = true;
        setIsBatchModalMinimized(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const pushModalHistoryMarker = useCallback((slug: string) => {
    if (typeof window === 'undefined' || typeof window.history?.pushState !== 'function') return;
    try {
      const currentState =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as Record<string, unknown>)
          : {};
      if (currentState.soraBatchModal) {
        window.history.replaceState(
          { ...currentState, soraBatchModal: slug },
          '',
          window.location.href
        );
      } else {
        window.history.pushState(
          { ...currentState, soraBatchModal: slug },
          '',
          window.location.href
        );
      }
    } catch {
      // ignore history errors
    }
  }, []);

  const popModalHistoryMarker = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const currentState =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as Record<string, unknown>)
          : {};
      if (currentState.soraBatchModal && typeof window.history.back === 'function') {
        window.history.back();
      }
    } catch {
      // ignore history errors
    }
  }, []);

  const openBatchDownloader = useCallback(
    (anime: Anime) => {
      batchModalAnimeRef.current = anime;
      isBatchModalMinimizedRef.current = false;
      setBatchModalAnime(anime);
      setIsBatchModalMinimized(false);
      pushModalHistoryMarker(anime.slug);
    },
    [pushModalHistoryMarker]
  );

  const minimizeBatchDownloader = useCallback(() => {
    if (!batchModalAnimeRef.current) return;
    isBatchModalMinimizedRef.current = true;
    setIsBatchModalMinimized(true);
    popModalHistoryMarker();
  }, [popModalHistoryMarker]);

  const restoreBatchDownloader = useCallback(() => {
    if (!batchModalAnimeRef.current) return;
    isBatchModalMinimizedRef.current = false;
    setIsBatchModalMinimized(false);
    pushModalHistoryMarker(batchModalAnimeRef.current.slug);
  }, [pushModalHistoryMarker]);

  const closeBatchDownloader = useCallback(() => {
    const wasMaximized = Boolean(batchModalAnimeRef.current && !isBatchModalMinimizedRef.current);
    batchModalAnimeRef.current = null;
    isBatchModalMinimizedRef.current = false;
    setBatchModalAnime(null);
    setIsBatchModalMinimized(false);
    if (wasMaximized) {
      popModalHistoryMarker();
    }
  }, [popModalHistoryMarker]);

  const clearRetryTimerForId = useCallback((id: string) => {
    const existing = retryTimersRef.current.get(id);
    if (existing !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(existing);
      retryTimersRef.current.delete(id);
    }
  }, []);

  const getPayloadForJobId = useCallback((kind: ActiveOfflineDownload['kind'], id: string): unknown => {
    if (kind === 'episode') return episodeParamsByIdRef.current.get(id) ?? null;
    if (kind === 'manga') return mangaParamsByIdRef.current.get(id) ?? null;
    if (kind === 'novel') return novelParamsByIdRef.current.get(id) ?? null;
    if (kind === 'novel_batch') return novelBatchParamsByIdRef.current.get(id) ?? null;
    return null;
  }, []);

  const cancelOfflineDownload = useCallback((id: string) => {
    clearRetryTimerForId(id);
    autoRetryCountByIdRef.current.delete(id);
    userPausedIdsRef.current.delete(id);
    userCancelledIdsRef.current.add(id);
    episodeQueueRef.current = episodeQueueRef.current.filter((queuedId) => queuedId !== id);
    episodeParamsByIdRef.current.delete(id);
    episodeQueuedAtRef.current.delete(id);
    mangaParamsByIdRef.current.delete(id);
    novelParamsByIdRef.current.delete(id);
    novelBatchParamsByIdRef.current.delete(id);
    lastSavedPctRef.current.delete(id);
    speedByEpisodeRef.current.delete(id);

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
  }, [clearRetryTimerForId, refreshOfflineIndex, updateActiveDownloadsSync]);

  const cancelAllActiveDownloads = useCallback(() => {
    for (const timer of retryTimersRef.current.values()) {
      if (typeof window !== 'undefined') window.clearTimeout(timer);
    }
    retryTimersRef.current.clear();
    autoRetryCountByIdRef.current.clear();
    userPausedIdsRef.current.clear();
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
    speedByEpisodeRef.current.clear();
    for (const ctrl of abortControllersRef.current.values()) {
      ctrl.abort();
    }
    abortControllersRef.current.clear();
    runningEpisodesCountRef.current = 0;
    updateActiveDownloadsSync(() => ({}));
    void clearDownloadQueueJobs().catch(() => {});
    notify('info', 'Cancelled all active and queued downloads.');
  }, [notify, refreshOfflineIndex, updateActiveDownloadsSync]);

  const pauseOfflineDownload = useCallback(
    (id: string) => {
      clearRetryTimerForId(id);
      autoRetryCountByIdRef.current.delete(id);
      userPausedIdsRef.current.add(id);
      episodeQueueRef.current = episodeQueueRef.current.filter((queuedId) => queuedId !== id);

      const ctrl = abortControllersRef.current.get(id);
      if (ctrl) {
        ctrl.abort();
        abortControllersRef.current.delete(id);
      }

      updateActiveDownloadsSync((prev) => {
        const existing = prev[id];
        if (!existing) return prev;
        if (existing.bgFetchId) {
          void cancelBackgroundFetchById(existing.bgFetchId);
        }
        const pausedItem: ActiveOfflineDownload = {
          ...existing,
          phase: 'paused',
          pausedByUser: true,
          bgFetchId: undefined,
          speedBytesPerSec: undefined,
          etaSeconds: undefined,
          errorMessage: 'Paused',
        };
        const payload = getPayloadForJobId(existing.kind, id);
        if (payload) {
          persistJobSnapshot(pausedItem, payload);
        }
        return { ...prev, [id]: pausedItem };
      });
    },
    [clearRetryTimerForId, getPayloadForJobId, persistJobSnapshot, updateActiveDownloadsSync]
  );

  const pauseAllActiveDownloads = useCallback(() => {
    for (const timer of retryTimersRef.current.values()) {
      if (typeof window !== 'undefined') window.clearTimeout(timer);
    }
    retryTimersRef.current.clear();
    autoRetryCountByIdRef.current.clear();
    episodeQueueRef.current = [];
    runningEpisodesCountRef.current = 0;

    const currentItems = Object.values(activeDownloadsRef.current);
    for (const dl of currentItems) {
      if (dl.phase === 'failed') continue;
      userPausedIdsRef.current.add(dl.id);
      if (dl.bgFetchId) {
        void cancelBackgroundFetchById(dl.bgFetchId);
      }
      const ctrl = abortControllersRef.current.get(dl.id);
      if (ctrl) {
        ctrl.abort();
        abortControllersRef.current.delete(dl.id);
      }
    }

    updateActiveDownloadsSync((prev) => {
      let changed = false;
      const next: Record<string, ActiveOfflineDownload> = { ...prev };
      for (const [id, existing] of Object.entries(prev)) {
        if (existing.phase === 'failed') continue;
        if (
          existing.phase === 'paused' &&
          existing.pausedByUser &&
          existing.errorMessage === 'Paused'
        ) {
          continue;
        }
        changed = true;
        const pausedItem: ActiveOfflineDownload = {
          ...existing,
          phase: 'paused',
          pausedByUser: true,
          bgFetchId: undefined,
          speedBytesPerSec: undefined,
          etaSeconds: undefined,
          errorMessage: 'Paused',
        };
        next[id] = pausedItem;
        const payload = getPayloadForJobId(existing.kind, id);
        if (payload) {
          persistJobSnapshot(pausedItem, payload);
        }
      }
      return changed ? next : prev;
    });
  }, [getPayloadForJobId, persistJobSnapshot, updateActiveDownloadsSync]);

  const executeQueuedEpisode = useCallback(
    async (id: string, suppressIndividualToast = false) => {
      const params = episodeParamsByIdRef.current.get(id);
      if (!params) return;
      clearRetryTimerForId(id);
      userCancelledIdsRef.current.delete(id);

      if (userPausedIdsRef.current.has(id)) {
        return;
      }

      if (!isOnlineRef.current) {
        updateActiveDownloadsSync((prev) => {
          const existing = prev[id];
          if (!existing) return prev;
          const paused: ActiveOfflineDownload = {
            ...existing,
            phase: 'paused',
            speedBytesPerSec: undefined,
            etaSeconds: undefined,
            errorMessage: 'Waiting for internet connection',
          };
          persistJobSnapshot(paused, params);
          return { ...prev, [id]: paused };
        });
        return;
      }

      const audioTrack = params.audioTrack || 'sub';
      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);
      const startedAt = activeDownloadsRef.current[id]?.startedAt || Date.now();
      const initialEstBytes =
        params.estimatedTotalBytes ||
        estimateEpisodeDownloadBytes(
          { durationSeconds: params.durationSeconds },
          params.quality || '720p'
        );

      const prevProgress = activeDownloadsRef.current[id]?.progress ?? 0;
      const baselineCompletedSegments = activeDownloadsRef.current[id]?.completedSegments ?? 0;

      const preparingSnapshot: ActiveOfflineDownload = {
        id,
        kind: 'episode',
        animeSlug: params.animeSlug,
        episodeId: params.episodeId,
        posterImage: params.posterImage,
        seasonNumber: params.seasonNumber,
        episodeNumber: params.episodeNumber,
        audioTrack,
        quality: params.quality || '720p',
        title: params.animeTitle,
        subtitle: `S${params.seasonNumber} · Ep ${params.episodeNumber} (${audioTrack.toUpperCase()})`,
        progress: prevProgress > 0 ? prevProgress : 0,
        phase: 'preparing',
        pausedByUser: false,
        estimatedTotalBytes: initialEstBytes,
        startedAt,
        errorMessage: undefined,
      };
      updateActiveDownloadsSync((prev) => ({
        ...prev,
        [id]: {
          ...(prev[id] || preparingSnapshot),
          ...preparingSnapshot,
          estimatedTotalBytes: prev[id]?.estimatedTotalBytes || initialEstBytes,
          progress: prev[id]?.progress && prev[id].progress > 0 ? prev[id].progress : 0,
        },
      }));
      persistJobSnapshot(preparingSnapshot, {
        ...params,
        estimatedTotalBytes: initialEstBytes,
      });

      let latestParams = { ...params, audioTrack, estimatedTotalBytes: initialEstBytes };

      try {
        const maxTransientInlineRetries = 1;
        for (let attempt = 0; attempt <= maxTransientInlineRetries; attempt += 1) {
          try {
            await downloadEpisodeForOffline({
              ...latestParams,
              initialSpeedBytesPerSec:
                latestThroughputRef.current > 0
                  ? latestThroughputRef.current / Math.max(1, runningEpisodesCountRef.current)
                  : undefined,
              getSegmentConcurrencyCap: () => {
                const liveAggregate = computeAggregateThroughput();
                const profile = computeNetworkFlowProfile({
                  observedBytesPerSec: liveAggregate > 0 ? liveAggregate : undefined,
                });
                return computePerEpisodeSegmentCap(
                  Math.max(1, runningEpisodesCountRef.current),
                  profile.segmentConcurrency,
                  getDeviceMemoryGb()
                );
              },
              onPlanResolved: (plan) => {
                latestParams = { ...latestParams, pinnedPlan: plan };
                episodeParamsByIdRef.current.set(id, latestParams);
                const snap = activeDownloadsRef.current[id] || preparingSnapshot;
                persistJobSnapshot(snap, latestParams);
              },
              signal: controller.signal,
              onProgress: (percent, phase, details) => {
                if (userPausedIdsRef.current.has(id) || userCancelledIdsRef.current.has(id)) {
                  return;
                }
                if (details?.speedBytesPerSec !== undefined && Number.isFinite(details.speedBytesPerSec)) {
                  if (details.speedBytesPerSec > 0) {
                    speedByEpisodeRef.current.set(id, {
                      bytesPerSec: details.speedBytesPerSec,
                      updatedAt: Date.now(),
                    });
                  } else {
                    speedByEpisodeRef.current.delete(id);
                  }
                  computeAggregateThroughput();
                }
                const segsNow = details?.completedSegments ?? 0;
                if (segsNow >= baselineCompletedSegments + 4) {
                  autoRetryCountByIdRef.current.delete(id);
                }
                updateActiveDownloadsSync((prev) => {
                  const existing = prev[id];
                  if (!existing || existing.phase === 'paused') return prev;
                  const receivedBytes = details?.receivedBytes ?? existing.receivedBytes;
                  const estTotal = details?.estimatedTotalBytes ?? existing.estimatedTotalBytes;
                  const speedBytesPerSec =
                    details?.speedBytesPerSec !== undefined && Number.isFinite(details.speedBytesPerSec)
                      ? details.speedBytesPerSec > 0
                        ? details.speedBytesPerSec
                        : undefined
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

                  const monotonicProgress = Math.max(existing.progress || 0, percent);
                  const rawSmooth =
                    details?.smoothProgress !== undefined
                      ? details.smoothProgress
                      : phase === 'saving'
                      ? Math.max(monotonicProgress, percent)
                      : monotonicProgress;
                  const monotonicSmooth = Math.max(
                    existing.smoothProgress ?? existing.progress ?? 0,
                    monotonicProgress,
                    Math.min(100, rawSmooth)
                  );

                  const updated: ActiveOfflineDownload = {
                    ...existing,
                    progress: monotonicProgress,
                    smoothProgress: monotonicSmooth,
                    phase,
                    pausedByUser: false,
                    receivedBytes,
                    estimatedTotalBytes: estTotal,
                    completedSegments: details?.completedSegments ?? existing.completedSegments,
                    totalSegments: details?.totalSegments ?? existing.totalSegments,
                    speedBytesPerSec,
                    etaSeconds,
                    networkLabel,
                  };
                  const lastPct = lastSavedPctRef.current.get(id) ?? -2;
                  if (monotonicProgress - lastPct >= 2 || phase === 'saving') {
                    lastSavedPctRef.current.set(id, monotonicProgress);
                    persistJobSnapshot(updated, latestParams);
                  }
                  return { ...prev, [id]: updated };
                });
              },
            });
            break;
          } catch (attemptErr) {
            if (
              userCancelledIdsRef.current.has(id) ||
              userPausedIdsRef.current.has(id) ||
              controller.signal.aborted
            ) {
              throw attemptErr;
            }
            const yieldToSwWhileHidden =
              handingOffToSwRef.current &&
              typeof document !== 'undefined' &&
              document.visibilityState === 'hidden';
            const canRetry =
              attempt < maxTransientInlineRetries &&
              !yieldToSwWhileHidden &&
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
              const timer = window.setTimeout(() => {
                controller.signal.removeEventListener('abort', onAbort);
                resolve();
              }, 1400);
              const onAbort = () => {
                window.clearTimeout(timer);
                reject(new Error('Download paused.'));
              };
              controller.signal.addEventListener('abort', onAbort, { once: true });
            });
          }
        }

        // Remove completed episode synchronously BEFORE refreshing index or returning
        // so the .finally() queue pump starts the next episode instantaneously.
        autoRetryCountByIdRef.current.delete(id);
        userPausedIdsRef.current.delete(id);
        episodeParamsByIdRef.current.delete(id);
        episodeQueuedAtRef.current.delete(id);
        lastSavedPctRef.current.delete(id);
        speedByEpisodeRef.current.delete(id);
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
          autoRetryCountByIdRef.current.delete(id);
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

        const segSummaryOnInterrupt = await getExistingEpisodeSegmentSummary(id).catch(() => null);

        if (userPausedIdsRef.current.has(id)) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const syncedBytes = Math.max(
              existing.receivedBytes || 0,
              segSummaryOnInterrupt?.totalBytes || 0
            );
            const syncedCompletedSegs = Math.max(
              existing.completedSegments || 0,
              segSummaryOnInterrupt?.segIndices.size || 0,
              segSummaryOnInterrupt?.directIndices.size || 0
            );
            let syncedProgress = existing.progress || 0;
            if (existing.totalSegments && existing.totalSegments > 0 && syncedCompletedSegs > 0) {
              syncedProgress = Math.max(
                syncedProgress,
                computeResumedProgress(
                  syncedCompletedSegs,
                  existing.totalSegments,
                  syncedBytes,
                  existing.estimatedTotalBytes
                ).progress
              );
            } else if (
              existing.estimatedTotalBytes &&
              existing.estimatedTotalBytes > 0 &&
              syncedBytes > 0
            ) {
              syncedProgress = Math.max(
                syncedProgress,
                Math.min(97, Math.max(1, Math.round((syncedBytes / existing.estimatedTotalBytes) * 97)))
              );
            }
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              pausedByUser: true,
              progress: syncedProgress,
              receivedBytes: syncedBytes > 0 ? syncedBytes : existing.receivedBytes,
              completedSegments:
                syncedCompletedSegs > 0 ? syncedCompletedSegs : existing.completedSegments,
              speedBytesPerSec: undefined,
              etaSeconds: undefined,
              errorMessage: 'Paused',
            };
            persistJobSnapshot(paused, latestParams);
            return { ...prev, [id]: paused };
          });
          return;
        }

        const isHidden =
          typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const isHandingOff = handingOffToSwRef.current;
        const transient = isTransientBackgroundSuspensionError(err, {
          isHidden: isHidden || isHandingOff,
          isOnline: isOnlineRef.current,
          abortedByUser: false,
        });

        if (transient) {
          if (isHandingOff) {
            updateActiveDownloadsSync((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              const syncedBytes = Math.max(
                existing.receivedBytes || 0,
                segSummaryOnInterrupt?.totalBytes || 0
              );
              const handedOff: ActiveOfflineDownload = {
                ...existing,
                phase: existing.phase === 'paused' ? 'queued' : existing.phase,
                receivedBytes: syncedBytes > 0 ? syncedBytes : existing.receivedBytes,
                speedBytesPerSec: undefined,
                etaSeconds: undefined,
                errorMessage: undefined,
              };
              return { ...prev, [id]: handedOff };
            });
            return;
          }

          const canResumeImmediately = isOnlineRef.current && !handingOffToSwRef.current;
          const retryAttempt = autoRetryCountByIdRef.current.get(id) ?? 0;
          const retryDelayMs = canResumeImmediately ? getAutoRequeueDelayMs(retryAttempt) : null;

          if (canResumeImmediately && retryDelayMs !== null) {
            autoRetryCountByIdRef.current.set(id, retryAttempt + 1);
            updateActiveDownloadsSync((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              const syncedBytes = Math.max(
                existing.receivedBytes || 0,
                segSummaryOnInterrupt?.totalBytes || 0
              );
              const requeued: ActiveOfflineDownload = {
                ...existing,
                phase: 'queued',
                receivedBytes: syncedBytes > 0 ? syncedBytes : existing.receivedBytes,
                speedBytesPerSec: undefined,
                etaSeconds: undefined,
                errorMessage: undefined,
              };
              persistJobSnapshot(requeued, latestParams);
              return { ...prev, [id]: requeued };
            });

            if (typeof window !== 'undefined') {
              clearRetryTimerForId(id);
              const timer = window.setTimeout(() => {
                retryTimersRef.current.delete(id);
                if (
                  userCancelledIdsRef.current.has(id) ||
                  userPausedIdsRef.current.has(id) ||
                  !isOnlineRef.current
                ) {
                  return;
                }
                if (!episodeQueueRef.current.includes(id)) {
                  episodeQueueRef.current.unshift(id);
                }
                pumpEpisodeQueueRef.current(suppressIndividualToast);
              }, retryDelayMs);
              retryTimersRef.current.set(id, timer);
            }
          } else {
            const fallbackMsg =
              canResumeImmediately && err instanceof Error
                ? err.message
                : canResumeImmediately
                ? 'Connection interrupted. Tap Resume to continue.'
                : 'Paused';
            updateActiveDownloadsSync((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              const syncedBytes = Math.max(
                existing.receivedBytes || 0,
                segSummaryOnInterrupt?.totalBytes || 0
              );
              const paused: ActiveOfflineDownload = {
                ...existing,
                phase: 'paused',
                receivedBytes: syncedBytes > 0 ? syncedBytes : existing.receivedBytes,
                speedBytesPerSec: undefined,
                etaSeconds: undefined,
                errorMessage: fallbackMsg,
              };
              persistJobSnapshot(paused, latestParams);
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
              speedBytesPerSec: undefined,
              etaSeconds: undefined,
              errorMessage: message,
            };
            persistJobSnapshot(failed, latestParams);
            return { ...prev, [id]: failed };
          });
          if (!suppressIndividualToast) {
            notify('error', message);
          }
        }
      } finally {
        speedByEpisodeRef.current.delete(id);
        abortControllersRef.current.delete(id);
      }
    },
    [clearRetryTimerForId, computeAggregateThroughput, notify, persistJobSnapshot, refreshOfflineIndex, updateActiveDownloadsSync]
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
      if (!isOnlineRef.current || handingOffToSwRef.current) {
        return;
      }
      if (
        handingOffToSwRef.current &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      sortPendingEpisodeQueue();
      const maxConcurrent = Math.max(1, getEffectiveMaxConcurrent());

      // Launch queued episodes freely in ascending order without letting paused/other episodes
      // throttle or block active download slots.
      let cursor = 0;
      while (
        runningEpisodesCountRef.current < maxConcurrent &&
        cursor < episodeQueueRef.current.length
      ) {
        const nextId = episodeQueueRef.current[cursor];
        if (!nextId) {
          cursor += 1;
          continue;
        }
        const candidateDl = activeDownloadsRef.current[nextId];
        const candidateParams = episodeParamsByIdRef.current.get(nextId);
        if (!candidateParams || abortControllersRef.current.has(nextId)) {
          episodeQueueRef.current.splice(cursor, 1);
          continue;
        }
        if (userPausedIdsRef.current.has(nextId) || candidateDl?.pausedByUser) {
          episodeQueueRef.current.splice(cursor, 1);
          continue;
        }

        episodeQueueRef.current.splice(cursor, 1);
        runningEpisodesCountRef.current += 1;

        const suppressNextToast = suppressIndividualToast || episodeQueueRef.current.length > 0;
        void executeQueuedEpisode(nextId, suppressNextToast).finally(() => {
          runningEpisodesCountRef.current = Math.max(0, runningEpisodesCountRef.current - 1);
          pumpEpisodeQueue(suppressIndividualToast || episodeQueueRef.current.length > 0);
        });
      }
    },
    [executeQueuedEpisode, getEffectiveMaxConcurrent, sortPendingEpisodeQueue]
  );
  pumpEpisodeQueueRef.current = pumpEpisodeQueue;

  const setMultiDownloadPreference = useCallback(
    (pref: MultiDownloadPreference) => {
      multiDownloadPrefRef.current = pref;
      setMultiDownloadPrefState(pref);
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(MULTI_DL_PREF_KEY, String(pref));
        }
      } catch {
        // Ignore storage error
      }
      if (isOnlineRef.current && episodeQueueRef.current.length > 0) {
        pumpEpisodeQueue(episodeQueueRef.current.length > 1);
      }
    },
    [pumpEpisodeQueue]
  );

  // Safety watcher: if capacity opens or queued episodes remain, start immediately
  useEffect(() => {
    const maxConcurrent = getEffectiveMaxConcurrent();
    if (
      isOnlineRef.current &&
      runningEpisodesCountRef.current < maxConcurrent &&
      episodeQueueRef.current.length > 0
    ) {
      pumpEpisodeQueue(episodeQueueRef.current.length > 1);
    }
  }, [activeDownloads, getEffectiveMaxConcurrent, multiDownloadPreference, pumpEpisodeQueue]);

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
      userPausedIdsRef.current.delete(id);

      if (!isOnlineRef.current) {
        const paused: ActiveOfflineDownload = {
          id,
          kind: 'manga',
          title: params.manga.title,
          subtitle: `Chapter ${params.chapter.chapterNumber}`,
          posterImage: params.manga.coverImage,
          progress: 0,
          phase: 'paused',
          errorMessage: 'Waiting for internet connection',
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
        progress: activeDownloadsRef.current[id]?.progress ?? 0,
        phase: 'preparing',
        pausedByUser: false,
        startedAt: activeDownloadsRef.current[id]?.startedAt || Date.now(),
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
              progress: preparing.progress || 0,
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
            if (userPausedIdsRef.current.has(id) || userCancelledIdsRef.current.has(id)) return;
            updateActiveDownloadsSync((prev) => {
              const existing = prev[id];
              if (!existing || existing.phase === 'paused') return prev;
              const monotonicPct = Math.max(existing.progress || 0, percent);
              const updated = { ...existing, progress: monotonicPct, phase };
              const lastPct = lastSavedPctRef.current.get(id) ?? -10;
              if (monotonicPct - lastPct >= 15 || phase === 'saving') {
                lastSavedPctRef.current.set(id, monotonicPct);
                persistJobSnapshot(updated, params);
              }
              return { ...prev, [id]: updated };
            });
          },
        });
        await refreshOfflineIndex();
        userPausedIdsRef.current.delete(id);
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

        if (userPausedIdsRef.current.has(id)) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              pausedByUser: true,
              errorMessage: 'Paused',
            };
            persistJobSnapshot(paused, params);
            return { ...prev, [id]: paused };
          });
          return;
        }

        const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const isHandingOff = handingOffToSwRef.current;
        if (
          isTransientBackgroundSuspensionError(err, {
            isHidden: isHidden || isHandingOff,
            isOnline: isOnlineRef.current,
            abortedByUser: false,
          })
        ) {
          if (isHandingOff) {
            return;
          }
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              errorMessage: 'Paused',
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
      userPausedIdsRef.current.delete(id);

      if (!isOnlineRef.current) {
        const paused: ActiveOfflineDownload = {
          id,
          kind: 'novel',
          title: params.novel.title,
          subtitle: `Chapter ${params.chapter.number}`,
          posterImage: params.novel.coverUrl,
          progress: 0,
          phase: 'paused',
          errorMessage: 'Waiting for internet connection',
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
        progress: 0,
        phase: 'downloading',
        pausedByUser: false,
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

        if (userPausedIdsRef.current.has(id)) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              pausedByUser: true,
              errorMessage: 'Paused',
            };
            persistJobSnapshot(paused, params);
            return { ...prev, [id]: paused };
          });
          return;
        }

        const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        const isHandingOff = handingOffToSwRef.current;
        if (
          isTransientBackgroundSuspensionError(err, {
            isHidden: isHidden || isHandingOff,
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
              errorMessage: 'Paused',
            };
            if (!isHandingOff) {
              persistJobSnapshot(paused, params);
            }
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
      userPausedIdsRef.current.delete(batchKey);

      if (!isOnlineRef.current) {
        const paused: ActiveOfflineDownload = {
          id: batchKey,
          kind: 'novel_batch',
          title: params.novel.title,
          subtitle: `${params.label}`,
          posterImage: params.novel.coverUrl,
          progress: 0,
          phase: 'paused',
          errorMessage: 'Waiting for internet connection',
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
        progress: 0,
        phase: 'preparing',
        pausedByUser: false,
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
        const pct = Math.min(99, Math.round((completed / total) * 100));
        updateActiveDownloadsSync((prev) => {
          const existing = prev[batchKey];
          if (!existing || existing.phase === 'paused') return prev;
          const updated: ActiveOfflineDownload = {
            ...existing,
            subtitle: `${params.label} (${completed}/${total})`,
            progress: Math.max(existing.progress || 0, pct),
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
            if (!controller.signal.aborted && !userPausedIdsRef.current.has(batchKey)) {
              updateBatchProgress();
            }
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

        if (userPausedIdsRef.current.has(batchKey)) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[batchKey];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              pausedByUser: true,
              errorMessage: 'Paused',
            };
            persistJobSnapshot(paused, params);
            return { ...prev, [batchKey]: paused };
          });
          return;
        }

        if (transientInterrupted) {
          const isHandingOff = handingOffToSwRef.current;
          updateActiveDownloadsSync((prev) => {
            const existing = prev[batchKey];
            if (!existing) return prev;
            const paused: ActiveOfflineDownload = {
              ...existing,
              phase: 'paused',
              errorMessage: 'Paused',
            };
            if (!isHandingOff) {
              persistJobSnapshot(paused, params);
            }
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
      clearRetryTimerForId(id);
      autoRetryCountByIdRef.current.delete(id);
      userPausedIdsRef.current.delete(id);

      if (episodeParamsByIdRef.current.has(id)) {
        if (episodeQueueRef.current.includes(id) || abortControllersRef.current.has(id)) return;
        episodeQueueRef.current.push(id);
        updateActiveDownloadsSync((prev) => {
          const existing = prev[id];
          if (!existing) return prev;
          const queued: ActiveOfflineDownload = {
            ...existing,
            phase: 'queued',
            pausedByUser: false,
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
      clearRetryTimerForId,
      persistJobSnapshot,
      pumpEpisodeQueue,
      runChapterDownload,
      runNovelBatchDownload,
      runNovelChapterDownload,
      updateActiveDownloadsSync,
    ]
  );

  const resumePausedDownloadsInternal = useCallback(
    (includeUserPaused: boolean) => {
      if (!isOnlineRef.current) return;

      const currentItems = Object.values(activeDownloadsRef.current);
      let resumedAnyEpisode = false;

      for (const item of currentItems) {
        if (!includeUserPaused && (item.pausedByUser || userPausedIdsRef.current.has(item.id))) {
          continue;
        }
        const canRetryFailedEpisode =
          item.kind === 'episode' &&
          item.phase === 'failed' &&
          includeUserPaused &&
          isRetryableEpisodeDownloadError(item.errorMessage || '', {
            isHidden: false,
            isOnline: isOnlineRef.current,
            abortedByUser: false,
          });
        if (item.phase !== 'paused' && item.phase !== 'queued' && !canRetryFailedEpisode) continue;

        if (includeUserPaused) {
          userPausedIdsRef.current.delete(item.id);
          autoRetryCountByIdRef.current.delete(item.id);
        }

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
              const nextItem: ActiveOfflineDownload = {
                ...existing,
                phase: 'queued',
                pausedByUser: false,
                errorMessage: undefined,
              };
              persistJobSnapshot(nextItem, episodeParamsByIdRef.current.get(item.id));
              return { ...prev, [item.id]: nextItem };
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
    },
    [
      persistJobSnapshot,
      pumpEpisodeQueue,
      runChapterDownload,
      runNovelBatchDownload,
      runNovelChapterDownload,
      sortPendingEpisodeQueue,
      updateActiveDownloadsSync,
    ]
  );

  const resumeAllPausedDownloads = useCallback(() => {
    resumePausedDownloadsInternal(true);
  }, [resumePausedDownloadsInternal]);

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
          } else if (
            episodeQueueRef.current.length > 0 &&
            runningEpisodesCountRef.current < getEffectiveMaxConcurrent()
          ) {
            sortPendingEpisodeQueue();
            pumpEpisodeQueue(episodeQueueRef.current.length > 1);
          }
          return;
        }

        const idbById = new Map(idbJobs.map((j) => [j.id, j]));
        const savedEpIds = new Set(
          episodes.filter((e) => e.status !== 'partial').map((e) => e.id)
        );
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

          let activeBgFetchId: string | undefined;
          let bgFetchStillActive = false;
          if (job.bgFetchId) {
            const bgReg = await getActiveBackgroundFetchRegistration(job.bgFetchId).catch(() => null);
            if (bgReg && bgReg.result === '') {
              activeBgFetchId = job.bgFetchId;
              bgFetchStillActive = true;
            } else if (bgReg && bgReg.result === 'success') {
              activeBgFetchId = job.bgFetchId;
              bgFetchStillActive = true;
              if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
                navigator.serviceWorker.controller?.postMessage({
                  type: 'SW_FINALIZE_BG_FETCH',
                  bgFetchId: job.bgFetchId,
                });
              }
            } else {
              void cancelBackgroundFetchById(job.bgFetchId);
            }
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
                  segSummary.segIndices.size,
                  segSummary.directIndices.size
                );
                const computed = computeResumedProgress(
                  recoveredCompletedSegs,
                  recoveredTotalSegs,
                  recoveredBytes,
                  recoveredEstBytes
                );
                recoveredProgress = Math.max(recoveredProgress || 0, computed.progress);
                recoveredEstBytes = computed.estimatedTotalBytes || recoveredEstBytes;
              } else if (recoveredEstBytes && recoveredEstBytes > 0) {
                const pct = Math.min(97, Math.max(1, Math.round((recoveredBytes / recoveredEstBytes) * 97)));
                recoveredProgress = Math.max(recoveredProgress || 0, pct);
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

          const pausedByUser = Boolean(job.pausedByUser);
          if (pausedByUser) {
            userPausedIdsRef.current.add(job.id);
          }

          // User-paused jobs always remain paused on reload; active Background Fetch stays attached;
          // interrupted jobs resume cleanly from their last saved segment.
          const recoveredPhase: DownloadQueuePhase = pausedByUser
            ? 'paused'
            : bgFetchStillActive
            ? 'background'
            : job.phase === 'failed' && !wasTransientFailure
            ? 'failed'
            : isOnlineRef.current
            ? 'queued'
            : 'paused';

          restoredMap[job.id] = {
            id: job.id,
            kind: job.kind,
            animeSlug: job.animeSlug,
            episodeId:
              job.kind === 'episode' && job.payload
                ? (job.payload as { episodeId?: string }).episodeId
                : undefined,
            posterImage: job.posterImage,
            seasonNumber: job.seasonNumber,
            episodeNumber: job.episodeNumber,
            audioTrack: job.audioTrack,
            quality: job.quality,
            title: job.title,
            subtitle: job.subtitle,
            progress: recoveredProgress,
            smoothProgress: recoveredProgress,
            phase: recoveredPhase,
            bgFetchId: activeBgFetchId,
            pausedByUser: pausedByUser || undefined,
            receivedBytes: recoveredBytes,
            estimatedTotalBytes: recoveredEstBytes,
            completedSegments: recoveredCompletedSegs,
            totalSegments: recoveredTotalSegs,
            errorMessage: pausedByUser
              ? 'Paused'
              : recoveredPhase === 'failed'
              ? job.errorMessage
              : recoveredPhase === 'paused'
              ? 'Paused'
              : undefined,
            startedAt: job.createdAt,
          };

          if (bgFetchStillActive && activeBgFetchId) {
            void attachBgFetchProgressTracker(job.id, activeBgFetchId, recoveredTotalSegs || 0);
          }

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
        if (
          episodeQueueRef.current.length > 0 &&
          runningEpisodesCountRef.current < getEffectiveMaxConcurrent()
        ) {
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
    getEffectiveMaxConcurrent,
    pumpEpisodeQueue,
    runChapterDownload,
    runNovelBatchDownload,
    runNovelChapterDownload,
    sortPendingEpisodeQueue,
    updateActiveDownloadsSync,
  ]);

  // Automatically resume paused downloads & reconcile completed Background Fetch / SW jobs when returning to Sora
  useEffect(() => {
    const syncAndResumeOnReturn = async () => {
      if (document.visibilityState === 'hidden') return;
      handingOffToSwRef.current = false;
      await refreshOfflineIndex();
      if (!isOnlineRef.current) return;

      const [freshEpisodes, freshChapters, persistedJobs] = await Promise.all([
        listOfflineEpisodes().catch(() => [] as OfflineEpisodeRecord[]),
        listOfflineMangaChapters().catch(() => [] as OfflineMangaChapterRecord[]),
        listDownloadQueueJobs().catch(() => [] as PersistedDownloadJob[]),
      ]);
      const savedEpisodeKeys = new Set(
        freshEpisodes.filter((e) => e.status !== 'partial').map((e) => e.id)
      );
      const savedChapterKeys = new Set(freshChapters.map((c) => c.id));
      const persistedById = new Map(persistedJobs.map((j) => [j.id, j]));

      // Reconcile any downloads completed or progressed by Service Worker while away
      const items = Object.values(activeDownloadsRef.current);
      for (const dl of items) {
        if (dl.kind === 'episode' && savedEpisodeKeys.has(dl.id)) {
          episodeParamsByIdRef.current.delete(dl.id);
          episodeQueuedAtRef.current.delete(dl.id);
          await removeDownloadQueueJob(dl.id).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[dl.id]) return prev;
            const next = { ...prev };
            delete next[dl.id];
            return next;
          });
          continue;
        }
        if (dl.kind === 'manga' && savedChapterKeys.has(dl.id)) {
          mangaParamsByIdRef.current.delete(dl.id);
          await removeDownloadQueueJob(dl.id).catch(() => {});
          updateActiveDownloadsSync((prev) => {
            if (!prev[dl.id]) return prev;
            const next = { ...prev };
            delete next[dl.id];
            return next;
          });
          continue;
        }

        if (dl.phase === 'background') {
          const bgReg = dl.bgFetchId
            ? await getActiveBackgroundFetchRegistration(dl.bgFetchId)
            : null;
          if (savedEpisodeKeys.has(dl.id)) {
            speedByEpisodeRef.current.delete(dl.id);
            await refreshOfflineIndex();
            await removeDownloadQueueJob(dl.id).catch(() => {});
            updateActiveDownloadsSync((prev) => {
              if (!prev[dl.id]) return prev;
              const next = { ...prev };
              delete next[dl.id];
              return next;
            });
          } else if (bgReg?.result === 'success' && dl.bgFetchId) {
            if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
              navigator.serviceWorker.controller?.postMessage({
                type: 'SW_FINALIZE_BG_FETCH',
                bgFetchId: dl.bgFetchId,
              });
            }
          } else if (bgReg && bgReg.result === '' && dl.bgFetchId) {
            // Keep active OS Background Fetch running seamlessly instead of cancelling it!
            void attachBgFetchProgressTracker(dl.id, dl.bgFetchId, dl.totalSegments || 0);
          } else {
            speedByEpisodeRef.current.delete(dl.id);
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
          continue;
        }

        const swJob = persistedById.get(dl.id);
        const needsRequeueInPage =
          (dl.kind === 'episode' || dl.kind === 'manga') &&
          !dl.pausedByUser &&
          !userPausedIdsRef.current.has(dl.id) &&
          !abortControllersRef.current.has(dl.id) &&
          (dl.phase === 'preparing' || dl.phase === 'downloading' || dl.phase === 'saving');

        if (
          needsRequeueInPage ||
          (swJob &&
            (swJob.progress > dl.progress ||
              (swJob.receivedBytes || 0) > (dl.receivedBytes || 0)))
        ) {
          updateActiveDownloadsSync((prev) => {
            const existing = prev[dl.id];
            if (!existing) return prev;
            return {
              ...prev,
              [dl.id]: {
                ...existing,
                phase: needsRequeueInPage ? 'queued' : existing.phase,
                progress: Math.max(existing.progress || 0, swJob?.progress || 0),
                receivedBytes:
                  Math.max(existing.receivedBytes || 0, swJob?.receivedBytes || 0) ||
                  existing.receivedBytes,
                estimatedTotalBytes: swJob?.estimatedTotalBytes || existing.estimatedTotalBytes,
                completedSegments:
                  Math.max(existing.completedSegments || 0, swJob?.completedSegments || 0) ||
                  existing.completedSegments,
                totalSegments: swJob?.totalSegments || existing.totalSegments,
              },
            };
          });
        }
      }

      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          navigator.serviceWorker.controller?.postMessage({ type: 'SW_CLIENT_VISIBLE' });
        } catch {
          // Non-fatal
        }
      }

      resumePausedDownloadsInternal(false);
    };

    const handoffToServiceWorker = (closing: boolean) => {
      const items = Object.values(activeDownloadsRef.current);
      if (items.length === 0) return;

      flushQueueMirrorToLocalStorage(activeDownloadsRef.current, true);

      const swHandoffJobs: PersistedDownloadJob[] = [];
      let hasActiveSwEligibleWork = false;

      for (const dl of items) {
        if (dl.phase === 'failed') continue;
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
        if (payload) {
          persistJobSnapshot(dl, payload);
        }
        if ((dl.kind === 'episode' || dl.kind === 'manga') && payload) {
          const isPausedByUser = Boolean(dl.pausedByUser || userPausedIdsRef.current.has(dl.id));
          if (!isPausedByUser) {
            hasActiveSwEligibleWork = true;
          }
          const job = toPersistedJob(dl, payload, dl.startedAt || Date.now());
          swHandoffJobs.push({
            ...job,
            pausedByUser: isPausedByUser ? true : undefined,
            phase: isPausedByUser
              ? 'paused'
              : dl.phase === 'background'
              ? 'background'
              : 'queued',
          });
        }
      }

      const hasSwController =
        typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        Boolean(navigator.serviceWorker.controller);

      if (!closing && (!hasSwController || !hasActiveSwEligibleWork)) {
        // Keep in-page downloads running uninterrupted when no controlling SW exists
        // or when only novel/user-paused jobs are in the queue.
        return;
      }

      // On desktop/laptop without Background Fetch API, keep fast multi-episode in-page
      // downloads alive via the active Web Lock when merely switching tabs, rather than
      // aborting in-flight segments to restart in a single-episode SW fallback loop.
      const shouldHandOffToSw =
        closing ||
        isMobileDeviceRef.current ||
        isBackgroundFetchSupported;

      if (!shouldHandOffToSw) {
        return;
      }

      if (hasSwController && hasActiveSwEligibleWork) {
        handingOffToSwRef.current = true;
        // Abort in-page episode/manga writers when SW takes over so both never contend
        for (const [id, ctrl] of abortControllersRef.current.entries()) {
          const itemKind = activeDownloadsRef.current[id]?.kind;
          if (closing || itemKind === 'episode' || itemKind === 'manga') {
            ctrl.abort();
          }
        }
      }

      if (hasActiveSwEligibleWork) {
        void triggerServiceWorkerDownloadPump({
          closing,
          hidden: !closing,
          jobs: swHandoffJobs,
        });
      }
    };

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') {
        handoffToServiceWorker(false);
      } else if (document.visibilityState === 'visible') {
        void syncAndResumeOnReturn();
      }
    };
    const onPageHide = () => {
      handoffToServiceWorker(true);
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
    attachBgFetchProgressTracker,
    flushQueueMirrorToLocalStorage,
    isBackgroundFetchSupported,
    persistJobSnapshot,
    refreshOfflineIndex,
    resumePausedDownloadsInternal,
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
        const alreadySaved = offlineEpisodes.some((ep) => ep.id === id && ep.status !== 'partial');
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
        userPausedIdsRef.current.delete(id);
        autoRetryCountByIdRef.current.delete(id);
        clearRetryTimerForId(id);
        episodeParamsByIdRef.current.set(id, fullParams);
        episodeQueuedAtRef.current.set(id, startedAt);
        episodeQueueRef.current.push(id);
        addedIds.push(id);
        const dl: ActiveOfflineDownload = {
          id,
          kind: 'episode',
          animeSlug: params.animeSlug,
          episodeId: params.episodeId,
          posterImage: params.posterImage,
          seasonNumber: params.seasonNumber,
          episodeNumber: params.episodeNumber,
          audioTrack,
          quality: params.quality || '720p',
          title: params.animeTitle,
          subtitle: `S${params.seasonNumber} · Ep ${params.episodeNumber} (${audioTrack.toUpperCase()})`,
          progress: 0,
          phase: 'queued',
          pausedByUser: false,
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
      clearRetryTimerForId,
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
      userPausedIdsRef.current.delete(id);
      autoRetryCountByIdRef.current.delete(id);
      clearRetryTimerForId(id);
      episodeParamsByIdRef.current.set(id, fullParams);
      episodeQueuedAtRef.current.set(id, startedAt);
      episodeQueueRef.current.push(id);
      const dl: ActiveOfflineDownload = {
        id,
        kind: 'episode',
        animeSlug: params.animeSlug,
        episodeId: params.episodeId,
        posterImage: params.posterImage,
        seasonNumber: params.seasonNumber,
        episodeNumber: params.episodeNumber,
        audioTrack,
        quality: params.quality || '720p',
        title: params.animeTitle,
        subtitle: `S${params.seasonNumber} · Ep ${params.episodeNumber} (${audioTrack.toUpperCase()})`,
        progress: 0,
        phase: 'queued',
        pausedByUser: false,
        estimatedTotalBytes: estBytes,
        startedAt,
      };
      updateActiveDownloadsSync((prev) => ({ ...prev, [id]: dl }));
      persistJobSnapshot(dl, fullParams);
      sortPendingEpisodeQueue();
      pumpEpisodeQueue(false);
    },
    [
      clearRetryTimerForId,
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
          `Install Sora to save "${params.manga.title}" Ch. ${params.chapter.chapterNumber}.`,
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
          `Install Sora to save "${params.novel.title}" Ch. ${params.chapter.number}.`,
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
          `Install Sora to download "${params.novel.title}" (${params.label}).`,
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
      clearRetryTimerForId(id);
      autoRetryCountByIdRef.current.delete(id);
      userPausedIdsRef.current.delete(id);
      userCancelledIdsRef.current.add(id);
      episodeQueueRef.current = episodeQueueRef.current.filter((queuedId) => queuedId !== id);
      episodeParamsByIdRef.current.delete(id);
      episodeQueuedAtRef.current.delete(id);
      lastSavedPctRef.current.delete(id);
      speedByEpisodeRef.current.delete(id);
      const ctrl = abortControllersRef.current.get(id);
      if (ctrl) {
        ctrl.abort();
        abortControllersRef.current.delete(id);
      }
      updateActiveDownloadsSync((prev) => {
        const existing = prev[id];
        if (!existing) return prev;
        if (existing.bgFetchId) {
          void cancelBackgroundFetchById(existing.bgFetchId);
        }
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await removeDownloadQueueJob(id).catch(() => {});
      await deleteOfflineEpisode(id);
      await refreshOfflineIndex();
      notify('info', 'Offline episode removed.');
    },
    [clearRetryTimerForId, notify, refreshOfflineIndex, updateActiveDownloadsSync]
  );

  const removeOfflineChapter = useCallback(
    async (id: string) => {
      clearRetryTimerForId(id);
      userCancelledIdsRef.current.add(id);
      mangaParamsByIdRef.current.delete(id);
      const ctrl = abortControllersRef.current.get(id);
      if (ctrl) {
        ctrl.abort();
        abortControllersRef.current.delete(id);
      }
      updateActiveDownloadsSync((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await removeDownloadQueueJob(id).catch(() => {});
      await deleteOfflineMangaChapter(id);
      await refreshOfflineIndex();
      notify('info', 'Offline manga removed.');
    },
    [clearRetryTimerForId, notify, refreshOfflineIndex, updateActiveDownloadsSync]
  );

  const removeOfflineNovelChapter = useCallback(
    async (id: string) => {
      await deleteOfflineNovelChapter(id);
      await refreshOfflineIndex();
      notify('info', 'Offline chapter removed.');
    },
    [notify, refreshOfflineIndex]
  );

  const removeOfflineNovelBook = useCallback(
    async (novelSlug: string) => {
      await deleteOfflineNovelBook(novelSlug);
      await refreshOfflineIndex();
      notify('info', 'Offline novel removed.');
    },
    [notify, refreshOfflineIndex]
  );

  const clearAllOfflineDownloads = useCallback(async () => {
    for (const timer of retryTimersRef.current.values()) {
      if (typeof window !== 'undefined') window.clearTimeout(timer);
    }
    retryTimersRef.current.clear();
    autoRetryCountByIdRef.current.clear();
    userPausedIdsRef.current.clear();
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
    persistSavedCatalogMirror([], [], []);
    latestCatalogRef.current = { episodes: [], chapters: [], novels: [] };
    await clearDownloadQueueJobs().catch(() => {});
    await clearAllOfflineMedia();
    await refreshOfflineIndex();
    notify('info', 'Cleared all downloads.');
  }, [notify, refreshOfflineIndex, updateActiveDownloadsSync]);

  const effectiveMaxConcurrent = useMemo(
    () => getEffectiveMaxConcurrent(),
    [getEffectiveMaxConcurrent, isOnline, multiDownloadPreference, activeDownloads]
  );

  const value = useMemo<OfflineContextValue>(
    () => ({
      isOnline,
      isInstalled,
      isInstallable,
      isBackgroundFetchSupported,
      installAcceptedPending,
      installDismissed,
      clearInstallPending,
      waitingForInstallPrompt,
      isIOS,
      isAndroid,
      isDesktop,
      isEmbedded,
      isInAppBrowser,
      browserKind,
      osKind,
      supportsNativeInstallPrompt,
      installPWA,
      requestPWAInstall,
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
      isBatchModalMinimized,
      openBatchDownloader,
      minimizeBatchDownloader,
      restoreBatchDownloader,
      closeBatchDownloader,
      getSavedEpisode,
      getSavedChapter,
      getSavedNovelChapter,
      getSavedNovelChaptersForSlug,
      getActiveDownload,
      multiDownloadPreference,
      effectiveMaxConcurrent,
      setMultiDownloadPreference,
      saveEpisodeOffline,
      queueEpisodeBatchOffline,
      retryOfflineDownload,
      pauseOfflineDownload,
      pauseAllActiveDownloads,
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
      installDismissed,
      clearInstallPending,
      waitingForInstallPrompt,
      isIOS,
      isAndroid,
      isDesktop,
      isEmbedded,
      isInAppBrowser,
      browserKind,
      osKind,
      supportsNativeInstallPrompt,
      installPWA,
      requestPWAInstall,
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
      isBatchModalMinimized,
      openBatchDownloader,
      minimizeBatchDownloader,
      restoreBatchDownloader,
      closeBatchDownloader,
      getSavedEpisode,
      getSavedChapter,
      getSavedNovelChapter,
      getSavedNovelChaptersForSlug,
      getActiveDownload,
      multiDownloadPreference,
      effectiveMaxConcurrent,
      setMultiDownloadPreference,
      saveEpisodeOffline,
      queueEpisodeBatchOffline,
      retryOfflineDownload,
      pauseOfflineDownload,
      pauseAllActiveDownloads,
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
