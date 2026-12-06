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
  clearAllOfflineMedia,
  deleteOfflineEpisode,
  deleteOfflineMangaChapter,
  deleteOfflineNovelBook,
  deleteOfflineNovelChapter,
  downloadEpisodeForOffline,
  downloadMangaChapterForOffline,
  downloadNovelChapterForOffline,
  getOfflineNovelChapter,
  getOfflineStorageSummary,
  isIndexedDBAvailable,
  listOfflineEpisodes,
  listOfflineMangaChapters,
  listOfflineNovelChapters,
  type OfflineEpisodeRecord,
  type OfflineMangaChapterRecord,
  type OfflineNovelChapterRecord,
  type OfflineStorageSummary,
  type SaveOfflineEpisodeParams,
  type SaveOfflineMangaChapterParams,
  type SaveOfflineNovelChapterParams,
} from '../lib/offlineStorage';
import type { Anime } from '../types/anime';
import type { LightNovel } from '../types/novel';
import type { NovelChapterMeta } from '../lib/novels/types';
import {
  buildNovelBatchDownloadKey,
  buildOfflineChapterKey,
  buildOfflineEpisodeKey,
  buildOfflineNovelChapterKey,
} from '../utils/offlineManifestLogic';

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
  phase: 'queued' | 'preparing' | 'downloading' | 'saving' | 'failed';
  errorMessage?: string;
  receivedBytes?: number;
  estimatedTotalBytes?: number;
  completedSegments?: number;
  totalSegments?: number;
  speedBytesPerSec?: number;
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
  totalOfflineBytes: 0,
  browserUsageBytes: null,
  browserQuotaBytes: null,
};

