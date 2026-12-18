import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronUp,
  Download,
  Film,
  HardDrive,
  LayoutGrid,
  List,
  Loader2,
  X,
} from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import type { Episode } from '../types/anime';
import {
  buildEpisodeRanges,
  calculateSelectedEpisodesBytes,
  estimateEpisodeDownloadBytes,
  formatMbSize,
  resolveDownloadableSeasonEpisodes,
} from '../utils/batchDownloadLogic';
import { calculateDeviceStorageBreakdown } from '../utils/offlineDownloadResumeLogic';
import { buildOfflineEpisodeKey, formatOfflineBytes } from '../utils/offlineManifestLogic';
import {
  buildSizeProbeCacheKey,
  getCachedProbedEpisodeSize,
  probeRealEpisodeSize,
  type ProbedEpisodeSize,
} from '../lib/streamSizeProbe';
import {
  computeNetworkFlowProfile,
  resolveNetworkAdaptiveQuality,
  subscribeToNetworkFlowChanges,
} from '../utils/adaptiveNetworkDownloader';

interface BatchDownloadModalProps {
  onNavigate: (path: string) => void;
}

const QUALITY_OPTIONS = ['1080p', '720p', '480p', '360p'] as const;

export function BatchDownloadModal({ onNavigate }: BatchDownloadModalProps) {
  const {
    batchModalAnime,
    isBatchModalMinimized,
    minimizeBatchDownloader,
    restoreBatchDownloader,
    closeBatchDownloader,
    getSavedEpisode,
    getActiveDownload,
    queueEpisodeBatchOffline,
    activeDownloads,
    storageSummary,
    refreshOfflineIndex,
    isOnline,
  } = useOffline();
  const {
    getAnimeBySlug,
    enrichAnimeSeasons,
    cacheExternalAnime,
    loadLiveSeasons,
    isLoadingLiveSeasons,
  } = useLibrary();

  const anime = useMemo(() => {
    if (!batchModalAnime) return null;
    const known = getAnimeBySlug(batchModalAnime.slug);
    return known || enrichAnimeSeasons(batchModalAnime);
  }, [batchModalAnime, getAnimeBySlug, enrichAnimeSeasons]);

  const [selectedSeason, setSelectedSeason] = useState(1);
  const [rangeIndex, setRangeIndex] = useState(0);
  const [audioTrack, setAudioTrack] = useState<'sub' | 'dub'>('sub');
  const [quality, setQuality] = useState<string>('720p');
  const [networkTick, setNetworkTick] = useState(0);
  const [selectedEpisodeIds, setSelectedEpisodeIds] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [queuedNotice, setQueuedNotice] = useState<number>(0);
  const [probedByKey, setProbedByKey] = useState<Record<string, ProbedEpisodeSize>>({});
  const [isProbingSelected, setIsProbingSelected] = useState(false);

  useEffect(() => {
    return subscribeToNetworkFlowChanges(() => setNetworkTick((n) => n + 1));
  }, []);

  const networkProfile = useMemo(() => computeNetworkFlowProfile(), [networkTick]);
  const effectiveQuality = useMemo(
    () => resolveNetworkAdaptiveQuality(quality || networkProfile.recommendedQuality),
    [quality, networkProfile]
  );

  // Reset selection state only when opening a different anime
  useEffect(() => {
    if (!batchModalAnime) return;
    setSelectedSeason(batchModalAnime.seasons[0]?.seasonNumber ?? 1);
    setRangeIndex(0);
    setAudioTrack('sub');
    setSelectedEpisodeIds(new Set());
    setQueuedNotice(0);
    cacheExternalAnime(batchModalAnime);
  }, [batchModalAnime?.id, cacheExternalAnime]);

  // Hydrate full season/episode list & device storage when modal opens or reconnects
  useEffect(() => {
    if (!anime) return;
    if (isOnline) {
      void loadLiveSeasons(anime);
    }
    void refreshOfflineIndex();
  }, [anime?.id, isOnline, loadLiveSeasons, refreshOfflineIndex]);

  useEffect(() => {
    if (!anime || isBatchModalMinimized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') minimizeBatchDownloader();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anime, isBatchModalMinimized, minimizeBatchDownloader]);

  const { season: currentSeason, episodes: seasonEpisodes } = useMemo(() => {
    if (!anime) return { season: undefined, episodes: [] as Episode[] };
    return resolveDownloadableSeasonEpisodes(anime, selectedSeason);
  }, [anime, selectedSeason]);

  const allSeasonEpisodes = useMemo(() => {
    if (!anime) {
      return [] as Array<{
        ep: Episode;
        seasonNum: number;
        streamSeasonNum: number;
        title: string;
        alId?: number;
      }>;
    }
    const collected: Array<{
      ep: Episode;
      seasonNum: number;
      streamSeasonNum: number;
      title: string;
      alId?: number;
    }> = [];
    for (const s of anime.seasons) {
      const resolved = resolveDownloadableSeasonEpisodes(anime, s.seasonNumber);
      for (const ep of resolved.episodes) {
        collected.push({
          ep,
          seasonNum: s.seasonNumber,
          streamSeasonNum: s.anilistId ? 1 : s.seasonNumber,
          title: s.streamTitle || anime.title,
          alId: s.anilistId || anime.anilistId,
        });
      }
    }
    if (collected.length === 0) {
      const fallbackSeasonNum = currentSeason?.seasonNumber || selectedSeason;
      const fallbackStreamSeasonNum = currentSeason?.anilistId ? 1 : fallbackSeasonNum;
      for (const ep of seasonEpisodes) {
        collected.push({
          ep,
          seasonNum: fallbackSeasonNum,
          streamSeasonNum: fallbackStreamSeasonNum,
          title: anime.title,
          alId: anime.anilistId,
        });
      }
    }
    return collected;
  }, [anime, currentSeason, seasonEpisodes, selectedSeason]);

  const ranges = useMemo(() => buildEpisodeRanges(seasonEpisodes, 50), [seasonEpisodes]);

  const safeRangeIndex = ranges.length > 0 ? Math.min(rangeIndex, ranges.length - 1) : 0;
  const activeRange = ranges[safeRangeIndex];

  useEffect(() => {
    setRangeIndex(0);
  }, [selectedSeason]);

  const hasActiveDownloadForAnime = useMemo(
    () =>
      Boolean(anime) &&
      Object.values(activeDownloads).some((dl) => dl.animeSlug === anime?.slug),
    [activeDownloads, anime]
  );

  // Probe actual stream sizes (/api/stream/size) with low concurrency so older phones
  // keep HTTP/1.1 connection slots free for episode downloads.
  useEffect(() => {
    if (!anime || !activeRange || hasActiveDownloadForAnime) return;
    const epMetaById = new Map(allSeasonEpisodes.map((item) => [item.ep.id, item]));
    const candidates = activeRange.episodes.slice(0, 12);
    const toFetch: Episode[] = [];
    const cachedUpdates: Record<string, ProbedEpisodeSize> = {};

    for (const ep of candidates) {
      const key = buildSizeProbeCacheKey(ep.id, effectiveQuality, audioTrack);
      const cached = getCachedProbedEpisodeSize(ep.id, effectiveQuality, audioTrack);
      if (cached) {
        cachedUpdates[key] = cached;
      } else {
        toFetch.push(ep);
      }
    }
    if (Object.keys(cachedUpdates).length > 0) {
      setProbedByKey((prev) => ({ ...prev, ...cachedUpdates }));
    }
    if (toFetch.length === 0) return;

    const controller = new AbortController();
    let cursor = 0;
    const workers = Array.from({ length: Math.min(2, toFetch.length) }, async () => {
      while (!controller.signal.aborted && cursor < toFetch.length) {
        const ep = toFetch[cursor++];
        const meta = epMetaById.get(ep.id);
        const result = await probeRealEpisodeSize(
          {
            episodeId: ep.id,
            animeId: anime.id,
            slug: anime.slug,
            title: meta?.title || anime.title,
            anilistId: meta?.alId || anime.anilistId,
            seasonNumber: meta?.streamSeasonNum || meta?.seasonNum || ep.seasonNumber || 1,
            episodeNumber: ep.episodeNumber,
            audioTrack,
            quality: effectiveQuality,
          },
          controller.signal
        );
        if (result && !controller.signal.aborted) {
          const key = buildSizeProbeCacheKey(ep.id, effectiveQuality, audioTrack);
          setProbedByKey((prev) =>
            prev[key]?.bytes === result.bytes ? prev : { ...prev, [key]: result }
          );
        }
      }
    });
    void Promise.all(workers);

    return () => controller.abort();
  }, [anime?.id, activeRange?.label, effectiveQuality, audioTrack, allSeasonEpisodes, activeRange, hasActiveDownloadForAnime]);

  // Also immediately probe any newly selected episodes outside the initial visible slice
  useEffect(() => {
    if (!anime || selectedEpisodeIds.size === 0 || hasActiveDownloadForAnime) {
      setIsProbingSelected(false);
      return;
    }
    const epMetaById = new Map(allSeasonEpisodes.map((item) => [item.ep.id, item]));
    const missing: Episode[] = [];
    for (const item of allSeasonEpisodes) {
      if (!selectedEpisodeIds.has(item.ep.id)) continue;
      if (getCachedProbedEpisodeSize(item.ep.id, effectiveQuality, audioTrack)) continue;
      missing.push(item.ep);
    }
    if (missing.length === 0) {
      setIsProbingSelected(false);
      return;
    }

    const probeQueue = missing.slice(0, 16);
    const controller = new AbortController();
    setIsProbingSelected(true);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(2, probeQueue.length) }, async () => {
      while (!controller.signal.aborted && cursor < probeQueue.length) {
        const ep = probeQueue[cursor++];
        const meta = epMetaById.get(ep.id);
        const result = await probeRealEpisodeSize(
          {
            episodeId: ep.id,
            animeId: anime.id,
            slug: anime.slug,
            title: meta?.title || anime.title,
            anilistId: meta?.alId || anime.anilistId,
            seasonNumber: meta?.streamSeasonNum || meta?.seasonNum || ep.seasonNumber || 1,
            episodeNumber: ep.episodeNumber,
            audioTrack,
            quality: effectiveQuality,
          },
          controller.signal
        );
        if (result && !controller.signal.aborted) {
          const key = buildSizeProbeCacheKey(ep.id, effectiveQuality, audioTrack);
          setProbedByKey((prev) =>
            prev[key]?.bytes === result.bytes ? prev : { ...prev, [key]: result }
          );
        }
      }
    });
    void Promise.all(workers).finally(() => {
      if (!controller.signal.aborted) {
        setIsProbingSelected(false);
      }
    });

    return () => controller.abort();
  }, [anime?.id, anime?.slug, anime?.title, anime?.anilistId, allSeasonEpisodes, audioTrack, effectiveQuality, selectedEpisodeIds, hasActiveDownloadForAnime]);

  const { resolvedBytesById } = useMemo(() => {
    const map = new Map<string, number>();
    const observedProbes: ProbedEpisodeSize[] = [];
    const qualityCounts = new Map<string, number>();
    let observedTotalBytes = 0;
    let observedTotalDuration = 0;

    for (const { ep } of allSeasonEpisodes) {
      const key = buildSizeProbeCacheKey(ep.id, effectiveQuality, audioTrack);
      const probed =
        probedByKey[key] ?? getCachedProbedEpisodeSize(ep.id, effectiveQuality, audioTrack);
      if (probed && probed.bytes > 0) {
        map.set(ep.id, probed.bytes);
        observedProbes.push(probed);
        observedTotalBytes += probed.bytes;
        observedTotalDuration +=
          probed.durationSeconds && probed.durationSeconds > 0
            ? probed.durationSeconds
            : ep.durationSeconds > 0
            ? ep.durationSeconds
            : 1440;
        if (probed.resolvedQuality) {
          qualityCounts.set(
            probed.resolvedQuality,
            (qualityCounts.get(probed.resolvedQuality) || 0) + 1
          );
        }
      }
    }

    let dominantQuality: string | null = null;
    let topCount = 0;
    for (const [qLabel, count] of qualityCounts.entries()) {
      if (count > topCount) {
        topCount = count;
        dominantQuality = qLabel;
      }
    }

    // Calibrate any unprobed episodes to the anime's real observed web bytes/sec
    // (preserving per-episode VBR variance) so batch totals never revert to static guesses.
    const observedBytesPerSec =
      observedTotalDuration > 0 ? observedTotalBytes / observedTotalDuration : 0;
    const base720Bytes = 178 * 1024 * 1024;
    if (observedBytesPerSec > 0) {
      for (const { ep } of allSeasonEpisodes) {
        if (!map.has(ep.id)) {
          const epDur = ep.durationSeconds > 0 ? ep.durationSeconds : 1440;
          const varianceFactor =
            estimateEpisodeDownloadBytes(
              { id: ep.id, episodeNumber: ep.episodeNumber, durationSeconds: 1440 },
              '720p'
            ) / base720Bytes;
          map.set(ep.id, Math.round(observedBytesPerSec * epDur * varianceFactor));
        }
      }
    } else if (observedProbes.length > 0 && dominantQuality && dominantQuality !== effectiveQuality) {
      for (const { ep } of allSeasonEpisodes) {
        if (!map.has(ep.id)) {
          map.set(ep.id, estimateEpisodeDownloadBytes(ep, dominantQuality));
        }
      }
    }

    return {
      resolvedBytesById: map,
    };
  }, [allSeasonEpisodes, audioTrack, probedByKey, effectiveQuality]);

  if (!anime) return null;

  const loadingSeasons = isLoadingLiveSeasons(anime.id);

  const isEpisodeSaved = (ep: Episode) =>
    Boolean(getSavedEpisode(anime.slug, ep.id, audioTrack));

  const getEpisodeActiveState = (ep: Episode) => {
    const key = buildOfflineEpisodeKey(anime.slug, ep.id, audioTrack);
    return getActiveDownload(key);
  };

  const toggleEpisode = (ep: Episode) => {
    if (isEpisodeSaved(ep) || getEpisodeActiveState(ep)) return;
    setQueuedNotice(0);
    setSelectedEpisodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(ep.id)) {
        next.delete(ep.id);
      } else {
        next.add(ep.id);
      }
      return next;
    });
  };

  const selectableInActiveRange = (activeRange?.episodes || []).filter(
    (ep) => !isEpisodeSaved(ep) && !getEpisodeActiveState(ep)
  );

  const allInRangeSelected =
    selectableInActiveRange.length > 0 &&
    selectableInActiveRange.every((ep) => selectedEpisodeIds.has(ep.id));

  const handleToggleSelectRange = () => {
    if (!activeRange) return;
    setQueuedNotice(0);
    setSelectedEpisodeIds((prev) => {
      const next = new Set(prev);
      if (allInRangeSelected) {
        for (const ep of selectableInActiveRange) next.delete(ep.id);
      } else {
        for (const ep of selectableInActiveRange) next.add(ep.id);
      }
      return next;
    });
  };

  const handleSelectFirstTen = () => {
    if (!activeRange) return;
    setQueuedNotice(0);
    setSelectedEpisodeIds((prev) => {
      const next = new Set(prev);
      let added = 0;
      for (const ep of selectableInActiveRange) {
        if (!next.has(ep.id)) {
          next.add(ep.id);
          added += 1;
          if (added >= 10) break;
        }
      }
      return next;
    });
  };

  const handleDownloadSelected = () => {
    if (selectedEpisodeIds.size === 0) return;

    const toQueue = allSeasonEpisodes
      .filter(({ ep }) => selectedEpisodeIds.has(ep.id))
      .sort((a, b) => a.seasonNum - b.seasonNum || a.ep.episodeNumber - b.ep.episodeNumber)
      .map(({ ep, seasonNum, streamSeasonNum, title, alId }) => ({
        animeId: anime.id,
        animeSlug: anime.slug,
        animeTitle: title,
        anilistId: alId,
        posterImage: anime.posterImage || anime.coverImage,
        episodeId: ep.id,
        seasonNumber: seasonNum,
        streamSeasonNumber: streamSeasonNum,
        episodeNumber: ep.episodeNumber,
        episodeTitle: ep.title,
        durationSeconds: ep.durationSeconds,
        estimatedTotalBytes:
          resolvedBytesById.get(ep.id) ?? estimateEpisodeDownloadBytes(ep, effectiveQuality),
        audioTrack,
        quality,
      }));

    if (toQueue.length === 0) return;

    queueEpisodeBatchOffline(toQueue);
    setQueuedNotice(toQueue.length);
    setSelectedEpisodeIds(new Set());
  };

  const selectedTotalBytes = calculateSelectedEpisodesBytes(
    allSeasonEpisodes.map((item) => item.ep),
    selectedEpisodeIds,
    effectiveQuality,
    resolvedBytesById
  );
  const selectedTotalLabel = formatMbSize(selectedTotalBytes);

  const activeForThisAnime = Object.values(activeDownloads).filter(
    (dl) => dl.animeSlug === anime.slug
  );
  const activeForThisAnimeBytes = activeForThisAnime.reduce((sum, dl) => {
    const probedBytes = dl.episodeId ? resolvedBytesById.get(dl.episodeId) : undefined;
    return (
      sum +
      (probedBytes ||
        dl.estimatedTotalBytes ||
        estimateEpisodeDownloadBytes(undefined, dl.quality || effectiveQuality))
    );
  }, 0);
  const activeAvgProgress =
    activeForThisAnime.length > 0
      ? Math.round(
          activeForThisAnime.reduce((sum, dl) => sum + (dl.progress || 0), 0) /
            activeForThisAnime.length
        )
      : 0;

  const activeReceivedBytes = Object.values(activeDownloads).reduce(
    (sum, dl) => sum + (dl.receivedBytes || 0),
    0
  );
  const measuredOfflineFloor = Math.max(
    storageSummary.totalOfflineBytes,
    storageSummary.totalOfflineBytes - storageSummary.partialOfflineBytes + activeReceivedBytes
  );
  const deviceStorage = calculateDeviceStorageBreakdown(
    storageSummary.browserQuotaBytes,
    storageSummary.browserUsageBytes,
    measuredOfflineFloor
  );
  const exceedsRemainingSpace =
    deviceStorage.availableBytes !== null &&
    selectedTotalBytes > 0 &&
    selectedTotalBytes > deviceStorage.availableBytes;

  if (isBatchModalMinimized) {
    const miniStatus =
      activeForThisAnime.length > 0
        ? `Downloading ${activeForThisAnime.length} ep · ${activeAvgProgress}%`
        : selectedEpisodeIds.size > 0
        ? `${selectedEpisodeIds.size} episode${selectedEpisodeIds.size === 1 ? '' : 's'} selected`
        : 'Download ready · Tap to open';

    return (
      <div
        role="region"
        aria-label={`Minimized download popup for ${anime.title}`}
        data-testid="batch-download-minimized"
        className="fixed bottom-16 lg:bottom-5 right-3 sm:right-5 left-3 sm:left-auto z-[90] sm:w-80 rounded-xl border border-emerald-400/25 bg-[#0A0F0D]/95 backdrop-blur-md shadow-2xl flex items-center gap-2 px-3 py-2"
      >
        <button
          type="button"
          onClick={restoreBatchDownloader}
          className="min-w-0 flex-1 min-h-[44px] flex items-center gap-2.5 text-left bg-transparent border-0 p-0 cursor-pointer"
          aria-label={`Restore download popup for ${anime.title}`}
        >
          <div className="w-8 h-11 rounded overflow-hidden bg-[#121B16] shrink-0">
            {anime.posterImage || anime.coverImage ? (
              <img
                src={anime.posterImage || anime.coverImage}
                alt={anime.title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-slate-400">
                <Film className="w-4 h-4" />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-white truncate">{anime.title}</p>
            <p className="text-[11px] font-mono text-emerald-300 truncate">{miniStatus}</p>
          </div>
          <ChevronUp className="w-4 h-4 text-emerald-300 shrink-0" />
        </button>

        <button
          type="button"
          onClick={closeBatchDownloader}
          aria-label={`Close download popup for ${anime.title}`}
          className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-download-title"
      onClick={minimizeBatchDownloader}
      className="fixed inset-0 z-[95] flex items-start sm:items-center justify-center overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] bg-[#020303]/85 backdrop-blur-sm p-2.5 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-auto w-full max-w-2xl rounded-2xl border border-emerald-400/20 bg-[#0A0F0D] shadow-2xl flex flex-col max-h-[calc(100dvh-1.25rem)] sm:max-h-[88dvh]"
      >
        {/* Pinned Header */}
        <div className="shrink-0 px-3.5 sm:px-4 pt-3 pb-2.5 border-b border-emerald-400/15 flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={minimizeBatchDownloader}
              aria-label="Minimize download popup"
              title="Back / Minimize"
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center bg-transparent border-0 text-slate-300 hover:text-white cursor-pointer shrink-0 -ml-1.5"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="w-10 h-14 rounded-lg overflow-hidden bg-[#121B16] border border-emerald-400/20 shrink-0">
              {anime.posterImage || anime.coverImage ? (
                <img
                  src={anime.posterImage || anime.coverImage}
                  alt={anime.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-slate-500">
                  <Film className="w-5 h-5" />
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="batch-download-title"
                  className="font-display text-base sm:text-lg font-bold text-white truncate"
                >
                  {anime.title}
                </h2>
                {loadingSeasons && (
                  <Loader2 className="w-3.5 h-3.5 text-madder-400 animate-spin shrink-0" aria-label="Loading episodes" />
                )}
              </div>
              <p className="text-xs text-slate-400 font-mono">
                {seasonEpisodes.length} {seasonEpisodes.length === 1 ? 'Episode' : 'Episodes'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                closeBatchDownloader();
                onNavigate('/downloads');
              }}
              aria-label="Open Downloads manager"
              className="p-0 bg-transparent border-0 text-xs font-semibold text-emerald-300 hover:text-white transition-colors cursor-pointer"
            >
              Downloads
            </button>
            <button
              type="button"
              onClick={closeBatchDownloader}
              aria-label="Close batch download dialog"
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Selection Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] p-3 sm:p-4 space-y-3">
          {/* Season Tabs (when multiple seasons exist) */}
          {anime.seasons.length > 1 && (
            <div className="flex items-center gap-4 overflow-x-auto pb-1 border-b border-emerald-400/15 no-scrollbar">
              {anime.seasons.map((s) => (
                <button
                  key={s.seasonNumber}
                  type="button"
                  onClick={() => setSelectedSeason(s.seasonNumber)}
                  className={`shrink-0 px-0.5 py-1 bg-transparent border-0 border-b-2 text-xs font-semibold transition-colors cursor-pointer ${
                    s.seasonNumber === (currentSeason?.seasonNumber ?? selectedSeason)
                      ? 'border-madder-500 text-madder-300'
                      : 'border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  {s.title} ({s.episodes.length})
                </button>
              ))}
            </div>
          )}

          {/* Quality & Audio Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 py-1 border-b border-emerald-400/15">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Quality
              </span>
              <div className="flex items-center gap-2.5 flex-wrap">
                {QUALITY_OPTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setQuality(q)}
                    className={`px-0.5 py-0.5 bg-transparent border-0 border-b-2 text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                      quality === q
                        ? 'border-madder-500 text-white'
                        : 'border-transparent text-slate-400 hover:text-white'
                    }`}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>

            {anime.hasDub && (
              <div className="flex items-center gap-2.5">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Audio
                </span>
                {(['sub', 'dub'] as const).map((track) => (
                  <button
                    key={track}
                    type="button"
                    onClick={() => setAudioTrack(track)}
                    className={`px-0.5 py-0.5 bg-transparent border-0 border-b-2 text-[11px] font-mono font-semibold uppercase transition-colors cursor-pointer ${
                      audioTrack === track
                        ? 'border-emerald-400 text-emerald-300'
                        : 'border-transparent text-slate-400 hover:text-white'
                    }`}
                  >
                    {track === 'sub' ? 'Sub' : 'Dub'}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 50-Episode Range Tabs */}
          {ranges.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Episode Packs
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    aria-label="Grid episode view"
                    className={`p-1 bg-transparent border-0 cursor-pointer ${
                      viewMode === 'grid'
                        ? 'text-madder-300'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    aria-label="List episode view"
                    className={`p-1 bg-transparent border-0 cursor-pointer ${
                      viewMode === 'list'
                        ? 'text-madder-300'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-4 overflow-x-auto pb-1 no-scrollbar">
                {ranges.map((r) => {
                  const isActive = r.index === safeRangeIndex;
                  const savedInRange = r.episodes.filter((ep) => isEpisodeSaved(ep)).length;
                  return (
                    <button
                      key={r.label}
                      type="button"
                      onClick={() => setRangeIndex(r.index)}
                      className={`shrink-0 px-0.5 py-1 bg-transparent border-0 border-b-2 text-xs font-mono font-semibold transition-colors cursor-pointer ${
                        isActive
                          ? 'border-madder-500 text-white'
                          : 'border-transparent text-slate-400 hover:text-white'
                      }`}
                    >
                      <span>{r.label}</span>
                      {savedInRange > 0 && (
                        <span className="ml-1.5 text-[10px] opacity-80">
                          ({savedInRange}/{r.episodes.length})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Quick Batch Selection Bar */}
          {activeRange && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={handleToggleSelectRange}
                  disabled={selectableInActiveRange.length === 0}
                  className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 disabled:opacity-45 text-xs font-semibold text-emerald-300 hover:text-white transition-colors cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5 text-madder-400" />
                  <span>
                    {allInRangeSelected
                      ? `Deselect ${activeRange.label}`
                      : `Select All ${activeRange.label}`}
                  </span>
                </button>

                {selectableInActiveRange.length > 10 && (
                  <button
                    type="button"
                    onClick={handleSelectFirstTen}
                    className="p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
                  >
                    +10 Episodes
                  </button>
                )}

                {selectedEpisodeIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedEpisodeIds(new Set())}
                    className="p-0 bg-transparent border-0 text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    Clear ({selectedEpisodeIds.size})
                  </button>
                )}
              </div>

              <span className="text-[11px] font-mono text-emerald-300 font-semibold">
                {selectedEpisodeIds.size > 0
                  ? `${selectedEpisodeIds.size} selected`
                  : '0 selected'}
              </span>
            </div>
          )}

          {/* Episode Tiles (MovieBox Grid or Title List — clean numbers, no MB clutter) */}
          {activeRange ? (
            viewMode === 'grid' ? (
              <div className="grid grid-cols-5 sm:grid-cols-6 gap-2">
                {activeRange.episodes.map((ep) => {
                  const saved = isEpisodeSaved(ep);
                  const active = getEpisodeActiveState(ep);
                  const selected = selectedEpisodeIds.has(ep.id);

                  return (
                    <button
                      key={ep.id}
                      type="button"
                      disabled={saved || Boolean(active)}
                      onClick={() => toggleEpisode(ep)}
                      title={`Episode ${ep.episodeNumber}: ${ep.title}`}
                      className={`relative h-11 rounded-xl border font-mono text-xs font-semibold transition-all flex flex-col items-center justify-center p-1 ${
                        saved
                          ? 'bg-emerald-950/70 border-emerald-500/45 text-emerald-300 cursor-default'
                          : active
                          ? 'bg-madder-950/70 border-madder-400/60 text-madder-300 cursor-default'
                          : selected
                          ? 'bg-madder-600 border-madder-400 text-white shadow-[0_0_12px_rgba(16,185,129,0.35)] cursor-pointer'
                          : 'bg-[#121B16]/75 border-emerald-400/20 text-slate-200 hover:border-madder-400 hover:text-white cursor-pointer'
                      }`}
                    >
                      <span className="text-sm leading-tight">{ep.episodeNumber}</span>
                      {active && (
                        <span className="text-[9px] opacity-85 font-mono leading-tight">
                          {active.phase === 'queued' ? 'Q' : `${active.progress}%`}
                        </span>
                      )}
                      {saved && (
                        <Check
                          className="w-3 h-3 text-emerald-400 absolute top-1 right-1"
                          aria-label="Saved offline"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {activeRange.episodes.map((ep) => {
                  const saved = isEpisodeSaved(ep);
                  const active = getEpisodeActiveState(ep);
                  const selected = selectedEpisodeIds.has(ep.id);

                  return (
                    <button
                      key={ep.id}
                      type="button"
                      disabled={saved || Boolean(active)}
                      onClick={() => toggleEpisode(ep)}
                      className={`w-full px-1 py-2.5 flex items-center justify-between gap-3 text-left transition-colors bg-transparent border-0 ${
                        saved || active
                          ? 'opacity-80 cursor-default'
                          : 'hover:text-madder-300 cursor-pointer'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-3">
                        <span
                          className={`w-5 h-5 rounded-md border flex items-center justify-center text-xs shrink-0 ${
                            saved
                              ? 'bg-emerald-600/25 border-emerald-400 text-emerald-300'
                              : selected
                              ? 'bg-madder-600 border-madder-400 text-white'
                              : 'border-emerald-400/30 text-transparent'
                          }`}
                        >
                          <Check className="w-3 h-3" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">
                            Ep {ep.episodeNumber} · {ep.title}
                          </p>
                        </div>
                      </div>
                      {(saved || active) && (
                        <span className="text-[11px] font-mono shrink-0 text-slate-300">
                          {saved
                            ? 'Saved'
                            : active?.phase === 'queued'
                            ? 'Queued'
                            : `${active?.progress ?? 0}%`}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <p className="text-xs text-slate-400 py-6 text-center">
              No episodes available.
            </p>
          )}
        </div>

        {/* Pinned Download Area & Device Storage Remaining */}
        <div className="shrink-0 px-3.5 sm:px-4 py-2.5 border-t border-emerald-400/15 bg-[#061A12] space-y-2">
          {/* Device Storage Remaining Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span className="inline-flex items-center gap-1.5 text-slate-300">
              <HardDrive className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              {deviceStorage.hasDeviceQuota && deviceStorage.availableBytes !== null ? (
                <span>
                  Storage Remaining:{' '}
                  <strong className={exceedsRemainingSpace ? 'text-amber-300' : 'text-emerald-300'}>
                    {formatOfflineBytes(deviceStorage.availableBytes)} free
                  </strong>
                </span>
              ) : (
                <span>
                  Offline Used:{' '}
                  <strong className="text-emerald-300">
                    {formatOfflineBytes(storageSummary.totalOfflineBytes)}
                  </strong>
                </span>
              )}
            </span>

            {exceedsRemainingSpace && (
              <span className="text-amber-300 font-semibold">
                Exceeds free space
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              {selectedEpisodeIds.size > 0 ? (
                <p className="text-xs text-slate-200 font-medium">
                  {selectedEpisodeIds.size} ep{selectedEpisodeIds.size === 1 ? '' : 's'} ·{' '}
                  {quality}{' '}
                  {audioTrack.toUpperCase()}
                </p>
              ) : activeForThisAnime.length > 0 ? (
                <p className="text-xs text-emerald-300 font-medium">
                  Downloading {activeForThisAnime.length} ep{activeForThisAnime.length === 1 ? '' : 's'} · {activeAvgProgress}%
                </p>
              ) : queuedNotice > 0 ? (
                <p className="text-xs text-emerald-300 font-medium">
                  Queued {queuedNotice} episode{queuedNotice === 1 ? '' : 's'}
                </p>
              ) : null}
            </div>

            <div className="flex items-center gap-2 ml-auto">
              {selectedEpisodeIds.size > 0 ? (
                <button
                  type="button"
                  onClick={handleDownloadSelected}
                  data-testid="batch-download-primary-btn"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white transition-colors border-0 cursor-pointer shadow-md"
                >
                  {isProbingSelected ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>Download {selectedTotalLabel}</span>
                </button>
              ) : activeForThisAnime.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    closeBatchDownloader();
                    onNavigate('/downloads');
                  }}
                  data-testid="batch-download-primary-btn"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-madder-600/90 hover:bg-madder-500 text-xs font-semibold text-white transition-colors border-0 cursor-pointer shadow-md"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    Downloading {formatMbSize(activeForThisAnimeBytes)} · {activeAvgProgress}%
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled
                  data-testid="batch-download-primary-btn"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-madder-600 opacity-45 text-xs font-semibold text-white border-0 cursor-default"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download 0 MB</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
