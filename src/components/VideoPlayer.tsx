'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  RefreshCw,
  Settings,
  Shield,
  Subtitles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  createIndexedDBHlsLoaderClass,
  getOfflineEpisode,
  getPartialDirectEpisodeBlob,
  type OfflineEpisodeRecord,
} from '../lib/offlineStorage';
import { IDB_MANIFEST_URI } from '../utils/offlineManifestLogic';
import { AnimeBackdropImage } from './AnimeBackdropImage';
import {
  computeRotatedSeekRatio,
  enterLandscapeFullscreen,
  exitLandscapeFullscreen,
  getFullscreenElement,
  isPortraitViewport,
  isTouchMobileViewport,
  lockLandscapeOrientation,
  shouldUseCssLandscapeRotation,
  unlockScreenOrientation,
} from '../utils/fullscreenLandscape';
import { mapHlsLevelsToQualityOptions } from '../utils/videoQualityLogic';
import {
  buildClientStreamCacheKey,
  chooseInstantStartLevel,
  getCachedClientStream,
  invalidateClientStream,
  readNetworkConnectionHint,
  setCachedClientStream,
} from '../utils/instantPlaybackLogic';
import {
  shouldAcceptPlaybackTimeUpdate,
  shouldSeekToInitialPosition,
  type SeekTargetLock,
} from '../utils/playerGestureLogic';
import {
  classifyStreamHttpError,
  extractStreamHost,
  isNonRetryableStreamHttpStatus,
  isPausedDeploymentResponse,
  resolveStreamApiOrigins,
  resolveStreamFailureMessage,
} from '../utils/streamFallbackLogic';
import {
  findActiveSubtitleCueText,
  matchSubtitleTrackIndex,
  normalizeSubtitleToWebVtt,
  parseSubtitleCues,
  type ParsedSubtitleCue,
} from '../utils/subtitleLogic';

export interface VideoSourceOption {
  url: string;
  quality: string;
  isM3U8: boolean;
}

export interface SubtitleTrackOption {
  url: string;
  lang: string;
}

export interface StreamApiResponse {
  sources: VideoSourceOption[];
  subtitles: SubtitleTrackOption[];
  headers: {
    Referer: string;
    'User-Agent': string;
  };
  providerUsed: string;
  availableProviders: string[];
  matchedTitle?: string;
  episodeId?: string;
  episodeNumber?: number;
  audioUsed?: 'sub' | 'dub';
  dubUnavailable?: boolean;
  error?: string;
  intro?: { start: number; end: number };
  outro?: { start: number; end: number };
}

export interface QualityLevelOption {
  label: string;
  levelIndex: number;
  height: number;
}

export interface VideoPlayerProps {
  animeSlug?: string;
  animeTitle: string;
  anilistId?: number;
  seasonNumber?: number;
  episodeNumber: number;
  episodeId: string;
  poster?: string;
  audioTrack?: 'sub' | 'dub';
  preferredQuality?: string;
  subtitleLang?: 'off' | 'en' | 'ja' | 'es';
  /** When true (e.g. opened from Downloads with ?offline=1), prefer completed local IndexedDB playback. */
  preferOffline?: boolean;
  controlsMode?: 'custom' | 'external';
  fillContainer?: boolean;
  externalVideoRef?: React.RefObject<HTMLVideoElement | null>;
  initialPositionSeconds?: number;
  videoBrightness?: number;
  disableInternalClick?: boolean;
  autoPlay?: boolean;
  isAdmin?: boolean;
  fallbackApiOrigin?: string;
  onManageSource?: () => void;
  onSwitchToSub?: () => void;
  onTogglePlay?: () => void;
  onSurfaceTap?: (isTouch: boolean) => void;
  onAutoplayMutedFallback?: () => void;
  onQualityLevelsChange?: (levels: QualityLevelOption[]) => void;
  onSubtitleCueChange?: (text: string) => void;
  onStreamSkipTimes?: (data: { intro?: { start: number; end: number }; outro?: { start: number; end: number } } | null) => void;
  onLoadedMetadata?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
  onDurationChange?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
  onTimeUpdate?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
  onPlay?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
  onPause?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
  onSeeked?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
  onEnded?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
}

function buildProxiedUrl(
  targetUrl: string,
  referer?: string,
  preferredAudio?: 'sub' | 'dub',
  apiOrigin?: string
): string {
  const prefix = apiOrigin ? apiOrigin.replace(/\/+$/, '') : '';
  let base = `${prefix}/api/proxy?url=${encodeURIComponent(targetUrl)}`;
  if (referer) {
    base += `&referer=${encodeURIComponent(referer)}`;
  }
  if (preferredAudio === 'sub' || preferredAudio === 'dub') {
    base += `&audio=${preferredAudio}`;
  }
  return base;
}

function selectHlsAudioTrack(hls: Hls, wantedAudio: 'sub' | 'dub'): void {
  const tracks = hls.audioTracks;
  if (!Array.isArray(tracks) || tracks.length === 0) return;
  if (tracks.length === 1) {
    if (hls.audioTrack !== 0) {
      hls.audioTrack = 0;
    }
    return;
  }
  const matchIndex = tracks.findIndex((t) => {
    const lang = String(t.lang || '').toLowerCase().trim();
    const name = String(t.name || '').toLowerCase().trim();
    const url = String((t as { url?: string }).url || '').toLowerCase();
    if (wantedAudio === 'dub') {
      return (
        lang === 'en' ||
        lang === 'eng' ||
        lang.startsWith('en-') ||
        name.includes('english') ||
        name === 'eng' ||
        name.includes('dub') ||
        url.includes('/audio/en/') ||
        url.includes('/audio/eng/')
      );
    }
    return (
      lang === 'ja' ||
      lang === 'jpn' ||
      lang === 'jap' ||
      lang.startsWith('ja-') ||
      name.includes('japanese') ||
      name === 'jpn' ||
      name.includes('original') ||
      url.includes('/audio/ja/') ||
      url.includes('/audio/jpn/')
    );
  });
  if (matchIndex !== -1 && hls.audioTrack !== matchIndex) {
    hls.audioTrack = matchIndex;
  }
}

/**
 * Mutes and pauses the HTMLVideoElement BEFORE detaching/destroying Hls & MediaSource.
 * Prevents MSE hardware audio sinks (especially on mobile Chromium) from draining stale
 * decoded samples with audible crackling while tearing down the previous audio track.
 */