const OfflineContext = createContext<OfflineContextValue | null>(null);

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

  const [offlineEpisodes, setOfflineEpisodes] = useState<OfflineEpisodeRecord[]>([]);
  const [offlineChapters, setOfflineChapters] = useState<OfflineMangaChapterRecord[]>([]);
  const [offlineNovelChapters, setOfflineNovelChapters] = useState<OfflineNovelChapterRecord[]>([]);
  const [storageSummary, setStorageSummary] = useState<OfflineStorageSummary>(EMPTY_SUMMARY);
  const [loadingOfflineIndex, setLoadingOfflineIndex] = useState<boolean>(true);
  const [activeDownloads, setActiveDownloads] = useState<Record<string, ActiveOfflineDownload>>({});
  const [batchModalAnime, setBatchModalAnime] = useState<Anime | null>(null);

  const [pwaGate, setPwaGate] = useState<PWAGateState>({
    open: false,
    reason: 'Install the Sora app to download and watch episodes or read manga & novels offline.',
    actionLabel: 'Install Sora App',
  });

  const pendingActionRef = useRef<(() => void) | null>(null);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const episodeParamsByIdRef = useRef<
    Map<string, Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>
  >(new Map());
  const episodeQueueRef = useRef<string[]>([]);
  const runningEpisodesCountRef = useRef<number>(0);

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

  // Cleanup active downloads on unmount
  useEffect(() => {
    return () => {
      for (const ctrl of abortControllersRef.current.values()) {
        ctrl.abort();
      }
      abortControllersRef.current.clear();
    };
  }, []);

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
        // Keep Android home-screen/app-drawer help visible so users know where to find the icon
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

  // If app gets installed via browser menu while modal is open, close modal (except Android troubleshooting state) and run pending action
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
    episodeQueueRef.current = episodeQueueRef.current.filter((queuedId) => queuedId !== id);
    episodeParamsByIdRef.current.delete(id);
    const ctrl = abortControllersRef.current.get(id);
    if (ctrl) {
      ctrl.abort();
      abortControllersRef.current.delete(id);
    }
    setActiveDownloads((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const cancelAllActiveDownloads = useCallback(() => {
    episodeQueueRef.current = [];
    episodeParamsByIdRef.current.clear();
    for (const ctrl of abortControllersRef.current.values()) {
      ctrl.abort();
    }
    abortControllersRef.current.clear();
    runningEpisodesCountRef.current = 0;
    setActiveDownloads({});
    notify('info', 'Cancelled all active and queued downloads.');
  }, [notify]);

  const executeQueuedEpisode = useCallback(
    async (id: string, suppressIndividualToast = false) => {
      const params = episodeParamsByIdRef.current.get(id);
      if (!params) return;
      if (!isOnline) {
        setActiveDownloads((prev) => {
          const existing = prev[id];
          if (!existing) return prev;
          return {
            ...prev,
            [id]: {
              ...existing,
              phase: 'failed',
              errorMessage: 'No internet connection.',
            },
          };
        });
        return;
      }

      const audioTrack = params.audioTrack || 'sub';
      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);
      const startedAt = Date.now();

      setActiveDownloads((prev) => ({
        ...prev,
        [id]: {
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
          startedAt,
          errorMessage: undefined,
        },
      }));

      try {
        await downloadEpisodeForOffline({
          ...params,
          audioTrack,
          signal: controller.signal,
          onProgress: (percent, phase, details) => {
            setActiveDownloads((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              const elapsedSec = Math.max(0.4, (Date.now() - startedAt) / 1000);
              const receivedBytes = details?.receivedBytes ?? existing.receivedBytes;
              const speedBytesPerSec =
                receivedBytes && receivedBytes > 0 ? receivedBytes / elapsedSec : existing.speedBytesPerSec;
              return {
                ...prev,
                [id]: {
                  ...existing,
                  progress: percent,
                  phase,
                  receivedBytes,
                  estimatedTotalBytes: details?.estimatedTotalBytes ?? existing.estimatedTotalBytes,
                  completedSegments: details?.completedSegments ?? existing.completedSegments,
                  totalSegments: details?.totalSegments ?? existing.totalSegments,
                  speedBytesPerSec,
                },
              };
            });
          },
        });

        await refreshOfflineIndex();
        episodeParamsByIdRef.current.delete(id);
        setActiveDownloads((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });

        if (!suppressIndividualToast) {
          notify(
            'success',
            `Saved ${params.animeTitle} Ep ${params.episodeNumber} for offline viewing.`
          );
        }
      } catch (err) {
        if (controller.signal.aborted) {
          episodeParamsByIdRef.current.delete(id);
          setActiveDownloads((prev) => {
            if (!prev[id]) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
        } else {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to save this episode offline right now.';
          setActiveDownloads((prev) => {
            const existing = prev[id];
            if (!existing) return prev;
            return {
              ...prev,
              [id]: {
                ...existing,
                phase: 'failed',
                errorMessage: message,
              },
            };
          });
          if (!suppressIndividualToast) {
            notify('error', message);
          }
        }
      } finally {
        abortControllersRef.current.delete(id);
      }
    },
    [isOnline, notify, refreshOfflineIndex]
  );

  const pumpEpisodeQueue = useCallback(
    (suppressIndividualToast = false) => {
      const MAX_CONCURRENT = 2;
      while (
        runningEpisodesCountRef.current < MAX_CONCURRENT &&
        episodeQueueRef.current.length > 0
      ) {
        const nextId = episodeQueueRef.current.shift();
        if (!nextId) break;
        if (!episodeParamsByIdRef.current.has(nextId)) continue;
        runningEpisodesCountRef.current += 1;
        void executeQueuedEpisode(nextId, suppressIndividualToast).finally(() => {
          runningEpisodesCountRef.current = Math.max(0, runningEpisodesCountRef.current - 1);
          pumpEpisodeQueue(suppressIndividualToast);
        });
      }
    },
    [executeQueuedEpisode]
  );

  const queueEpisodeBatchOffline = useCallback(
    (episodes: Array<Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download episodes.');
        return;
      }
      if (!episodes.length) return;

      const addedIds: string[] = [];
      const initialActive: Record<string, ActiveOfflineDownload> = {};

      for (const params of episodes) {
        const audioTrack = params.audioTrack || 'sub';
        const id = buildOfflineEpisodeKey(params.animeSlug, params.episodeId, audioTrack);
        const alreadySaved = offlineEpisodes.some((ep) => ep.id === id);
        if (alreadySaved) continue;
        if (
          abortControllersRef.current.has(id) ||
          episodeQueueRef.current.includes(id)
        ) {
          continue;
        }

        episodeParamsByIdRef.current.set(id, { ...params, audioTrack });
        episodeQueueRef.current.push(id);
        addedIds.push(id);
        initialActive[id] = {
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
        };
      }

      if (addedIds.length === 0) {
        notify('info', 'Selected episodes are already saved or downloading.');
        return;
      }

      setActiveDownloads((prev) => ({ ...prev, ...initialActive }));
      notify(
        'success',
        addedIds.length === 1
          ? `Added Episode ${episodes[0].episodeNumber} to Downloads.`
          : `Queued ${addedIds.length} episodes for offline download.`
      );
      pumpEpisodeQueue(addedIds.length > 1);
    },
    [isOnline, notify, offlineEpisodes, pumpEpisodeQueue]
  );

  const retryOfflineDownload = useCallback(
    (id: string) => {
      if (!episodeParamsByIdRef.current.has(id)) return;
      if (episodeQueueRef.current.includes(id) || abortControllersRef.current.has(id)) return;
      episodeQueueRef.current.push(id);
      setActiveDownloads((prev) => {
        const existing = prev[id];
        if (!existing) return prev;
        return {
          ...prev,
          [id]: {
            ...existing,
            phase: 'queued',
            progress: 0,
            errorMessage: undefined,
          },
        };
      });
      pumpEpisodeQueue(false);
    },
    [pumpEpisodeQueue]
  );

  const saveEpisodeOffline = useCallback(
    async (params: Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download new episodes.');
        return;
      }
      const audioTrack = params.audioTrack || 'sub';
      const id = buildOfflineEpisodeKey(params.animeSlug, params.episodeId, audioTrack);
      if (abortControllersRef.current.has(id) || episodeQueueRef.current.includes(id)) return;

      episodeParamsByIdRef.current.set(id, { ...params, audioTrack });
      episodeQueueRef.current.push(id);
      setActiveDownloads((prev) => ({
        ...prev,
        [id]: {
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
        },
      }));
      pumpEpisodeQueue(false);
    },
    [isOnline, notify, pumpEpisodeQueue]
  );

  const runChapterDownload = useCallback(
    async (params: Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download new manga chapters.');
        return;
      }
      const id = buildOfflineChapterKey(params.manga.slug, params.chapter.id);
      if (abortControllersRef.current.has(id)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      setActiveDownloads((prev) => ({
        ...prev,
        [id]: {
          id,
          kind: 'manga',
          title: params.manga.title,
          subtitle: `Chapter ${params.chapter.chapterNumber}`,
          progress: 2,
          phase: 'preparing',
        },
      }));

      try {
        await downloadMangaChapterForOffline({
          ...params,
          signal: controller.signal,
          onProgress: (percent, phase) => {
            setActiveDownloads((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              return {
                ...prev,
                [id]: { ...existing, progress: percent, phase },
              };
            });
          },
        });
        await refreshOfflineIndex();
        notify(
          'success',
          `Saved ${params.manga.title} Ch. ${params.chapter.chapterNumber} for offline reading.`
        );
      } catch (err) {
        if (!controller.signal.aborted) {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to save this chapter offline right now.';
          notify('error', message);
        }
      } finally {
        abortControllersRef.current.delete(id);
        setActiveDownloads((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [isOnline, notify, refreshOfflineIndex]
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

  const runNovelChapterDownload = useCallback(
    async (params: Omit<SaveOfflineNovelChapterParams, 'signal'>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download novel chapters.');
        return;
      }
      const id = buildOfflineNovelChapterKey(params.novel.slug, params.chapter.id);
      if (abortControllersRef.current.has(id)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      setActiveDownloads((prev) => ({
        ...prev,
        [id]: {
          id,
          kind: 'novel',
          title: params.novel.title,
          subtitle: `Chapter ${params.chapter.number}`,
          progress: 15,
          phase: 'downloading',
        },
      }));

      try {
        await downloadNovelChapterForOffline({
          ...params,
          signal: controller.signal,
        });
        await refreshOfflineIndex();
        notify(
          'success',
          `Saved ${params.novel.title} Ch. ${params.chapter.number} for offline reading.`
        );
      } catch (err) {
        if (!controller.signal.aborted) {
          notify(
            'error',
            err instanceof Error
              ? err.message
              : 'Unable to save this novel chapter offline right now.'
          );
        }
      } finally {
        abortControllersRef.current.delete(id);
        setActiveDownloads((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [isOnline, notify, refreshOfflineIndex]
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

  const runNovelBatchDownload = useCallback(
    async (params: SaveNovelBatchParams) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download novel chapter packs.');
        return;
      }
      if (params.chapters.length === 0) return;

      const batchKey = buildNovelBatchDownloadKey(params.novel.slug, params.batchIndex);
      if (abortControllersRef.current.has(batchKey)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(batchKey, controller);

      const total = params.chapters.length;
      setActiveDownloads((prev) => ({
        ...prev,
        [batchKey]: {
          id: batchKey,
          kind: 'novel_batch',
          title: params.novel.title,
          subtitle: `${params.label} (0/${total})`,
          progress: 2,
          phase: 'preparing',
        },
      }));

      let completed = 0;
      let savedNow = 0;
      let failed = 0;
      let cursor = 0;

      const updateBatchProgress = () => {
        const pct = Math.min(99, Math.max(2, Math.round((completed / total) * 100)));
        setActiveDownloads((prev) => {
          const existing = prev[batchKey];
          if (!existing) return prev;
          return {
            ...prev,
            [batchKey]: {
              ...existing,
              subtitle: `${params.label} (${completed}/${total})`,
              progress: pct,
              phase: 'downloading',
            },
          };
        });
      };

      const worker = async () => {
        while (!controller.signal.aborted) {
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
          } catch {
            if (!controller.signal.aborted) {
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

        if (!controller.signal.aborted) {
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
        }
      } finally {
        abortControllersRef.current.delete(batchKey);
        setActiveDownloads((prev) => {
          if (!prev[batchKey]) return prev;
          const next = { ...prev };
          delete next[batchKey];
          return next;
        });
      }
    },
    [isOnline, notify, refreshOfflineIndex]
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
    for (const ctrl of abortControllersRef.current.values()) {
      ctrl.abort();
    }
    abortControllersRef.current.clear();
    setActiveDownloads({});
    await clearAllOfflineMedia();
    await refreshOfflineIndex();
    notify('info', 'Cleared all offline downloads from this device.');
  }, [notify, refreshOfflineIndex]);

  const value = useMemo<OfflineContextValue>(
    () => ({
      isOnline,
      isInstalled,
      isInstallable,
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
