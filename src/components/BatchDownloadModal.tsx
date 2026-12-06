import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  Download,
  Film,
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
  resolveDownloadableSeasonEpisodes,
} from '../utils/batchDownloadLogic';
import { buildOfflineEpisodeKey } from '../utils/offlineManifestLogic';

interface BatchDownloadModalProps {
  onNavigate: (path: string) => void;
}

const QUALITY_OPTIONS = ['1080p', '720p', '480p', '360p'] as const;

export function BatchDownloadModal({ onNavigate }: BatchDownloadModalProps) {
  const {
    batchModalAnime,
    closeBatchDownloader,
    getSavedEpisode,
    getActiveDownload,
    queueEpisodeBatchOffline,
    activeDownloads,
  } = useOffline();
  const { getAnimeBySlug, loadLiveSeasons, isLoadingLiveSeasons } = useLibrary();

  const anime = useMemo(() => {
    if (!batchModalAnime) return null;
    return getAnimeBySlug(batchModalAnime.slug) || batchModalAnime;
  }, [batchModalAnime, getAnimeBySlug]);

  const [selectedSeason, setSelectedSeason] = useState(1);
  const [rangeIndex, setRangeIndex] = useState(0);
  const [audioTrack, setAudioTrack] = useState<'sub' | 'dub'>('sub');
  const [quality, setQuality] = useState<string>('720p');
  const [selectedEpisodeIds, setSelectedEpisodeIds] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [queuedNotice, setQueuedNotice] = useState<number>(0);

  // Hydrate full season/episode list when modal opens
  useEffect(() => {
    if (!anime) return;
    setSelectedSeason(anime.seasons[0]?.seasonNumber ?? 1);
    setRangeIndex(0);
    setAudioTrack('sub');
    setSelectedEpisodeIds(new Set());
    setQueuedNotice(0);
    void loadLiveSeasons(anime);
  }, [anime?.id, loadLiveSeasons]);

  useEffect(() => {
    if (!anime) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeBatchDownloader();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anime, closeBatchDownloader]);

  const { season: currentSeason, episodes: seasonEpisodes } = useMemo(() => {
    if (!anime) return { season: undefined, episodes: [] as Episode[] };
    return resolveDownloadableSeasonEpisodes(anime, selectedSeason);
  }, [anime, selectedSeason]);

  const ranges = useMemo(() => buildEpisodeRanges(seasonEpisodes, 50), [seasonEpisodes]);

  const safeRangeIndex = ranges.length > 0 ? Math.min(rangeIndex, ranges.length - 1) : 0;
  const activeRange = ranges[safeRangeIndex];

  useEffect(() => {
    setRangeIndex(0);
  }, [selectedSeason]);

  if (!anime) return null;

  const loadingSeasons = isLoadingLiveSeasons(anime.id);
  const effectiveSeasonNumber = currentSeason?.anilistId
    ? 1
    : currentSeason?.seasonNumber || selectedSeason;

  const isEpisodeSaved = (ep: Episode) =>
    Boolean(getSavedEpisode(anime.slug, ep.id, audioTrack));

  const getEpisodeActiveState = (ep: Episode) => {
    const key = buildOfflineEpisodeKey(anime.slug, ep.id, audioTrack);
    return getActiveDownload(key);
  };

  const toggleEpisode = (ep: Episode) => {
    if (isEpisodeSaved(ep) || getEpisodeActiveState(ep)) return;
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

    const allSeasonEpisodes: Array<{ ep: Episode; seasonNum: number; title: string; alId?: number }> = [];
    for (const s of anime.seasons) {
      const resolved = resolveDownloadableSeasonEpisodes(anime, s.seasonNumber);
      for (const ep of resolved.episodes) {
        allSeasonEpisodes.push({
          ep,
          seasonNum: s.anilistId ? 1 : s.seasonNumber,
          title: s.streamTitle || anime.title,
          alId: s.anilistId || anime.anilistId,
        });
      }
    }

    // Fallback if anime had zero pre-populated seasons
    if (allSeasonEpisodes.length === 0) {
      for (const ep of seasonEpisodes) {
        allSeasonEpisodes.push({
          ep,
          seasonNum: effectiveSeasonNumber,
          title: anime.title,
          alId: anime.anilistId,
        });
      }
    }

    const toQueue = allSeasonEpisodes
      .filter(({ ep }) => selectedEpisodeIds.has(ep.id))
      .sort((a, b) => a.ep.episodeNumber - b.ep.episodeNumber)
      .map(({ ep, seasonNum, title, alId }) => ({
        animeId: anime.id,
        animeSlug: anime.slug,
        animeTitle: title,
        anilistId: alId,
        posterImage: anime.posterImage || anime.coverImage,
        episodeId: ep.id,
        seasonNumber: seasonNum,
        episodeNumber: ep.episodeNumber,
        episodeTitle: ep.title,
        audioTrack,
        quality,
      }));

    if (toQueue.length === 0) return;

    queueEpisodeBatchOffline(toQueue);
    setQueuedNotice(toQueue.length);
    setSelectedEpisodeIds(new Set());
  };

  const activeForThisAnimeCount = Object.values(activeDownloads).filter(
    (dl) => dl.animeSlug === anime.slug
  ).length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-download-title"
      onClick={closeBatchDownloader}
      className="fixed inset-0 z-[95] flex items-start sm:items-center justify-center overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] bg-[#020B08]/85 backdrop-blur-sm p-2.5 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-auto w-full max-w-2xl rounded-2xl border border-emerald-400/20 bg-[#082117] shadow-2xl flex flex-col max-h-[calc(100dvh-1.25rem)] sm:max-h-[88dvh]"
      >
        {/* Pinned Header */}
        <div className="shrink-0 px-4 sm:px-5 pt-4 pb-3.5 border-b border-emerald-400/15 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-16 rounded-lg overflow-hidden bg-[#0C2E20] border border-emerald-400/20 shrink-0">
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
                <span className="text-[10px] font-mono uppercase tracking-wider text-madder-400 font-semibold">
                  Offline Episode Downloader
                </span>
                {loadingSeasons && (
                  <Loader2 className="w-3 h-3 text-madder-400 animate-spin" aria-label="Loading episodes" />
                )}
              </div>
              <h2
                id="batch-download-title"
                className="font-display text-base sm:text-lg font-bold text-white truncate"
              >
                {anime.title}
              </h2>
              <p className="text-xs text-slate-400 font-mono">
                {seasonEpisodes.length} {seasonEpisodes.length === 1 ? 'Episode' : 'Episodes'} · Select range or individual episodes
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={closeBatchDownloader}
            aria-label="Close batch download dialog"
            className="p-1.5 rounded-lg bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Selection Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] p-4 sm:p-5 space-y-4">
          {/* Season Tabs (when multiple seasons exist) */}
          {anime.seasons.length > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
              {anime.seasons.map((s) => (
                <button
                  key={s.seasonNumber}
                  type="button"
                  onClick={() => setSelectedSeason(s.seasonNumber)}
                  className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border cursor-pointer ${
                    s.seasonNumber === (currentSeason?.seasonNumber ?? selectedSeason)
                      ? 'bg-madder-600/25 border-madder-500/60 text-madder-300'
                      : 'bg-[#0C2E20]/70 border-emerald-400/15 text-slate-300 hover:text-white'
                  }`}
                >
                  {s.title} ({s.episodes.length})
                </button>
              ))}
            </div>
          )}

          {/* Quality & Audio Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#04140E]/80 border border-emerald-400/15 px-3 py-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Quality
              </span>
              <div className="flex items-center gap-1">
                {QUALITY_OPTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setQuality(q)}
                    className={`px-2 py-1 rounded text-[11px] font-mono font-semibold transition-colors border cursor-pointer ${
                      quality === q
                        ? 'bg-madder-600 text-white border-madder-500'
                        : 'bg-[#0C2E20] text-slate-300 border-emerald-400/15 hover:text-white'
                    }`}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>

            {anime.hasDub && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Audio
                </span>
                {(['sub', 'dub'] as const).map((track) => (
                  <button
                    key={track}
                    type="button"
                    onClick={() => setAudioTrack(track)}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono font-semibold uppercase transition-colors border cursor-pointer ${
                      audioTrack === track
                        ? 'bg-sky-600/35 text-sky-200 border-sky-400/60'
                        : 'bg-[#0C2E20] text-slate-300 border-emerald-400/15 hover:text-white'
                    }`}
                  >
                    {track === 'sub' ? 'Sub' : 'Dub'}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* MovieBox-Style 50-Episode Range Tabs (1-50, 51-100, ...) */}
          {ranges.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Episode Packs
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    aria-label="Grid episode view"
                    className={`p-1.5 rounded border cursor-pointer ${
                      viewMode === 'grid'
                        ? 'bg-madder-600/25 border-madder-500/60 text-madder-300'
                        : 'bg-[#0C2E20]/70 border-emerald-400/15 text-slate-400 hover:text-white'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    aria-label="List episode view"
                    className={`p-1.5 rounded border cursor-pointer ${
                      viewMode === 'list'
                        ? 'bg-madder-600/25 border-madder-500/60 text-madder-300'
                        : 'bg-[#0C2E20]/70 border-emerald-400/15 text-slate-400 hover:text-white'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                {ranges.map((r) => {
                  const isActive = r.index === safeRangeIndex;
                  const savedInRange = r.episodes.filter((ep) => isEpisodeSaved(ep)).length;
                  return (
                    <button
                      key={r.label}
                      type="button"
                      onClick={() => setRangeIndex(r.index)}
                      className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-madder-600 text-white border-madder-400 shadow-sm'
                          : 'bg-[#0C2E20]/80 text-slate-300 border-emerald-400/20 hover:border-madder-500/50 hover:text-white'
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
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleSelectRange}
                  disabled={selectableInActiveRange.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0C2E20] hover:bg-[#113D2B] disabled:opacity-45 border border-emerald-400/25 text-xs font-semibold text-emerald-200 transition-colors cursor-pointer"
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
                    className="px-2.5 py-1.5 rounded-lg bg-[#0C2E20]/70 hover:bg-[#113D2B] border border-emerald-400/20 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
                  >
                    +10 Episodes
                  </button>
                )}

                {selectedEpisodeIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedEpisodeIds(new Set())}
                    className="px-2 py-1.5 rounded-lg bg-transparent border-0 text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    Clear ({selectedEpisodeIds.size})
                  </button>
                )}
              </div>

              <span className="text-[11px] font-mono text-slate-400">
                {selectedEpisodeIds.size} selected
              </span>
            </div>
          )}

          {/* Episode Tiles (MovieBox Grid or Title List) */}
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
                      className={`relative h-12 rounded-xl border font-mono text-sm font-semibold transition-all flex flex-col items-center justify-center ${
                        saved
                          ? 'bg-emerald-950/70 border-emerald-500/45 text-emerald-300 cursor-default'
                          : active
                          ? 'bg-madder-950/70 border-madder-400/60 text-madder-300 cursor-default'
                          : selected
                          ? 'bg-madder-600 border-madder-400 text-white shadow-[0_0_12px_rgba(16,185,129,0.35)] cursor-pointer'
                          : 'bg-[#0C2E20]/75 border-emerald-400/20 text-slate-200 hover:border-madder-400 hover:text-white cursor-pointer'
                      }`}
                    >
                      <span>{ep.episodeNumber}</span>
                      {saved && (
                        <Check
                          className="w-3 h-3 text-emerald-400 absolute top-1 right-1"
                          aria-label="Saved offline"
                        />
                      )}
                      {active && (
                        <span className="text-[9px] leading-none text-madder-300">
                          {active.phase === 'queued' ? 'Q' : `${active.progress}%`}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06] rounded-xl border border-emerald-400/15 bg-[#04140E]/60">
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
                      className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors bg-transparent border-0 ${
                        saved || active
                          ? 'opacity-80 cursor-default'
                          : 'hover:bg-[#0C2E20]/60 cursor-pointer'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-3">
                        <span
                          className={`w-6 h-6 rounded-md border flex items-center justify-center text-xs shrink-0 ${
                            saved
                              ? 'bg-emerald-600/25 border-emerald-400 text-emerald-300'
                              : selected
                              ? 'bg-madder-600 border-madder-400 text-white'
                              : 'border-emerald-400/30 text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">
                            Ep {ep.episodeNumber} · {ep.title}
                          </p>
                        </div>
                      </div>
                      <span className="text-[11px] font-mono shrink-0 text-slate-400">
                        {saved
                          ? 'Saved'
                          : active
                          ? active.phase === 'queued'
                            ? 'Queued'
                            : `${active.progress}%`
                          : selected
                          ? 'Selected'
                          : 'Tap'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <p className="text-xs text-slate-400 py-6 text-center">
              No episodes available for this season yet.
            </p>
          )}
        </div>

        {/* Pinned Footer CTA */}
        <div className="shrink-0 px-4 sm:px-5 py-3.5 border-t border-emerald-400/15 bg-[#061A12] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            {queuedNotice > 0 || activeForThisAnimeCount > 0 ? (
              <p className="text-xs text-emerald-300 font-medium">
                {activeForThisAnimeCount > 0
                  ? `${activeForThisAnimeCount} episode${activeForThisAnimeCount === 1 ? '' : 's'} active in Downloads`
                  : `Added ${queuedNotice} episode${queuedNotice === 1 ? '' : 's'} to queue`}
              </p>
            ) : (
              <p className="text-xs text-slate-400">
                {selectedEpisodeIds.size > 0
                  ? `${selectedEpisodeIds.size} episode${selectedEpisodeIds.size === 1 ? '' : 's'} · ${quality} ${audioTrack.toUpperCase()}`
                  : 'Tap episode numbers to queue'}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={() => {
                closeBatchDownloader();
                onNavigate('/downloads');
              }}
              className="px-3 py-2 rounded-lg border border-emerald-400/25 bg-[#0C2E20] hover:bg-[#113D2B] text-xs font-semibold text-emerald-200 hover:text-white transition-colors cursor-pointer"
            >
              View Downloads
            </button>

            <button
              type="button"
              disabled={selectedEpisodeIds.size === 0}
              onClick={handleDownloadSelected}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 disabled:opacity-45 disabled:hover:bg-madder-600 text-xs font-semibold text-white transition-colors border-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {selectedEpisodeIds.size > 0
                  ? `Download (${selectedEpisodeIds.size})`
                  : 'Download Selected'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
