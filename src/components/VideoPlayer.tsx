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
import {
  computeRotatedSeekRatio,
  enterLandscapeFullscreen,
  exitLandscapeFullscreen,
  getFullscreenElement,
  isPortraitViewport,
  isTouchMobileViewport,
  shouldUseCssLandscapeRotation,
  unlockScreenOrientation,
} from '../utils/fullscreenLandscape';
import { mapHlsLevelsToQualityOptions } from '../utils/videoQualityLogic';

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
  error?: string;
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
  controlsMode?: 'custom' | 'external';
  fillContainer?: boolean;
  externalVideoRef?: React.RefObject<HTMLVideoElement | null>;
  initialPositionSeconds?: number;
  videoBrightness?: number;
  disableInternalClick?: boolean;
  autoPlay?: boolean;
  isAdmin?: boolean;
  onManageSource?: () => void;
  onTogglePlay?: () => void;
  onSurfaceTap?: (isTouch: boolean) => void;
  onAutoplayMutedFallback?: () => void;
  onQualityLevelsChange?: (levels: QualityLevelOption[]) => void;
  onSubtitleCueChange?: (text: string) => void;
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
  preferredAudio?: 'sub' | 'dub'
): string {
  let base = `/api/proxy?url=${encodeURIComponent(targetUrl)}`;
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
  if (!Array.isArray(tracks) || tracks.length <= 1) return;
  const matchIndex = tracks.findIndex((t) => {
    const lang = String(t.lang || '').toLowerCase().trim();
    const name = String(t.name || '').toLowerCase().trim();
    if (wantedAudio === 'dub') {
      return (
        lang === 'en' ||
        lang === 'eng' ||
        lang.startsWith('en-') ||
        name.includes('english') ||
        name === 'eng' ||
        name.includes('dub')
      );
    }
    return (
      lang === 'ja' ||
      lang === 'jpn' ||
      lang === 'jap' ||
      name.includes('japanese') ||
      name.includes('original')
    );
  });
  if (matchIndex !== -1 && hls.audioTrack !== matchIndex) {
    hls.audioTrack = matchIndex;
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

function matchSubtitleIndex(
  tracks: Array<{ lang: string }>,
  wanted: 'off' | 'en' | 'ja' | 'es'
): number {
  if (wanted === 'off' || tracks.length === 0) return -1;
  const matchers: Record<'en' | 'ja' | 'es', RegExp[]> = {
    en: [/full\s*subtitles/i, /\benglish\b/i, /\beng\b/i, /^en$/i],
    ja: [/\bjapanese\b/i, /\bjpn\b/i, /^ja$/i],
    es: [/\bspanish\b/i, /\bespa[nñ]ol\b/i, /\bspa\b/i, /^es$/i],
  };
  const patterns = matchers[wanted];
  for (const rx of patterns) {
    const idx = tracks.findIndex(
      (t) => rx.test(t.lang) && !/forced|signs\s*&\s*songs/i.test(t.lang)
    );
    if (idx !== -1) return idx;
  }
  for (const rx of patterns) {
    const idx = tracks.findIndex((t) => rx.test(t.lang));
    if (idx !== -1) return idx;
  }
  return wanted === 'en' ? 0 : -1;
}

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
  controlsMode = 'custom',
  fillContainer = false,
  externalVideoRef,
  initialPositionSeconds = 0,
  videoBrightness = 1,
  disableInternalClick = false,
  autoPlay = true,
  isAdmin = false,
  onManageSource,
  onTogglePlay,
  onSurfaceTap,
  onAutoplayMutedFallback,
  onQualityLevelsChange,
  onSubtitleCueChange,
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
  const lastPointerTypeRef = useRef<string>('mouse');
  const retryCountsRef = useRef<{ network: number; media: number }>({ network: 0, media: 0 });
  const initialSeekDoneRef = useRef<string | null>(null);
  const failedProvidersRef = useRef<string[]>([]);
  const initialPositionRef = useRef<number>(initialPositionSeconds);
  initialPositionRef.current = initialPositionSeconds;
  const autoPlayRef = useRef<boolean>(autoPlay);
  autoPlayRef.current = autoPlay;
  const autoPlayAttemptedKeyRef = useRef<string | null>(null);
  const onAutoplayMutedFallbackRef = useRef(onAutoplayMutedFallback);
  onAutoplayMutedFallbackRef.current = onAutoplayMutedFallback;
  const onQualityLevelsChangeRef = useRef(onQualityLevelsChange);
  onQualityLevelsChangeRef.current = onQualityLevelsChange;
  const onSubtitleCueChangeRef = useRef(onSubtitleCueChange);
  onSubtitleCueChangeRef.current = onSubtitleCueChange;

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
  const [streamData, setStreamData] = useState<StreamApiResponse | null>(null);
  const [offlineRecord, setOfflineRecord] = useState<OfflineEpisodeRecord | null>(null);
  const [offlineSubtitleUrls, setOfflineSubtitleUrls] = useState<
    Array<{ id: string; lang: string; src: string }>
  >([]);
  const [sourceIndex, setSourceIndex] = useState(0);

  const [qualityOptions, setQualityOptions] = useState<QualityLevelOption[]>([]);
  const [selectedQualityIndex, setSelectedQualityIndex] = useState<number>(-1);
  const [localPlaying, setLocalPlaying] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const [isLocalScrubbing, setIsLocalScrubbing] = useState(false);
  const [localScrubTime, setLocalScrubTime] = useState(0);
  const [localVolume, setLocalVolume] = useState(0.85);
  const [localMuted, setLocalMuted] = useState(false);
  const [mutedByAutoplay, setMutedByAutoplay] = useState(false);
  const [localFullscreen, setLocalFullscreen] = useState(false);
  const [localPseudoFullscreen, setLocalPseudoFullscreen] = useState(false);
  const [localCssRotated, setLocalCssRotated] = useState(false);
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
    setExcludedProviders([]);
    setSourceIndex(0);
    setStreamData(null);
    initialSeekDoneRef.current = null;
    autoPlayAttemptedKeyRef.current = null;
    setMutedByAutoplay(false);
    onSubtitleCueChangeRef.current?.('');
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    const video = localVideoRef.current;
    if (video && initialPositionRef.current <= 1) {
      try {
        video.currentTime = 0;
      } catch {
        // ignore if media not yet initialized
      }
    }
  }, [animeTitle, episodeId, seasonNumber, episodeNumber, audioTrack]);

  // Fetch stream metadata silently — preferring local IndexedDB cache when saved offline
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoadingStream(true);
    setPlayerError(null);
    setOfflineRecord(null);
    setStreamData(null);
    setQualityOptions([]);
    setSelectedQualityIndex(-1);
    onQualityLevelsChangeRef.current?.([]);

    const run = async () => {
      // 1) Check browser-local IndexedDB cache first (zero network & zero Firestore calls)
      if (animeSlug) {
        try {
          const saved = await getOfflineEpisode(animeSlug, episodeId, audioTrack);
          if (!cancelled && saved) {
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
        if (!cancelled) {
          setStreamData(null);
          setPlayerError(
            'You are offline and this episode has not been saved to this device yet.'
          );
          setLoadingStream(false);
        }
        return;
      }

      // 2) Online multi-provider streaming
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

      try {
        const res = await fetch(`/api/stream?${params.toString()}`, { signal: controller.signal });
        const data = (await res.json()) as StreamApiResponse;
        if (!res.ok || !data.sources || data.sources.length === 0) {
          throw new Error('Unable to load video right now.');
        }
        if (controller.signal.aborted || cancelled) return;
        setStreamData(data);
        setSourceIndex(0);
        setLocalSubtitleIndex(data.subtitles?.length ? 0 : -1);
      } catch {
        if (controller.signal.aborted || cancelled) return;
        setStreamData(null);
        setPlayerError('Video playback is temporarily unavailable. Please try again.');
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
    excludedProviders,
    reloadNonce,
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
      src: URL.createObjectURL(new Blob([sub.vttText], { type: 'text/vtt' })),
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
    return buildProxiedUrl(activeSource.url, streamData.headers?.Referer, audioTrack);
  }, [activeSource, streamData, audioTrack]);

  const proxiedSubtitles = useMemo(() => {
    if (offlineRecord) return offlineSubtitleUrls;
    if (!streamData?.subtitles?.length) return [];
    const referer = streamData.headers?.Referer;
    return streamData.subtitles.map((sub, idx) => ({
      id: `${sub.lang}-${idx}`,
      lang: sub.lang,
      src: buildProxiedUrl(sub.url, referer),
    }));
  }, [offlineRecord, offlineSubtitleUrls, streamData]);

  const triggerSilentFailover = useCallback(() => {
    if (streamData && sourceIndex + 1 < streamData.sources.length) {
      setSourceIndex((idx) => idx + 1);
      return;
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

    setLoadingStream(false);
    setPlayerError('Video playback is temporarily unavailable. Please try again.');
  }, [streamData, sourceIndex]);

  // Attach offline IndexedDB playback (HLS segments or direct MP4) when offlineRecord is loaded
  useEffect(() => {
    const video = localVideoRef.current;
    if (!video || !offlineRecord) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    setPlayerError(null);
    setLoadingStream(true);

    const applyInitialPosition = () => {
      if (initialSeekDoneRef.current === episodeId) return;
      const targetPos = initialPositionRef.current;
      if (targetPos <= 1) return;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        if (targetPos < video.duration - 1) {
          try {
            video.currentTime = targetPos;
          } catch {
            return;
          }
        }
        initialSeekDoneRef.current = episodeId;
      }
    };

    if (offlineRecord.isHls && Hls.isSupported()) {
      const OfflineLoader = createIndexedDBHlsLoaderClass(offlineRecord);
      const hls = new Hls({
        loader: OfflineLoader as any,
        enableWorker: false,
        lowLatencyMode: false,
        startPosition: initialPositionRef.current > 1 ? initialPositionRef.current : -1,
        startFragPrefetch: true,
        backBufferLength: 60,
        maxBufferLength: 45,
        maxMaxBufferLength: 90,
        nudgeMaxRetry: 5,
      });
      hlsRef.current = hls;

      const offlinePlayKey = `offline:${offlineRecord.id}`;

      const tryPlayOffline = () => {
        applyInitialPosition();
        attemptAutoPlay(video, offlinePlayKey);
      };

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setLoadingStream(false);
        const label = offlineRecord.quality || 'Offline';
        const height = Number(label.replace(/[^0-9]/g, '')) || 720;
        const offlineOpts: QualityLevelOption[] = [{ label, levelIndex: 0, height }];
        setQualityOptions(offlineOpts);
        onQualityLevelsChangeRef.current?.(offlineOpts);
        tryPlayOffline();
      });

      hls.on(Hls.Events.LEVEL_LOADED, () => {
        applyInitialPosition();
      });

      video.addEventListener('loadedmetadata', tryPlayOffline);
      video.addEventListener('canplay', tryPlayOffline);

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        hls.destroy();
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
        video.removeEventListener('loadedmetadata', tryPlayOffline);
        video.removeEventListener('canplay', tryPlayOffline);
        hls.destroy();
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
  }, [offlineRecord, episodeId, attemptAutoPlay]);

  // Attach online hls.js or native playback
  useEffect(() => {
    const video = localVideoRef.current;
    if (offlineRecord || !video || !proxiedStreamUrl || !activeSource) {
      return;
    }

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    retryCountsRef.current = { network: 0, media: 0 };
    setPlayerError(null);
    setLoadingStream(true);

    const isHls = activeSource.isM3U8 || activeSource.url.includes('.m3u8');

    const seekKey = `${episodeId}::${audioTrack}`;

    const applyInitialPosition = () => {
      if (initialSeekDoneRef.current === seekKey) return;
      const targetPos = initialPositionRef.current;
      if (targetPos <= 1) {
        if (video.currentTime > 1) {
          try {
            video.currentTime = 0;
          } catch {
            return;
          }
        }
        initialSeekDoneRef.current = seekKey;
        return;
      }
      if (Number.isFinite(video.duration) && video.duration > 0) {
        if (targetPos < video.duration - 1) {
          try {
            video.currentTime = targetPos;
          } catch {
            return;
          }
        }
        initialSeekDoneRef.current = seekKey;
      }
    };

    const onlinePlayKey = `online:${episodeId}::${audioTrack}::${proxiedStreamUrl}`;

    if (isHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        startPosition: initialPositionRef.current > 1 ? initialPositionRef.current : 0,
        startFragPrefetch: true,
        backBufferLength: 60,
        maxBufferLength: 45,
        maxMaxBufferLength: 90,
        nudgeMaxRetry: 5,
      });
      hlsRef.current = hls;

      const tryPlayOnlineHls = () => {
        applyInitialPosition();
        attemptAutoPlay(video, onlinePlayKey);
      };

      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        setLoadingStream(false);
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

        const targetQualityLabel =
          preferredQuality && preferredQuality !== 'auto' ? preferredQuality : '720p';
        const initialMatch =
          mapped.find((opt) => opt.label.toLowerCase() === targetQualityLabel.toLowerCase()) ||
          mapped[0];
        const startLevel = initialMatch ? initialMatch.levelIndex : -1;
        setSelectedQualityIndex(startLevel);
        if (startLevel >= 0) {
          hls.currentLevel = startLevel;
        }
        selectHlsAudioTrack(hls, audioTrack);
        tryPlayOnlineHls();
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        selectHlsAudioTrack(hls, audioTrack);
      });

      hls.on(Hls.Events.LEVEL_LOADED, () => {
        selectHlsAudioTrack(hls, audioTrack);
        applyInitialPosition();
      });

      video.addEventListener('loadedmetadata', tryPlayOnlineHls);
      video.addEventListener('canplay', tryPlayOnlineHls);

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && retryCountsRef.current.network < 1) {
          retryCountsRef.current.network += 1;
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && retryCountsRef.current.media < 1) {
          retryCountsRef.current.media += 1;
          hls.recoverMediaError();
          return;
        }

        hls.destroy();
        if (hlsRef.current === hls) {
          hlsRef.current = null;
        }
        triggerSilentFailover();
      });

      hls.loadSource(proxiedStreamUrl);
      hls.attachMedia(video);

      return () => {
        video.removeEventListener('loadedmetadata', tryPlayOnlineHls);
        video.removeEventListener('canplay', tryPlayOnlineHls);
        hls.destroy();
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
      setLoadingStream(false);
      if (video.videoHeight > 0) {
        const mapped = mapHlsLevelsToQualityOptions([{ height: video.videoHeight }]);
        setQualityOptions(mapped);
        onQualityLevelsChangeRef.current?.(mapped);
      }
      applyInitialPosition();
      attemptAutoPlay(video, onlinePlayKey);
    };
    const onNativeCanPlay = () => {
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
      video.removeAttribute('src');
      video.load();
    };
  }, [offlineRecord, proxiedStreamUrl, activeSource, episodeId, audioTrack, triggerSilentFailover, attemptAutoPlay]);

  // Apply late-hydrated Continue Watching timestamp (e.g. after Firestore watchHistory loads)
  useEffect(() => {
    const video = localVideoRef.current;
    if (!video || initialSeekDoneRef.current === episodeId) return;
    if (!Number.isFinite(initialPositionSeconds) || initialPositionSeconds <= 1) return;

    const tryLateResume = () => {
      if (initialSeekDoneRef.current === episodeId) return;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        if (video.currentTime < 3 && initialPositionSeconds < video.duration - 1) {
          try {
            video.currentTime = initialPositionSeconds;
          } catch {
            return;
          }
        }
        initialSeekDoneRef.current = episodeId;
      }
    };

    if (video.readyState >= 1) {
      tryLateResume();
    }
    video.addEventListener('loadedmetadata', tryLateResume);
    video.addEventListener('canplay', tryLateResume);
    return () => {
      video.removeEventListener('loadedmetadata', tryLateResume);
      video.removeEventListener('canplay', tryLateResume);
    };
  }, [initialPositionSeconds, episodeId]);

  // Sync preferredQuality changes from parent or custom selector without resetting playback position
  useEffect(() => {
    const hls = hlsRef.current;
    const video = localVideoRef.current;
    if (!hls) return;

    const savedTime = video && Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const wasPlaying = video ? !video.paused : false;

    const restorePositionIfNeeded = () => {
      if (!video || savedTime <= 1) return;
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

    const targetQualityLabel =
      preferredQuality && preferredQuality !== 'auto' ? preferredQuality : '720p';
    const matched =
      qualityOptions.find(
        (opt) => opt.label.toLowerCase() === targetQualityLabel.toLowerCase()
      ) || qualityOptions[0];
    if (matched && hls.currentLevel !== matched.levelIndex) {
      hls.currentLevel = matched.levelIndex;
      setSelectedQualityIndex(matched.levelIndex);
      restorePositionIfNeeded();
    }
  }, [preferredQuality, qualityOptions]);

  // Sync subtitle <track> selection & forward active cues when using external overlay
  useEffect(() => {
    const video = localVideoRef.current;
    if (!video) return;

    const targetIndex =
      controlsMode === 'external'
        ? matchSubtitleIndex(proxiedSubtitles, subtitleLang)
        : localSubtitleIndex;

    const tracks = video.textTracks;
    const cleanups: Array<() => void> = [];

    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      if (i === targetIndex) {
        const forwardCue = onSubtitleCueChangeRef.current;
        track.mode = forwardCue ? 'hidden' : 'showing';
        if (forwardCue) {
          const updateCue = () => {
            const active = track.activeCues;
            if (!active || active.length === 0) {
              onSubtitleCueChangeRef.current?.('');
              return;
            }
            const lines: string[] = [];
            for (let c = 0; c < active.length; c += 1) {
              const cue = active[c] as VTTCue;
              if (cue?.text) {
                lines.push(cue.text.replace(/<[^>]+>/g, '').trim());
              }
            }
            onSubtitleCueChangeRef.current?.(lines.filter(Boolean).join('\n'));
          };
          updateCue();
          track.addEventListener('cuechange', updateCue);
          cleanups.push(() => track.removeEventListener('cuechange', updateCue));
        }
      } else {
        track.mode = 'disabled';
      }
    }

    if (targetIndex === -1) {
      onSubtitleCueChangeRef.current?.('');
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [controlsMode, subtitleLang, localSubtitleIndex, proxiedSubtitles]);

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
      const nativeFs = Boolean(getFullscreenElement());
      const active = nativeFs || localPseudoFullscreen;
      setLocalFullscreen(active);
      if (!active) {
        localOrientationLockedRef.current = false;
        setLocalCssRotated(false);
        unlockScreenOrientation();
        return;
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

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && localPseudoFullscreen) {
        setLocalPseudoFullscreen(false);
        setLocalFullscreen(false);
        setLocalCssRotated(false);
        localOrientationLockedRef.current = false;
        void exitLandscapeFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', syncOrientationAndFullscreen);
    document.addEventListener('webkitfullscreenchange', syncOrientationAndFullscreen);
    window.addEventListener('resize', syncOrientationAndFullscreen);
    window.addEventListener('orientationchange', syncOrientationAndFullscreen);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('fullscreenchange', syncOrientationAndFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncOrientationAndFullscreen);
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
    }
  };

  const handleManualRetry = () => {
    failedProvidersRef.current = [];
    setExcludedProviders([]);
    setSourceIndex(0);
    setReloadNonce((n) => n + 1);
  };

  const handleLocalFullscreen = async () => {
    const el = wrapperRef.current;
    if (!el) return;
    if (!localFullscreen && !getFullscreenElement()) {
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
      await exitLandscapeFullscreen();
      revealLocalControls();
    }
  };

  const seekLocalFromPointer = (clientX: number, clientY: number, targetEl: HTMLElement) => {
    if (localDuration <= 0) return;
    const rect = targetEl.getBoundingClientRect();
    const ratio = computeRotatedSeekRatio({
      clientX,
      clientY,
      rect,
      isCssRotated: localCssRotated,
    });
    const nextTime = Math.max(0, Math.min(localDuration, ratio * localDuration));
    setLocalScrubTime(nextTime);
    setLocalTime(nextTime);
    if (localVideoRef.current && Number.isFinite(nextTime)) {
      try {
        localVideoRef.current.currentTime = nextTime;
      } catch {
        // Ignore seek error while stream metadata is still loading
      }
    }
  };

  const displayedLocalTime = isLocalScrubbing ? localScrubTime : localTime;
  const progressPct =
    localDuration > 0 ? Math.min(100, (displayedLocalTime / localDuration) * 100) : 0;

  const hideCursor =
    controlsMode === 'custom' && localFullscreen && localPlaying && !localControlsVisible;

  const wrapperClassName = localPseudoFullscreen
    ? 'fixed inset-0 z-[100] w-screen h-[100dvh] bg-black overflow-hidden select-none'
    : fillContainer || localFullscreen
      ? 'relative w-full h-full bg-black overflow-hidden select-none'
      : 'relative w-full aspect-video bg-black overflow-hidden select-none';

  const stageStyle: React.CSSProperties | undefined = localCssRotated
    ? {
        position: 'fixed',
        top: '50%',
        left: '50%',
        width: '100dvh',
        height: '100dvw',
        transform: 'translate(-50%, -50%) rotate(90deg)',
        transformOrigin: 'center center',
      }
    : undefined;

  return (
    <div
      ref={wrapperRef}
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
        className={localCssRotated ? 'bg-black overflow-hidden' : 'relative w-full h-full bg-black'}
      >
      <video
        ref={setCombinedVideoRef}
        poster={poster}
        playsInline
        crossOrigin="anonymous"
        style={videoBrightness !== 1 ? { filter: `brightness(${videoBrightness})` } : undefined}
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
          if (!isLocalScrubbing) {
            setLocalTime(e.currentTarget.currentTime);
          }
          onTimeUpdate?.(e);
        }}
        onPlay={(e) => {
          setLocalPlaying(true);
          onPlay?.(e);
        }}
        onPause={(e) => {
          setLocalPlaying(false);
          onPause?.(e);
        }}
        onSeeked={(e) => {
          setLocalTime(e.currentTarget.currentTime);
          onSeeked?.(e);
        }}
        onEnded={(e) => {
          setLocalPlaying(false);
          onEnded?.(e);
        }}
        className="w-full h-full object-contain bg-black cursor-pointer"
      >
        {proxiedSubtitles.map((sub, idx) => (
          <track
            key={sub.id}
            kind="subtitles"
            label={sub.lang}
            srcLang={sub.lang.slice(0, 2).toLowerCase()}
            src={sub.src}
            default={idx === 0}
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

      {/* Centered Play Button when paused and ready */}
      {!loadingStream && !playerError && !localPlaying && (
        disableInternalClick ? (
          <button
            type="button"
            aria-label="Play video"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              handleCenterPlayClick();
            }}
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-madder-600/90 hover:bg-madder-500 text-white flex items-center justify-center shadow-2xl transition-transform hover:scale-105 cursor-pointer border-0"
          >
            <Play className="w-7 h-7 sm:w-8 sm:h-8 fill-current ml-1" />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Play video"
            onClick={handleCenterPlayClick}
            className="absolute inset-0 z-10 flex items-center justify-center bg-black/25 hover:bg-black/35 transition-colors cursor-pointer border-0"
          >
            <span className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-madder-600/90 hover:bg-madder-500 text-white flex items-center justify-center shadow-2xl transition-transform hover:scale-105">
              <Play className="w-7 h-7 sm:w-8 sm:h-8 fill-current ml-1" />
            </span>
          </button>
        )
      )}

      {/* Minimal Loading State */}
      {loadingStream && !playerError && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0A0F0D]/85 pointer-events-none">
          {poster && (
            <img
              src={poster}
              alt=""
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-20 blur-sm"
            />
          )}
          <Loader2 className="relative z-10 w-10 h-10 text-madder-500 animate-spin" />
        </div>
      )}

      {/* Clean Fallback Error Overlay */}
      {playerError && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#0A0F0D]/95 p-6 text-center">
          {poster && (
            <img
              src={poster}
              alt=""
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-15 blur-sm pointer-events-none"
            />
          )}
          <div className="relative z-10 max-w-sm space-y-4">
            <p className="text-sm text-slate-200 leading-relaxed">{playerError}</p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleManualRetry}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white transition-colors cursor-pointer"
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
                  setIsLocalScrubbing(true);
                  seekLocalFromPointer(e.clientX, e.clientY, e.currentTarget);
                }}
                onPointerMove={(e) => {
                  if (!isLocalScrubbing) return;
                  seekLocalFromPointer(e.clientX, e.clientY, e.currentTarget);
                }}
                onPointerUp={(e) => {
                  e.currentTarget.releasePointerCapture?.(e.pointerId);
                  setIsLocalScrubbing(false);
                }}
                onPointerCancel={() => setIsLocalScrubbing(false)}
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
                  setIsLocalScrubbing(true);
                  setLocalScrubTime(localTime);
                }}
                onChange={(e) => {
                  const t = Number(e.target.value);
                  setLocalScrubTime(t);
                  setLocalTime(t);
                  if (localVideoRef.current && Number.isFinite(t)) {
                    try {
                      localVideoRef.current.currentTime = t;
                    } catch {
                      // ignore if metadata not yet seekable
                    }
                  }
                }}
                onPointerUp={() => setIsLocalScrubbing(false)}
                onBlur={() => setIsLocalScrubbing(false)}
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