function teardownMediaPipeline(
  video: HTMLVideoElement | null,
  hls: Hls | null,
  restoreMuted?: boolean
): void {
  const prevMuted = video ? video.muted : false;
  if (video) {
    try {
      video.muted = true;
      video.pause();
    } catch {
      // ignore pause errors
    }
  }
  if (hls) {
    try {
      hls.detachMedia();
    } catch {
      // ignore detach errors
    }
    try {
      hls.destroy();
    } catch {
      // ignore destroy errors
    }
  }
  if (video) {
    try {
      if (video.getAttribute('src')) {
        video.removeAttribute('src');
        video.load();
      }
      video.muted = typeof restoreMuted === 'boolean' ? restoreMuted : prevMuted;
    } catch {
      // ignore reset errors on unmount
    }
  }
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

const matchSubtitleIndex = matchSubtitleTrackIndex;

export function VideoPlayer({
  animeSlug,
  animeTitle,
  anilistId,
  seasonNumber = 1,
  episodeNumber,
  episodeId,
  poster,
  audioTrack = 'sub',
  preferredQuality = 'auto',
  subtitleLang = 'en',
  preferOffline = false,
  controlsMode = 'custom',
  fillContainer = false,
  externalVideoRef,
  initialPositionSeconds = 0,
  videoBrightness = 1,
  disableInternalClick = false,
  autoPlay = true,
  isAdmin = false,
  fallbackApiOrigin,
  onManageSource,
  onSwitchToSub,
  onTogglePlay,
  onSurfaceTap,
  onAutoplayMutedFallback,
  onQualityLevelsChange,
  onSubtitleCueChange,
  onStreamSkipTimes,
  onLoadedMetadata,
  onDurationChange,
  onTimeUpdate,
  onPlay,
  onPause,
  onSeeked,
  onEnded,
}: VideoPlayerProps) {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const localHideControlsTimerRef = useRef<number | null>(null);
  const localOrientationLockedRef = useRef<boolean>(false);
  const localOrientationRetryRef = useRef<boolean>(false);
  const lastPointerTypeRef = useRef<string>('mouse');
  const retryCountsRef = useRef<{ network: number; media: number }>({ network: 0, media: 0 });
  const initialSeekDoneRef = useRef<string | null>(null);
  const userInteractedSeekRef = useRef<boolean>(false);
  const localSeekLockRef = useRef<SeekTargetLock | null>(null);
  const failedProvidersRef = useRef<string[]>([]);
  const failedStreamHostsRef = useRef<string[]>([]);
  const lastStreamErrorRef = useRef<string | null>(null);
  const initialPositionRef = useRef<number>(initialPositionSeconds);
  initialPositionRef.current = initialPositionSeconds;
  const preferredQualityRef = useRef<string>(preferredQuality);
  preferredQualityRef.current = preferredQuality;
  const autoPlayRef = useRef<boolean>(autoPlay);
  autoPlayRef.current = autoPlay;
  const autoPlayAttemptedKeyRef = useRef<string | null>(null);
  const onAutoplayMutedFallbackRef = useRef(onAutoplayMutedFallback);
  onAutoplayMutedFallbackRef.current = onAutoplayMutedFallback;
  const onQualityLevelsChangeRef = useRef(onQualityLevelsChange);
  onQualityLevelsChangeRef.current = onQualityLevelsChange;
  const onSubtitleCueChangeRef = useRef(onSubtitleCueChange);
  onSubtitleCueChangeRef.current = onSubtitleCueChange;
  const onStreamSkipTimesRef = useRef(onStreamSkipTimes);
  onStreamSkipTimesRef.current = onStreamSkipTimes;

  const setCombinedVideoRef = useCallback(
    (el: HTMLVideoElement | null) => {
      localVideoRef.current = el;
      if (externalVideoRef && 'current' in externalVideoRef) {
        (externalVideoRef as React.MutableRefObject<HTMLVideoElement | null>).current = el;
      }
    },
    [externalVideoRef]
  );

  const [excludedProviders, setExcludedProviders] = useState<string[]>([]);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadingStream, setLoadingStream] = useState(true);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [dubUnavailable, setDubUnavailable] = useState(false);
  const [streamData, setStreamData] = useState<StreamApiResponse | null>(null);
  const [activeApiOrigin, setActiveApiOrigin] = useState('');
  const [offlineRecord, setOfflineRecord] = useState<OfflineEpisodeRecord | null>(null);
  const [offlineSubtitleUrls, setOfflineSubtitleUrls] = useState<
    Array<{ id: string; lang: string; src: string }>
  >([]);
  const [parsedSubtitleCues, setParsedSubtitleCues] = useState<ParsedSubtitleCue[]>([]);
  const [sourceIndex, setSourceIndex] = useState(0);

  const [qualityOptions, setQualityOptions] = useState<QualityLevelOption[]>([]);
  const [selectedQualityIndex, setSelectedQualityIndex] = useState<number>(-1);
  const [localPlaying, setLocalPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const [isLocalScrubbing, setIsLocalScrubbing] = useState(false);
  const isLocalScrubbingRef = useRef(false);
  const didLocalScrubChangeRef = useRef(false);
  const localScrubTargetRef = useRef(0);
  const [localScrubTime, setLocalScrubTime] = useState(0);
  const [localVolume, setLocalVolume] = useState(0.85);
  const [localMuted, setLocalMuted] = useState(false);
  const localMutedRef = useRef(false);
  localMutedRef.current = localMuted;
  const [mutedByAutoplay, setMutedByAutoplay] = useState(false);
  const [localFullscreen, setLocalFullscreen] = useState(false);
  const [localPseudoFullscreen, setLocalPseudoFullscreen] = useState(false);
  const [localCssRotated, setLocalCssRotated] = useState(false);
  const [localViewportSize, setLocalViewportSize] = useState<{ width: number; height: number }>(
    () => ({
      width: typeof window !== 'undefined' ? window.innerWidth || 360 : 360,
      height: typeof window !== 'undefined' ? window.innerHeight || 640 : 640,
    })
  );
  const [localControlsVisible, setLocalControlsVisible] = useState(true);
  const [localSubtitleIndex, setLocalSubtitleIndex] = useState<number>(0);

  const attemptAutoPlay = useCallback((video: HTMLVideoElement, sourceKey: string) => {
    if (!autoPlayRef.current) return;
    if (autoPlayAttemptedKeyRef.current === sourceKey) return;
    autoPlayAttemptedKeyRef.current = sourceKey;
    if (!video.paused) return;

    try {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err: unknown) => {
          const errName = err instanceof Error ? err.name : '';
          if (errName === 'AbortError') {
            if (autoPlayAttemptedKeyRef.current === sourceKey) {
              autoPlayAttemptedKeyRef.current = null;
            }
            return;
          }
          if (errName === 'NotAllowedError' && !video.muted) {
            video.muted = true;
            setLocalMuted(true);
            setMutedByAutoplay(true);
            onAutoplayMutedFallbackRef.current?.();
            void video.play().catch(() => {});
          }
        });
      }
    } catch {
      // ignore synchronous play errors
    }
  }, []);

  // Reset provider state & tear down previous episode media when switching episodes or audio track
  useEffect(() => {
    failedProvidersRef.current = [];
    failedStreamHostsRef.current = [];
    lastStreamErrorRef.current = null;
    setExcludedProviders([]);
    setSourceIndex(0);
    setStreamData(null);
    setDubUnavailable(false);
    initialSeekDoneRef.current = null;
    userInteractedSeekRef.current = false;
    localSeekLockRef.current = null;
    didLocalScrubChangeRef.current = false;
    autoPlayAttemptedKeyRef.current = null;
    setMutedByAutoplay(false);
    onSubtitleCueChangeRef.current?.('');
    onStreamSkipTimesRef.current?.(null);
    const video = localVideoRef.current;
    const prevHls = hlsRef.current;
    hlsRef.current = null;
    teardownMediaPipeline(
      video,
      prevHls,
      controlsMode === 'custom' ? localMutedRef.current : undefined
    );
  }, [animeTitle, episodeId, seasonNumber, episodeNumber, audioTrack, controlsMode]);

  // Fetch stream metadata silently — preferring local IndexedDB cache when saved offline
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoadingStream(true);
    setPlayerError(null);
    setDubUnavailable(false);
    setOfflineRecord(null);
    setStreamData(null);
    setActiveApiOrigin('');
    setQualityOptions([]);
    setSelectedQualityIndex(-1);
    onQualityLevelsChangeRef.current?.([]);
    onStreamSkipTimesRef.current?.(null);

    const run = async () => {
      const deviceOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      const shouldReadOffline = preferOffline || deviceOffline;

      // 1) Check browser-local IndexedDB cache ONLY when explicitly in Downloads mode (?offline=1)
      // or when the device is actually offline. Normal Watch Now always streams online so active/partial
      // downloads never interrupt playback.
      if (animeSlug && shouldReadOffline) {
        try {
          const saved = await getOfflineEpisode(animeSlug, episodeId, audioTrack);
          if (!cancelled && saved && (deviceOffline || saved.status !== 'partial')) {
            setOfflineRecord(saved);
            setStreamData(null);
            setLocalSubtitleIndex(saved.subtitles?.length ? 0 : -1);
            return;
          }
        } catch {
          // Fall through to online streaming
        }
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        let hasOtherOfflineAudio = false;
        if (animeSlug && audioTrack === 'dub') {
          const savedSub = await getOfflineEpisode(animeSlug, episodeId, 'sub').catch(() => null);
          hasOtherOfflineAudio = Boolean(savedSub);
        }
        if (!cancelled) {
          setStreamData(null);
          setDubUnavailable(hasOtherOfflineAudio);
          setPlayerError(
            hasOtherOfflineAudio
              ? 'Offline English Dub is not saved on this device yet. Only Japanese (Sub) is saved offline.'
              : 'You are offline and this episode has not been saved to this device yet.'
          );
          setLoadingStream(false);
        }
        return;
      }

      // 2) Online multi-provider streaming (with cross-origin fallback if current host is paused)
      const params = new URLSearchParams({
        title: animeTitle,
        season: String(seasonNumber),
        episode: String(episodeNumber),
        audio: audioTrack,
      });
      if (anilistId) params.set('anilistId', String(anilistId));
      if (excludedProviders.length > 0) {
        params.set('exclude', excludedProviders.join(','));
      }

      const cacheKey = buildClientStreamCacheKey({
        title: animeTitle,
        anilistId,
        seasonNumber,
        episodeNumber,
        audioTrack,
        excludedProviders,
      });

      // Fast path: reuse warm cached stream response (e.g. from next-episode prefetch or repeat play)
      if (reloadNonce === 0) {
        const cached = getCachedClientStream<StreamApiResponse>(cacheKey);
        if (
          cached &&
          cached.data &&
          Array.isArray(cached.data.sources) &&
          cached.data.sources.length > 0 &&
          !(audioTrack === 'dub' && cached.data.audioUsed === 'sub') &&
          !(audioTrack === 'sub' && cached.data.audioUsed === 'dub')
        ) {
          const failedHosts = failedStreamHostsRef.current;
          const preferredSourceIdx =
            failedHosts.length > 0
              ? cached.data.sources.findIndex((s) => {
                  const h = extractStreamHost(s.url);
                  return h && !failedHosts.includes(h);
                })
              : 0;
          const resolvedStartIdx = preferredSourceIdx >= 0 ? preferredSourceIdx : 0;
          lastStreamErrorRef.current = null;
          setActiveApiOrigin(cached.apiOrigin);
          setStreamData(cached.data);
          onStreamSkipTimesRef.current?.(
            cached.data.intro || cached.data.outro
              ? { intro: cached.data.intro, outro: cached.data.outro }
              : null
          );
          setSourceIndex(resolvedStartIdx);
          setLocalSubtitleIndex(cached.data.subtitles?.length ? 0 : -1);
          return;
        }
      }

      const candidateOrigins = resolveStreamApiOrigins(
        typeof window !== 'undefined' ? window.location.origin : '',
        fallbackApiOrigin
      );

      let sawPausedHost = false;
      let sawMissingBackend = false;
      let primaryError: string | null = null;
      let latestError: string | null = null;

      try {
        for (let i = 0; i < candidateOrigins.length; i += 1) {
          if (controller.signal.aborted || cancelled) return;
          const apiOrigin = candidateOrigins[i];
          const streamUrl = `${apiOrigin}/api/stream?${params.toString()}`;
          try {
            const res = await fetch(streamUrl, { signal: controller.signal });
            const rawText = await res.text();
            if (controller.signal.aborted || cancelled) return;

            if (isPausedDeploymentResponse(res.status, rawText)) {
              sawPausedHost = true;
              continue;
            }

            let data: StreamApiResponse | null = null;
            try {
              data = JSON.parse(rawText) as StreamApiResponse;
            } catch {
              data = null;
            }

            if (
              (res.status === 404 && (data?.dubUnavailable || audioTrack === 'dub')) ||
              (audioTrack === 'dub' && data?.audioUsed === 'sub')
            ) {
              setStreamData(null);
              setDubUnavailable(true);
              setPlayerError(
                data?.error && audioTrack === 'dub' && data?.audioUsed !== 'sub'
                  ? data.error
                  : 'English Dub is not available for this episode yet.'
              );
              setLoadingStream(false);
              return;
            }

            if (!res.ok || !data || !data.sources || data.sources.length === 0) {
              const classified = classifyStreamHttpError(
                res.status,
                rawText,
                data?.error,
                res.headers.get('content-type')
              );
              if (classified.isPaused) {
                sawPausedHost = true;
              } else if (classified.isMissingBackend) {
                sawMissingBackend = true;
              } else {
                latestError = classified.message;
                if (i === 0 && res.status !== 404) {
                  primaryError = classified.message;
                }
              }
              continue;
            }

            if (audioTrack === 'sub' && data.audioUsed === 'dub') {
              continue;
            }

            // Skip source URLs belonging to CDN hosts that already failed in hls.js during this episode session
            const failedHosts = failedStreamHostsRef.current;
            const preferredSourceIdx =
              failedHosts.length > 0
                ? data.sources.findIndex((s) => {
                    const h = extractStreamHost(s.url);
                    return h && !failedHosts.includes(h);
                  })
                : 0;
            const resolvedStartIdx = preferredSourceIdx >= 0 ? preferredSourceIdx : 0;

            setCachedClientStream(cacheKey, apiOrigin, data);
            lastStreamErrorRef.current = null;
            setActiveApiOrigin(apiOrigin);
            setStreamData(data);
            onStreamSkipTimesRef.current?.(
              data.intro || data.outro ? { intro: data.intro, outro: data.outro } : null
            );
            setSourceIndex(resolvedStartIdx);
            setLocalSubtitleIndex(data.subtitles?.length ? 0 : -1);
            return;
          } catch (err) {
            if (controller.signal.aborted || cancelled) return;
            const errMsg = err instanceof Error ? err.message : '';
            if (i === 0 && errMsg) {
              primaryError = 'Unable to reach streaming server. Check your connection and tap Retry.';
            }
          }
        }

        if (controller.signal.aborted || cancelled) return;
        const resolvedFailure = resolveStreamFailureMessage({
          sawPausedHost,
          sawMissingBackend,
          lastError: primaryError || latestError || lastStreamErrorRef.current,
        });
        setStreamData(null);
        setPlayerError(resolvedFailure);
        setLoadingStream(false);
      } catch {
        if (controller.signal.aborted || cancelled) return;
        const resolvedFailure = resolveStreamFailureMessage({
          sawPausedHost,
          sawMissingBackend,
          lastError: primaryError || latestError || lastStreamErrorRef.current,
        });
        setStreamData(null);
        setPlayerError(resolvedFailure);
        setLoadingStream(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    animeSlug,
    animeTitle,
    anilistId,
    seasonNumber,
    episodeNumber,
    episodeId,
    audioTrack,
    preferOffline,
    excludedProviders,
    reloadNonce,
    fallbackApiOrigin,
  ]);

  // Create and revoke local Blob URLs for cached offline subtitles
  useEffect(() => {
    if (!offlineRecord?.subtitles?.length) {
      setOfflineSubtitleUrls([]);
      return;
    }
    const created = offlineRecord.subtitles.map((sub, idx) => ({
      id: `offline-${sub.lang}-${idx}`,
      lang: sub.lang,
      src: URL.createObjectURL(
        new Blob([normalizeSubtitleToWebVtt(sub.vttText)], { type: 'text/vtt;charset=utf-8' })
      ),
    }));
    setOfflineSubtitleUrls(created);
    return () => {
      for (const item of created) {
        URL.revokeObjectURL(item.src);
      }
    };
  }, [offlineRecord]);

  const activeSource = useMemo(() => {
    if (!streamData?.sources?.length) return null;
    return streamData.sources[sourceIndex] || streamData.sources[0] || null;
  }, [streamData, sourceIndex]);

  const proxiedStreamUrl = useMemo(() => {
    if (!activeSource || !streamData) return '';
    return buildProxiedUrl(
      activeSource.url,
      streamData.headers?.Referer,
      audioTrack,
      activeApiOrigin
    );
  }, [activeSource, streamData, audioTrack, activeApiOrigin]);

  const proxiedSubtitles = useMemo(() => {
    if (offlineRecord) return offlineSubtitleUrls;
    if (!streamData?.subtitles?.length) return [];
    const referer = streamData.headers?.Referer;
    return streamData.subtitles.map((sub, idx) => ({
      id: `${sub.lang}-${idx}`,
      lang: sub.lang,
      src: buildProxiedUrl(sub.url, referer, undefined, activeApiOrigin),
    }));
  }, [offlineRecord, offlineSubtitleUrls, streamData, activeApiOrigin]);

  const triggerSilentFailover = useCallback(
    (overrideError?: string) => {
      if (overrideError) {
        lastStreamErrorRef.current = overrideError;
      }

      const currentHost = extractStreamHost(activeSource?.url);
      if (currentHost && !failedStreamHostsRef.current.includes(currentHost)) {
        failedStreamHostsRef.current = [...failedStreamHostsRef.current, currentHost];
      }

      if (streamData && streamData.sources.length > 1) {
        const nextUnusedIdx = streamData.sources.findIndex((s, idx) => {
          if (idx <= sourceIndex) return false;
          const h = extractStreamHost(s.url);
          return !h || !failedStreamHostsRef.current.includes(h);
        });
        if (nextUnusedIdx !== -1) {
          setSourceIndex(nextUnusedIdx);
          return;
        }
      }

      const used = streamData?.providerUsed;
      const allKnown = streamData?.availableProviders || [];
      if (used && !failedProvidersRef.current.includes(used)) {
        failedProvidersRef.current = [...failedProvidersRef.current, used];
        if (failedProvidersRef.current.length < allKnown.length) {
          setExcludedProviders(failedProvidersRef.current);
          return;
        }
      }

      const currentCacheKey = buildClientStreamCacheKey({
        title: animeTitle,
        anilistId,
        seasonNumber,
        episodeNumber,
        audioTrack,
        excludedProviders,
      });
      invalidateClientStream(currentCacheKey);

      setLoadingStream(false);
      setPlayerError(
        overrideError ||
          lastStreamErrorRef.current ||
          'Video playback is temporarily unavailable. Please try again.'
      );
    },
    [
      streamData,
      sourceIndex,
      activeSource,
      animeTitle,
      anilistId,
      seasonNumber,
      episodeNumber,
      audioTrack,
      excludedProviders,
    ]
  );

  // Attach offline IndexedDB playback (HLS segments or direct MP4) when offlineRecord is loaded
  useEffect(() => {
    const video = localVideoRef.current;
    if (!video || !offlineRecord) return;

    if (hlsRef.current) {
      teardownMediaPipeline(
        video,
        hlsRef.current,
        controlsMode === 'custom' ? localMutedRef.current : undefined
      );
      hlsRef.current = null;
    }

    setPlayerError(null);
    setLoadingStream(true);

    const offlineSeekKey = `${episodeId}::${audioTrack}`;

    const applyInitialPosition = () => {
      if (initialSeekDoneRef.current === offlineSeekKey || userInteractedSeekRef.current) return;
      const targetPos = initialPositionRef.current;
      if (
        shouldSeekToInitialPosition({
          currentTime: video.currentTime,
          targetSeconds: targetPos,
          durationSeconds: video.duration,
          toleranceSeconds: 2.5,
        })
      ) {
        try {
          video.currentTime = targetPos;
        } catch {
          return;
        }
      }
      if (Number.isFinite(video.duration) && video.duration > 0) {
        initialSeekDoneRef.current = offlineSeekKey;
      }
    };

    if (offlineRecord.isHls && Hls.isSupported()) {
      const OfflineLoader = createIndexedDBHlsLoaderClass(offlineRecord);
      const startPos = initialPositionRef.current > 1 ? initialPositionRef.current : -1;
      const hls = new Hls({
        loader: OfflineLoader as any,
        enableWorker: false,
        lowLatencyMode: false,
        startPosition: startPos,
        startFragPrefetch: false,
        backBufferLength: 60,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        maxBufferSize: 60 * 1000 * 1000,
        maxBufferHole: 0.5,
        nudgeOffset: 0.1,
        nudgeMaxRetry: 4,
      });
      hlsRef.current = hls;

      const offlinePlayKey = `offline:${offlineRecord.id}`;

      const onOfflineLoadedData = () => {
        setLoadingStream(false);
        if (controlsMode === 'custom') {
          video.muted = localMutedRef.current;
        }
      };

      const tryPlayOffline = () => {
        setLoadingStream(false);
        if (controlsMode === 'custom') {
          video.muted = localMutedRef.current;
        }
        applyInitialPosition();
        attemptAutoPlay(video, offlinePlayKey);
      };

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        const label = offlineRecord.quality || 'Offline';
        const height = Number(label.replace(/[^0-9]/g, '')) || 720;
        const offlineOpts: QualityLevelOption[] = [{ label, levelIndex: 0, height }];
        setQualityOptions(offlineOpts);
        onQualityLevelsChangeRef.current?.(offlineOpts);
      });

      video.addEventListener('loadeddata', onOfflineLoadedData);
      video.addEventListener('canplay', tryPlayOffline);

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        teardownMediaPipeline(video, hls);
        if (hlsRef.current === hls) hlsRef.current = null;
        setLoadingStream(false);
        if (offlineRecord.status === 'partial') {
          setPlayerError('Downloaded portion finished — remaining segments are still downloading or offline.');
        } else {
          setPlayerError('Could not play this cached offline episode. Try re-downloading it.');
        }
      });

      hls.loadSource(IDB_MANIFEST_URI);
      hls.attachMedia(video);

      return () => {
        video.removeEventListener('loadeddata', onOfflineLoadedData);
        video.removeEventListener('canplay', tryPlayOffline);
        teardownMediaPipeline(video, hls);
        if (hlsRef.current === hls) hlsRef.current = null;
      };
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    const offlineDirectKey = `offline-direct:${offlineRecord.id}`;

    const loadDirectOffline = async () => {
      try {
        const blob = await getPartialDirectEpisodeBlob(
          offlineRecord.id,
          offlineRecord.directMimeType || 'video/mp4'
        );
        if (cancelled) return;
        if (!blob) {
          setLoadingStream(false);
          setPlayerError('Cached offline video data is still initializing. Try again in a moment.');
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        video.src = objectUrl;
        video.load();
      } catch {
        if (!cancelled) {
          setLoadingStream(false);
          setPlayerError('Unable to read cached video from device storage.');
        }
      }
    };

    const onReady = () => {
      setLoadingStream(false);
      applyInitialPosition();
      attemptAutoPlay(video, offlineDirectKey);
    };
    const onCanPlayDirect = () => {
      applyInitialPosition();
      attemptAutoPlay(video, offlineDirectKey);
    };
    const onErr = () => {
      setLoadingStream(false);
      setPlayerError('Unable to play cached offline video in this browser.');
    };

    video.addEventListener('loadedmetadata', onReady);
    video.addEventListener('canplay', onCanPlayDirect);
    video.addEventListener('error', onErr);
    void loadDirectOffline();

    return () => {
      cancelled = true;
      video.removeEventListener('loadedmetadata', onReady);
      video.removeEventListener('canplay', onCanPlayDirect);
      video.removeEventListener('error', onErr);
      video.removeAttribute('src');
      video.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [offlineRecord, episodeId, audioTrack, attemptAutoPlay]);

  // Attach online hls.js or native playback
  useEffect(() => {
    const video = localVideoRef.current;
    if (offlineRecord || !video || !proxiedStreamUrl || !activeSource) {
      return;
    }

    if (hlsRef.current) {
      teardownMediaPipeline(
        video,
        hlsRef.current,
        controlsMode === 'custom' ? localMutedRef.current : undefined
      );
      hlsRef.current = null;
    }

    retryCountsRef.current = { network: 0, media: 0 };
    setPlayerError(null);
    setLoadingStream(true);

    const isHls = activeSource.isM3U8 || activeSource.url.includes('.m3u8');

    const seekKey = `${episodeId}::${audioTrack}`;

    const applyInitialPosition = () => {
      if (initialSeekDoneRef.current === seekKey || userInteractedSeekRef.current) return;
      const targetPos = initialPositionRef.current;
      if (
        shouldSeekToInitialPosition({
          currentTime: video.currentTime,
          targetSeconds: targetPos,
          durationSeconds: video.duration,
          toleranceSeconds: 2.5,
        })
      ) {
        try {
          video.currentTime = targetPos;
        } catch {
          return;
        }
      }
      if (Number.isFinite(video.duration) && video.duration > 0) {
        initialSeekDoneRef.current = seekKey;
      }
    };

    const onlinePlayKey = `online:${episodeId}::${audioTrack}::${proxiedStreamUrl}`;

    if (isHls && Hls.isSupported()) {
      const startPos = initialPositionRef.current > 1 ? initialPositionRef.current : -1;
      const initialPrefQuality = preferredQualityRef.current;
      const connHint = readNetworkConnectionHint();
      const initialAbrDecision = chooseInstantStartLevel([], initialPrefQuality, connHint);
      const hls = new Hls({
        enableWorker: false,
        lowLatencyMode: false,
        autoStartLoad: false,
        startPosition: startPos,
        startFragPrefetch: true,
        abrEwmaDefaultEstimate: initialAbrDecision.estimatedBandwidthBps,
        capLevelToPlayerSize: !initialPrefQuality || initialPrefQuality === 'auto',
        backBufferLength: 60,
        maxBufferLength: 24,
        maxMaxBufferLength: 60,
        maxBufferSize: 50 * 1000 * 1000,
        maxBufferHole: 0.8,
        maxStarvationDelay: 2,
        maxLoadingDelay: 2,
        maxAudioFramesDrift: 1,
        stretchShortVideoTrack: true,
        nudgeOffset: 0.2,
        nudgeMaxRetry: 8,
        maxFragLookUpTolerance: 0.25,
        fragLoadingTimeOut: 12000,
        manifestLoadingTimeOut: 10000,
        levelLoadingTimeOut: 10000,
        manifestLoadingMaxRetry: 1,
        manifestLoadingRetryDelay: 200,
        levelLoadingMaxRetry: 1,
        levelLoadingRetryDelay: 200,
        fragLoadingMaxRetry: 3,
        fragLoadingRetryDelay: 250,
      });
      hlsRef.current = hls;

      const onOnlineLoadedData = () => {
        applyInitialPosition();
        setLoadingStream(false);
        setIsBuffering(false);
        if (controlsMode === 'custom') {
          video.muted = localMutedRef.current;
        }
        attemptAutoPlay(video, onlinePlayKey);
      };

      const onOnlineCanPlay = () => {
        applyInitialPosition();
        setLoadingStream(false);
        setIsBuffering(false);
        if (controlsMode === 'custom') {
          video.muted = localMutedRef.current;
        }
        attemptAutoPlay(video, onlinePlayKey);
      };

      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        const levels = data.levels || [];
        let mapped: QualityLevelOption[] = mapHlsLevelsToQualityOptions(levels);

        // If manifest has a single unnamed level, check activeSource.quality label
        if (mapped.length === 0 && activeSource?.quality) {
          const parsedH = Number(String(activeSource.quality).replace(/[^0-9]/g, ''));
          if (parsedH >= 240 && parsedH <= 1080) {
            mapped = [
              {
                label: `${parsedH}p`,
                levelIndex: 0,
                height: parsedH,
              },
            ];
          }
        }

        setQualityOptions(mapped);
        onQualityLevelsChangeRef.current?.(mapped);

        const activePrefQuality = preferredQualityRef.current;
        const startDecision = chooseInstantStartLevel(
          mapped,
          activePrefQuality,
          readNetworkConnectionHint()
        );
        if (startDecision.locked) {
          setSelectedQualityIndex(startDecision.levelIndex);
          if (startDecision.levelIndex >= 0) {
            hls.startLevel = startDecision.levelIndex;
            hls.loadLevel = startDecision.levelIndex;
            hls.currentLevel = startDecision.levelIndex;
            hls.nextLevel = startDecision.levelIndex;
          }
        } else {
          if (startDecision.levelIndex >= 0) {
            hls.startLevel = startDecision.levelIndex;
          }
          hls.currentLevel = -1;
          setSelectedQualityIndex(-1);
        }
        // Lock the target audio track BEFORE loading any audio fragments
        selectHlsAudioTrack(hls, audioTrack);
        hls.startLoad(startPos > 0 ? startPos : -1);
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        selectHlsAudioTrack(hls, audioTrack);
      });

      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
        const subTracks = hls.subtitleTracks || [];
        if (subTracks.length === 0) return;
        const mapped = subTracks.map((t) => ({ lang: t.name || t.lang || 'English' }));
        const wanted = controlsMode === 'external' ? subtitleLang : 'en';
        const matchIdx = matchSubtitleTrackIndex(mapped, wanted);
        if (matchIdx !== -1 && hls.subtitleTrack !== matchIdx) {
          hls.subtitleTrack = matchIdx;
        }
      });

      hls.on(Hls.Events.LEVEL_LOADED, () => {
        selectHlsAudioTrack(hls, audioTrack);
      });

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (video.readyState >= 3) {
          setLoadingStream((prev) => (prev ? false : prev));
          setIsBuffering((prev) => (prev ? false : prev));
        }
      });

      video.addEventListener('loadeddata', onOnlineLoadedData);
      video.addEventListener('canplay', onOnlineCanPlay);

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) {
          return;
        }
        const httpCode = Number((data as { response?: { code?: number } }).response?.code || 0);
        const httpText = String((data as { response?: { text?: string } }).response?.text || '');
        if (httpCode > 0 && isPausedDeploymentResponse(httpCode, httpText)) {
          teardownMediaPipeline(video, hls);
          if (hlsRef.current === hls) {
            hlsRef.current = null;
          }
          setLoadingStream(false);
          setIsBuffering(false);
          setPlayerError(resolveStreamFailureMessage({ sawPausedHost: true }));
          return;
        }
        const nonRetryableHttp = isNonRetryableStreamHttpStatus(httpCode);
        if (
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          !nonRetryableHttp &&
          retryCountsRef.current.network < 2
        ) {
          retryCountsRef.current.network += 1;
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && retryCountsRef.current.media < 2) {
          retryCountsRef.current.media += 1;
          hls.recoverMediaError();
          return;
        }

        let parsedProxyError: string | undefined;
        if (httpText && httpText.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(httpText) as { error?: unknown };
            if (typeof parsed?.error === 'string' && parsed.error.trim()) {
              parsedProxyError = parsed.error.trim();
            }
          } catch {
            // ignore non-JSON body
          }
        }
        const failureDiag =
          httpCode >= 400
            ? classifyStreamHttpError(httpCode, httpText, parsedProxyError).message
            : undefined;
        teardownMediaPipeline(video, hls);
        if (hlsRef.current === hls) {
          hlsRef.current = null;
        }
        triggerSilentFailover(failureDiag);
      });

      hls.loadSource(proxiedStreamUrl);
      hls.attachMedia(video);

      return () => {
        video.removeEventListener('loadeddata', onOnlineLoadedData);
        video.removeEventListener('canplay', onOnlineCanPlay);
        teardownMediaPipeline(video, hls);
        if (hlsRef.current === hls) {
          hlsRef.current = null;
        }
      };
    }

    const canPlayNativeHls =
      !isHls || Boolean(video.canPlayType('application/vnd.apple.mpegurl'));

    if (!canPlayNativeHls) {
      setLoadingStream(false);
      setPlayerError('Video playback is not supported in this browser.');
      return;
    }

    const onReady = () => {
      if (video.videoHeight > 0) {
        const mapped = mapHlsLevelsToQualityOptions([{ height: video.videoHeight }]);
        setQualityOptions(mapped);
        onQualityLevelsChangeRef.current?.(mapped);
      }
      if (controlsMode === 'custom') {
        video.muted = localMutedRef.current;
      }
      applyInitialPosition();
    };
    const onNativeCanPlay = () => {
      setLoadingStream(false);
      if (controlsMode === 'custom') {
        video.muted = localMutedRef.current;
      }
      applyInitialPosition();
      attemptAutoPlay(video, onlinePlayKey);
    };
    const onNativeError = () => {
      triggerSilentFailover();
    };

    video.addEventListener('loadedmetadata', onReady);
    video.addEventListener('canplay', onNativeCanPlay);
    video.addEventListener('error', onNativeError);
    video.src = proxiedStreamUrl;
    video.load();

    return () => {
      video.removeEventListener('loadedmetadata', onReady);
      video.removeEventListener('canplay', onNativeCanPlay);
      video.removeEventListener('error', onNativeError);
      teardownMediaPipeline(video, null);
    };
  }, [offlineRecord, proxiedStreamUrl, activeSource, episodeId, audioTrack, controlsMode, triggerSilentFailover, attemptAutoPlay]);

  // Apply late-hydrated Continue Watching timestamp (e.g. after Firestore watchHistory loads)
  useEffect(() => {
    const video = localVideoRef.current;
    const seekKey = `${episodeId}::${audioTrack}`;
    if (!video || initialSeekDoneRef.current === seekKey || userInteractedSeekRef.current) return;
    if (!Number.isFinite(initialPositionSeconds) || initialPositionSeconds <= 1) return;

    const tryLateResume = () => {
      if (initialSeekDoneRef.current === seekKey || userInteractedSeekRef.current) return;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        if (
          video.currentTime < 3 &&
          shouldSeekToInitialPosition({
            currentTime: video.currentTime,
            targetSeconds: initialPositionSeconds,
            durationSeconds: video.duration,
            toleranceSeconds: 2.5,
          })
        ) {
          try {
            video.currentTime = initialPositionSeconds;
          } catch {
            return;
          }
        }
        initialSeekDoneRef.current = seekKey;
      }
    };

    if (video.readyState >= 3) {
      tryLateResume();
    }
    video.addEventListener('canplay', tryLateResume);
    return () => {
      video.removeEventListener('canplay', tryLateResume);
    };
  }, [initialPositionSeconds, episodeId, audioTrack]);

  // Sync preferredQuality changes from parent or custom selector without resetting playback position
  useEffect(() => {
    const hls = hlsRef.current;
    const video = localVideoRef.current;
    if (!hls) return;

    const savedTime = video && Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const wasPlaying = video ? !video.paused : false;

    const restorePositionIfNeeded = () => {
      if (!video || savedTime <= 1 || video.readyState < 1) return;
      if (Math.abs(video.currentTime - savedTime) > 1.5) {
        try {
          video.currentTime = savedTime;
        } catch {
          // ignore
        }
      }
      if (wasPlaying && video.paused) {
        void video.play().catch(() => {});
      }
    };

    if (!preferredQuality || preferredQuality === 'auto') {
      if (hls.currentLevel !== -1) {
        hls.currentLevel = -1;
        setSelectedQualityIndex(-1);
        restorePositionIfNeeded();
      }
      return;
    }

    const matched =
      qualityOptions.find(
        (opt) => opt.label.toLowerCase() === preferredQuality.toLowerCase()
      ) || qualityOptions[0];
    if (matched && hls.currentLevel !== matched.levelIndex) {
      hls.loadLevel = matched.levelIndex;
      hls.currentLevel = matched.levelIndex;
      hls.nextLevel = matched.levelIndex;
      setSelectedQualityIndex(matched.levelIndex);
      restorePositionIfNeeded();
    }
  }, [preferredQuality, qualityOptions]);

  const activeSubtitleTrackIndex = useMemo(
    () =>
      controlsMode === 'external'
        ? matchSubtitleIndex(proxiedSubtitles, subtitleLang)
        : localSubtitleIndex,
    [controlsMode, proxiedSubtitles, subtitleLang, localSubtitleIndex]
  );

  // Fetch & parse active subtitle track directly in JS so WebVTT, SRT, BOM-prefixed,
  // and extensionless subtitles render reliably even when native <track> cuechange stalls.
  useEffect(() => {
    const sub = activeSubtitleTrackIndex >= 0 ? proxiedSubtitles[activeSubtitleTrackIndex] : undefined;
    if (!sub) {
      setParsedSubtitleCues([]);
      if (activeSubtitleTrackIndex === -1) {
        onSubtitleCueChangeRef.current?.('');
      }
      return;
    }

    if (offlineRecord?.subtitles?.[activeSubtitleTrackIndex]) {
      const cues = parseSubtitleCues(offlineRecord.subtitles[activeSubtitleTrackIndex].vttText);
      setParsedSubtitleCues(cues);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const loadCues = async () => {
      try {
        const res = await fetch(sub.src, { signal: controller.signal });
        if (!res.ok) {
          if (!cancelled) setParsedSubtitleCues([]);
          return;
        }
        const rawText = await res.text();
        if (cancelled) return;
        const cues = parseSubtitleCues(rawText);
        setParsedSubtitleCues(cues);
      } catch {
        if (!cancelled) setParsedSubtitleCues([]);
      }
    };

    void loadCues();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeSubtitleTrackIndex, proxiedSubtitles, offlineRecord]);

  // Sync JS-parsed subtitle cues (primary for external overlay) + native <track> fallback
  // (also supports embedded HLS manifest subtitle tracks and standalone custom controls).
  useEffect(() => {
    const video = localVideoRef.current;
    if (!video) return;

    const targetIndex = activeSubtitleTrackIndex;
    const forwardCue = onSubtitleCueChangeRef.current;
    const useJsCueEngine = Boolean(forwardCue && parsedSubtitleCues.length > 0 && targetIndex >= 0);

    const emitJsCue = () => {
      if (!onSubtitleCueChangeRef.current) return;
      if (targetIndex === -1) {
        onSubtitleCueChangeRef.current('');
        return;
      }
      const nextText = findActiveSubtitleCueText(parsedSubtitleCues, video.currentTime || 0);
      onSubtitleCueChangeRef.current(nextText);
    };

    const cueCleanups: Array<() => void> = [];

    const syncTracks = () => {
      while (cueCleanups.length > 0) {
        const fn = cueCleanups.pop();
        fn?.();
      }
      const tracks = video.textTracks;
      if (!tracks) return;

      if (useJsCueEngine) {
        // Disable native track rendering when JS cue engine drives WatchPage's overlay
        for (let i = 0; i < tracks.length; i += 1) {
          tracks[i].mode = 'disabled';
        }
        return;
      }

      const fallbackIndex =
        targetIndex >= 0 && targetIndex < tracks.length
          ? targetIndex
          : targetIndex === -1 && subtitleLang !== 'off' && proxiedSubtitles.length === 0 && tracks.length > 0
          ? 0
          : -1;

      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i];
        if (i === fallbackIndex) {
          track.mode = forwardCue ? 'hidden' : 'showing';
          if (forwardCue) {
            const updateNativeCue = () => {
              const active = track.activeCues;
              if (!active || active.length === 0) {
                onSubtitleCueChangeRef.current?.('');
                return;
              }
              const lines: string[] = [];
              for (let c = 0; c < active.length; c += 1) {
                const cue = active[c] as VTTCue;
                if (cue?.text) {
                  lines.push(cue.text.replace(/\{\\[^}]*\}/g, '').replace(/<[^>]+>/g, '').trim());
                }
              }
              onSubtitleCueChangeRef.current?.(lines.filter(Boolean).join('\n'));
            };
            updateNativeCue();
            track.addEventListener('cuechange', updateNativeCue);
            cueCleanups.push(() => track.removeEventListener('cuechange', updateNativeCue));
          }
        } else {
          track.mode = 'disabled';
        }
      }

      if (fallbackIndex === -1 && targetIndex === -1) {
        onSubtitleCueChangeRef.current?.('');
      }
    };

    syncTracks();
    video.addEventListener('loadedmetadata', syncTracks);
    const trackList = video.textTracks;
    trackList?.addEventListener?.('addtrack', syncTracks);
    trackList?.addEventListener?.('removetrack', syncTracks);

    if (useJsCueEngine) {
      emitJsCue();
      video.addEventListener('timeupdate', emitJsCue);
      video.addEventListener('seeked', emitJsCue);
      video.addEventListener('loadedmetadata', emitJsCue);
    }

    return () => {
      video.removeEventListener('loadedmetadata', syncTracks);
      trackList?.removeEventListener?.('addtrack', syncTracks);
      trackList?.removeEventListener?.('removetrack', syncTracks);
      if (useJsCueEngine) {
        video.removeEventListener('timeupdate', emitJsCue);
        video.removeEventListener('seeked', emitJsCue);
        video.removeEventListener('loadedmetadata', emitJsCue);
      }
      while (cueCleanups.length > 0) {
        const fn = cueCleanups.pop();
        fn?.();
      }
    };
  }, [activeSubtitleTrackIndex, parsedSubtitleCues, proxiedSubtitles, subtitleLang]);

  // Also keep hls.js embedded subtitle track synchronized when user toggles subtitleLang
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || proxiedSubtitles.length > 0) return;
    const subTracks = hls.subtitleTracks || [];
    if (subTracks.length === 0) return;
    if (controlsMode === 'external' && subtitleLang === 'off') {
      hls.subtitleTrack = -1;
      return;
    }
    const mapped = subTracks.map((t) => ({ lang: t.name || t.lang || 'English' }));
    const wanted = controlsMode === 'external' ? subtitleLang : 'en';
    const matchIdx = matchSubtitleTrackIndex(mapped, wanted);
    if (matchIdx !== -1 && hls.subtitleTrack !== matchIdx) {
      hls.subtitleTrack = matchIdx;
    }
  }, [controlsMode, subtitleLang, proxiedSubtitles]);

  const clearLocalHideTimer = useCallback(() => {
    if (localHideControlsTimerRef.current !== null) {
      window.clearTimeout(localHideControlsTimerRef.current);
      localHideControlsTimerRef.current = null;
    }
  }, []);

  const scheduleLocalAutoHide = useCallback(() => {
    clearLocalHideTimer();
    if (controlsMode !== 'custom' || !localPlaying || isLocalScrubbing) return;
    localHideControlsTimerRef.current = window.setTimeout(() => {
      setLocalControlsVisible(false);
    }, 3000);
  }, [clearLocalHideTimer, controlsMode, localPlaying, isLocalScrubbing]);

  const revealLocalControls = useCallback(() => {
    setLocalControlsVisible(true);
    scheduleLocalAutoHide();
  }, [scheduleLocalAutoHide]);

  useEffect(() => {
    if (controlsMode !== 'custom') return;
    if (!localPlaying || isLocalScrubbing) {
      clearLocalHideTimer();
      setLocalControlsVisible(true);
      return;
    }
    scheduleLocalAutoHide();
    return () => clearLocalHideTimer();
  }, [controlsMode, localPlaying, localFullscreen, isLocalScrubbing, clearLocalHideTimer, scheduleLocalAutoHide]);

  useEffect(() => {
    if (controlsMode !== 'custom') return;
    const syncOrientationAndFullscreen = () => {
      const vpWidth = typeof window !== 'undefined' ? window.innerWidth || 360 : 360;
      const vpHeight = typeof window !== 'undefined' ? window.innerHeight || 640 : 640;
      setLocalViewportSize({ width: vpWidth, height: vpHeight });

      const nativeFs = Boolean(getFullscreenElement());
      const active = nativeFs || localPseudoFullscreen;
      setLocalFullscreen(active);
      if (!active) {
        localOrientationLockedRef.current = false;
        localOrientationRetryRef.current = false;
        setLocalCssRotated(false);
        unlockScreenOrientation();
        return;
      }

      if (
        nativeFs &&
        !localOrientationLockedRef.current &&
        !localOrientationRetryRef.current &&
        isTouchMobileViewport()
      ) {
        localOrientationRetryRef.current = true;
        void lockLandscapeOrientation().then((locked) => {
          if (locked && getFullscreenElement()) {
            localOrientationLockedRef.current = true;
            setLocalCssRotated(false);
          }
        });
      }

      setLocalCssRotated(
        shouldUseCssLandscapeRotation({
          isFullscreen: active,
          isMobile: isTouchMobileViewport(),
          isPortrait: isPortraitViewport(),
          orientationLocked: localOrientationLockedRef.current,
        })
      );
    };

    const onFullscreenError = () => {
      const vpWidth = typeof window !== 'undefined' ? window.innerWidth || 360 : 360;
      const vpHeight = typeof window !== 'undefined' ? window.innerHeight || 640 : 640;
      setLocalViewportSize({ width: vpWidth, height: vpHeight });
      setLocalPseudoFullscreen(true);
      setLocalFullscreen(true);
      setLocalCssRotated(
        shouldUseCssLandscapeRotation({
          isFullscreen: true,
          isMobile: isTouchMobileViewport(),
          isPortrait: isPortraitViewport(),
          orientationLocked: false,
        })
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && localPseudoFullscreen) {
        setLocalPseudoFullscreen(false);
        setLocalFullscreen(false);
        setLocalCssRotated(false);
        localOrientationLockedRef.current = false;
        localOrientationRetryRef.current = false;
        void exitLandscapeFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', syncOrientationAndFullscreen);
    document.addEventListener('webkitfullscreenchange', syncOrientationAndFullscreen);
    document.addEventListener('fullscreenerror', onFullscreenError);
    document.addEventListener('webkitfullscreenerror', onFullscreenError);
    window.addEventListener('resize', syncOrientationAndFullscreen);
    window.addEventListener('orientationchange', syncOrientationAndFullscreen);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('fullscreenchange', syncOrientationAndFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncOrientationAndFullscreen);
      document.removeEventListener('fullscreenerror', onFullscreenError);
      document.removeEventListener('webkitfullscreenerror', onFullscreenError);
      window.removeEventListener('resize', syncOrientationAndFullscreen);
      window.removeEventListener('orientationchange', syncOrientationAndFullscreen);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [controlsMode, localPseudoFullscreen]);

  useEffect(() => {
    if (!localPseudoFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [localPseudoFullscreen]);

  useEffect(() => {
    return () => {
      clearLocalHideTimer();
      if (controlsMode === 'custom') {
        unlockScreenOrientation();
      }
    };
  }, [clearLocalHideTimer, controlsMode]);

  const handleVideoClick = () => {
    const isTouch =
      lastPointerTypeRef.current === 'touch' ||
      lastPointerTypeRef.current === 'pen';

    if (onSurfaceTap) {
      onSurfaceTap(isTouch);
      return;
    }

    if (onTogglePlay) {
      onTogglePlay();
      if (controlsMode === 'custom') {
        revealLocalControls();
      }
      return;
    }
    const v = localVideoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
      setLocalPlaying(false);
    }
    if (controlsMode === 'custom') {
      revealLocalControls();
    }
  };

  const handleCenterPlayClick = () => {
    if (onTogglePlay) {
      onTogglePlay();
      return;
    }
    const v = localVideoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
      setLocalPlaying(false);
      if (controlsMode === 'custom') {
        revealLocalControls();
      }
    }
  };

  const handleManualRetry = () => {
    failedProvidersRef.current = [];
    failedStreamHostsRef.current = [];
    lastStreamErrorRef.current = null;
    setExcludedProviders([]);
    setSourceIndex(0);
    setReloadNonce((n) => n + 1);
  };

  const handleLocalFullscreen = async () => {
    const el = wrapperRef.current;
    if (!el) return;
    if (!localFullscreen && !getFullscreenElement()) {
      setLocalViewportSize({
        width: typeof window !== 'undefined' ? window.innerWidth || 360 : 360,
        height: typeof window !== 'undefined' ? window.innerHeight || 640 : 640,
      });
      localOrientationRetryRef.current = false;
      const result = await enterLandscapeFullscreen(el);
      localOrientationLockedRef.current = result.orientationLocked;
      setLocalPseudoFullscreen(result.mode === 'pseudo-landscape');
      setLocalFullscreen(result.active);
      setLocalCssRotated(result.needsCssRotation);
      revealLocalControls();
    } else {
      setLocalPseudoFullscreen(false);
      setLocalFullscreen(false);
      setLocalCssRotated(false);
      localOrientationLockedRef.current = false;
      localOrientationRetryRef.current = false;
      await exitLandscapeFullscreen();
      revealLocalControls();
    }
  };

  const seekLocalFromPointer = (
    clientX: number,
    clientY: number,
    targetEl: HTMLElement,
    commitSeek: boolean
  ) => {
    if (localDuration <= 0) return;
    const rect = targetEl.getBoundingClientRect();
    const ratio = computeRotatedSeekRatio({
      clientX,
      clientY,
      rect,
      isCssRotated: localCssRotated,
    });
    const nextTime = Math.max(0, Math.min(localDuration, ratio * localDuration));
    userInteractedSeekRef.current = true;
    localScrubTargetRef.current = nextTime;
    setLocalScrubTime(nextTime);
    setLocalTime(nextTime);
    if (commitSeek && localVideoRef.current && Number.isFinite(nextTime)) {
      localSeekLockRef.current = { targetSeconds: nextTime, expiresAtMs: Date.now() + 3000 };
      try {
        localVideoRef.current.currentTime = nextTime;
      } catch {
        // Ignore seek error while stream metadata is still loading
      }
    }
  };

  const commitLocalRangeScrub = () => {
    if (!isLocalScrubbingRef.current) return;
    isLocalScrubbingRef.current = false;
    setIsLocalScrubbing(false);
    if (!didLocalScrubChangeRef.current) return;
    didLocalScrubChangeRef.current = false;
    const target = localScrubTargetRef.current;
    if (localVideoRef.current && Number.isFinite(target)) {
      userInteractedSeekRef.current = true;
      localSeekLockRef.current = { targetSeconds: target, expiresAtMs: Date.now() + 3000 };
      try {
        localVideoRef.current.currentTime = target;
      } catch {
        // ignore
      }
    }
  };

  const displayedLocalTime = isLocalScrubbing ? localScrubTime : localTime;
  const progressPct =
    localDuration > 0 ? Math.min(100, (displayedLocalTime / localDuration) * 100) : 0;

  const hideCursor =
    controlsMode === 'custom' && localFullscreen && localPlaying && !localControlsVisible;

  const isLocalFsActive = localPseudoFullscreen || localFullscreen;
  const wrapperClassName = isLocalFsActive
    ? 'sora-player-fullscreen-root fixed inset-0 z-[100] w-full h-full bg-black overflow-hidden select-none'
    : fillContainer
      ? 'relative w-full h-full bg-transparent overflow-hidden select-none'
      : 'relative w-full aspect-video bg-black overflow-hidden select-none';

  const wrapperStyle: React.CSSProperties | undefined = isLocalFsActive
    ? {
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: '100%',
        height: '100%',
      }
    : fillContainer
      ? {
          position: 'relative',
          width: '100%',
          height: '100%',
        }
      : undefined;

  const stageStyle: React.CSSProperties | undefined = localCssRotated
    ? {
        position: 'absolute',
        top: '50%',
        left: '50%',
        width: `${Math.max(localViewportSize.width, localViewportSize.height, 320)}px`,
        height: `${Math.min(localViewportSize.width, localViewportSize.height) || 320}px`,
        transform: 'translate(-50%, -50%) rotate(90deg)',
        transformOrigin: 'center center',
      }
    : fillContainer || isLocalFsActive
      ? {
          position: 'relative',
          width: '100%',
          height: '100%',
        }
      : undefined;

  return (
    <div
      ref={wrapperRef}
      style={wrapperStyle}
      onPointerDown={(e) => {
        lastPointerTypeRef.current = e.pointerType || 'mouse';
        if (controlsMode === 'custom' && localControlsVisible) {
          revealLocalControls();
        }
      }}
      onMouseMove={() => {
        if (controlsMode === 'custom' && lastPointerTypeRef.current !== 'touch') {
          revealLocalControls();
        }
      }}
      onMouseLeave={() => {
        if (controlsMode === 'custom' && localPlaying && !isLocalScrubbing) {
          setLocalControlsVisible(false);
        }
      }}
      className={`${wrapperClassName} ${hideCursor ? 'cursor-none' : ''}`}
    >
      <div
        style={stageStyle}
        className={
          localCssRotated || fillContainer || isLocalFsActive
            ? 'relative w-full h-full bg-transparent'
            : 'relative w-full h-full bg-black'
        }
      >
      <video
        ref={setCombinedVideoRef}
        poster={poster}
        preload="auto"
        playsInline
        crossOrigin="anonymous"
        style={
          videoBrightness !== 1 || fillContainer || isLocalFsActive
            ? {
                ...(videoBrightness !== 1 ? { filter: `brightness(${videoBrightness})` } : {}),
                ...(fillContainer || isLocalFsActive ? { width: '100%', height: '100%' } : {}),
              }
            : undefined
        }
        onClick={disableInternalClick ? undefined : handleVideoClick}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) {
            setLocalDuration(e.currentTarget.duration || 0);
          }
          onLoadedMetadata?.(e);
        }}
        onDurationChange={(e) => {
          if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
            setLocalDuration(e.currentTarget.duration);
          }
          onDurationChange?.(e);
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (!v.paused && v.readyState >= 2) {
            setLoadingStream((prev) => (prev ? false : prev));
            setIsBuffering((prev) => (prev ? false : prev));
          }
          if (localSeekLockRef.current && Date.now() >= localSeekLockRef.current.expiresAtMs) {
            localSeekLockRef.current = null;
          }
          if (
            shouldAcceptPlaybackTimeUpdate({
              isScrubbing: isLocalScrubbingRef.current,
              hasPendingIncrementalSeek: false,
              isVideoSeeking: v.seeking,
              videoCurrentTime: v.currentTime,
              seekLock: localSeekLockRef.current,
              nowMs: Date.now(),
            })
          ) {
            setLocalTime(v.currentTime);
          }
          onTimeUpdate?.(e);
        }}
        onPlay={(e) => {
          setLocalPlaying(true);
          onPlay?.(e);
        }}
        onPlaying={() => {
          setLocalPlaying(true);
          setLoadingStream(false);
          setIsBuffering(false);
        }}
        onWaiting={() => {
          setIsBuffering(true);
        }}
        onSeeking={() => {
          setIsBuffering(true);
        }}
        onCanPlay={() => {
          setLoadingStream(false);
          setIsBuffering(false);
        }}
        onCanPlayThrough={() => {
          setLoadingStream(false);
          setIsBuffering(false);
        }}
        onPause={(e) => {
          setLocalPlaying(false);
          setIsBuffering(false);
          onPause?.(e);
        }}
        onSeeked={(e) => {
          setIsBuffering(false);
          const pos = e.currentTarget.currentTime;
          if (
            localSeekLockRef.current &&
            (Math.abs(pos - localSeekLockRef.current.targetSeconds) <= 2 ||
              Date.now() >= localSeekLockRef.current.expiresAtMs)
          ) {
            localSeekLockRef.current = null;
          }
          if (!localSeekLockRef.current && !isLocalScrubbingRef.current) {
            setLocalTime(pos);
          }
          onSeeked?.(e);
        }}
        onEnded={(e) => {
          setLocalPlaying(false);
          setIsBuffering(false);
          onEnded?.(e);
        }}
        className="w-full h-full object-contain bg-transparent cursor-pointer"
      >
        {proxiedSubtitles.map((sub, idx) => (
          <track
            key={sub.id}
            kind="subtitles"
            label={sub.lang}
            srcLang={sub.lang.slice(0, 2).toLowerCase()}
            src={sub.src}
            default={controlsMode === 'custom' && idx === activeSubtitleTrackIndex}
          />
        ))}
      </video>

      {/* Tap for Sound Pill when browser muted autoplay */}
      {controlsMode === 'custom' && mutedByAutoplay && localPlaying && !playerError && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const v = localVideoRef.current;
            if (v) {
              v.muted = false;
              setLocalMuted(false);
              setMutedByAutoplay(false);
            }
          }}
          className="absolute top-3 left-3 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/75 hover:bg-madder-600 border border-emerald-400/35 text-xs font-semibold text-white shadow-lg backdrop-blur-sm transition-colors cursor-pointer"
        >
          <VolumeX className="w-3.5 h-3.5 text-madder-400" />
          <span>Tap for Sound</span>
        </button>
      )}

      {/* Minimal Loading / Seek Buffering Indicator */}
      {(loadingStream || isBuffering) && !playerError && (
        <div
          className={`absolute inset-0 z-20 flex items-center justify-center pointer-events-none ${
            loadingStream ? 'bg-[#0A0F0D]/85' : 'bg-black/25'
          }`}
        >
          {loadingStream && poster && (
            <div className="pointer-events-none absolute inset-0 opacity-25 blur-sm">
              <AnimeBackdropImage
                extraCandidates={[poster]}
                alt=""
                disablePortraitLayer
              />
            </div>
          )}
          <Loader2 className="relative z-10 w-10 h-10 text-madder-500 animate-spin" />
        </div>
      )}

      {/* Clean Fallback Error Overlay */}
      {playerError && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#0A0F0D]/95 p-6 text-center">
          {poster && (
            <div className="pointer-events-none absolute inset-0 opacity-20 blur-sm">
              <AnimeBackdropImage
                extraCandidates={[poster]}
                alt=""
                disablePortraitLayer
              />
            </div>
          )}
          <div className="relative z-10 max-w-sm space-y-4">
            <p className="text-sm text-slate-200 leading-relaxed">{playerError}</p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              {dubUnavailable && audioTrack === 'dub' && onSwitchToSub && (
                <button
                  type="button"
                  onClick={onSwitchToSub}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  <span>Watch Japanese (Sub)</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleManualRetry}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white transition-colors cursor-pointer ${
                  dubUnavailable && audioTrack === 'dub' && onSwitchToSub
                    ? 'bg-white/10 hover:bg-white/20 border border-white/15'
                    : 'bg-madder-600 hover:bg-madder-500'
                }`}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
              {isAdmin && onManageSource && (
                <button
                  type="button"
                  onClick={onManageSource}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-transparent border border-emerald-400/20 hover:border-white/30 text-xs font-semibold text-emerald-300 transition-colors cursor-pointer"
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span>Manage Source</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Standalone Custom Controls (only when WatchPage external controls aren't used) */}
      {controlsMode === 'custom' && !playerError && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-4 pt-10 pb-3 transition-opacity duration-300 ${
            localControlsVisible || !localPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="mb-3 flex items-center gap-3">
            {localCssRotated ? (
              <div
                role="slider"
                aria-label="Seek timeline"
                aria-valuemin={0}
                aria-valuemax={Math.round(localDuration || 1)}
                aria-valuenow={Math.round(displayedLocalTime)}
                tabIndex={0}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  isLocalScrubbingRef.current = true;
                  setIsLocalScrubbing(true);
                  seekLocalFromPointer(e.clientX, e.clientY, e.currentTarget, false);
                }}
                onPointerMove={(e) => {
                  if (!isLocalScrubbingRef.current) return;
                  seekLocalFromPointer(e.clientX, e.clientY, e.currentTarget, false);
                }}
                onPointerUp={(e) => {
                  e.currentTarget.releasePointerCapture?.(e.pointerId);
                  if (isLocalScrubbingRef.current) {
                    isLocalScrubbingRef.current = false;
                    setIsLocalScrubbing(false);
                    seekLocalFromPointer(e.clientX, e.clientY, e.currentTarget, true);
                  }
                }}
                onPointerCancel={() => {
                  isLocalScrubbingRef.current = false;
                  setIsLocalScrubbing(false);
                }}
                className="relative w-full h-5 flex items-center cursor-pointer touch-none"
              >
                <div className="w-full h-1.5 rounded-full bg-white/25 overflow-hidden">
                  <div
                    className="h-full bg-madder-500 rounded-full"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <span
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-madder-400 shadow"
                  style={{ left: `${progressPct}%` }}
                />
              </div>
            ) : (
              <input
                type="range"
                aria-label="Seek timeline"
                min={0}
                max={localDuration || 1}
                step={0.1}
                value={Math.min(displayedLocalTime, localDuration || 1)}
                onPointerDown={() => {
                  isLocalScrubbingRef.current = true;
                  didLocalScrubChangeRef.current = false;
                  localScrubTargetRef.current = localTime;
                  setIsLocalScrubbing(true);
                  setLocalScrubTime(localTime);
                }}
                onChange={(e) => {
                  const t = Number(e.target.value);
                  userInteractedSeekRef.current = true;
                  didLocalScrubChangeRef.current = true;
                  localScrubTargetRef.current = t;
                  setLocalScrubTime(t);
                  setLocalTime(t);
                  if (!isLocalScrubbingRef.current && localVideoRef.current && Number.isFinite(t)) {
                    didLocalScrubChangeRef.current = false;
                    localSeekLockRef.current = {
                      targetSeconds: t,
                      expiresAtMs: Date.now() + 3000,
                    };
                    try {
                      localVideoRef.current.currentTime = t;
                    } catch {
                      // ignore if metadata not yet seekable
                    }
                  }
                }}
                onPointerUp={commitLocalRangeScrub}
                onTouchEnd={commitLocalRangeScrub}
                onBlur={commitLocalRangeScrub}
                style={{
                  background: `linear-gradient(to right, #10B981 ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
                }}
                className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-madder-500"
              />
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label={localPlaying ? 'Pause' : 'Play'}
                onClick={handleCenterPlayClick}
                className="p-1 bg-transparent border-0 text-madder-400 hover:text-madder-300 cursor-pointer"
              >
                {localPlaying ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 fill-current" />
                )}
              </button>
              <button
                type="button"
                aria-label={localMuted ? 'Unmute' : 'Mute'}
                onClick={() => {
                  const v = localVideoRef.current;
                  if (!v) return;
                  v.muted = !v.muted;
                  setLocalMuted(v.muted);
                }}
                className="p-1 bg-transparent border-0 text-slate-200 hover:text-white cursor-pointer"
              >
                {localMuted || localVolume === 0 ? (
                  <VolumeX className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.05}
                value={localMuted ? 0 : localVolume}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setLocalVolume(val);
                  setLocalMuted(val === 0);
                  if (localVideoRef.current) {
                    localVideoRef.current.volume = val;
                    localVideoRef.current.muted = val === 0;
                  }
                }}
                className="w-20 h-1 accent-madder-500 cursor-pointer"
              />
              <span className="text-xs font-mono tabular-nums text-slate-200">
                {formatTime(localTime)} / {formatTime(localDuration)}
              </span>
            </div>

            <div className="flex items-center gap-3">
              {proxiedSubtitles.length > 0 && (
                <div className="inline-flex items-center gap-1">
                  <Subtitles className="w-3.5 h-3.5 text-slate-300" />
                  <select
                    aria-label="Subtitles"
                    value={localSubtitleIndex}
                    onChange={(e) => setLocalSubtitleIndex(Number(e.target.value))}
                    className="bg-transparent border-0 p-0 text-xs text-white focus:outline-none cursor-pointer"
                  >
                    <option value={-1} className="bg-[#121B16]">Off</option>
                    {proxiedSubtitles.map((sub, idx) => (
                      <option key={sub.id} value={idx} className="bg-[#121B16]">
                        {sub.lang}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {qualityOptions.length > 0 && (
                <div className="inline-flex items-center gap-1">
                  <Settings className="w-3.5 h-3.5 text-slate-300" />
                  <select
                    aria-label="Video Quality"
                    value={
                      selectedQualityIndex >= 0
                        ? selectedQualityIndex
                        : (qualityOptions[0]?.levelIndex ?? 0)
                    }
                    onChange={(e) => {
                      const idx = Number(e.target.value);
                      setSelectedQualityIndex(idx);
                      if (hlsRef.current) hlsRef.current.currentLevel = idx;
                    }}
                    className="bg-transparent border-0 p-0 text-xs font-mono text-white focus:outline-none cursor-pointer"
                  >
                    {qualityOptions.map((opt) => (
                      <option key={opt.label} value={opt.levelIndex} className="bg-[#121B16]">
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <button
                type="button"
                aria-label={localFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                onClick={handleLocalFullscreen}
                className="p-1 bg-transparent border-0 text-white hover:text-madder-300 cursor-pointer"
              >
                {localFullscreen ? (
                  <Minimize className="w-4 h-4" />
                ) : (
                  <Maximize className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
