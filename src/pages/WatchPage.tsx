import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  Check,
  ChevronRight,
  Download,
  FastForward,
  Home,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  Rewind,
  RotateCcw,
  Search,
  Settings,
  Shield,
  SkipBack,
  SkipForward,
  Subtitles,
  Sun,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import {
  buildEpisodeRanges,
  estimateEpisodeDownloadBytes,
  filterRealEpisodes,
  formatMbSize,
} from '../utils/batchDownloadLogic';
import { getCachedProbedEpisodeSize, probeRealEpisodeSize } from '../lib/streamSizeProbe';
import { VideoPlayer, type QualityLevelOption } from '../components/VideoPlayer';
import { WatchPartyPanel, type PartyConnectionStatus } from '../components/WatchPartyPanel';
import { HorizontalRail } from '../components/HorizontalRail';
import { AnimeCastSection } from '../components/AnimeCastSection';
import { AnimeBackdropImage } from '../components/AnimeBackdropImage';
import { pickNonAiImageUrl, sanitizeRealImageUrl } from '../utils/animeImageLogic';
import { useRelatedAnime } from '../hooks/useRelatedAnime';
import { downloadEpisodeVideo } from '../utils/episodeDownloader';
import { resolveNetworkAdaptiveQuality } from '../utils/adaptiveNetworkDownloader';
import { prefetchStreamResponse } from '../utils/instantPlaybackLogic';
import { resolveStreamApiOrigins } from '../utils/streamFallbackLogic';
import {
  GUEST_WATCH_CUTOFF_SECONDS,
  buildOfflineEpisodeKey,
  shouldRequireGuestWatchSignIn,
} from '../utils/offlineManifestLogic';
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
import {
  getWatchPartyFromFirestore,
  postWatchPartyMessageToFirestore,
  recordUserDailyAllowanceEpisode,
  subscribeUserDailyAllowance,
  subscribeWatchPartyMessages,
  subscribeWatchPartyRoom,
  syncWatchPartyRoomToFirestore,
} from '../lib/firestoreService';
import {
  getAvailableMp4Qualities,
  resolveMp4StreamUrl,
} from '../utils/videoQualityLogic';
import {
  buildDailyEpisodeAllowanceKey,
  DAILY_FREE_EPISODE_LIMIT,
  evaluateEpisodeAllowance,
  formatTimeUntilReset,
  getLagosViewingDayKey,
  getNextLagosResetTimestamp,
} from '../utils/dailyAllowanceLogic';
import type {
  Anime,
  AudioTrack,
  Episode,
  EpisodeStreamSources,
  PartyChatMessage,
  Season,
  SubtitleLang,
  VideoQuality,
  WatchPartyState,
} from '../types/anime';
import {
  findAdjacentEpisodes,
  formatDuration,
  isEpisodeCompleted,
  normalizeEmbedUrl,
} from '../utils/catalogLogic';
import { PLAYER_SHORTCUT_EVENT } from '../hooks/useKeyboardShortcuts';
import {
  appendMessageIdempotent,
  computeProjectedTime,
  generatePartyCode,
  normalizePartyCode,
  sanitizeChatText,
  sanitizeDisplayName,
  shouldCorrectDrift,
} from '../utils/watchPartyLogic';
import {
  accumulateSeekDelta,
  brightnessToPercent,
  computeAdjustedBrightness,
  computeAdjustedVolume,
  computeSwipeSliderFillPercent,
  computeVisualSwipeDeltas,
  DEFAULT_BRIGHTNESS,
  formatSeekBadgeLabel,
  HOLD_PLAYBACK_RATE,
  HOLD_SPEED_DELAY_MS,
  isVerticalSwipeGesture,
  mapSurfaceCoordinates,
  resolveDesktopClickZone,
  resolveEpisodeInitialPosition,
  resolveIncrementalSeekBaseTime,
  resolveMobileSwipeZone,
  resolveSurfaceSingleTapAction,
  resolveTrackSwitchAutoPlay,
  SEEK_ACCUMULATE_WINDOW_MS,
  SEEK_STEP_SECONDS,
  shouldAcceptPlaybackTimeUpdate,
  shouldAdvanceOnEpisodeEnd,
  shouldSeekToInitialPosition,
  type DesktopClickZone,
  type MobileSwipeZone,
  type PendingTrackSwitchPosition,
  type SeekTargetLock,
} from '../utils/playerGestureLogic';
import {
  EMPTY_SKIP_TIMES,
  formatTimestampMmSs,
  isWithinSkipSegment,
  mergeStreamAndApiSkipTimes,
  parseTimestampInput,
  resolveSkipOutroAction,
  shouldShowEndOfSeriesOverlay,
  shouldShowNextEpisodePreview,
  type EpisodeSkipTimes,
} from '../utils/skipTimesLogic';

const clientSkipTimesCache = new Map<string, EpisodeSkipTimes>();
const ALLOWANCE_STORAGE_PREFIX = 'twintails_daily_allowance_v1_';

interface WatchPageProps {
  slug: string;
  episodeId: string;
  returnTo?: string;
  onGoBack?: (fallbackPath: string) => void;
  onNavigate: (path: string) => void;
}

export function WatchPage({ slug, episodeId, returnTo, onGoBack, onNavigate }: WatchPageProps) {
  const { firebaseUser, profile, isAdmin, canAccessAdminConsole, isVerifiedStudent, openSignInGate } = useAuth();
  const {
    catalog,
    getAnimeBySlug,
    fetchOrGetAnimeBySlug,
    enrichAnimeSeasons,
    loadLiveSeasons,
    isLoadingLiveSeasons,
    getEpisodeById,
    videoSourcesMap,
    watchHistory,
    getEpisodeProgress,
    recordPlaybackProgress,
    saveVideoSourceOverride,
    liveSyncState,
    notify,
  } = useLibrary();
  const {
    isOnline,
    isInstalled,
    requirePWAForOffline,
    offlineEpisodes,
    getSavedEpisode,
    getActiveDownload,
    saveEpisodeOffline,
    cancelOfflineDownload,
  } = useOffline();

  const [loadingExternal, setLoadingExternal] = useState(false);
  const [providerConfigured, setProviderConfigured] = useState(false);
  const [resolvedProviderSource, setResolvedProviderSource] =
    useState<EpisodeStreamSources | null>(null);

  const savedOfflineForRoute = useMemo(
    () => getSavedEpisode(slug, episodeId),
    [getSavedEpisode, slug, episodeId]
  );

  const catalogAnime = useMemo(() => getAnimeBySlug(slug), [getAnimeBySlug, slug]);

  // Synthesize strictly-typed Anime object from IndexedDB when watching a saved AniList title offline
  const anime = useMemo<Anime | undefined>(() => {
    if (catalogAnime) return catalogAnime;
    const savedForSlug = offlineEpisodes.filter((e) => e.animeSlug === slug);
    const primary = savedOfflineForRoute || savedForSlug[0];
    if (!primary) return undefined;

    const seasonMap = new Map<number, Episode[]>();
    const list = savedForSlug.length > 0 ? savedForSlug : [primary];
    for (const rec of list) {
      const ep: Episode = {
        id: rec.episodeId,
        seasonNumber: rec.seasonNumber,
        episodeNumber: rec.episodeNumber,
        title: rec.episodeTitle || `Episode ${rec.episodeNumber}`,
        description: 'Saved locally on this device for offline viewing.',
        durationSeconds: 1440,
        thumbnail: sanitizeRealImageUrl(rec.posterImage),
        airedDate: '',
        sources: {
          sourceType: 'unavailable',
          url1080p: '',
          url720p: '',
          url480p: '',
          embedUrl: '',
          licenseNote: 'Offline local cache',
        },
        subtitles: [],
      };
      const existing = seasonMap.get(rec.seasonNumber) || [];
      if (!existing.some((x) => x.id === ep.id)) {
        existing.push(ep);
        seasonMap.set(rec.seasonNumber, existing);
      }
    }

    const seasons: Season[] = Array.from(seasonMap.entries())
      .sort(([a], [b]) => a - b)
      .map(([seasonNumber, episodes]) => ({
        seasonNumber,
        title: `Season ${seasonNumber}`,
        episodes: episodes.sort((a, b) => a.episodeNumber - b.episodeNumber),
      }));

    const slugAlMatch = primary.animeSlug.match(/anilist-(\d+)/i);
    const idAlMatch = primary.animeId.match(/anilist-(\d+)/i);
    const parsedAlId = slugAlMatch
      ? Number(slugAlMatch[1])
      : idAlMatch
      ? Number(idAlMatch[1])
      : undefined;

    return enrichAnimeSeasons({
      id: primary.animeId,
      slug: primary.animeSlug,
      anilistId: parsedAlId && Number.isInteger(parsedAlId) ? parsedAlId : undefined,
      title: primary.animeTitle,
      alternativeTitle: '',
      synopsis: 'Saved locally on this device for offline viewing.',
      genres: [],
      releaseYear: new Date(primary.downloadedAt).getFullYear(),
      studio: 'Saved Offline',
      director: '',
      communityRating: 0,
      ratingCount: 0,
      popularityScore: 0,
      totalSeasons: seasons.length,
      episodeCount: list.length,
      type: 'TV Series',
      airingStatus: 'Finished Airing',
      contentRating: 'PG-13',
      posterImage: sanitizeRealImageUrl(primary.posterImage),
      coverImage: sanitizeRealImageUrl(primary.posterImage),
      fallbackPosterImage: sanitizeRealImageUrl(primary.posterImage) || undefined,
      fallbackCoverImage: sanitizeRealImageUrl(primary.posterImage) || undefined,
      collections: [],
      seasons,
      similarIds: [],
      hasSub: true,
      hasDub: list.some((r) => r.audioTrack === 'dub'),
    });
  }, [catalogAnime, offlineEpisodes, savedOfflineForRoute, slug, enrichAnimeSeasons]);

  const { items: similarAnime, primaryGenre: relatedPrimaryGenre } = useRelatedAnime(anime, 12);

  // Suggest PWA install when explicitly launching offline route while online in browser tab
  useEffect(() => {
    const wantsOffline = new URLSearchParams(window.location.search).get('offline') === '1';
    if (wantsOffline && isOnline && !isInstalled) {
      requirePWAForOffline('Install Sora to watch offline.');
    }
  }, [isOnline, isInstalled, anime?.title, requirePWAForOffline]);

  useEffect(() => {
    if (anime || !isOnline) {
      setLoadingExternal(false);
      return;
    }
    let cancelled = false;
    setLoadingExternal(true);
    void fetchOrGetAnimeBySlug(slug).finally(() => {
      if (!cancelled) setLoadingExternal(false);
    });
    return () => {
      cancelled = true;
    };
  }, [slug, anime, isOnline, fetchOrGetAnimeBySlug]);

  useEffect(() => {
    if (anime && isOnline) {
      void loadLiveSeasons(anime);
    }
  }, [anime?.id, isOnline, loadLiveSeasons]);

  const episode = useMemo(
    () =>
      anime
        ? getEpisodeById(anime, episodeId) || anime.seasons[0]?.episodes[0]
        : undefined,
    [anime, episodeId, getEpisodeById]
  );

  const activeSeasonObj = useMemo(
    () =>
      anime
        ? anime.seasons.find((s) => s.seasonNumber === (episode?.seasonNumber ?? 1)) ||
          anime.seasons[0]
        : undefined,
    [anime, episode?.seasonNumber]
  );

  const videoRef = useRef<HTMLVideoElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const playerStageRef = useRef<HTMLDivElement>(null);
  const hideControlsTimer = useRef<number | null>(null);
  const orientationLockedRef = useRef<boolean>(false);
  const orientationRetryAttemptedRef = useRef<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);
  const isScrubbingRef = useRef<boolean>(false);
  const lastPointerTypeRef = useRef<string>('mouse');
  const lastSavedSecRef = useRef<number>(-1);
  const restoredPositionRef = useRef<string | null>(null);
  const userHasSeekedRef = useRef<boolean>(false);
  const autoPlayNextEpisodeRef = useRef<boolean>(true);
  const isPlayingSavedOfflineRef = useRef<boolean>(false);

  // Gesture & feedback refs
  const holdTimerRef = useRef<number | null>(null);
  const isHoldSpeedActiveRef = useRef<boolean>(false);
  const preHoldRateRef = useRef<number>(1);
  const gestureConsumedRef = useRef<boolean>(false);
  const activePointerIdRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{
    x: number;
    y: number;
    pointerType: string;
    button: number;
    swipeZone: MobileSwipeZone;
    startVolume: number;
    startBrightness: number;
  } | null>(null);
  const activeSwipeZoneRef = useRef<MobileSwipeZone | null>(null);
  const seekFeedbackTimerRef = useRef<number | null>(null);
  const seekAccumulateRef = useRef<number>(0);
  const latestScrubTargetRef = useRef<number>(0);
  const didScrubChangeRef = useRef<boolean>(false);
  const lastUiSecondRef = useRef<number>(-1);
  const pendingIncrementalTargetRef = useRef<number | null>(null);
  const incrementalSeekCommitTimerRef = useRef<number | null>(null);
  const activeSeekLockRef = useRef<SeekTargetLock | null>(null);
  const lockedInitialResumeRef = useRef<{ episodeId: string; seconds: number } | null>(null);
  const remoteSeekSyncTimerRef = useRef<number | null>(null);
  const swipeHudTimerRef = useRef<number | null>(null);
  const swipeHudFadeTimerRef = useRef<number | null>(null);
  const lastTouchTapRef = useRef<{ time: number; zone: DesktopClickZone } | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);

  // Watch Party refs & identity
  const wsRef = useRef<WebSocket | null>(null);
  const isRemoteSyncRef = useRef<boolean>(false);
  const remoteSyncResetTimerRef = useRef<number | null>(null);
  const partyStateRef = useRef<WatchPartyState | null>(null);
  const autoJoinedCodeRef = useRef<string | null>(null);

  const clientId = useMemo(() => {
    try {
      const existing =
        sessionStorage.getItem('anix_party_client_id') ||
        sessionStorage.getItem('kurohana_party_client_id');
      if (existing) return existing;
      const fresh = `ax-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem('anix_party_client_id', fresh);
      return fresh;
    } catch {
      return `ax-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }
  }, []);

  const [partyDisplayName, setPartyDisplayName] = useState<string>(() => {
    try {
      return (
        sessionStorage.getItem('anix_party_name') ||
        sessionStorage.getItem('kurohana_party_name') ||
        profile?.displayName ||
        ''
      );
    } catch {
      return profile?.displayName || '';
    }
  });

  useEffect(() => {
    if (profile?.displayName && !partyDisplayName) {
      setPartyDisplayName(profile.displayName);
    }
  }, [profile?.displayName]);

  const [sidebarTab, setSidebarTab] = useState<'episodes' | 'party'>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('party') ? 'party' : 'episodes';
  });
  const [partyState, setPartyState] = useState<WatchPartyState | null>(null);
  const [partyStatus, setPartyStatus] = useState<PartyConnectionStatus>('disconnected');
  const [partyError, setPartyError] = useState<string | null>(null);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [partyTransport, setPartyTransport] = useState<'websocket' | 'firestore'>('websocket');
  const [firestoreRoomCode, setFirestoreRoomCode] = useState<string | null>(null);
  const lastFirestorePlaybackStampRef = useRef<string>('');

  const partyActorId =
    partyTransport === 'firestore' && firebaseUser ? firebaseUser.uid : clientId;

  useEffect(() => {
    partyStateRef.current = partyState;
  }, [partyState]);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(episode?.durationSeconds || 24);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubTime, setScrubTime] = useState(0);
  const [selectedSidebarSeason, setSelectedSidebarSeason] = useState<number>(
    episode?.seasonNumber || 1
  );
  const [episodeSearch, setEpisodeSearch] = useState('');
  const [episodeSortOrder, setEpisodeSortOrder] = useState<'asc' | 'desc'>('asc');
  const [sidebarRangeIndex, setSidebarRangeIndex] = useState(0);
  const [isDownloadingEpisode, setIsDownloadingEpisode] = useState(false);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [autoplayMutedBanner, setAutoplayMutedBanner] = useState(false);
  const [brightness, setBrightness] = useState(DEFAULT_BRIGHTNESS);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isHoldSpeedActive, setIsHoldSpeedActive] = useState(false);
  const [isDirectBuffering, setIsDirectBuffering] = useState(false);
  const [seekFeedback, setSeekFeedback] = useState<{
    direction: 'left' | 'right';
    totalSeconds: number;
    nonce: number;
  } | null>(null);
  const [swipeHud, setSwipeHud] = useState<{
    kind: MobileSwipeZone;
    percent: number;
  } | null>(null);
  const [swipeHudVisible, setSwipeHudVisible] = useState(false);
  const [shortcutHud, setShortcutHud] = useState<{ label: string; nonce: number } | null>(null);
  const shortcutHudTimerRef = useRef<number | null>(null);
  const lastActiveSubtitleLangRef = useRef<Exclude<SubtitleLang, 'off'>>('en');
  const playerShortcutRef = useRef<(command: string, percent?: number) => void>(() => {});

  const [quality, setQuality] = useState<VideoQuality>(
    profile?.preferredQuality && profile.preferredQuality !== 'auto'
      ? profile.preferredQuality
      : '720p'
  );
  const [streamQuality, setStreamQuality] = useState<string>('720p');
  const [streamQualityOptions, setStreamQualityOptions] = useState<QualityLevelOption[]>([]);
  const [streamSubtitleText, setStreamSubtitleText] = useState<string>('');
  const [audioTrack, setAudioTrack] = useState<AudioTrack>(() => {
    const paramAudio = new URLSearchParams(window.location.search).get('audio');
    if (paramAudio === 'dub' || paramAudio === 'sub') return paramAudio;
    try {
      const saved = localStorage.getItem('anix_preferred_audio');
      if (saved === 'dub' || saved === 'sub') return saved;
    } catch {
      // ignore
    }
    return 'sub';
  });
  const [subtitleLang, setSubtitleLang] = useState<SubtitleLang>('en');
  useEffect(() => {
    if (subtitleLang !== 'off') {
      lastActiveSubtitleLangRef.current = subtitleLang;
    }
  }, [subtitleLang]);
  const [captionMenuOpen, setCaptionMenuOpen] = useState(false);
  const [playerSettingsMenuOpen, setPlayerSettingsMenuOpen] = useState(false);
  const captionMenuContainerRef = useRef<HTMLDivElement>(null);
  const playerSettingsMenuContainerRef = useRef<HTMLDivElement>(null);
  const [captionSize, setCaptionSize] = useState<'sm' | 'md' | 'lg' | 'xl'>(() => {
    try {
      const saved = localStorage.getItem('twintails_caption_size');
      if (saved === 'sm' || saved === 'md' || saved === 'lg' || saved === 'xl') return saved;
    } catch {
      // ignore
    }
    return 'md';
  });
  const [captionColor, setCaptionColor] = useState<'white' | 'yellow' | 'cyan' | 'green'>(() => {
    try {
      const saved = localStorage.getItem('twintails_caption_color');
      if (saved === 'white' || saved === 'yellow' || saved === 'cyan' || saved === 'green') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'white';
  });
  const [captionBackdrop, setCaptionBackdrop] = useState<'outline' | 'dim' | 'solid' | 'none'>(
    () => {
      try {
        const saved = localStorage.getItem('twintails_caption_backdrop');
        if (saved === 'outline' || saved === 'dim' || saved === 'solid' || saved === 'none') {
          return saved;
        }
      } catch {
        // ignore
      }
      return 'outline';
    }
  );
  const [autoNext, setAutoNext] = useState(profile?.autoPlayNext ?? true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [cssLandscapeRotated, setCssLandscapeRotated] = useState(false);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth || 360 : 360,
    height: typeof window !== 'undefined' ? window.innerHeight || 640 : 640,
  }));
  const [controlsVisible, setControlsVisible] = useState(true);
  const [nextCountdown, setNextCountdown] = useState<number | null>(null);
  const [nextCardDismissed, setNextCardDismissed] = useState(false);
  const [autoplayCanceled, setAutoplayCanceled] = useState(false);
  const [endCardDismissed, setEndCardDismissed] = useState(false);
  const [episodeEnded, setEpisodeEnded] = useState(false);
  const [videoLoadFailed, setVideoLoadFailed] = useState(false);

  // Automated Intro/Outro Detection & Admin Override State
  const [apiSkipTimes, setApiSkipTimes] = useState<EpisodeSkipTimes>(EMPTY_SKIP_TIMES);
  const [streamSkipTimes, setStreamSkipTimes] = useState<{
    intro?: { start: number; end: number };
    outro?: { start: number; end: number };
  } | null>(null);
  const [realVideoDuration, setRealVideoDuration] = useState<number | null>(null);
  const [adminSkipForm, setAdminSkipForm] = useState({
    introStart: '',
    introEnd: '',
    outroStart: '',
    outroEnd: '',
  });
  const [savingSkipOverride, setSavingSkipOverride] = useState(false);

  // Admin Source Manager Modal State
  const [adminModalOpen, setAdminModalOpen] = useState(false);

  // Close player popovers and admin modal on outside pointerdown or Escape key
  useEffect(() => {
    if (!captionMenuOpen && !playerSettingsMenuOpen && !adminModalOpen) return;
    const handleOutsidePointer = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (captionMenuOpen && !captionMenuContainerRef.current?.contains(target)) {
        setCaptionMenuOpen(false);
      }
      if (playerSettingsMenuOpen && !playerSettingsMenuContainerRef.current?.contains(target)) {
        setPlayerSettingsMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCaptionMenuOpen(false);
        setPlayerSettingsMenuOpen(false);
        setAdminModalOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointer, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [captionMenuOpen, playerSettingsMenuOpen, adminModalOpen]);
  const [adminSourceForm, setAdminSourceForm] = useState<EpisodeStreamSources>({
    sourceType: 'mp4',
    url1080p: '',
    url720p: '',
    url480p: '',
    url360p: '',
    url240p: '',
    embedUrl: '',
    dubUrl1080p: '',
    dubUrl720p: '',
    dubUrl480p: '',
    dubUrl360p: '',
    dubUrl240p: '',
    dubEmbedUrl: '',
    licenseNote: '',
  });
  const [savingSource, setSavingSource] = useState(false);
  const [pendingTrackSwitch, setPendingTrackSwitch] =
    useState<PendingTrackSwitchPosition | null>(null);
  const pendingQualitySwitchRef = useRef<PendingTrackSwitchPosition | null>(null);

  // Daily 10-Episode Free Allowance (8:00 AM Africa/Lagos Reset)
  const isUnlimitedViewer = Boolean(isAdmin || isVerifiedStudent);
  const [allowanceDayKey, setAllowanceDayKey] = useState<string>(() =>
    getLagosViewingDayKey(Date.now())
  );
  const [startedEpisodesToday, setStartedEpisodesToday] = useState<string[]>(() => {
    const dk = getLagosViewingDayKey(Date.now());
    try {
      const raw = localStorage.getItem(`${ALLOWANCE_STORAGE_PREFIX}${dk}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return Array.from(new Set(parsed.map((x) => String(x || '').trim()).filter(Boolean)));
        }
      }
    } catch {
      // ignore
    }
    return [];
  });
  const [nextResetTimestampMs, setNextResetTimestampMs] = useState<number>(() =>
    getNextLagosResetTimestamp(Date.now())
  );

  // Sync viewing day & server-authoritative daily allowance status
  useEffect(() => {
    let cancelled = false;
    const actorParam = firebaseUser?.uid || clientId;
    fetch(`/api/allowance/status?actorId=${encodeURIComponent(actorParam)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            dayKey?: string;
            nextResetMs?: number;
            startedEpisodeKeys?: string[];
          } | null
        ) => {
          if (cancelled || !data) return;
          const serverDay = data.dayKey || getLagosViewingDayKey(Date.now());
          setAllowanceDayKey(serverDay);
          if (typeof data.nextResetMs === 'number' && data.nextResetMs > 0) {
            setNextResetTimestampMs(data.nextResetMs);
          }
          if (Array.isArray(data.startedEpisodeKeys)) {
            setStartedEpisodesToday((prev) => {
              const merged = Array.from(
                new Set([...prev, ...data.startedEpisodeKeys!.map((k) => String(k || '').trim())])
              ).filter(Boolean);
              if (merged.length === prev.length && merged.every((k, i) => k === prev[i])) {
                return prev;
              }
              try {
                localStorage.setItem(
                  `${ALLOWANCE_STORAGE_PREFIX}${serverDay}`,
                  JSON.stringify(merged)
                );
              } catch {
                // ignore
              }
              return merged;
            });
          }
        }
      )
      .catch(() => {
        // fallback to local Africa/Lagos calculation when offline
      });
    return () => {
      cancelled = true;
    };
  }, [firebaseUser?.uid, clientId, slug, episodeId]);

  // Subscribe to Firestore dailyAllowance document for signed-in users across tabs/devices
  useEffect(() => {
    if (!firebaseUser || !isOnline || isUnlimitedViewer) return;
    const unsub = subscribeUserDailyAllowance(
      firebaseUser.uid,
      allowanceDayKey,
      (remoteKeys) => {
        setStartedEpisodesToday((prev) => {
          const merged = Array.from(new Set([...prev, ...remoteKeys])).filter(Boolean);
          if (merged.length === prev.length && merged.every((k, i) => k === prev[i])) {
            return prev;
          }
          try {
            localStorage.setItem(
              `${ALLOWANCE_STORAGE_PREFIX}${allowanceDayKey}`,
              JSON.stringify(merged)
            );
          } catch {
            // ignore
          }
          return merged;
        });
      },
      () => {
        // ignore transient offline errors
      }
    );
    return () => unsub();
  }, [firebaseUser, allowanceDayKey, isOnline, isUnlimitedViewer]);

  // Periodically check if 8:00 AM Africa/Lagos reset threshold has been crossed while tab is open
  useEffect(() => {
    const timer = window.setInterval(() => {
      const currentDayKey = getLagosViewingDayKey(Date.now());
      if (currentDayKey !== allowanceDayKey) {
        setAllowanceDayKey(currentDayKey);
        setStartedEpisodesToday([]);
        setNextResetTimestampMs(getNextLagosResetTimestamp(Date.now()));
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [allowanceDayKey]);

  const currentEpisodeAllowanceKey = useMemo(
    () => (anime && episode ? buildDailyEpisodeAllowanceKey(anime.slug, episode.id) : ''),
    [anime, episode]
  );

  const allowanceEvaluation = useMemo(
    () =>
      evaluateEpisodeAllowance({
        startedEpisodeKeys: startedEpisodesToday,
        targetEpisodeKey: currentEpisodeAllowanceKey,
        isUnlimited: isUnlimitedViewer,
        maxAllowance: DAILY_FREE_EPISODE_LIMIT,
      }),
    [startedEpisodesToday, currentEpisodeAllowanceKey, isUnlimitedViewer]
  );

  const lastConsumedSyncKeyRef = useRef<string>('');

  // Consume 1 daily episode allowance slot as soon as an allowed episode is opened/started
  useEffect(() => {
    if (!anime || !episode || !currentEpisodeAllowanceKey) return;
    if (!allowanceEvaluation.allowed) return;

    if (allowanceEvaluation.newlyConsumed) {
      const updated = allowanceEvaluation.updatedStartedEpisodeKeys;
      setStartedEpisodesToday((prev) => {
        if (updated.length === prev.length && updated.every((k, i) => k === prev[i])) {
          return prev;
        }
        return updated;
      });
      try {
        localStorage.setItem(
          `${ALLOWANCE_STORAGE_PREFIX}${allowanceDayKey}`,
          JSON.stringify(updated)
        );
      } catch {
        // ignore
      }
      if (firebaseUser && isOnline) {
        void recordUserDailyAllowanceEpisode(firebaseUser.uid, allowanceDayKey, updated);
      }
    }

    // Sync consumption with server-authoritative ledger once per actor/day/episode
    const actorParam = firebaseUser?.uid || clientId;
    const syncKey = `${actorParam}__${allowanceDayKey}__${currentEpisodeAllowanceKey}`;
    if (lastConsumedSyncKeyRef.current === syncKey) return;
    lastConsumedSyncKeyRef.current = syncKey;

    void fetch('/api/allowance/consume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actorId: actorParam,
        animeSlug: anime.slug,
        episodeId: episode.id,
        isUnlimited: isUnlimitedViewer,
        startedEpisodeKeys: allowanceEvaluation.updatedStartedEpisodeKeys,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            dayKey?: string;
            nextResetMs?: number;
            updatedStartedEpisodeKeys?: string[];
          } | null
        ) => {
          if (!data) return;
          if (data.dayKey && data.dayKey !== allowanceDayKey) {
            setAllowanceDayKey(data.dayKey);
          }
          if (typeof data.nextResetMs === 'number' && data.nextResetMs > 0) {
            setNextResetTimestampMs(data.nextResetMs);
          }
          if (Array.isArray(data.updatedStartedEpisodeKeys)) {
            setStartedEpisodesToday((prev) => {
              const merged = Array.from(
                new Set([...prev, ...data.updatedStartedEpisodeKeys!])
              ).filter(Boolean);
              if (merged.length === prev.length && merged.every((k, i) => k === prev[i])) {
                return prev;
              }
              try {
                localStorage.setItem(
                  `${ALLOWANCE_STORAGE_PREFIX}${data.dayKey || allowanceDayKey}`,
                  JSON.stringify(merged)
                );
              } catch {
                // ignore
              }
              return merged;
            });
          }
        }
      )
      .catch(() => {
        // offline fallback already persisted locally
      });
  }, [
    anime?.slug,
    episode?.id,
    currentEpisodeAllowanceKey,
    allowanceEvaluation.allowed,
    allowanceEvaluation.newlyConsumed,
    allowanceDayKey,
    firebaseUser,
    isOnline,
    isUnlimitedViewer,
    clientId,
  ]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/stream/provider-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { licensedStreamProviderConfigured?: boolean } | null) => {
        if (!cancelled && data?.licensedStreamProviderConfigured) {
          setProviderConfigured(true);
        }
      })
      .catch(() => {
        // ignore status check errors
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const firestoreOrBundledSource = useMemo(() => {
    if (!anime || !episode) return null;
    return videoSourcesMap[`${anime.id}__${episode.id}`] || episode.sources;
  }, [anime, episode, videoSourcesMap]);

  useEffect(() => {
    setResolvedProviderSource(null);
    if (
      !providerConfigured ||
      !anime ||
      !episode ||
      !firestoreOrBundledSource ||
      firestoreOrBundledSource.sourceType !== 'unavailable'
    ) {
      return;
    }
    let cancelled = false;
    const sp = new URLSearchParams({
      animeId: anime.id,
      slug: anime.slug,
      season: String(episode.seasonNumber),
      episode: String(episode.episodeNumber),
      audio: audioTrack,
    });
    if (anime.anilistId) sp.set('anilistId', String(anime.anilistId));
    fetch(`/api/stream/resolve?${sp.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { available?: boolean; source?: EpisodeStreamSources } | null) => {
        if (!cancelled && data?.available && data.source) {
          setResolvedProviderSource(data.source);
        }
      })
      .catch(() => {
        // ignore transient errors
      });
    return () => {
      cancelled = true;
    };
  }, [
    providerConfigured,
    anime?.id,
    anime?.slug,
    anime?.anilistId,
    episode?.id,
    episode?.seasonNumber,
    episode?.episodeNumber,
    firestoreOrBundledSource?.sourceType,
    audioTrack,
  ]);

  const effectiveSource = useMemo(() => {
    if (!firestoreOrBundledSource) return null;
    if (firestoreOrBundledSource.sourceType !== 'unavailable') return firestoreOrBundledSource;
    return resolvedProviderSource || firestoreOrBundledSource;
  }, [firestoreOrBundledSource, resolvedProviderSource]);

  useEffect(() => {
    if (effectiveSource) {
      setAdminSourceForm({
        ...effectiveSource,
        url360p: effectiveSource.url360p || '',
        url240p: effectiveSource.url240p || '',
        dubUrl1080p: effectiveSource.dubUrl1080p || '',
        dubUrl720p: effectiveSource.dubUrl720p || '',
        dubUrl480p: effectiveSource.dubUrl480p || '',
        dubUrl360p: effectiveSource.dubUrl360p || '',
        dubUrl240p: effectiveSource.dubUrl240p || '',
        dubEmbedUrl: effectiveSource.dubEmbedUrl || '',
      });
    }
  }, [effectiveSource]);

  const adjacent = useMemo(
    () => (anime && episode ? findAdjacentEpisodes(anime, episode.id) : { previous: null, next: null, current: null }),
    [anime, episode]
  );

  const hasDubStream = useMemo(() => {
    if (!effectiveSource) return false;
    if (effectiveSource.sourceType === 'unavailable' || videoLoadFailed) {
      return true;
    }
    if (effectiveSource.sourceType === 'mp4') {
      return Boolean(
        effectiveSource.dubUrl1080p ||
          effectiveSource.dubUrl720p ||
          effectiveSource.dubUrl480p ||
          effectiveSource.dubUrl360p ||
          effectiveSource.dubUrl240p
      );
    }
    if (effectiveSource.sourceType === 'embed') {
      return Boolean(effectiveSource.dubEmbedUrl);
    }
    return false;
  }, [effectiveSource, videoLoadFailed]);

  const resolvedAudioTrack: AudioTrack =
    audioTrack === 'dub' && hasDubStream ? 'dub' : 'sub';

  const [probedEpBytes, setProbedEpBytes] = useState<number | null>(null);
  const effectiveProbeQuality = streamQuality !== 'auto' ? streamQuality : '720p';

  useEffect(() => {
    if (!anime || !episode) {
      setProbedEpBytes(null);
      return;
    }
    const cached = getCachedProbedEpisodeSize(
      episode.id,
      effectiveProbeQuality,
      resolvedAudioTrack
    );
    if (cached) {
      setProbedEpBytes(cached.bytes);
      return;
    }
    setProbedEpBytes(null);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void probeRealEpisodeSize(
        {
          episodeId: episode.id,
          animeId: anime.id,
          slug: anime.slug,
          title: activeSeasonObj?.streamTitle || anime.title,
          anilistId: activeSeasonObj?.anilistId || anime.anilistId,
          seasonNumber: activeSeasonObj?.anilistId ? 1 : episode.seasonNumber,
          episodeNumber: episode.episodeNumber,
          audioTrack: resolvedAudioTrack,
          quality: effectiveProbeQuality,
        },
        controller.signal
      ).then((res) => {
        if (res && !controller.signal.aborted) {
          setProbedEpBytes(res.bytes);
        }
      });
    }, 1800);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeSeasonObj, anime, effectiveProbeQuality, episode, resolvedAudioTrack]);

  // Silently warm up next episode's stream link once current episode has had time to start playing
  useEffect(() => {
    const isOfflineRoute =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('offline') === '1';
    if (!anime || !adjacent.next || !isOnline || isOfflineRoute) return;
    const nextEp = adjacent.next;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const origins = resolveStreamApiOrigins(
        typeof window !== 'undefined' ? window.location.origin : '',
        liveSyncState?.mainWebUrl
      );
      void prefetchStreamResponse(
        {
          title: activeSeasonObj?.streamTitle || anime.title,
          anilistId: activeSeasonObj?.anilistId || anime.anilistId,
          seasonNumber: activeSeasonObj?.anilistId ? 1 : nextEp.seasonNumber,
          episodeNumber: nextEp.episodeNumber,
          audioTrack: resolvedAudioTrack,
        },
        origins,
        controller.signal
      );
    }, 3000);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    anime,
    adjacent.next,
    isOnline,
    activeSeasonObj,
    resolvedAudioTrack,
    liveSyncState?.mainWebUrl,
  ]);

  const availableMp4Qualities = useMemo(
    () => getAvailableMp4Qualities(effectiveSource, resolvedAudioTrack),
    [effectiveSource, resolvedAudioTrack]
  );

  // Resolve active video URL based on chosen audio track & quality (supporting Auto, 1080p, 720p, 480p, 360p, 240p)
  const activeVideoUrl = useMemo(() => {
    const connDownlink =
      typeof navigator !== 'undefined' &&
      'connection' in navigator &&
      (navigator as unknown as { connection?: { downlink?: number } }).connection?.downlink
        ? (navigator as unknown as { connection: { downlink: number } }).connection.downlink
        : undefined;
    return resolveMp4StreamUrl(effectiveSource, quality, resolvedAudioTrack, connDownlink);
  }, [effectiveSource, quality, resolvedAudioTrack]);

  const activeEmbedUrl = useMemo(() => {
    if (!effectiveSource || effectiveSource.sourceType !== 'embed') return '';
    const raw =
      resolvedAudioTrack === 'dub' && effectiveSource.dubEmbedUrl
        ? effectiveSource.dubEmbedUrl
        : effectiveSource.embedUrl;
    return normalizeEmbedUrl(raw);
  }, [effectiveSource, resolvedAudioTrack]);

  // Resolve saved Continue Watching entry (matching exact episodeId, with animeId + episodeNumber fallback)
  const savedProgress = useMemo(() => {
    if (!anime || !episode) return undefined;
    const direct = getEpisodeProgress(anime.id, episode.id);
    if (direct) return direct;
    return watchHistory.find(
      (entry) =>
        entry.animeId === anime.id &&
        entry.episodeNumber === episode.episodeNumber &&
        !entry.completed
    );
  }, [anime, episode, getEpisodeProgress, watchHistory]);

  const resumeTargetSeconds = useMemo(() => {
    if (!savedProgress || savedProgress.completed) return 0;
    return Number.isFinite(savedProgress.positionSeconds) && savedProgress.positionSeconds > 1
      ? savedProgress.positionSeconds
      : 0;
  }, [savedProgress]);

  const resumeTargetRef = useRef<number>(0);
  resumeTargetRef.current = resumeTargetSeconds;

  const videoPlayerInitialPosition = useMemo(() => {
    const resolved = resolveEpisodeInitialPosition({
      currentEpisodeId: episode?.id ?? '',
      resumeTargetSeconds,
      pendingTrackSwitch,
    });
    const epId = episode?.id ?? '';
    if (!epId) return 0;
    if (pendingTrackSwitch && pendingTrackSwitch.episodeId === epId) {
      lockedInitialResumeRef.current = { episodeId: epId, seconds: resolved };
      return resolved;
    }
    if (
      userHasSeekedRef.current ||
      restoredPositionRef.current === epId ||
      activeSeekLockRef.current !== null
    ) {
      return lockedInitialResumeRef.current?.episodeId === epId
        ? lockedInitialResumeRef.current.seconds
        : 0;
    }
    lockedInitialResumeRef.current = { episodeId: epId, seconds: resolved };
    return resolved;
  }, [episode?.id, resumeTargetSeconds, pendingTrackSwitch]);

  // Reset state when episode changes
  useEffect(() => {
    setIsPlaying(false);
    setNextCountdown(null);
    setNextCardDismissed(false);
    setAutoplayCanceled(false);
    setEndCardDismissed(false);
    setEpisodeEnded(false);
    setVideoLoadFailed(false);
    setIsDirectBuffering(false);
    setSeekFeedback(null);
    setAutoplayMutedBanner(false);
    setIsHoldSpeedActive(false);
    setStreamSkipTimes(null);
    setRealVideoDuration(null);
    isHoldSpeedActiveRef.current = false;
    autoPlayNextEpisodeRef.current = true;
    lastSavedSecRef.current = -1;
    lastUiSecondRef.current = -1;
    pendingIncrementalTargetRef.current = null;
    activeSeekLockRef.current = null;
    didScrubChangeRef.current = false;
    lockedInitialResumeRef.current = null;
    if (incrementalSeekCommitTimerRef.current !== null) {
      window.clearTimeout(incrementalSeekCommitTimerRef.current);
      incrementalSeekCommitTimerRef.current = null;
    }
    if (remoteSeekSyncTimerRef.current !== null) {
      window.clearTimeout(remoteSeekSyncTimerRef.current);
      remoteSeekSyncTimerRef.current = null;
    }
    restoredPositionRef.current = null;
    userHasSeekedRef.current = false;
    pendingQualitySwitchRef.current = null;
    setPendingTrackSwitch(null);
    if (episode) {
      lastUiSecondRef.current = Math.floor(resumeTargetRef.current);
      setCurrentTime(resumeTargetRef.current);
      setDuration(episode.durationSeconds);
      if (videoRef.current && resumeTargetRef.current <= 1) {
        try {
          videoRef.current.currentTime = 0;
        } catch {
          // ignore if video element is reloading
        }
      }
    }
  }, [anime?.id, episode?.id]);

  // Apply late-hydrated Continue Watching timestamp for direct MP4 <video> playback as well
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !episode || resumeTargetSeconds <= 1) return;
    if (
      restoredPositionRef.current === episode.id ||
      userHasSeekedRef.current ||
      activeSeekLockRef.current !== null
    ) {
      return;
    }
    if (partyStateRef.current && partyStateRef.current.episodeId === episode.id) return;

    const tryApply = () => {
      if (
        restoredPositionRef.current === episode.id ||
        userHasSeekedRef.current ||
        activeSeekLockRef.current !== null
      ) {
        return;
      }
      if (Number.isFinite(v.duration) && v.duration > 0) {
        if (
          v.currentTime < 3 &&
          resumeTargetSeconds < v.duration - 1 &&
          Math.abs(v.currentTime - resumeTargetSeconds) > 1.5
        ) {
          try {
            v.currentTime = resumeTargetSeconds;
            setCurrentTime(resumeTargetSeconds);
          } catch {
            return;
          }
        }
        restoredPositionRef.current = episode.id;
      }
    };

    if (v.readyState >= 1) {
      tryApply();
    }
    v.addEventListener('loadedmetadata', tryApply);
    v.addEventListener('canplay', tryApply);
    return () => {
      v.removeEventListener('loadedmetadata', tryApply);
      v.removeEventListener('canplay', tryApply);
    };
  }, [resumeTargetSeconds, episode?.id]);

  useEffect(() => {
    setRealVideoDuration(null);
    setStreamSkipTimes(null);
  }, [resolvedAudioTrack]);

  const realDurationBucket = realVideoDuration && realVideoDuration > 30
    ? Math.round(realVideoDuration / 4) * 4
    : 0;

  // Automated Intro/Outro detection per episode (with true video duration matching & client cache)
  useEffect(() => {
    if (!anime || !episode || !isOnline) {
      setApiSkipTimes(EMPTY_SKIP_TIMES);
      return;
    }
    const queryDuration =
      realDurationBucket > 0
        ? realDurationBucket
        : Math.round(episode.durationSeconds || 1440);
    const effectiveSeason = activeSeasonObj?.anilistId ? 1 : episode.seasonNumber;
    const cacheKey = `${anime.slug}__${episode.id}__s${effectiveSeason}__ep${episode.episodeNumber}__d${Math.round(queryDuration / 4) * 4}`;
    const cached = clientSkipTimesCache.get(cacheKey);
    if (cached) {
      setApiSkipTimes(cached);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const params = new URLSearchParams({
      animeSlug: anime.slug,
      title: activeSeasonObj?.streamTitle || anime.title,
      season: String(effectiveSeason),
      episode: String(episode.episodeNumber),
      episodeId: episode.id,
      duration: String(queryDuration),
      mediaType: anime.type,
    });
    const resolvedAnilistId = activeSeasonObj?.anilistId || anime.anilistId;
    if (resolvedAnilistId) {
      params.set('anilistId', String(resolvedAnilistId));
    }

    fetch(`/api/skip-times?${params.toString()}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<EpisodeSkipTimes>) : EMPTY_SKIP_TIMES))
      .then((data) => {
        if (cancelled) return;
        clientSkipTimesCache.set(cacheKey, data);
        setApiSkipTimes(data);
      })
      .catch(() => {
        if (!cancelled) setApiSkipTimes(EMPTY_SKIP_TIMES);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    anime?.slug,
    anime?.title,
    anime?.anilistId,
    anime?.type,
    activeSeasonObj?.streamTitle,
    activeSeasonObj?.anilistId,
    episode?.id,
    episode?.seasonNumber,
    episode?.episodeNumber,
    episode?.durationSeconds,
    realDurationBucket,
    isOnline,
  ]);

  const skipTimes = useMemo(
    () =>
      mergeStreamAndApiSkipTimes({
        apiSkip: apiSkipTimes,
        streamIntro: streamSkipTimes?.intro || null,
        streamOutro: streamSkipTimes?.outro || null,
        durationSeconds:
          realVideoDuration && realVideoDuration > 30
            ? realVideoDuration
            : duration || episode?.durationSeconds,
      }),
    [apiSkipTimes, streamSkipTimes, realVideoDuration, duration, episode?.durationSeconds]
  );

  // Keep admin skip timestamp form synchronized with current episode skip times
  useEffect(() => {
    setAdminSkipForm({
      introStart: formatTimestampMmSs(skipTimes.intro?.start),
      introEnd: formatTimestampMmSs(skipTimes.intro?.end),
      outroStart: formatTimestampMmSs(skipTimes.outro?.start),
      outroEnd: formatTimestampMmSs(skipTimes.outro?.end),
    });
  }, [skipTimes]);

  // Persist watch progress helper (skipped when offline or before saved Continue Watching resume settles)
  const persistProgress = useCallback(
    (pos: number, dur: number, force = false, forceRemote = false) => {
      if (!anime || !episode || dur <= 0 || !isOnline) return;
      if (
        !force &&
        resumeTargetRef.current > 5 &&
        restoredPositionRef.current !== episode.id &&
        !userHasSeekedRef.current &&
        pos < 5
      ) {
        return;
      }
      const completed = isEpisodeCompleted(pos, dur);
      void recordPlaybackProgress(
        {
          animeId: anime.id,
          episodeId: episode.id,
          episodeNumber: episode.episodeNumber,
          episodeTitle: episode.title,
          positionSeconds: pos,
          durationSeconds: dur,
          completed,
        },
        { forceRemote: forceRemote || completed }
      );
    },
    [anime, episode, isOnline, recordPlaybackProgress]
  );

  // Sync Auto-Next Countdown handled below after navigateWithParty

  isPlayingRef.current = isPlaying;
  isScrubbingRef.current = isScrubbing;

  const clearHideControlsTimer = useCallback(() => {
    if (hideControlsTimer.current !== null) {
      window.clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(
    (delayMs = 3000) => {
      clearHideControlsTimer();
      if (!isPlayingRef.current || isScrubbingRef.current) return;
      hideControlsTimer.current = window.setTimeout(() => {
        if (isPlayingRef.current && !isScrubbingRef.current) {
          setControlsVisible(false);
        }
      }, delayMs);
    },
    [clearHideControlsTimer]
  );

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHideControls(3000);
  }, [scheduleHideControls]);

  // Automatically hide controls after 3s whenever playing (especially in mobile/desktop fullscreen)
  useEffect(() => {
    if (!isPlaying || isScrubbing) {
      clearHideControlsTimer();
      setControlsVisible(true);
      return;
    }
    scheduleHideControls(3000);
    return () => clearHideControlsTimer();
  }, [isPlaying, isFullscreen, isScrubbing, clearHideControlsTimer, scheduleHideControls]);

  // Fullscreen, orientation, and resize synchronization
  useEffect(() => {
    const syncFullscreenAndOrientation = () => {
      const vpWidth = typeof window !== 'undefined' ? window.innerWidth || 360 : 360;
      const vpHeight = typeof window !== 'undefined' ? window.innerHeight || 640 : 640;
      setViewportSize({ width: vpWidth, height: vpHeight });

      const nativeFs = Boolean(getFullscreenElement());
      const active = nativeFs || pseudoFullscreen;
      setIsFullscreen(active);

      if (!active) {
        orientationLockedRef.current = false;
        orientationRetryAttemptedRef.current = false;
        setCssLandscapeRotated(false);
        unlockScreenOrientation();
        return;
      }

      if (
        nativeFs &&
        !orientationLockedRef.current &&
        !orientationRetryAttemptedRef.current &&
        isTouchMobileViewport()
      ) {
        orientationRetryAttemptedRef.current = true;
        void lockLandscapeOrientation().then((locked) => {
          if (locked && getFullscreenElement()) {
            orientationLockedRef.current = true;
            setCssLandscapeRotated(false);
          }
        });
      }

      setCssLandscapeRotated(
        shouldUseCssLandscapeRotation({
          isFullscreen: active,
          isMobile: isTouchMobileViewport(),
          isPortrait: isPortraitViewport(),
          orientationLocked: orientationLockedRef.current,
        })
      );
    };

    const handleFullscreenError = () => {
      const vpWidth = typeof window !== 'undefined' ? window.innerWidth || 360 : 360;
      const vpHeight = typeof window !== 'undefined' ? window.innerHeight || 640 : 640;
      setViewportSize({ width: vpWidth, height: vpHeight });
      setPseudoFullscreen(true);
      setIsFullscreen(true);
      setCssLandscapeRotated(
        shouldUseCssLandscapeRotation({
          isFullscreen: true,
          isMobile: isTouchMobileViewport(),
          isPortrait: isPortraitViewport(),
          orientationLocked: false,
        })
      );
    };

    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pseudoFullscreen) {
        setPseudoFullscreen(false);
        setIsFullscreen(false);
        setCssLandscapeRotated(false);
        orientationLockedRef.current = false;
        orientationRetryAttemptedRef.current = false;
        void exitLandscapeFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', syncFullscreenAndOrientation);
    document.addEventListener('webkitfullscreenchange', syncFullscreenAndOrientation);
    document.addEventListener('fullscreenerror', handleFullscreenError);
    document.addEventListener('webkitfullscreenerror', handleFullscreenError);
    window.addEventListener('resize', syncFullscreenAndOrientation);
    window.addEventListener('orientationchange', syncFullscreenAndOrientation);
    window.addEventListener('keydown', handleEscapeKey);

    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreenAndOrientation);
      document.removeEventListener('webkitfullscreenchange', syncFullscreenAndOrientation);
      document.removeEventListener('fullscreenerror', handleFullscreenError);
      document.removeEventListener('webkitfullscreenerror', handleFullscreenError);
      window.removeEventListener('resize', syncFullscreenAndOrientation);
      window.removeEventListener('orientationchange', syncFullscreenAndOrientation);
      window.removeEventListener('keydown', handleEscapeKey);
    };
  }, [pseudoFullscreen]);

  // Lock page scroll while pseudo-landscape fullscreen is active (e.g., iOS Safari)
  useEffect(() => {
    if (!pseudoFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [pseudoFullscreen]);

  // Clean up timers & screen orientation lock on unmount
  useEffect(() => {
    return () => {
      clearHideControlsTimer();
      if (shortcutHudTimerRef.current !== null) {
        window.clearTimeout(shortcutHudTimerRef.current);
      }
      unlockScreenOrientation();
    };
  }, [clearHideControlsTimer]);

  const enforceGuestWatchGate = useCallback(
    (videoEl?: HTMLVideoElement | null, candidateTime?: number): boolean => {
      const checkTime = candidateTime ?? videoEl?.currentTime ?? 0;
      if (
        !shouldRequireGuestWatchSignIn({
          isAuthenticated: Boolean(firebaseUser),
          isOnline,
          isPlayingSavedOffline: isPlayingSavedOfflineRef.current,
          currentTimeSeconds: checkTime,
        })
      ) {
        return false;
      }

      if (videoEl) {
        if (!videoEl.paused) {
          videoEl.pause();
        }
        const safeTime =
          videoEl.currentTime < GUEST_WATCH_CUTOFF_SECONDS
            ? videoEl.currentTime
            : GUEST_WATCH_CUTOFF_SECONDS;
        if (Math.abs(videoEl.currentTime - safeTime) > 0.25) {
          try {
            videoEl.currentTime = safeTime;
          } catch {
            // ignore if metadata not seekable
          }
        }
        setCurrentTime(safeTime);
        setScrubTime(safeTime);
      }

      setIsPlaying(false);
      setControlsVisible(true);
      if (isFullscreen || pseudoFullscreen || getFullscreenElement()) {
        setPseudoFullscreen(false);
        setIsFullscreen(false);
        setCssLandscapeRotated(false);
        orientationLockedRef.current = false;
        void exitLandscapeFullscreen();
      }

      openSignInGate('video_5min');
      return true;
    },
    [firebaseUser, isOnline, isFullscreen, pseudoFullscreen, openSignInGate]
  );

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (enforceGuestWatchGate(v, v.currentTime)) return;
      void v.play().catch(() => {});
    } else {
      v.pause();
      setIsPlaying(false);
      setControlsVisible(true);
    }
  }, [enforceGuestWatchGate]);

  const stopHoldSpeed = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (isHoldSpeedActiveRef.current) {
      isHoldSpeedActiveRef.current = false;
      setIsHoldSpeedActive(false);
      const v = videoRef.current;
      if (v) {
        v.playbackRate = preHoldRateRef.current || playbackRate || 1;
      }
    }
  }, [playbackRate]);

  // Restore speed cleanly if window loses focus or component unmounts while holding 2x
  useEffect(() => {
    const handleBlur = () => {
      stopHoldSpeed();
      activeSwipeZoneRef.current = null;
      pointerStartRef.current = null;
      activePointerIdRef.current = null;
    };
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('blur', handleBlur);
      stopHoldSpeed();
      if (seekFeedbackTimerRef.current !== null) window.clearTimeout(seekFeedbackTimerRef.current);
      if (incrementalSeekCommitTimerRef.current !== null) {
        window.clearTimeout(incrementalSeekCommitTimerRef.current);
      }
      if (remoteSeekSyncTimerRef.current !== null) {
        window.clearTimeout(remoteSeekSyncTimerRef.current);
      }
      if (swipeHudTimerRef.current !== null) window.clearTimeout(swipeHudTimerRef.current);
      if (swipeHudFadeTimerRef.current !== null)
        window.clearTimeout(swipeHudFadeTimerRef.current);
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
    };
  }, [stopHoldSpeed]);

  const performIncrementalSeek = useCallback(
    (deltaSeconds: number) => {
      const v = videoRef.current;
      if (!v) return;
      const now = Date.now();
      const effectiveDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration;
      const baseTime = resolveIncrementalSeekBaseTime({
        pendingIncrementalTarget: pendingIncrementalTargetRef.current,
        seekLock: activeSeekLockRef.current,
        videoCurrentTime: v.currentTime,
        nowMs: now,
      });
      const target = Math.max(
        0,
        Math.min(
          effectiveDur > 0 ? effectiveDur : baseTime + deltaSeconds,
          baseTime + deltaSeconds
        )
      );
      if (enforceGuestWatchGate(v, target)) {
        pendingIncrementalTargetRef.current = null;
        if (incrementalSeekCommitTimerRef.current !== null) {
          window.clearTimeout(incrementalSeekCommitTimerRef.current);
          incrementalSeekCommitTimerRef.current = null;
        }
        return;
      }
      userHasSeekedRef.current = true;
      pendingIncrementalTargetRef.current = target;
      lastUiSecondRef.current = Math.floor(target);
      setCurrentTime(target);
      setEpisodeEnded(false);

      if (incrementalSeekCommitTimerRef.current !== null) {
        window.clearTimeout(incrementalSeekCommitTimerRef.current);
      }
      incrementalSeekCommitTimerRef.current = window.setTimeout(() => {
        incrementalSeekCommitTimerRef.current = null;
        const commitTarget = pendingIncrementalTargetRef.current;
        if (commitTarget !== null) {
          activeSeekLockRef.current = {
            targetSeconds: commitTarget,
            expiresAtMs: Date.now() + 3000,
          };
        }
        pendingIncrementalTargetRef.current = null;
        const el = videoRef.current;
        if (!el || commitTarget === null) return;
        try {
          el.currentTime = commitTarget;
        } catch {
          // ignore if metadata not yet seekable
        }
      }, 110);

      const nextTotal = accumulateSeekDelta(seekAccumulateRef.current, deltaSeconds);
      seekAccumulateRef.current = nextTotal;
      setSeekFeedback({
        direction: nextTotal < 0 ? 'left' : 'right',
        totalSeconds: nextTotal,
        nonce: Date.now(),
      });
      if (seekFeedbackTimerRef.current !== null) {
        window.clearTimeout(seekFeedbackTimerRef.current);
      }
      seekFeedbackTimerRef.current = window.setTimeout(() => {
        seekAccumulateRef.current = 0;
        setSeekFeedback(null);
        seekFeedbackTimerRef.current = null;
      }, SEEK_ACCUMULATE_WINDOW_MS);
    },
    [duration, enforceGuestWatchGate]
  );

  const handlePlayerSurfaceTap = useCallback(
    (isTouch: boolean) => {
      if (isTouch || isFullscreen) {
        if (!isPlayingRef.current) {
          togglePlay();
          return;
        }
        if (!controlsVisible) {
          revealControls();
        } else {
          clearHideControlsTimer();
          setControlsVisible(false);
        }
        return;
      }
      togglePlay();
      revealControls();
    },
    [isFullscreen, controlsVisible, togglePlay, revealControls, clearHideControlsTimer]
  );

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
    if (!v.muted) {
      setAutoplayMutedBanner(false);
    }
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const container = playerContainerRef.current;
    if (!container) return;

    if (!isFullscreen && !getFullscreenElement()) {
      setViewportSize({
        width: typeof window !== 'undefined' ? window.innerWidth || 360 : 360,
        height: typeof window !== 'undefined' ? window.innerHeight || 640 : 640,
      });
      orientationRetryAttemptedRef.current = false;
      const result = await enterLandscapeFullscreen(container);
      orientationLockedRef.current = result.orientationLocked;
      setPseudoFullscreen(result.mode === 'pseudo-landscape');
      setIsFullscreen(result.active);
      setCssLandscapeRotated(result.needsCssRotation);
      revealControls();
    } else {
      setPseudoFullscreen(false);
      setIsFullscreen(false);
      setCssLandscapeRotated(false);
      orientationLockedRef.current = false;
      orientationRetryAttemptedRef.current = false;
      await exitLandscapeFullscreen();
      revealControls();
    }
  }, [isFullscreen, revealControls]);

  const seekFromPointer = useCallback(
    (clientX: number, clientY: number, targetEl: HTMLElement, commitSeek = false) => {
      if (duration <= 0) return;
      const rect = targetEl.getBoundingClientRect();
      const ratio = computeRotatedSeekRatio({
        clientX,
        clientY,
        rect,
        isCssRotated: cssLandscapeRotated,
      });
      const clamped = Math.max(0, Math.min(duration, ratio * duration));
      if (enforceGuestWatchGate(videoRef.current, clamped)) {
        isScrubbingRef.current = false;
        setIsScrubbing(false);
        return;
      }
      userHasSeekedRef.current = true;
      latestScrubTargetRef.current = clamped;
      lastUiSecondRef.current = Math.floor(clamped);
      setScrubTime(clamped);
      setCurrentTime(clamped);
      if (commitSeek && videoRef.current && Number.isFinite(clamped)) {
        activeSeekLockRef.current = {
          targetSeconds: clamped,
          expiresAtMs: Date.now() + 3000,
        };
        try {
          videoRef.current.currentTime = clamped;
        } catch {
          // ignore if metadata not yet seekable
        }
      }
    },
    [duration, cssLandscapeRotated, enforceGuestWatchGate]
  );

  const commitRangeScrub = useCallback(() => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    setIsScrubbing(false);
    if (!didScrubChangeRef.current) return;
    didScrubChangeRef.current = false;
    const target = latestScrubTargetRef.current;
    if (videoRef.current && Number.isFinite(target)) {
      userHasSeekedRef.current = true;
      activeSeekLockRef.current = {
        targetSeconds: target,
        expiresAtMs: Date.now() + 3000,
      };
      try {
        videoRef.current.currentTime = target;
      } catch {
        // ignore if metadata not yet seekable
      }
    }
  }, []);

  const showSwipeHudTemporarily = useCallback((kind: MobileSwipeZone, percent: number) => {
    if (swipeHudTimerRef.current !== null) {
      window.clearTimeout(swipeHudTimerRef.current);
      swipeHudTimerRef.current = null;
    }
    if (swipeHudFadeTimerRef.current !== null) {
      window.clearTimeout(swipeHudFadeTimerRef.current);
      swipeHudFadeTimerRef.current = null;
    }
    setSwipeHud({ kind, percent });
    setSwipeHudVisible(true);
  }, []);

  const scheduleHideSwipeHud = useCallback(() => {
    if (swipeHudTimerRef.current !== null) {
      window.clearTimeout(swipeHudTimerRef.current);
    }
    if (swipeHudFadeTimerRef.current !== null) {
      window.clearTimeout(swipeHudFadeTimerRef.current);
      swipeHudFadeTimerRef.current = null;
    }
    swipeHudTimerRef.current = window.setTimeout(() => {
      setSwipeHudVisible(false);
      swipeHudTimerRef.current = null;
      swipeHudFadeTimerRef.current = window.setTimeout(() => {
        setSwipeHud(null);
        swipeHudFadeTimerRef.current = null;
      }, 320);
    }, 650);
  }, []);

  const isInteractiveOverlayTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    return Boolean(
      target.closest('button, input, select, textarea, a, [data-player-interactive="true"]')
    );
  };

  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (effectiveSource?.sourceType === 'embed' && activeEmbedUrl) return;
      if (isInteractiveOverlayTarget(e.target)) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (activePointerIdRef.current !== null) return;

      lastPointerTypeRef.current = e.pointerType || 'mouse';
      activePointerIdRef.current = e.pointerId;
      gestureConsumedRef.current = false;
      activeSwipeZoneRef.current = null;

      const stageEl = playerStageRef.current;
      const rect = stageEl?.getBoundingClientRect();
      const coords = rect
        ? mapSurfaceCoordinates({
            clientX: e.clientX,
            clientY: e.clientY,
            rect,
            isCssRotated: cssLandscapeRotated,
          })
        : { normalizedX: 0.5, normalizedY: 0.5 };

      pointerStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        pointerType: e.pointerType || 'mouse',
        button: e.button,
        swipeZone: resolveMobileSwipeZone(coords.normalizedX),
        startVolume: isMuted ? 0 : volume,
        startBrightness: brightness,
      };

      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
      }
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        if (!pointerStartRef.current || activeSwipeZoneRef.current) return;
        const v = videoRef.current;
        if (!v) return;
        preHoldRateRef.current = playbackRate;
        v.playbackRate = HOLD_PLAYBACK_RATE;
        isHoldSpeedActiveRef.current = true;
        gestureConsumedRef.current = true;
        setIsHoldSpeedActive(true);
      }, HOLD_SPEED_DELAY_MS);
    },
    [
      effectiveSource?.sourceType,
      activeEmbedUrl,
      cssLandscapeRotated,
      isMuted,
      volume,
      brightness,
      playbackRate,
    ]
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current !== e.pointerId || !pointerStartRef.current) return;
      const start = pointerStartRef.current;
      const { deltaRightPx, deltaUpPx } = computeVisualSwipeDeltas({
        startX: start.x,
        startY: start.y,
        currentX: e.clientX,
        currentY: e.clientY,
        isCssRotated: cssLandscapeRotated,
      });

      const movedDist = Math.hypot(deltaRightPx, deltaUpPx);
      if (movedDist > 10 && holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }

      // Mobile vertical swipe: left = volume, right = brightness
      const isTouchPointer = start.pointerType === 'touch' || start.pointerType === 'pen';
      if (isTouchPointer && !isHoldSpeedActiveRef.current) {
        if (!activeSwipeZoneRef.current && isVerticalSwipeGesture(deltaRightPx, deltaUpPx)) {
          activeSwipeZoneRef.current = start.swipeZone;
          gestureConsumedRef.current = true;
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            // ignore capture failures
          }
        }

        if (activeSwipeZoneRef.current) {
          const rect = playerStageRef.current?.getBoundingClientRect();
          const visualHeight = rect
            ? cssLandscapeRotated
              ? rect.width
              : rect.height
            : 320;
          const fullRangePx = Math.max(120, visualHeight * 0.58);

          if (activeSwipeZoneRef.current === 'volume') {
            const nextVol = computeAdjustedVolume(start.startVolume, deltaUpPx, fullRangePx);
            setVolume(nextVol);
            setIsMuted(nextVol === 0);
            if (videoRef.current) {
              videoRef.current.volume = nextVol;
              videoRef.current.muted = nextVol === 0;
            }
            showSwipeHudTemporarily('volume', Math.round(nextVol * 100));
          } else {
            const nextBright = computeAdjustedBrightness(
              start.startBrightness,
              deltaUpPx,
              fullRangePx
            );
            setBrightness(nextBright);
            showSwipeHudTemporarily('brightness', brightnessToPercent(nextBright));
          }
        }
      }
    },
    [cssLandscapeRotated, showSwipeHudTemporarily]
  );

  const handleStagePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current !== e.pointerId) return;
      const start = pointerStartRef.current;
      const wasHold = isHoldSpeedActiveRef.current;
      const wasSwipe = Boolean(activeSwipeZoneRef.current);
      const wasConsumed = gestureConsumedRef.current;

      stopHoldSpeed();
      if (wasSwipe) {
        scheduleHideSwipeHud();
      }

      activePointerIdRef.current = null;
      pointerStartRef.current = null;
      activeSwipeZoneRef.current = null;
      gestureConsumedRef.current = false;

      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {
        // ignore
      }

      if (!start || wasHold || wasSwipe || wasConsumed) {
        return;
      }

      const movedDist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (movedDist > 12) return;

      const rect = playerStageRef.current?.getBoundingClientRect();
      const coords = rect
        ? mapSurfaceCoordinates({
            clientX: e.clientX,
            clientY: e.clientY,
            rect,
            isCssRotated: cssLandscapeRotated,
          })
        : { normalizedX: 0.5, normalizedY: 0.5 };
      const zone = resolveDesktopClickZone(coords.normalizedX);
      const isTouch = start.pointerType === 'touch' || start.pointerType === 'pen';
      const singleTapAction = resolveSurfaceSingleTapAction(zone, isTouch);

      // Clicking or tapping anywhere in the middle zone immediately pauses/plays
      if (singleTapAction === 'toggle_play') {
        if (singleTapTimerRef.current !== null) {
          window.clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }
        togglePlay();
        revealControls();
        return;
      }

      if (isTouch) {
        const now = Date.now();
        // If user is already in a multi-tap seek streak on the same side, or double-taps within 340ms on left/right
        const prevTap = lastTouchTapRef.current;
        const isDoubleTapOnEdge =
          (zone === 'left' || zone === 'right') &&
          ((prevTap && prevTap.zone === zone && now - prevTap.time <= 340) ||
            (seekAccumulateRef.current !== 0 &&
              ((zone === 'left' && seekAccumulateRef.current < 0) ||
                (zone === 'right' && seekAccumulateRef.current > 0))));

        if (isDoubleTapOnEdge) {
          if (singleTapTimerRef.current !== null) {
            window.clearTimeout(singleTapTimerRef.current);
            singleTapTimerRef.current = null;
          }
          lastTouchTapRef.current = { time: now, zone };
          performIncrementalSeek(zone === 'left' ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS);
          revealControls();
          return;
        }

        lastTouchTapRef.current = { time: now, zone };
        if (singleTapTimerRef.current !== null) {
          window.clearTimeout(singleTapTimerRef.current);
        }
        singleTapTimerRef.current = window.setTimeout(() => {
          singleTapTimerRef.current = null;
          handlePlayerSurfaceTap(true);
        }, 260);
        return;
      }

      // Desktop / Laptop mouse edge clicks: Left (-10s) | Right (+10s)
      if (singleTapAction === 'seek_back') {
        performIncrementalSeek(-SEEK_STEP_SECONDS);
        revealControls();
      } else if (singleTapAction === 'seek_forward') {
        performIncrementalSeek(SEEK_STEP_SECONDS);
        revealControls();
      }
    },
    [
      stopHoldSpeed,
      scheduleHideSwipeHud,
      handlePlayerSurfaceTap,
      cssLandscapeRotated,
      performIncrementalSeek,
      revealControls,
      togglePlay,
    ]
  );

  const handleStagePointerCancelOrLeave = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointerIdRef.current === null) {
        stopHoldSpeed();
        return;
      }
      if (e.type === 'pointerleave' && activeSwipeZoneRef.current) {
        return;
      }
      const wasSwipe = Boolean(activeSwipeZoneRef.current);
      stopHoldSpeed();
      if (wasSwipe) scheduleHideSwipeHud();
      activePointerIdRef.current = null;
      pointerStartRef.current = null;
      activeSwipeZoneRef.current = null;
      gestureConsumedRef.current = false;
    },
    [stopHoldSpeed, scheduleHideSwipeHud]
  );

  const showShortcutHud = useCallback((label: string) => {
    if (shortcutHudTimerRef.current !== null) {
      window.clearTimeout(shortcutHudTimerRef.current);
    }
    setShortcutHud({ label, nonce: Date.now() });
    shortcutHudTimerRef.current = window.setTimeout(() => {
      shortcutHudTimerRef.current = null;
      setShortcutHud(null);
    }, 1150);
  }, []);

  useEffect(() => {
    const handlePlayerShortcut = (
      e: CustomEvent<{ command: string; percent?: number }>
    ) => {
      const cmd = e.detail?.command;
      if (cmd) {
        playerShortcutRef.current(cmd, e.detail?.percent);
      }
    };

    window.addEventListener(PLAYER_SHORTCUT_EVENT as any, handlePlayerShortcut);
    return () => window.removeEventListener(PLAYER_SHORTCUT_EVENT as any, handlePlayerShortcut);
  }, []);

  const handleQualityChange = (newQuality: string) => {
    if (effectiveSource?.sourceType === 'unavailable' || videoLoadFailed) {
      setStreamQuality(newQuality);
      return;
    }
    const v = videoRef.current;
    const savedTime = v && Number.isFinite(v.currentTime) ? v.currentTime : currentTime;
    const wasPlaying = v ? !v.paused : isPlaying;
    if (incrementalSeekCommitTimerRef.current !== null) {
      window.clearTimeout(incrementalSeekCommitTimerRef.current);
      incrementalSeekCommitTimerRef.current = null;
    }
    pendingIncrementalTargetRef.current = null;
    activeSeekLockRef.current = null;
    if (v) {
      try {
        v.muted = true;
        v.pause();
      } catch {
        // ignore
      }
    }
    setIsPlaying(false);
    setIsDirectBuffering(true);
    const epId = episode?.id ?? '';
    lockedInitialResumeRef.current = { episodeId: epId, seconds: savedTime };
    const switchState: PendingTrackSwitchPosition = {
      episodeId: epId,
      positionSeconds: savedTime,
      wasPlaying,
      rate: playbackRate,
    };
    pendingQualitySwitchRef.current = switchState;
    setPendingTrackSwitch(switchState);
    setQuality(newQuality as VideoQuality);
  };

  const handleAudioTrackChange = (nextTrack: AudioTrack) => {
    if (nextTrack === 'dub' && !hasDubStream) return;
    if (nextTrack === resolvedAudioTrack) return;
    const v = videoRef.current;
    const savedTime = v && Number.isFinite(v.currentTime) ? v.currentTime : currentTime;
    const wasPlaying = v ? !v.paused : isPlaying;

    // Immediately silence & pause the outgoing audio track and clear pending seek timers
    // so zero residual audio frames leak or crackle while the new track loads.
    if (incrementalSeekCommitTimerRef.current !== null) {
      window.clearTimeout(incrementalSeekCommitTimerRef.current);
      incrementalSeekCommitTimerRef.current = null;
    }
    pendingIncrementalTargetRef.current = null;
    activeSeekLockRef.current = null;
    if (v) {
      try {
        v.muted = true;
        v.pause();
      } catch {
        // ignore
      }
    }
    setIsPlaying(false);
    if (!(effectiveSource?.sourceType === 'unavailable' || videoLoadFailed)) {
      setIsDirectBuffering(true);
    }

    const epId = episode?.id ?? '';
    lockedInitialResumeRef.current = { episodeId: epId, seconds: savedTime };
    const switchState: PendingTrackSwitchPosition = {
      episodeId: epId,
      positionSeconds: savedTime,
      wasPlaying,
      rate: playbackRate,
    };
    pendingQualitySwitchRef.current = switchState;
    setPendingTrackSwitch(switchState);

    setAudioTrack(nextTrack);
    try {
      localStorage.setItem('anix_preferred_audio', nextTrack);
    } catch {
      // ignore
    }

    if (nextTrack === 'sub' && subtitleLang === 'off') {
      setSubtitleLang('en');
    }
  };

  const handleSpeedChange = (speed: number) => {
    setPlaybackRate(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  };

  // Active subtitle cue (live HLS streams use real VTT cues only — never fall back to demo cues)
  const isLiveExtractedStream = effectiveSource?.sourceType === 'unavailable' || videoLoadFailed;
  const activeSubtitleText = useMemo(() => {
    if (subtitleLang === 'off') return '';
    if (streamSubtitleText) return streamSubtitleText;
    if (isLiveExtractedStream || !episode) return '';
    const cue = episode.subtitles.find((c) => currentTime >= c.start && currentTime <= c.end);
    if (!cue) return '';
    return cue[subtitleLang];
  }, [episode, subtitleLang, currentTime, streamSubtitleText, isLiveExtractedStream]);

  const navigateWithParty = useCallback(
    (targetAnimeSlug: string, targetEpisodeId: string) => {
      const activeCode = partyStateRef.current?.roomCode;
      const suffix = activeCode ? `?party=${encodeURIComponent(activeCode)}` : '';
      onNavigate(`/watch/${targetAnimeSlug}/${targetEpisodeId}${suffix}`);
    },
    [onNavigate]
  );

  const applyRemotePlayback = useCallback(
    (state: WatchPartyState, forceSeek = false) => {
      if (state.animeSlug && state.episodeId) {
        if (state.animeSlug !== slug || state.episodeId !== episodeId) {
          onNavigate(`/watch/${state.animeSlug}/${state.episodeId}?party=${encodeURIComponent(state.roomCode)}`);
          return;
        }
      }

      const v = videoRef.current;
      if (!v) return;

      isRemoteSyncRef.current = true;
      if (remoteSyncResetTimerRef.current) {
        window.clearTimeout(remoteSyncResetTimerRef.current);
      }

      const projected = computeProjectedTime({
        positionSeconds: state.positionSeconds,
        isPlaying: state.isPlaying,
        playbackRate: state.playbackRate,
        updatedAt: state.updatedAt,
      });

      if (Math.abs(v.playbackRate - state.playbackRate) > 0.01) {
        v.playbackRate = state.playbackRate;
        setPlaybackRate(state.playbackRate);
      }

      if (forceSeek || shouldCorrectDrift(v.currentTime, projected, 1.25)) {
        const target = v.duration && Number.isFinite(v.duration) ? Math.min(v.duration, projected) : projected;
        v.currentTime = target;
        setCurrentTime(target);
      }

      if (state.isPlaying && v.paused) {
        v.play()
          .then(() => setIsPlaying(true))
          .catch(() => {
            // Browser autoplay policy may block unmuted play before interaction
            v.muted = true;
            setIsMuted(true);
            void v.play().then(() => setIsPlaying(true)).catch(() => {});
            notify('info', 'Synced (muted).');
          });
      } else if (!state.isPlaying && !v.paused) {
        v.pause();
        setIsPlaying(false);
      }

      remoteSyncResetTimerRef.current = window.setTimeout(() => {
        isRemoteSyncRef.current = false;
      }, 350);
    },
    [slug, episodeId, onNavigate, notify]
  );

  const sendWsPacket = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const canControlPartyPlayback = useMemo(() => {
    if (!partyState) return true;
    return !partyState.hostOnlyControls || partyState.hostClientId === partyActorId;
  }, [partyState, partyActorId]);

  const emitPartyPlayback = useCallback(
    (
      action: 'play' | 'pause' | 'seek' | 'rate' | 'episode' | 'heartbeat',
      overrides?: {
        positionSeconds?: number;
        isPlaying?: boolean;
        playbackRate?: number;
        animeSlug?: string;
        episodeId?: string;
        episodeTitle?: string;
      }
    ) => {
      const currentParty = partyStateRef.current;
      if (!currentParty || isRemoteSyncRef.current) return;
      if (currentParty.hostOnlyControls && currentParty.hostClientId !== partyActorId) return;

      const v = videoRef.current;
      const pos = overrides?.positionSeconds ?? v?.currentTime ?? currentTime;
      const playing = overrides?.isPlaying ?? (v ? !v.paused : isPlaying);
      const rate = overrides?.playbackRate ?? v?.playbackRate ?? playbackRate;
      const targetSlug = overrides?.animeSlug ?? slug;
      const targetEpisodeId = overrides?.episodeId ?? episodeId;

      if (partyTransport === 'websocket') {
        sendWsPacket({
          type: 'party:playback',
          roomCode: currentParty.roomCode,
          clientId: partyActorId,
          action,
          positionSeconds: pos,
          isPlaying: playing,
          playbackRate: rate,
          animeSlug: targetSlug,
          episodeId: targetEpisodeId,
          episodeTitle: overrides?.episodeTitle,
        });
      }

      if (partyTransport === 'firestore' && firebaseUser && action !== 'heartbeat') {
        void syncWatchPartyRoomToFirestore({
          roomCode: currentParty.roomCode,
          hostUid: firebaseUser.uid,
          hostName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
          animeSlug: targetSlug,
          episodeId: targetEpisodeId,
          isPlaying: playing,
          positionSeconds: pos,
          playbackRate: rate,
        }).catch(() => {});
      }
    },
    [
      partyActorId,
      partyTransport,
      currentTime,
      isPlaying,
      playbackRate,
      slug,
      episodeId,
      sendWsPacket,
      firebaseUser,
      partyDisplayName,
      profile?.displayName,
    ]
  );

  // Detect transport (Node WebSocket vs Vercel serverless Firestore) and connect Watch Party
  useEffect(() => {
    let active = true;
    let reconnectTimer: number | null = null;
    let everOpened = false;

    const connectWebSocket = () => {
      if (!active) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/party`;
      setPartyStatus('connecting');
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!active) return;
        everOpened = true;
        setPartyTransport('websocket');
        setPartyStatus('connected');
        setPartyError(null);

        const activeRoom = partyStateRef.current?.roomCode;
        const urlCode = normalizePartyCode(
          new URLSearchParams(window.location.search).get('party') || ''
        );
        const codeToJoin = activeRoom || (autoJoinedCodeRef.current !== urlCode ? urlCode : null);

        if (codeToJoin) {
          autoJoinedCodeRef.current = codeToJoin;
          ws.send(
            JSON.stringify({
              type: 'party:join',
              roomCode: codeToJoin,
              clientId,
              uid: firebaseUser?.uid,
              displayName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
              photoURL: profile?.photoURL || '',
            })
          );
        }
      };

      ws.onmessage = (event) => {
        if (!active) return;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        const msgType = String(data.type || '');
        if (msgType === 'party:state') {
          const nextState = data.state as WatchPartyState;
          setPartyState(nextState);
          setPartyError(null);
          setSidebarTab('party');

          const currentUrl = new URL(window.location.href);
          if (currentUrl.searchParams.get('party') !== nextState.roomCode) {
            currentUrl.searchParams.set('party', nextState.roomCode);
            window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
          }

          if (nextState.hostClientId !== clientId || autoJoinedCodeRef.current === nextState.roomCode) {
            applyRemotePlayback(nextState, true);
          }
          return;
        }

        if (msgType === 'party:playback') {
          const nextState = data.state as WatchPartyState;
          const actorClientId = String(data.actorClientId || '');
          const action = String(data.action || '');
          setPartyState(nextState);
          if (actorClientId !== clientId) {
            applyRemotePlayback(nextState, action === 'seek' || action === 'episode');
          }
          return;
        }

        if (msgType === 'party:chat') {
          const incomingMsg = data.message as PartyChatMessage;
          setPartyState((prev) =>
            prev
              ? { ...prev, messages: appendMessageIdempotent(prev.messages, incomingMsg) }
              : prev
          );
          if (incomingMsg.kind === 'chat' && incomingMsg.clientId !== clientId) {
            setSidebarTab((currentTab) => {
              if (currentTab !== 'party') {
                setUnreadChatCount((c) => c + 1);
              }
              return currentTab;
            });
          }
          return;
        }

        if (msgType === 'party:left') {
          setPartyState(null);
          const currentUrl = new URL(window.location.href);
          currentUrl.searchParams.delete('party');
          window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
          return;
        }

        if (msgType === 'party:error') {
          const errMsg = String(data.message || 'Watch party error.');
          setPartyError(errMsg);
        }
      };

      ws.onclose = () => {
        if (!active) return;
        if (!everOpened) {
          // Graceful fallback to Firestore transport when WebSocket server is unavailable
          setPartyTransport('firestore');
          setPartyStatus('connected');
          return;
        }
        setPartyStatus('disconnected');
        if (partyStateRef.current) {
          reconnectTimer = window.setTimeout(connectWebSocket, 2000);
        }
      };
    };

    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((health: { mode?: string } | null) => {
        if (!active) return;
        if (health?.mode === 'serverless') {
          setPartyTransport('firestore');
          setPartyStatus('connected');
          const urlCode = normalizePartyCode(
            new URLSearchParams(window.location.search).get('party') || ''
          );
          if (urlCode && autoJoinedCodeRef.current !== urlCode) {
            autoJoinedCodeRef.current = urlCode;
            setFirestoreRoomCode(urlCode);
          }
          return;
        }
        connectWebSocket();
      })
      .catch(() => {
        if (!active) return;
        setPartyTransport('firestore');
        setPartyStatus('connected');
      });

    return () => {
      active = false;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (remoteSyncResetTimerRef.current) window.clearTimeout(remoteSyncResetTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [clientId]);

  // Firestore realtime Watch Party synchronization when in serverless transport mode
  useEffect(() => {
    if (partyTransport !== 'firestore' || !firestoreRoomCode) return;
    if (!firebaseUser) {
      setPartyError(`Sign in to join #${firestoreRoomCode}.`);
      return;
    }

    let latestMessages: PartyChatMessage[] = [];
    let latestRoom: WatchPartyState | null = null;

    const rebuildAndSetState = (syncPlayback: boolean) => {
      if (!latestRoom) return;
      const participantMap = new Map<string, WatchPartyState['participants'][number]>();
      participantMap.set(latestRoom.hostClientId, {
        clientId: latestRoom.hostClientId,
        uid: latestRoom.hostClientId,
        displayName: latestRoom.participants[0]?.displayName || 'Host',
        photoURL: '',
        isHost: true,
        joinedAt: 0,
      });
      for (const msg of latestMessages) {
        if (msg.clientId && !participantMap.has(msg.clientId)) {
          participantMap.set(msg.clientId, {
            clientId: msg.clientId,
            uid: msg.uid,
            displayName: msg.senderName,
            photoURL: msg.senderPhoto || '',
            isHost: msg.clientId === latestRoom.hostClientId,
            joinedAt: msg.createdAt,
          });
        }
      }
      if (!participantMap.has(firebaseUser.uid)) {
        participantMap.set(firebaseUser.uid, {
          clientId: firebaseUser.uid,
          uid: firebaseUser.uid,
          displayName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
          photoURL: profile?.photoURL || '',
          isHost: firebaseUser.uid === latestRoom.hostClientId,
          joinedAt: Date.now(),
        });
      }

      const merged: WatchPartyState = {
        ...latestRoom,
        participants: Array.from(participantMap.values()),
        messages: latestMessages,
      };
      setPartyState(merged);
      setPartyError(null);
      setSidebarTab('party');

      if (syncPlayback) {
        const stamp = `${merged.animeSlug}:${merged.episodeId}:${merged.isPlaying}:${Math.round(
          merged.positionSeconds
        )}:${merged.playbackRate}:${merged.updatedAt}`;
        if (stamp !== lastFirestorePlaybackStampRef.current) {
          lastFirestorePlaybackStampRef.current = stamp;
          applyRemotePlayback(merged, true);
        }
      }
    };

    const unsubRoom = subscribeWatchPartyRoom(
      firestoreRoomCode,
      (room) => {
        if (!room) {
          setPartyState(null);
          setFirestoreRoomCode(null);
          setPartyError('Party ended or not found.');
          return;
        }
        const currentUrl = new URL(window.location.href);
        if (currentUrl.searchParams.get('party') !== room.roomCode) {
          currentUrl.searchParams.set('party', room.roomCode);
          window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
        }
        latestRoom = {
          roomCode: room.roomCode,
          animeSlug: room.animeSlug,
          episodeId: room.episodeId,
          hostClientId: room.hostUid,
          hostOnlyControls: room.hostOnlyControls,
          isPlaying: room.isPlaying,
          positionSeconds: room.positionSeconds,
          playbackRate: room.playbackRate,
          updatedAt: room.updatedAt,
          participants: [
            {
              clientId: room.hostUid,
              uid: room.hostUid,
              displayName: room.hostName,
              photoURL: '',
              isHost: true,
              joinedAt: room.createdAt,
            },
          ],
          messages: latestMessages,
        };
        rebuildAndSetState(true);
      },
      () => {
        setPartyError('Could not sync party.');
      }
    );

    const unsubMsgs = subscribeWatchPartyMessages(
      firestoreRoomCode,
      (msgs) => {
        const mapped: PartyChatMessage[] = msgs.map((m) => ({
          id: m.id,
          clientId: m.senderUid,
          uid: m.senderUid,
          senderName: m.senderName,
          senderPhoto: m.senderPhoto,
          text: m.text,
          kind: 'chat',
          createdAt: m.createdAt,
        }));
        const prevCount = latestMessages.length;
        latestMessages = mapped;
        if (mapped.length > prevCount && mapped[mapped.length - 1]?.clientId !== firebaseUser.uid) {
          setSidebarTab((currentTab) => {
            if (currentTab !== 'party') {
              setUnreadChatCount((c) => c + 1);
            }
            return currentTab;
          });
        }
        rebuildAndSetState(false);
      },
      () => {
        // ignore transient chat listener errors
      }
    );

    return () => {
      unsubRoom();
      unsubMsgs();
    };
  }, [partyTransport, firestoreRoomCode, firebaseUser, partyDisplayName, profile?.displayName, profile?.photoURL, applyRemotePlayback]);

  // Host periodic drift heartbeat while playing (WebSocket mode only)
  useEffect(() => {
    if (partyTransport !== 'websocket' || !partyState || partyState.hostClientId !== clientId || !isPlaying) {
      return;
    }
    const interval = window.setInterval(() => {
      emitPartyPlayback('heartbeat');
    }, 4000);
    return () => window.clearInterval(interval);
  }, [partyTransport, partyState, clientId, isPlaying, emitPartyPlayback]);

  const handlePartyDisplayNameChange = (val: string) => {
    setPartyDisplayName(val);
    try {
      sessionStorage.setItem('anix_party_name', val);
    } catch {
      // ignore
    }
  };

  const handleCreateParty = async () => {
    setPartyError(null);
    const v = videoRef.current;
    const name = sanitizeDisplayName(partyDisplayName || profile?.displayName);

    if (partyTransport === 'firestore') {
      if (!firebaseUser) {
        setPartyError('Sign in to use Watch Party.');
        return;
      }
      const code = generatePartyCode(6);
      try {
        await syncWatchPartyRoomToFirestore({
          roomCode: code,
          hostUid: firebaseUser.uid,
          hostName: name,
          animeSlug: slug,
          episodeId,
          positionSeconds: v?.currentTime ?? currentTime,
          isPlaying: v ? !v.paused : isPlaying,
          playbackRate: v?.playbackRate ?? playbackRate,
          hostOnlyControls: true,
        });
        setFirestoreRoomCode(code);
      } catch {
        setPartyError('Could not create party.');
      }
      return;
    }

    sendWsPacket({
      type: 'party:create',
      clientId,
      uid: firebaseUser?.uid,
      displayName: name,
      photoURL: profile?.photoURL || '',
      animeSlug: slug,
      episodeId,
      positionSeconds: v?.currentTime ?? currentTime,
      isPlaying: v ? !v.paused : isPlaying,
      playbackRate: v?.playbackRate ?? playbackRate,
    });
  };

  const handleJoinParty = async (rawInput: string) => {
    const code = normalizePartyCode(rawInput);
    if (!code) {
      setPartyError('Invalid room code.');
      return;
    }
    setPartyError(null);
    autoJoinedCodeRef.current = code;

    if (partyTransport === 'firestore') {
      if (!firebaseUser) {
        setPartyError('Sign in to join.');
        return;
      }
      try {
        const room = await getWatchPartyFromFirestore(code);
        if (!room) {
          setPartyError('Party not found.');
          return;
        }
        setFirestoreRoomCode(code);
      } catch {
        setPartyError('Party unavailable.');
      }
      return;
    }

    sendWsPacket({
      type: 'party:join',
      roomCode: code,
      clientId,
      uid: firebaseUser?.uid,
      displayName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
      photoURL: profile?.photoURL || '',
    });
  };

  const handleLeaveParty = () => {
    if (partyTransport === 'websocket') {
      sendWsPacket({ type: 'party:leave', clientId });
    }
    setFirestoreRoomCode(null);
    setPartyState(null);
    setPartyError(null);
    autoJoinedCodeRef.current = null;
    const currentUrl = new URL(window.location.href);
    currentUrl.searchParams.delete('party');
    window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
  };

  const handleToggleHostOnly = (hostOnly: boolean) => {
    if (!partyState) return;
    if (partyTransport === 'firestore') {
      if (!firebaseUser) return;
      void syncWatchPartyRoomToFirestore({
        roomCode: partyState.roomCode,
        hostUid: firebaseUser.uid,
        hostName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
        animeSlug: partyState.animeSlug,
        episodeId: partyState.episodeId,
        isPlaying: partyState.isPlaying,
        positionSeconds: partyState.positionSeconds,
        playbackRate: partyState.playbackRate,
        hostOnlyControls: hostOnly,
      }).catch(() => {});
      return;
    }
    sendWsPacket({
      type: 'party:settings',
      roomCode: partyState.roomCode,
      clientId,
      hostOnlyControls: hostOnly,
    });
  };

  const handleSyncNow = () => {
    if (!partyState) return;
    applyRemotePlayback(partyState, true);
    notify('info', 'Synced.');
  };

  const handleSendChat = (text: string) => {
    if (!partyState) return;
    const clean = sanitizeChatText(text);
    if (!clean) return;
    const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (partyTransport === 'websocket') {
      sendWsPacket({
        type: 'party:chat',
        roomCode: partyState.roomCode,
        clientId,
        id: msgId,
        text: clean,
      });
    }
    if (firebaseUser) {
      void postWatchPartyMessageToFirestore({
        roomCode: partyState.roomCode,
        messageId: msgId,
        senderUid: firebaseUser.uid,
        senderName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
        senderPhoto: profile?.photoURL || '',
        text: clean,
      }).catch(() => {});
    }
  };

  const goToEpisode = useCallback(
    (targetEp: Episode, shouldAutoPlay = true) => {
      if (!anime) return;
      autoPlayNextEpisodeRef.current = shouldAutoPlay;
      setNextCountdown(null);
      if (partyStateRef.current && canControlPartyPlayback) {
        emitPartyPlayback('episode', {
          animeSlug: anime.slug,
          episodeId: targetEp.id,
          episodeTitle: targetEp.title,
          positionSeconds: 0,
          isPlaying: shouldAutoPlay,
        });
      }
      navigateWithParty(anime.slug, targetEp.id);
    },
    [anime, canControlPartyPlayback, emitPartyPlayback, navigateWithParty]
  );

  const showNextEpisodeCard = useMemo(() => {
    if (!adjacent.next || nextCardDismissed) return false;
    if (episodeEnded) return true;
    return shouldShowNextEpisodePreview({
      currentTime,
      duration,
      outro: skipTimes.outro,
      dismissed: nextCardDismissed,
      hasNextEpisode: Boolean(adjacent.next),
      fallbackThresholdSeconds: 90,
    });
  }, [adjacent.next, nextCardDismissed, episodeEnded, currentTime, duration, skipTimes.outro]);

  const showEndOfSeriesCard = useMemo(() => {
    if (adjacent.next || endCardDismissed) return false;
    if (episodeEnded) return true;
    return shouldShowEndOfSeriesOverlay({
      currentTime,
      duration,
      outro: skipTimes.outro,
      dismissed: endCardDismissed,
      hasNextEpisode: false,
    });
  }, [adjacent.next, endCardDismissed, episodeEnded, currentTime, duration, skipTimes.outro]);

  const showSkipIntro = useMemo(
    () => isWithinSkipSegment(currentTime, skipTimes.intro) && !episodeEnded,
    [currentTime, skipTimes.intro, episodeEnded]
  );

  const showSkipOutro = useMemo(
    () => isWithinSkipSegment(currentTime, skipTimes.outro) && !episodeEnded,
    [currentTime, skipTimes.outro, episodeEnded]
  );

  const handleSkipIntro = useCallback(() => {
    const seg = skipTimes.intro;
    const v = videoRef.current;
    if (!seg || !v) return;
    const target = Number.isFinite(v.duration) && v.duration > 0 ? Math.min(v.duration - 0.5, seg.end) : seg.end;
    userHasSeekedRef.current = true;
    activeSeekLockRef.current = {
      targetSeconds: target,
      expiresAtMs: Date.now() + 3000,
    };
    try {
      v.currentTime = target;
    } catch {
      return;
    }
    lastUiSecondRef.current = Math.floor(target);
    setSeekFeedback(null);
    setCurrentTime(target);
    emitPartyPlayback('seek', { positionSeconds: target, isPlaying: !v.paused });
  }, [skipTimes.intro, emitPartyPlayback]);

  const handleSkipOutro = useCallback(() => {
    const seg = skipTimes.outro;
    const v = videoRef.current;
    if (!seg) return;
    const decision = resolveSkipOutroAction({
      duration: v?.duration && Number.isFinite(v.duration) ? v.duration : duration,
      outro: seg,
      hasNextEpisode: Boolean(adjacent.next),
    });
    if (decision.action === 'seek' && v) {
      userHasSeekedRef.current = true;
      activeSeekLockRef.current = {
        targetSeconds: decision.targetSeconds,
        expiresAtMs: Date.now() + 3000,
      };
      try {
        v.currentTime = decision.targetSeconds;
      } catch {
        // ignore
      }
      lastUiSecondRef.current = Math.floor(decision.targetSeconds);
      setSeekFeedback(null);
      setCurrentTime(decision.targetSeconds);
      emitPartyPlayback('seek', { positionSeconds: decision.targetSeconds, isPlaying: !v.paused });
    } else if (decision.action === 'next_episode' && adjacent.next) {
      goToEpisode(adjacent.next, true);
    } else {
      setEpisodeEnded(true);
      setEndCardDismissed(false);
    }
  }, [skipTimes.outro, duration, adjacent.next, emitPartyPlayback, goToEpisode]);

  playerShortcutRef.current = (cmd: string, percent?: number) => {
    const v = videoRef.current;
    if (cmd === 'toggle_play') {
      togglePlay();
      revealControls();
      return;
    }
    if (cmd === 'seek_back') {
      performIncrementalSeek(-SEEK_STEP_SECONDS);
      revealControls();
      return;
    }
    if (cmd === 'seek_forward') {
      performIncrementalSeek(SEEK_STEP_SECONDS);
      revealControls();
      return;
    }
    if (cmd === 'volume_up' || cmd === 'volume_down') {
      const baseVol = isMuted ? 0 : volume;
      const delta = cmd === 'volume_up' ? 0.05 : -0.05;
      const nextVol = Math.max(0, Math.min(1, Math.round((baseVol + delta) * 20) / 20));
      setVolume(nextVol);
      setIsMuted(nextVol === 0);
      if (nextVol > 0) setAutoplayMutedBanner(false);
      if (v) {
        v.volume = nextVol;
        v.muted = nextVol === 0;
      }
      showShortcutHud(nextVol === 0 ? 'Muted' : `Volume ${Math.round(nextVol * 100)}%`);
      return;
    }
    if (cmd === 'toggle_mute') {
      const nextMuted = v ? !v.muted : !isMuted;
      toggleMute();
      showShortcutHud(
        nextMuted ? 'Muted' : `Volume ${Math.round((v?.volume ?? volume) * 100)}%`
      );
      return;
    }
    if (cmd === 'toggle_fullscreen') {
      void toggleFullscreen();
      return;
    }
    if (cmd === 'toggle_captions') {
      if (subtitleLang !== 'off') {
        lastActiveSubtitleLangRef.current = subtitleLang;
        setSubtitleLang('off');
        showShortcutHud('Captions: Off');
      } else {
        const nextLang = lastActiveSubtitleLangRef.current || 'en';
        setSubtitleLang(nextLang);
        showShortcutHud(
          nextLang === 'ja'
            ? 'Captions: Japanese'
            : nextLang === 'es'
            ? 'Captions: Spanish'
            : 'Captions: English'
        );
      }
      return;
    }
    if (cmd === 'speed_up' || cmd === 'speed_down') {
      const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
      let nearestIdx = 2;
      let bestDiff = Infinity;
      for (let i = 0; i < speeds.length; i += 1) {
        const diff = Math.abs(speeds[i] - playbackRate);
        if (diff < bestDiff) {
          bestDiff = diff;
          nearestIdx = i;
        }
      }
      const nextIdx =
        cmd === 'speed_up'
          ? Math.min(speeds.length - 1, nearestIdx + 1)
          : Math.max(0, nearestIdx - 1);
      const nextSpeed = speeds[nextIdx];
      handleSpeedChange(nextSpeed);
      showShortcutHud(`Speed ${nextSpeed}x`);
      return;
    }
    if (cmd === 'next_episode') {
      if (adjacent.next && canControlPartyPlayback) {
        goToEpisode(adjacent.next, true);
      }
      return;
    }
    if (cmd === 'prev_episode') {
      if (adjacent.previous && canControlPartyPlayback) {
        goToEpisode(adjacent.previous, true);
      }
      return;
    }
    if (cmd === 'skip_segment') {
      if (showSkipIntro) {
        handleSkipIntro();
        showShortcutHud('Skipped Intro');
      } else if (showSkipOutro) {
        handleSkipOutro();
        showShortcutHud('Skipped Outro');
      }
      return;
    }
    if (cmd === 'toggle_audio') {
      if (hasDubStream) {
        const nextTrack: AudioTrack = resolvedAudioTrack === 'sub' ? 'dub' : 'sub';
        handleAudioTrackChange(nextTrack);
        showShortcutHud(nextTrack === 'dub' ? 'Audio: English Dub' : 'Audio: Japanese Sub');
      }
      return;
    }
    if (cmd === 'toggle_pip') {
      if (v && typeof document !== 'undefined' && 'pictureInPictureEnabled' in document) {
        const doc = document as Document & {
          pictureInPictureElement?: Element | null;
          exitPictureInPicture?: () => Promise<void>;
        };
        const vid = v as HTMLVideoElement & {
          requestPictureInPicture?: () => Promise<unknown>;
        };
        if (doc.pictureInPictureElement && doc.exitPictureInPicture) {
          void doc.exitPictureInPicture().catch(() => {});
          showShortcutHud('Exited Picture-in-Picture');
        } else if (vid.requestPictureInPicture) {
          void vid.requestPictureInPicture().catch(() => {});
          showShortcutHud('Picture-in-Picture');
        }
      }
      return;
    }
    if (cmd === 'seek_percent' && v) {
      const effectiveDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration;
      if (effectiveDur <= 0) return;
      const pct = Math.max(0, Math.min(90, percent ?? 0));
      const target = (pct / 100) * effectiveDur;
      if (enforceGuestWatchGate(v, target)) return;
      userHasSeekedRef.current = true;
      activeSeekLockRef.current = {
        targetSeconds: target,
        expiresAtMs: Date.now() + 3000,
      };
      try {
        v.currentTime = target;
      } catch {
        // ignore if metadata not yet seekable
      }
      setCurrentTime(target);
      setEpisodeEnded(false);
      revealControls();
      showShortcutHud(pct === 0 ? 'Restarted' : `Jump to ${pct}%`);
    }
  };

  const handleVideoTimeUpdate = useCallback(
    (v: HTMLVideoElement) => {
      if (!episode) return;
      if (enforceGuestWatchGate(v, v.currentTime)) return;
      const now = Date.now();
      if (activeSeekLockRef.current && now >= activeSeekLockRef.current.expiresAtMs) {
        activeSeekLockRef.current = null;
      }
      const acceptTimeUpdate = shouldAcceptPlaybackTimeUpdate({
        isScrubbing: isScrubbingRef.current,
        hasPendingIncrementalSeek: pendingIncrementalTargetRef.current !== null,
        isVideoSeeking: v.seeking,
        videoCurrentTime: v.currentTime,
        seekLock: activeSeekLockRef.current,
        nowMs: now,
      });
      const floored = Math.floor(v.currentTime);
      const introBoundaryChanged =
        Boolean(skipTimes.intro) &&
        isWithinSkipSegment(v.currentTime, skipTimes.intro) !==
          isWithinSkipSegment(currentTime, skipTimes.intro);
      const outroBoundaryChanged =
        Boolean(skipTimes.outro) &&
        isWithinSkipSegment(v.currentTime, skipTimes.outro) !==
          isWithinSkipSegment(currentTime, skipTimes.outro);
      if (acceptTimeUpdate) {
        if (floored !== lastUiSecondRef.current || introBoundaryChanged || outroBoundaryChanged) {
          lastUiSecondRef.current = floored;
          setCurrentTime(v.currentTime);
        }
      }
      if (
        resumeTargetRef.current > 1 &&
        restoredPositionRef.current !== episode.id &&
        v.currentTime >= resumeTargetRef.current - 2
      ) {
        restoredPositionRef.current = episode.id;
      }
      if (Number.isFinite(v.duration) && v.duration > 30) {
        if (Math.abs(v.duration - duration) > 1) {
          setDuration(v.duration);
        }
        setRealVideoDuration((prev) =>
          prev !== null && Math.abs(prev - v.duration) < 1 ? prev : v.duration
        );
      }
      if (acceptTimeUpdate && floored > 0 && floored % 15 === 0 && floored !== lastSavedSecRef.current) {
        lastSavedSecRef.current = floored;
        persistProgress(v.currentTime, v.duration || episode.durationSeconds);
      }
    },
    [episode, duration, currentTime, skipTimes.intro, skipTimes.outro, enforceGuestWatchGate, persistProgress]
  );

  const handleVideoSeeked = useCallback(
    (v: HTMLVideoElement) => {
      if (!episode) return;
      const seekPos = v.currentTime;
      const seekDur = v.duration || episode.durationSeconds;
      if (enforceGuestWatchGate(v, seekPos)) return;
      const now = Date.now();
      const lock = activeSeekLockRef.current;
      if (lock && (Math.abs(seekPos - lock.targetSeconds) <= 2 || now >= lock.expiresAtMs)) {
        activeSeekLockRef.current = null;
      }
      if (!activeSeekLockRef.current && !isScrubbingRef.current) {
        lastUiSecondRef.current = Math.floor(seekPos);
        setCurrentTime(seekPos);
      }
      if (resumeTargetRef.current > 1 && seekPos >= resumeTargetRef.current - 2) {
        restoredPositionRef.current = episode.id;
      }
      persistProgress(seekPos, seekDur, userHasSeekedRef.current, false);
      if (userHasSeekedRef.current) {
        if (remoteSeekSyncTimerRef.current !== null) {
          window.clearTimeout(remoteSeekSyncTimerRef.current);
        }
        remoteSeekSyncTimerRef.current = window.setTimeout(() => {
          remoteSeekSyncTimerRef.current = null;
          persistProgress(seekPos, seekDur, true, true);
        }, 800);
      }
      emitPartyPlayback('seek', {
        positionSeconds: seekPos,
        isPlaying: !v.paused,
      });
    },
    [episode, enforceGuestWatchGate, persistProgress, emitPartyPlayback]
  );

  const handleEpisodeEnded = useCallback(
    (v: HTMLVideoElement) => {
      setIsPlaying(false);
      const dur = v.duration || episode?.durationSeconds || duration;
      persistProgress(dur, dur, true, true);

      if (
        adjacent.next &&
        shouldAdvanceOnEpisodeEnd({
          autoNext,
          hasNextEpisode: true,
          canControlPartyPlayback,
        })
      ) {
        goToEpisode(adjacent.next, true);
        return;
      }

      setEpisodeEnded(true);
      setControlsVisible(true);
    },
    [episode?.durationSeconds, duration, persistProgress, adjacent.next, autoNext, canControlPartyPlayback, goToEpisode]
  );

  // Sync sidebar season selection when switching playing episodes
  useEffect(() => {
    if (episode?.seasonNumber) {
      setSelectedSidebarSeason(episode.seasonNumber);
    }
  }, [episode?.seasonNumber, anime?.id]);

  useEffect(() => {
    setSidebarRangeIndex(0);
  }, [selectedSidebarSeason, episodeSortOrder, anime?.id]);

  useEffect(() => {
    return () => {
      downloadAbortRef.current?.abort();
    };
  }, []);

  const sidebarSeasonObj = useMemo(
    () =>
      anime
        ? anime.seasons.find((s) => s.seasonNumber === selectedSidebarSeason) || anime.seasons[0]
        : undefined,
    [anime, selectedSidebarSeason]
  );

  const filteredSidebarEpisodes = useMemo(() => {
    const base = sidebarSeasonObj?.episodes ? filterRealEpisodes(sidebarSeasonObj.episodes) : [];
    const query = episodeSearch.trim().toLowerCase();
    const matched = query
      ? base.filter((ep) => {
          const epStr = String(ep.episodeNumber);
          return (
            epStr === query ||
            epStr.includes(query) ||
            `ep ${epStr}`.includes(query) ||
            `episode ${epStr}`.includes(query) ||
            ep.title.toLowerCase().includes(query)
          );
        })
      : base;

    matched.sort((a, b) =>
      episodeSortOrder === 'asc'
        ? a.episodeNumber - b.episodeNumber
        : b.episodeNumber - a.episodeNumber
    );
    return matched;
  }, [sidebarSeasonObj, episodeSearch, episodeSortOrder]);

  const sidebarEpisodeRanges = useMemo(() => {
    if (episodeSearch.trim() || filteredSidebarEpisodes.length <= 50) {
      return [];
    }
    return buildEpisodeRanges(filteredSidebarEpisodes, 50);
  }, [filteredSidebarEpisodes, episodeSearch]);

  useEffect(() => {
    if (!episode?.id || sidebarEpisodeRanges.length === 0) return;
    const matchIdx = sidebarEpisodeRanges.findIndex((r) =>
      r.episodes.some((ep) => ep.id === episode.id)
    );
    if (matchIdx >= 0) {
      setSidebarRangeIndex(matchIdx);
    }
  }, [episode?.id, sidebarEpisodeRanges]);

  const visibleSidebarEpisodes = useMemo(() => {
    if (sidebarEpisodeRanges.length === 0) return filteredSidebarEpisodes;
    const safeIdx = Math.min(sidebarRangeIndex, sidebarEpisodeRanges.length - 1);
    const slice = [...sidebarEpisodeRanges[safeIdx].episodes];
    if (episodeSortOrder === 'desc') slice.reverse();
    return slice;
  }, [filteredSidebarEpisodes, sidebarEpisodeRanges, sidebarRangeIndex, episodeSortOrder]);

  const loadingLiveSeasons = anime ? isLoadingLiveSeasons(anime.id) : false;

  if ((!anime && loadingExternal) || (anime && !episode && loadingLiveSeasons)) {
    return (
      <main className="min-h-screen bg-transparent pt-28 pb-16 px-4 flex items-center justify-center">
        <div className="text-center space-y-3">
          <Loader2 className="w-9 h-9 text-madder-400 animate-spin mx-auto" />
          <p className="text-sm font-mono text-slate-300">Loading...</p>
        </div>
      </main>
    );
  }

  if (!anime || !episode || !effectiveSource) {
    return (
      <main className="min-h-screen bg-transparent pt-28 pb-16 px-4">
        <div className="max-w-xl mx-auto p-6 text-center space-y-4">
          <h1 className="font-display text-2xl font-bold text-white">Not Found</h1>
          <p className="text-sm text-slate-400">
            Episode unavailable.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-5">
            <button
              type="button"
              onClick={() => onNavigate(anime ? `/anime/${anime.slug}` : '/browse')}
              className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-slate-200 hover:text-white cursor-pointer"
            >
              <Home className="w-4 h-4" />
              <span>Home</span>
            </button>
          </div>
        </div>
      </main>
    );
  }

  const displayedTime = isScrubbing ? scrubTime : currentTime;
  const progressPct = duration > 0 ? Math.min(100, (displayedTime / duration) * 100) : 0;

  const offlineEpKey = buildOfflineEpisodeKey(anime.slug, episode.id, resolvedAudioTrack);
  const savedOfflineEpisode = getSavedEpisode(anime.slug, episode.id, resolvedAudioTrack);
  const isExplicitOfflineRoute =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('offline') === '1';
  const isOfflineModeRoute = !isOnline || isExplicitOfflineRoute;
  const isPlayingSavedOffline = Boolean(savedOfflineEpisode && isOfflineModeRoute);
  isPlayingSavedOfflineRef.current = isPlayingSavedOffline;
  const activeOfflineDl = getActiveDownload(offlineEpKey);

  const handleSaveCurrentEpisodeOffline = async () => {
    if (activeOfflineDl) {
      cancelOfflineDownload(offlineEpKey);
      notify('info', 'Cancelled.');
      return;
    }
    if (savedOfflineEpisode) {
      onNavigate('/downloads');
      return;
    }
    const chosenQuality = streamQuality !== 'auto' ? streamQuality : 'auto';
    const estimateQuality =
      chosenQuality === 'auto' ? resolveNetworkAdaptiveQuality('auto') : chosenQuality;
    await saveEpisodeOffline({
      animeId: anime.id,
      animeSlug: anime.slug,
      animeTitle: activeSeasonObj?.streamTitle || anime.title,
      anilistId: activeSeasonObj?.anilistId || anime.anilistId,
      posterImage: pickNonAiImageUrl(anime.posterImage, anime.coverImage),
      episodeId: episode.id,
      seasonNumber: episode.seasonNumber,
      streamSeasonNumber: activeSeasonObj?.anilistId ? 1 : episode.seasonNumber,
      episodeNumber: episode.episodeNumber,
      episodeTitle: episode.title,
      durationSeconds: episode.durationSeconds,
      estimatedTotalBytes:
        probedEpBytes ?? estimateEpisodeDownloadBytes(episode, estimateQuality),
      audioTrack: resolvedAudioTrack,
      quality: chosenQuality,
    });
  };

  const handleDownloadCurrentEpisode = async () => {
    if (!firebaseUser) {
      openSignInGate('offline_download');
      return;
    }
    if (isDownloadingEpisode) {
      downloadAbortRef.current?.abort();
      setIsDownloadingEpisode(false);
      setDownloadPct(null);
      notify('info', 'Cancelled.');
      return;
    }

    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setIsDownloadingEpisode(true);
    setDownloadPct(null);
    notify('info', `Preparing Ep. ${episode.episodeNumber}...`);

    try {
      await downloadEpisodeVideo({
        animeTitle: activeSeasonObj?.streamTitle || anime.title,
        anilistId: activeSeasonObj?.anilistId || anime.anilistId,
        seasonNumber: activeSeasonObj?.anilistId ? 1 : episode.seasonNumber,
        episodeNumber: episode.episodeNumber,
        audioTrack: resolvedAudioTrack,
        quality: streamQuality !== 'auto' ? streamQuality : 'auto',
        signal: controller.signal,
        onProgress: (pct) => setDownloadPct(pct),
      });
      notify('success', `Ep. ${episode.episodeNumber} exported.`);
    } catch (err) {
      if (!controller.signal.aborted) {
        notify(
          'error',
          err instanceof Error ? err.message : 'Export failed.'
        );
      }
    } finally {
      if (downloadAbortRef.current === controller) {
        downloadAbortRef.current = null;
        setIsDownloadingEpisode(false);
        setDownloadPct(null);
      }
    }
  };
  const fallbackBackPath = `/anime/${anime.slug}`;
  const handleBackClick = () => {
    if (onGoBack) {
      onGoBack(fallbackBackPath);
    } else {
      onNavigate(returnTo || fallbackBackPath);
    }
  };

  return (
    <main className="min-h-screen bg-transparent pt-20 pb-24 lg:pb-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-8">
        {/* Top Breadcrumb Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBackClick}
              className="inline-flex items-center gap-2 text-sm text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>

            <span className="text-slate-700 select-none" aria-hidden="true">/</span>

            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 text-sm text-slate-300 hover:text-madder-300 transition-colors whitespace-nowrap shrink-0"
            >
              <Home className="w-4 h-4" />
              <span>Home</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setSidebarTab('party');
                setUnreadChatCount(0);
              }}
              className={`inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold transition-colors cursor-pointer ${
                partyState
                  ? 'text-madder-300'
                  : 'text-slate-200 hover:text-madder-300'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>
                {partyState
                  ? `Party #${partyState.roomCode} (${partyState.participants.length})`
                  : 'Watch Party'}
              </span>
            </button>
            {canAccessAdminConsole && (
              <button
                type="button"
                onClick={() => setAdminModalOpen(true)}
                className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-300 hover:text-madder-200 cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Sources</span>
              </button>
            )}
          </div>
        </div>

        {/* Main Theater Split: Player + Side Numbered Episodes Grid */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-5 lg:gap-6 items-start">
          {/* Custom Video Player Surface */}
          <div className="md:col-span-8 space-y-4">
            <div
              ref={playerContainerRef}
              onPointerDown={(e) => {
                lastPointerTypeRef.current = e.pointerType || 'mouse';
                if (controlsVisible) {
                  revealControls();
                }
              }}
              onMouseMove={() => {
                if (lastPointerTypeRef.current !== 'touch') {
                  revealControls();
                }
              }}
              onMouseLeave={() => {
                if (isPlaying && !isScrubbing) {
                  setControlsVisible(false);
                }
              }}
              style={
                pseudoFullscreen || isFullscreen
                  ? {
                      position: 'fixed',
                      top: 0,
                      right: 0,
                      bottom: 0,
                      left: 0,
                      width: '100%',
                      height: '100%',
                    }
                  : undefined
              }
              className={`sora-player-fullscreen-root ${
                pseudoFullscreen || isFullscreen
                  ? 'fixed inset-0 z-[100] w-full h-full bg-black overflow-hidden select-none'
                  : 'relative w-[90%] sm:w-full max-w-[740px] mx-auto aspect-video rounded-xl overflow-hidden bg-[#07130F]/90 border border-white/[0.06] select-none'
              } ${isFullscreen && isPlaying && !controlsVisible ? 'cursor-none' : ''}`}
            >
              <div
                ref={playerStageRef}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                onPointerCancel={handleStagePointerCancelOrLeave}
                onPointerLeave={handleStagePointerCancelOrLeave}
                onContextMenu={(e) => {
                  if (isFullscreen) e.preventDefault();
                }}
                style={
                  cssLandscapeRotated
                    ? {
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        width: `${Math.max(viewportSize.width, viewportSize.height, 320)}px`,
                        height: `${Math.min(viewportSize.width, viewportSize.height) || 320}px`,
                        transform: 'translate(-50%, -50%) rotate(90deg)',
                        transformOrigin: 'center center',
                      }
                    : pseudoFullscreen || isFullscreen
                      ? {
                          position: 'relative',
                          width: '100%',
                          height: '100%',
                        }
                      : undefined
                }
                className={`${
                  pseudoFullscreen || isFullscreen
                    ? 'relative w-full h-full bg-transparent'
                    : 'relative w-full h-full bg-[#07130F]/85'
                } touch-none`}
              >
              {!allowanceEvaluation.allowed ? (
                /* 11th Episode Blocked: Daily Free Episode Allowance Exhausted Notification */
                <div
                  data-player-interactive="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  className="relative w-full h-full flex flex-col items-center justify-center bg-[#07130F]/95 p-6 sm:p-10 text-center overflow-y-auto"
                >
                  <div className="relative z-10 max-w-lg space-y-4">
                    <p className="text-xs font-mono font-semibold uppercase tracking-widest text-madder-400">
                      Daily Limit
                    </p>
                    <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
                      Viewing Limit Reached
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                      Resets 8:00 AM WAT ({formatTimeUntilReset(Date.now(), nextResetTimestampMs)}).
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() => onNavigate('/profile?section=membership')}
                        className="px-4 py-2.5 rounded-lg bg-madder-600 hover:bg-madder-500 border-0 text-xs sm:text-sm font-semibold text-white transition-colors cursor-pointer"
                      >
                        Go Premium
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate(anime.linkedNovelSlug ? `/novel/${anime.linkedNovelSlug}` : '/manga')}
                        className="px-4 py-2.5 rounded-lg bg-white/10 hover:bg-white/15 border border-white/[0.08] text-xs sm:text-sm font-medium text-slate-100 transition-colors cursor-pointer"
                      >
                        {anime.linkedNovelSlug ? 'Read Novel' : 'Read Manga'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : effectiveSource.sourceType === 'embed' && activeEmbedUrl ? (
                /* Authorized Streaming Embed */
                <iframe
                  src={activeEmbedUrl}
                  title={`${anime.title} — ${episode.title}`}
                  allow="autoplay; fullscreen; picture-in-picture"
                  allowFullScreen
                  className="w-full h-full border-0"
                />
              ) : (
                /* Unified Cinema Video Player */
                <>
                  {effectiveSource.sourceType === 'unavailable' || videoLoadFailed ? (
                    <VideoPlayer
                      key={`${episode.id}::${resolvedAudioTrack}`}
                      animeSlug={anime.slug}
                      animeTitle={activeSeasonObj?.streamTitle || anime.title}
                      anilistId={activeSeasonObj?.anilistId || anime.anilistId}
                      seasonNumber={activeSeasonObj?.anilistId ? 1 : episode.seasonNumber}
                      episodeNumber={episode.episodeNumber}
                      episodeId={episode.id}
                      poster={
                        pickNonAiImageUrl(
                          episode.thumbnail,
                          anime.coverImage,
                          anime.fallbackCoverImage,
                          anime.posterImage
                        ) || undefined
                      }
                      audioTrack={resolvedAudioTrack}
                      preferredQuality={streamQuality}
                      subtitleLang={subtitleLang}
                      preferOffline={isExplicitOfflineRoute}
                      controlsMode="external"
                      fillContainer={isFullscreen}
                      externalVideoRef={videoRef}
                      initialPositionSeconds={videoPlayerInitialPosition}
                      videoBrightness={brightness}
                      disableInternalClick
                      autoPlay={resolveTrackSwitchAutoPlay({
                        pendingTrackSwitch,
                        episodeId: episode.id,
                        baseAutoPlay:
                          !(partyState && partyState.episodeId === episode.id) &&
                          !shouldRequireGuestWatchSignIn({
                            isAuthenticated: Boolean(firebaseUser),
                            isOnline,
                            isPlayingSavedOffline: isPlayingSavedOfflineRef.current,
                            currentTimeSeconds: videoPlayerInitialPosition,
                          }),
                      })}
                      isAdmin={canAccessAdminConsole}
                      fallbackApiOrigin={liveSyncState?.mainWebUrl}
                      onManageSource={() => setAdminModalOpen(true)}
                      onSwitchToSub={() => handleAudioTrackChange('sub')}
                      onTogglePlay={togglePlay}
                      onAutoplayMutedFallback={() => {
                        setIsMuted(true);
                        setAutoplayMutedBanner(true);
                      }}
                      onQualityLevelsChange={setStreamQualityOptions}
                      onSubtitleCueChange={setStreamSubtitleText}
                      onStreamSkipTimes={setStreamSkipTimes}
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        if (Number.isFinite(v.duration) && v.duration > 0) {
                          setDuration(v.duration);
                          if (v.duration > 30) {
                            setRealVideoDuration((prev) =>
                              prev !== null && Math.abs(prev - v.duration) < 1 ? prev : v.duration
                            );
                          }
                        } else {
                          setDuration(episode.durationSeconds);
                        }
                        v.volume = volume;
                        v.muted = v.muted || isMuted;
                        v.playbackRate = playbackRate;

                        if (pendingQualitySwitchRef.current) {
                          const pending = pendingQualitySwitchRef.current;
                          pendingQualitySwitchRef.current = null;
                          setPendingTrackSwitch(null);
                          if (pending.episodeId === episode.id) {
                            lockedInitialResumeRef.current = {
                              episodeId: episode.id,
                              seconds: pending.positionSeconds,
                            };
                            v.playbackRate = pending.rate || playbackRate;
                            restoredPositionRef.current = episode.id;
                            if (
                              shouldSeekToInitialPosition({
                                currentTime: v.currentTime,
                                targetSeconds: pending.positionSeconds,
                                durationSeconds: v.duration,
                                toleranceSeconds: 2.5,
                              }) &&
                              v.readyState >= 3
                            ) {
                              try {
                                v.currentTime = pending.positionSeconds;
                                setCurrentTime(pending.positionSeconds);
                              } catch {
                                // VideoPlayer startPosition + canplay handles HLS seek cleanly
                              }
                            } else if (pending.positionSeconds > 0.5) {
                              setCurrentTime(pending.positionSeconds);
                            }
                            if (pending.wasPlaying && v.readyState >= 3 && v.paused) {
                              void v.play().catch(() => {});
                            }
                            return;
                          }
                        }

                        if (partyStateRef.current && partyStateRef.current.episodeId === episode.id) {
                          applyRemotePlayback(partyStateRef.current, true);
                          restoredPositionRef.current = episode.id;
                          return;
                        }
                        if (resumeTargetRef.current <= 1) {
                          restoredPositionRef.current = episode.id;
                        }
                        if (autoPlayNextEpisodeRef.current && v.readyState >= 3) {
                          if (enforceGuestWatchGate(v, resumeTargetRef.current > 1 ? resumeTargetRef.current : v.currentTime)) {
                            autoPlayNextEpisodeRef.current = false;
                            return;
                          }
                          autoPlayNextEpisodeRef.current = false;
                          if (v.paused) {
                            void v.play().catch((err: unknown) => {
                              const errName = err instanceof Error ? err.name : '';
                              if (errName === 'AbortError') {
                                autoPlayNextEpisodeRef.current = true;
                                return;
                              }
                              if (errName === 'NotAllowedError' && !v.muted) {
                                v.muted = true;
                                setIsMuted(true);
                                setAutoplayMutedBanner(true);
                                void v.play().catch(() => {});
                              }
                            });
                          }
                        }
                      }}
                      onDurationChange={(e) => {
                        const v = e.currentTarget;
                        if (Number.isFinite(v.duration) && v.duration > 0) {
                          setDuration(v.duration);
                        }
                      }}
                      onTimeUpdate={(e) => {
                        handleVideoTimeUpdate(e.currentTarget);
                      }}
                      onPlay={(e) => {
                        if (enforceGuestWatchGate(e.currentTarget, e.currentTarget.currentTime)) return;
                        autoPlayNextEpisodeRef.current = false;
                        setIsPlaying(true);
                        setEpisodeEnded(false);
                        revealControls();
                        emitPartyPlayback('play', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: true,
                        });
                      }}
                      onPause={(e) => {
                        setIsPlaying(false);
                        setControlsVisible(true);
                        persistProgress(
                          e.currentTarget.currentTime,
                          e.currentTarget.duration || episode.durationSeconds,
                          false,
                          true
                        );
                        emitPartyPlayback('pause', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: false,
                        });
                      }}
                      onSeeked={(e) => {
                        handleVideoSeeked(e.currentTarget);
                      }}
                      onEnded={(e) => {
                        handleEpisodeEnded(e.currentTarget);
                      }}
                    />
                  ) : (
                    <video
                      key={`${episode.id}::${resolvedAudioTrack}`}
                      ref={videoRef}
                      src={activeVideoUrl}
                      poster={
                        pickNonAiImageUrl(
                          episode.thumbnail,
                          anime.coverImage,
                          anime.fallbackCoverImage,
                          anime.posterImage
                        ) || undefined
                      }
                      playsInline
                      preload="auto"
                      style={
                        brightness !== 1 || isFullscreen || pseudoFullscreen
                          ? {
                              ...(brightness !== 1 ? { filter: `brightness(${brightness})` } : {}),
                              ...(isFullscreen || pseudoFullscreen
                                ? { width: '100%', height: '100%' }
                                : {}),
                            }
                          : undefined
                      }
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        setDuration(v.duration || episode.durationSeconds);
                        if (Number.isFinite(v.duration) && v.duration > 30) {
                          setRealVideoDuration((prev) =>
                            prev !== null && Math.abs(prev - v.duration) < 1 ? prev : v.duration
                          );
                        }
                        v.volume = volume;
                        v.muted = isMuted;
                        v.playbackRate = playbackRate;

                        // Seamless mid-playback quality or audio track switch restoration (same episode only)
                        if (pendingQualitySwitchRef.current) {
                          const pending = pendingQualitySwitchRef.current;
                          pendingQualitySwitchRef.current = null;
                          setPendingTrackSwitch(null);
                          if (pending.episodeId === episode.id) {
                            lockedInitialResumeRef.current = {
                              episodeId: episode.id,
                              seconds: pending.positionSeconds,
                            };
                            if (
                              shouldSeekToInitialPosition({
                                currentTime: v.currentTime,
                                targetSeconds: pending.positionSeconds,
                                durationSeconds: v.duration,
                                toleranceSeconds: 1.5,
                              })
                            ) {
                              try {
                                v.currentTime = pending.positionSeconds;
                                setCurrentTime(pending.positionSeconds);
                              } catch {
                                // ignore
                              }
                            }
                            v.playbackRate = pending.rate || playbackRate;
                            restoredPositionRef.current = episode.id;
                            if (pending.wasPlaying) {
                              if (v.readyState >= 3) {
                                void v.play().catch(() => {});
                              } else {
                                autoPlayNextEpisodeRef.current = true;
                              }
                            } else {
                              autoPlayNextEpisodeRef.current = false;
                            }
                            return;
                          }
                        }

                        if (partyStateRef.current && partyStateRef.current.episodeId === episode.id) {
                          applyRemotePlayback(partyStateRef.current, true);
                          restoredPositionRef.current = episode.id;
                          return;
                        }

                        // Resume from saved position once per episode load
                        if (
                          restoredPositionRef.current !== episode.id &&
                          resumeTargetRef.current > 1 &&
                          Number.isFinite(v.duration) &&
                          resumeTargetRef.current < v.duration - 1
                        ) {
                          try {
                            v.currentTime = resumeTargetRef.current;
                            setCurrentTime(resumeTargetRef.current);
                            restoredPositionRef.current = episode.id;
                          } catch {
                            // retry on canplay
                          }
                        } else if (resumeTargetRef.current <= 1) {
                          restoredPositionRef.current = episode.id;
                        }

                        if (autoPlayNextEpisodeRef.current) {
                          if (enforceGuestWatchGate(v, resumeTargetRef.current > 1 ? resumeTargetRef.current : v.currentTime)) {
                            autoPlayNextEpisodeRef.current = false;
                            return;
                          }
                          autoPlayNextEpisodeRef.current = false;
                          if (v.paused) {
                            void v.play().catch((err: unknown) => {
                              const errName = err instanceof Error ? err.name : '';
                              if (errName === 'AbortError') {
                                autoPlayNextEpisodeRef.current = true;
                                return;
                              }
                              if (errName === 'NotAllowedError' && !v.muted) {
                                v.muted = true;
                                setIsMuted(true);
                                setAutoplayMutedBanner(true);
                                void v.play().catch(() => {});
                              }
                            });
                          }
                        }
                      }}
                      onCanPlay={(e) => {
                        setIsDirectBuffering(false);
                        const v = e.currentTarget;
                        if (!autoPlayNextEpisodeRef.current) return;
                        if (partyStateRef.current && partyStateRef.current.episodeId === episode.id) return;
                        if (enforceGuestWatchGate(v, resumeTargetRef.current > 1 ? resumeTargetRef.current : v.currentTime)) {
                          autoPlayNextEpisodeRef.current = false;
                          return;
                        }
                        autoPlayNextEpisodeRef.current = false;
                        if (v.paused) {
                          void v.play().catch((err: unknown) => {
                            const errName = err instanceof Error ? err.name : '';
                            if (errName === 'NotAllowedError' && !v.muted) {
                              v.muted = true;
                              setIsMuted(true);
                              setAutoplayMutedBanner(true);
                              void v.play().catch(() => {});
                            }
                          });
                        }
                      }}
                      onCanPlayThrough={() => setIsDirectBuffering(false)}
                      onWaiting={() => setIsDirectBuffering(true)}
                      onSeeking={() => setIsDirectBuffering(true)}
                      onPlaying={() => setIsDirectBuffering(false)}
                      onDurationChange={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) {
                          setDuration(d);
                          if (d > 30) {
                            setRealVideoDuration((prev) =>
                              prev !== null && Math.abs(prev - d) < 1 ? prev : d
                            );
                          }
                        }
                      }}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (!v.paused && v.readyState >= 2) {
                          setIsDirectBuffering((prev) => (prev ? false : prev));
                        }
                        handleVideoTimeUpdate(v);
                      }}
                      onPlay={(e) => {
                        if (enforceGuestWatchGate(e.currentTarget, e.currentTarget.currentTime)) return;
                        setIsDirectBuffering(false);
                        autoPlayNextEpisodeRef.current = false;
                        setIsPlaying(true);
                        setEpisodeEnded(false);
                        revealControls();
                        emitPartyPlayback('play', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: true,
                        });
                      }}
                      onPause={(e) => {
                        setIsDirectBuffering(false);
                        setIsPlaying(false);
                        setControlsVisible(true);
                        persistProgress(
                          e.currentTarget.currentTime,
                          e.currentTarget.duration || episode.durationSeconds,
                          false,
                          true
                        );
                        emitPartyPlayback('pause', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: false,
                        });
                      }}
                      onSeeked={(e) => {
                        setIsDirectBuffering(false);
                        handleVideoSeeked(e.currentTarget);
                      }}
                      onEnded={(e) => {
                        setIsDirectBuffering(false);
                        handleEpisodeEnded(e.currentTarget);
                      }}
                      onError={() => {
                        setIsDirectBuffering(false);
                        setVideoLoadFailed(true);
                      }}
                      className="w-full h-full object-contain bg-transparent cursor-pointer"
                    />
                  )}

                  {!(effectiveSource.sourceType === 'unavailable' || videoLoadFailed) &&
                    isDirectBuffering && (
                      <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#07130F]/35">
                        <Loader2 className="w-7 h-7 text-madder-400 animate-spin" />
                      </div>
                    )}

                  {/* Tap for Sound Pill when browser muted autoplay */}
                  {autoplayMutedBanner && isPlaying && (
                    <button
                      type="button"
                      data-player-interactive="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        const v = videoRef.current;
                        if (v) {
                          v.muted = false;
                          if (v.volume === 0) {
                            v.volume = 0.85;
                            setVolume(0.85);
                          }
                        }
                        setIsMuted(false);
                        setAutoplayMutedBanner(false);
                      }}
                      className={`absolute left-3 sm:left-4 z-30 inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.95)] hover:text-madder-300 transition-colors cursor-pointer ${
                        isFullscreen ? 'top-14 sm:top-16' : 'top-3 sm:top-4'
                      }`}
                    >
                      <VolumeX className="w-3.5 h-3.5 text-madder-400" />
                      <span>Unmute</span>
                    </button>
                  )}

                  {/* 2x Press-and-Hold Speed Indicator */}
                  {isHoldSpeedActive && (
                    <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.95)]">
                      <FastForward className="w-3.5 h-3.5 text-madder-400" />
                      <span>2x Speed</span>
                    </div>
                  )}

                  {/* Keyboard Shortcut Confirmation HUD */}
                  {shortcutHud && !isHoldSpeedActive && (
                    <div
                      key={shortcutHud.nonce}
                      className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-lg bg-black/55 border border-white/[0.06] text-xs font-mono font-semibold text-white backdrop-blur-sm animate-fade-in"
                    >
                      {shortcutHud.label}
                    </div>
                  )}

                  {/* Left / Right Incremental Seek Indicator (+10s / +20s / -10s / -20s) */}
                  {seekFeedback && (
                    <div
                      key={seekFeedback.nonce}
                      className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-1.5 px-4 py-3 rounded-xl bg-black/55 border border-white/[0.06] text-white backdrop-blur-sm animate-fade-in ${
                        seekFeedback.direction === 'left'
                          ? 'left-6 sm:left-12'
                          : 'right-6 sm:right-12'
                      }`}
                    >
                      {seekFeedback.direction === 'left' ? (
                        <Rewind className="w-6 h-6 text-madder-400" />
                      ) : (
                        <FastForward className="w-6 h-6 text-madder-400" />
                      )}
                      <span className="text-xs sm:text-sm font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatSeekBadgeLabel(seekFeedback.totalSeconds)}
                      </span>
                    </div>
                  )}

                  {/* Vertical Translucent Edge Sliders — Volume (Left) & Brightness (Right) */}
                  {swipeHud && (
                    <div
                      className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-30 flex flex-col items-center justify-between gap-2 py-2.5 px-2 h-[58%] min-h-[124px] max-h-[248px] rounded-full bg-black/25 backdrop-blur-[2px] border border-white/[0.08] text-white transition-opacity duration-300 ${
                        swipeHud.kind === 'brightness'
                          ? 'right-3 sm:right-5'
                          : 'left-3 sm:left-5'
                      } ${swipeHudVisible ? 'opacity-100' : 'opacity-0'}`}
                    >
                      {swipeHud.kind === 'brightness' ? (
                        <Sun className="w-4 h-4 text-amber-300/95 shrink-0 drop-shadow" />
                      ) : swipeHud.percent === 0 ? (
                        <VolumeX className="w-4 h-4 text-madder-400/95 shrink-0 drop-shadow" />
                      ) : (
                        <Volume2 className="w-4 h-4 text-madder-400/95 shrink-0 drop-shadow" />
                      )}

                      <div className="relative w-1.5 flex-1 min-h-[72px] rounded-full bg-white/20 overflow-hidden">
                        <div
                          className={`absolute inset-x-0 bottom-0 rounded-full transition-[height] duration-75 ${
                            swipeHud.kind === 'brightness'
                              ? 'bg-amber-300/85'
                              : 'bg-madder-500/85'
                          }`}
                          style={{
                            height: `${computeSwipeSliderFillPercent(
                              swipeHud.kind,
                              swipeHud.percent
                            )}%`,
                          }}
                        />
                      </div>

                      <span className="text-[10px] font-mono font-semibold text-white/90 tabular-nums leading-none drop-shadow">
                        {swipeHud.percent}%
                      </span>
                    </div>
                  )}

                  {/* Rendered Subtitles Overlay (Default 2x Size + User-Configurable Size, Color & Outline/Backdrop) */}
                  {activeSubtitleText && (
                    <div
                      className={`pointer-events-none absolute inset-x-3 sm:inset-x-8 flex justify-center z-10 transition-all duration-200 ${
                        controlsVisible || !isPlaying
                          ? 'bottom-14 sm:bottom-20'
                          : 'bottom-4 sm:bottom-8'
                      }`}
                    >
                      <p
                        className={`font-semibold text-center max-w-4xl whitespace-pre-line transition-all ${
                          captionSize === 'sm'
                            ? 'text-sm sm:text-base md:text-lg leading-snug'
                            : captionSize === 'lg'
                              ? 'text-2xl sm:text-3xl md:text-4xl leading-snug'
                              : captionSize === 'xl'
                                ? 'text-3xl sm:text-4xl md:text-[42px] leading-snug'
                                : 'text-xl sm:text-2xl md:text-3xl leading-snug'
                        } ${
                          captionColor === 'yellow'
                            ? 'text-yellow-300'
                            : captionColor === 'cyan'
                              ? 'text-emerald-300'
                              : captionColor === 'green'
                                ? 'text-emerald-300'
                                : 'text-white'
                        } ${
                          captionBackdrop === 'dim'
                            ? 'bg-black/65 px-3.5 py-1.5 rounded-lg backdrop-blur-[2px] drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)]'
                            : captionBackdrop === 'solid'
                              ? 'bg-black/95 px-3.5 py-1.5 rounded-lg'
                              : captionBackdrop === 'none'
                                ? ''
                                : '[text-shadow:0_2px_8px_rgba(0,0,0,0.98),0_0_4px_rgba(0,0,0,0.95),-1.2px_-1.2px_0_rgba(0,0,0,0.9),1.2px_-1.2px_0_rgba(0,0,0,0.9),-1.2px_1.2px_0_rgba(0,0,0,0.9),1.2px_1.2px_0_rgba(0,0,0,0.9)]'
                        }`}
                      >
                        {activeSubtitleText}
                      </p>
                    </div>
                  )}

                  {/* Floating Skip Intro / Skip Outro Buttons */}
                  {(showSkipIntro || showSkipOutro) && (
                    <div
                      data-player-interactive="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      className={`absolute right-3 sm:right-5 z-30 flex items-center gap-2 transition-all duration-300 ${
                        showNextEpisodeCard || showEndOfSeriesCard
                          ? 'bottom-52 sm:bottom-56'
                          : controlsVisible || !isPlaying
                            ? 'bottom-20 sm:bottom-24'
                            : 'bottom-6 sm:bottom-8'
                      }`}
                    >
                      {showSkipIntro && (
                        <button
                          type="button"
                          onClick={handleSkipIntro}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-black/65 hover:bg-madder-600 border border-white/[0.15] hover:border-madder-400 text-xs sm:text-sm font-semibold text-white backdrop-blur-sm transition-all cursor-pointer"
                        >
                          <span>Skip Intro</span>
                          <SkipForward className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {showSkipOutro && (
                        <button
                          type="button"
                          onClick={handleSkipOutro}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-black/65 hover:bg-madder-600 border border-white/[0.15] hover:border-madder-400 text-xs sm:text-sm font-semibold text-white backdrop-blur-sm transition-all cursor-pointer"
                        >
                          <span>Skip Outro</span>
                          <SkipForward className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}

                  {/* YouTube-Style Next Episode Preview Card */}
                  {showNextEpisodeCard && adjacent.next && (
                    <div
                      data-player-interactive="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      className={`absolute right-3 sm:right-5 z-30 w-[min(320px,calc(100%-1.5rem))] rounded-xl bg-[#07130F]/90 border border-white/[0.08] shadow-lg backdrop-blur-md overflow-hidden transition-all duration-300 animate-fade-in ${
                        controlsVisible || !isPlaying
                          ? 'bottom-20 sm:bottom-24'
                          : 'bottom-4 sm:bottom-6'
                      }`}
                    >
                      {nextCountdown !== null && autoNext && !autoplayCanceled && (
                        <div className="h-1 w-full bg-white/10">
                          <div
                            className="h-full bg-madder-500 transition-all duration-1000 linear"
                            style={{
                              width: `${Math.max(
                                0,
                                Math.min(100, (nextCountdown / (episodeEnded ? 5 : 10)) * 100)
                              )}%`,
                            }}
                          />
                        </div>
                      )}
                      <div className="p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-madder-300">
                            {nextCountdown !== null && autoNext && !autoplayCanceled
                              ? `Next in ${nextCountdown}s`
                              : 'Next'}
                          </span>
                          <button
                            type="button"
                            aria-label="Dismiss next episode preview"
                            onClick={() => {
                              setNextCardDismissed(true);
                              setNextCountdown(null);
                            }}
                            className="p-0.5 rounded bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="w-24 h-14 rounded-lg overflow-hidden shrink-0 bg-[#0F261E]">
                            <AnimeBackdropImage
                              anime={anime}
                              extraCandidates={[adjacent.next.thumbnail]}
                              alt={adjacent.next.title}
                              disablePortraitLayer
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] text-slate-400 truncate">{anime.title}</p>
                            <p className="text-xs font-mono text-madder-300">
                              Season {adjacent.next.seasonNumber} · Episode{' '}
                              {adjacent.next.episodeNumber}
                            </p>
                            <p className="text-xs font-semibold text-white truncate">
                              {adjacent.next.title}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          {nextCountdown !== null && autoNext && !autoplayCanceled ? (
                            <button
                              type="button"
                              onClick={() => {
                                setAutoplayCanceled(true);
                                setNextCountdown(null);
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 border-0 text-[11px] font-medium text-slate-200 cursor-pointer"
                            >
                              Cancel
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {autoNext
                                ? episodeEnded
                                  ? 'Paused'
                                  : 'Auto-next'
                                : 'Auto-next off'}
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={!canControlPartyPlayback}
                            onClick={() => goToEpisode(adjacent.next!, true)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-madder-600 hover:bg-madder-500 disabled:opacity-45 border-0 text-xs font-semibold text-white transition-colors cursor-pointer"
                          >
                            <span>Episode {adjacent.next.episodeNumber}</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* End-of-Series / Season Complete Overlay (Final Episode Only) */}
                  {showEndOfSeriesCard && !adjacent.next && (
                    <div
                      data-player-interactive="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      className={`absolute right-3 sm:right-5 z-30 w-[min(300px,calc(100%-1.5rem))] rounded-xl bg-[#07130F]/90 border border-white/[0.08] shadow-lg backdrop-blur-md p-3.5 space-y-3 transition-all duration-300 animate-fade-in ${
                        controlsVisible || !isPlaying
                          ? 'bottom-20 sm:bottom-24'
                          : 'bottom-4 sm:bottom-6'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-emerald-300">
                          {anime.type === 'Movie' ? 'Complete' : 'Season Complete'}
                        </span>
                        <button
                          type="button"
                          aria-label="Dismiss completion card"
                          onClick={() => setEndCardDismissed(true)}
                          className="p-0.5 rounded bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        Final episode of{' '}
                        <span className="text-white font-semibold">{anime.title}</span>.
                      </p>
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const v = videoRef.current;
                            if (v) {
                              v.currentTime = 0;
                              void v.play().catch(() => {});
                            }
                            setEpisodeEnded(false);
                            setEndCardDismissed(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 border-0 text-xs font-medium text-white cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Replay</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate(`/anime/${anime.slug}`)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-madder-600 hover:bg-madder-500 border-0 text-xs font-semibold text-white cursor-pointer"
                        >
                          <span>Details</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Fullscreen Top Bar (auto-hides together with bottom controls) */}
                  {isFullscreen && (
                    <div
                      data-player-interactive="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/75 via-black/30 to-transparent px-4 pt-3 pb-8 transition-opacity duration-300 ${
                        controlsVisible || !isPlaying
                          ? 'opacity-100'
                          : 'opacity-0 pointer-events-none'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">
                          {anime.title}
                        </p>
                        <p className="text-xs text-slate-300 truncate">
                          {activeSeasonObj?.title || `Season ${episode.seasonNumber}`} · Ep.{' '}
                          {episode.episodeNumber}
                          {episode.title ? ` — ${episode.title}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label="Exit fullscreen"
                        onClick={toggleFullscreen}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium text-white shrink-0 transition-colors cursor-pointer"
                      >
                        <Minimize className="w-4 h-4" />
                        <span>Exit</span>
                      </button>
                    </div>
                  )}

                  {/* Interactive Controls Bar — Clean Non-Wrapping Single Row on Mobile & Desktop */}
                  <div
                    data-player-interactive="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2.5 sm:px-4 pt-6 sm:pt-10 pb-2 sm:pb-3 transition-opacity duration-300 ${
                      controlsVisible || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}
                  >
                    {/* Playback Timeline */}
                    <div className="mb-1.5 sm:mb-2.5 flex items-center gap-3">
                      {cssLandscapeRotated ? (
                        <div
                          role="slider"
                          aria-label="Seek playback timeline"
                          aria-valuemin={0}
                          aria-valuemax={Math.round(duration > 0 ? duration : 1)}
                          aria-valuenow={Math.round(displayedTime)}
                          tabIndex={0}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            e.currentTarget.setPointerCapture?.(e.pointerId);
                            isScrubbingRef.current = true;
                            setIsScrubbing(true);
                            seekFromPointer(e.clientX, e.clientY, e.currentTarget, false);
                          }}
                          onPointerMove={(e) => {
                            if (!isScrubbingRef.current) return;
                            seekFromPointer(e.clientX, e.clientY, e.currentTarget, false);
                          }}
                          onPointerUp={(e) => {
                            e.currentTarget.releasePointerCapture?.(e.pointerId);
                            isScrubbingRef.current = false;
                            setIsScrubbing(false);
                            seekFromPointer(e.clientX, e.clientY, e.currentTarget, true);
                          }}
                          onPointerCancel={() => {
                            isScrubbingRef.current = false;
                            setIsScrubbing(false);
                          }}
                          className="relative w-full h-6 flex items-center cursor-pointer touch-none"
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
                          aria-label="Seek playback timeline"
                          min={0}
                          max={duration > 0 ? duration : 1}
                          step={0.1}
                          value={Math.min(displayedTime, duration > 0 ? duration : 1)}
                          onPointerDown={() => {
                            isScrubbingRef.current = true;
                            didScrubChangeRef.current = false;
                            setIsScrubbing(true);
                            latestScrubTargetRef.current = currentTime;
                            setScrubTime(currentTime);
                          }}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            const clamped = Math.max(
                              0,
                              Math.min(raw, duration > 0 ? duration : raw)
                            );
                            if (enforceGuestWatchGate(videoRef.current, clamped)) {
                              isScrubbingRef.current = false;
                              didScrubChangeRef.current = false;
                              setIsScrubbing(false);
                              return;
                            }
                            userHasSeekedRef.current = true;
                            didScrubChangeRef.current = true;
                            latestScrubTargetRef.current = clamped;
                            lastUiSecondRef.current = Math.floor(clamped);
                            setScrubTime(clamped);
                            setCurrentTime(clamped);
                            if (
                              !isScrubbingRef.current &&
                              videoRef.current &&
                              Number.isFinite(clamped)
                            ) {
                              didScrubChangeRef.current = false;
                              activeSeekLockRef.current = {
                                targetSeconds: clamped,
                                expiresAtMs: Date.now() + 3000,
                              };
                              try {
                                videoRef.current.currentTime = clamped;
                              } catch {
                                // ignore if metadata not yet seekable
                              }
                            }
                          }}
                          onPointerUp={commitRangeScrub}
                          onTouchEnd={commitRangeScrub}
                          onBlur={commitRangeScrub}
                          style={{
                            background: `linear-gradient(to right, #10B981 ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
                          }}
                          className="w-full h-1 sm:h-1.5 hover:h-2 transition-all rounded-full appearance-none cursor-pointer accent-madder-500"
                        />
                      )}
                    </div>

                    {/* Single Non-Wrapping Bottom Control Row */}
                    <div className="flex flex-nowrap items-center justify-between gap-2">
                      {/* Left Cluster: Play, Prev/Next (sm+), Volume, Time */}
                      <div className="flex flex-nowrap items-center gap-1.5 sm:gap-3 min-w-0">
                        <button
                          type="button"
                          aria-label={isPlaying ? 'Pause' : 'Play'}
                          onClick={togglePlay}
                          className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 p-1 bg-transparent border-0 text-madder-400 hover:text-madder-300 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
                        >
                          {isPlaying ? (
                            <Pause className="w-5 h-5 fill-current" />
                          ) : (
                            <Play className="w-5 h-5 fill-current" />
                          )}
                        </button>

                        <button
                          type="button"
                          aria-label="Previous episode"
                          disabled={!adjacent.previous || !canControlPartyPlayback}
                          onClick={() => {
                            if (!adjacent.previous) return;
                            goToEpisode(adjacent.previous, true);
                          }}
                          className="hidden sm:inline-flex p-1 bg-transparent border-0 disabled:opacity-35 text-white hover:text-madder-300 items-center justify-center cursor-pointer shrink-0"
                        >
                          <SkipBack className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          aria-label="Next episode"
                          disabled={!adjacent.next || !canControlPartyPlayback}
                          onClick={() => {
                            if (!adjacent.next) return;
                            goToEpisode(adjacent.next, true);
                          }}
                          className="hidden sm:inline-flex p-1 bg-transparent border-0 disabled:opacity-35 text-white hover:text-madder-300 items-center justify-center cursor-pointer shrink-0"
                        >
                          <SkipForward className="w-4 h-4" />
                        </button>

                        {/* Volume (Icon on mobile + slider on sm+) */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            aria-label={isMuted ? 'Unmute' : 'Mute'}
                            onClick={toggleMute}
                            className="min-w-[34px] min-h-[34px] sm:min-w-0 sm:min-h-0 p-1 bg-transparent border-0 text-slate-200 hover:text-white inline-flex items-center justify-center cursor-pointer"
                          >
                            {isMuted || volume === 0 ? (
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
                            value={isMuted ? 0 : volume}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setVolume(val);
                              setIsMuted(val === 0);
                              if (val > 0) setAutoplayMutedBanner(false);
                              if (videoRef.current) {
                                videoRef.current.volume = val;
                                videoRef.current.muted = val === 0;
                              }
                            }}
                            className="hidden sm:block w-20 h-1 accent-madder-500 cursor-pointer"
                          />
                        </div>

                        {/* Compact Time Display */}
                        <span className="text-[11px] sm:text-xs font-mono tabular-nums text-slate-200 whitespace-nowrap">
                          {formatDuration(displayedTime)} / {formatDuration(duration)}
                        </span>
                      </div>

                      {/* Right Cluster: Desktop inline controls + Compact Mobile CC, Settings Gear & Prominent Fullscreen */}
                      <div className="flex flex-nowrap items-center gap-1 sm:gap-3.5 shrink-0">
                        {/* Desktop Audio Track Selector (Japanese Sub / English Dub) */}
                        <div
                          className="hidden md:inline-flex items-center gap-2.5"
                          role="group"
                          aria-label="Audio track selection"
                        >
                          <button
                            type="button"
                            aria-pressed={resolvedAudioTrack === 'sub'}
                            onClick={() => handleAudioTrackChange('sub')}
                            className={`p-0 bg-transparent border-0 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                              resolvedAudioTrack === 'sub'
                                ? 'text-madder-400 underline underline-offset-4'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            JP Sub
                          </button>
                          <button
                            type="button"
                            disabled={!hasDubStream}
                            aria-pressed={resolvedAudioTrack === 'dub'}
                            title={
                              hasDubStream
                                ? 'Switch to English Dub'
                                : 'English Dub is not available for this episode'
                            }
                            onClick={() => handleAudioTrackChange('dub')}
                            className={`p-0 bg-transparent border-0 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                              resolvedAudioTrack === 'dub'
                                ? 'text-emerald-400 underline underline-offset-4 cursor-pointer'
                                : hasDubStream
                                ? 'text-slate-300 hover:text-white cursor-pointer'
                                : 'text-slate-500 cursor-not-allowed'
                            }`}
                          >
                            EN Dub
                          </button>
                        </div>

                        {/* Desktop Auto-Next Toggle */}
                        <button
                          type="button"
                          aria-pressed={autoNext}
                          onClick={() => setAutoNext((v) => !v)}
                          className={`hidden lg:inline-flex p-0 bg-transparent border-0 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            autoNext
                              ? 'text-madder-300'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          Auto-Next: {autoNext ? 'On' : 'Off'}
                        </button>

                        {/* Captions Settings Menu (Compact CC icon on mobile, label on md+) */}
                        <div ref={captionMenuContainerRef} className="relative inline-flex items-center">
                          <button
                            type="button"
                            aria-label="Caption settings"
                            aria-expanded={captionMenuOpen}
                            onClick={() => {
                              setCaptionMenuOpen((prev) => !prev);
                              setPlayerSettingsMenuOpen(false);
                            }}
                            className={`min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-1.5 sm:px-0 py-1 sm:py-0 rounded-lg bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                              subtitleLang !== 'off' || captionMenuOpen
                                ? 'text-white hover:text-madder-300'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            <Subtitles className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-slate-200" />
                            <span className="hidden md:inline">
                              {subtitleLang === 'off'
                                ? 'CC: Off'
                                : subtitleLang === 'en'
                                  ? 'English'
                                  : subtitleLang === 'ja'
                                    ? '日本語'
                                    : 'Español'}
                            </span>
                          </button>

                          {/* Hidden select preserved for screen-reader & keyboard compatibility */}
                          <label htmlFor="player-subtitles" className="sr-only">
                            Subtitles
                          </label>
                          <select
                            id="player-subtitles"
                            value={subtitleLang}
                            onChange={(e) => setSubtitleLang(e.target.value as SubtitleLang)}
                            className="sr-only"
                          >
                            <option value="off">Off</option>
                            <option value="en">English</option>
                            <option value="ja">日本語</option>
                            <option value="es">Español</option>
                          </select>

                          {captionMenuOpen && (
                            <div
                              data-player-interactive="true"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-[-72px] sm:right-0 bottom-10 sm:bottom-8 z-40 w-[min(90vw,330px)] max-h-[60vh] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#0B1C16]/95 p-3.5 text-xs text-slate-200 shadow-2xl backdrop-blur-md space-y-3"
                            >
                              <div className="flex items-center justify-between border-b border-white/[0.08] pb-2">
                                <span className="font-semibold text-white">Captions</span>
                                <button
                                  type="button"
                                  aria-label="Close caption settings"
                                  onClick={() => setCaptionMenuOpen(false)}
                                  className="p-0.5 rounded bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              {/* Side-by-side Language & Size columns */}
                              <div className="grid grid-cols-2 gap-3">
                                {/* Language Column */}
                                <div className="space-y-1">
                                  <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                                    Language
                                  </p>
                                  {(
                                    [
                                      { id: 'off', label: 'Off' },
                                      { id: 'en', label: 'English' },
                                      { id: 'ja', label: '日本語' },
                                      { id: 'es', label: 'Español' },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => setSubtitleLang(opt.id)}
                                      className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg border-0 text-left text-xs transition-colors cursor-pointer ${
                                        subtitleLang === opt.id
                                          ? 'bg-madder-600/25 text-madder-300 font-semibold'
                                          : 'bg-[#0F261E]/75 hover:bg-[#0F3827]/80 text-slate-200'
                                      }`}
                                    >
                                      <span>{opt.label}</span>
                                      {subtitleLang === opt.id && (
                                        <Check className="w-3.5 h-3.5 text-madder-400 shrink-0" />
                                      )}
                                    </button>
                                  ))}
                                </div>

                                {/* Size Column */}
                                <div className="space-y-1">
                                  <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                                    Size
                                  </p>
                                  {(
                                    [
                                      { id: 'sm', label: 'Small' },
                                      { id: 'md', label: 'Default' },
                                      { id: 'lg', label: 'Large' },
                                      { id: 'xl', label: 'XL' },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => {
                                        setCaptionSize(opt.id);
                                        try {
                                          localStorage.setItem('twintails_caption_size', opt.id);
                                        } catch {
                                          // ignore
                                        }
                                      }}
                                      className={`w-full flex items-center justify-between px-2 py-1.5 rounded-lg border-0 text-left text-xs transition-colors cursor-pointer ${
                                        captionSize === opt.id
                                          ? 'bg-madder-600/25 text-madder-300 font-semibold'
                                          : 'bg-[#0F261E]/75 hover:bg-[#0F3827]/80 text-slate-200'
                                      }`}
                                    >
                                      <span>{opt.label}</span>
                                      {captionSize === opt.id && (
                                        <Check className="w-3.5 h-3.5 text-madder-400 shrink-0" />
                                      )}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {/* Text Color Selector */}
                              <div className="space-y-1.5 pt-1 border-t border-white/[0.08]">
                                <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                                  Color
                                </p>
                                <div className="grid grid-cols-4 gap-1.5">
                                  {(
                                    [
                                      { id: 'white', label: 'White', dot: 'bg-white' },
                                      { id: 'yellow', label: 'Yellow', dot: 'bg-yellow-300' },
                                      { id: 'cyan', label: 'Cyan', dot: 'bg-sky-300' },
                                      { id: 'green', label: 'Green', dot: 'bg-emerald-300' },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => {
                                        setCaptionColor(opt.id);
                                        try {
                                          localStorage.setItem('twintails_caption_color', opt.id);
                                        } catch {
                                          // ignore
                                        }
                                      }}
                                      className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg border text-[11px] transition-colors cursor-pointer ${
                                        captionColor === opt.id
                                          ? 'border-madder-400 bg-madder-600/20 text-white font-semibold'
                                          : 'border-white/[0.08] bg-[#0F261E]/75 hover:bg-[#0F3827]/80 text-slate-300'
                                      }`}
                                    >
                                      <span className={`w-2 h-2 rounded-full ${opt.dot}`} />
                                      <span>{opt.label}</span>
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {/* Background / Outline Style Selector */}
                              <div className="space-y-1.5 pt-1 border-t border-white/[0.08]">
                                <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                                  Style
                                </p>
                                <div className="grid grid-cols-2 gap-1.5">
                                  {(
                                    [
                                      { id: 'outline', label: 'Outline' },
                                      { id: 'dim', label: 'Dim' },
                                      { id: 'solid', label: 'Box' },
                                      { id: 'none', label: 'None' },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => {
                                        setCaptionBackdrop(opt.id);
                                        try {
                                          localStorage.setItem(
                                            'twintails_caption_backdrop',
                                            opt.id
                                          );
                                        } catch {
                                          // ignore
                                        }
                                      }}
                                      className={`px-2.5 py-1.5 rounded-lg border text-[11px] text-center transition-colors cursor-pointer ${
                                        captionBackdrop === opt.id
                                          ? 'border-madder-400 bg-madder-600/20 text-white font-semibold'
                                          : 'border-white/[0.08] bg-[#0F261E]/75 hover:bg-[#0F3827]/80 text-slate-300'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Mobile Settings Gear Popover (Quality, Speed, Audio Track, Auto-Next) */}
                        <div ref={playerSettingsMenuContainerRef} className="relative md:hidden inline-flex items-center">
                          <button
                            type="button"
                            aria-label="Player settings"
                            aria-expanded={playerSettingsMenuOpen}
                            onClick={() => {
                              setPlayerSettingsMenuOpen((prev) => !prev);
                              setCaptionMenuOpen(false);
                            }}
                            className={`min-w-[36px] min-h-[36px] p-1.5 rounded-lg bg-transparent border-0 inline-flex items-center justify-center transition-colors cursor-pointer ${
                              playerSettingsMenuOpen
                                ? 'text-madder-400'
                                : 'text-slate-200 hover:text-white'
                            }`}
                          >
                            <Settings className="w-4 h-4" />
                          </button>

                          {playerSettingsMenuOpen && (
                            <div
                              data-player-interactive="true"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-[-36px] bottom-10 z-40 w-[min(86vw,270px)] max-h-[60vh] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#0B1C16]/95 p-3.5 text-xs text-slate-200 shadow-2xl backdrop-blur-md space-y-3"
                            >
                              <div className="flex items-center justify-between border-b border-white/[0.08] pb-2">
                                <span className="font-semibold text-white">Settings</span>
                                <button
                                  type="button"
                                  aria-label="Close playback settings"
                                  onClick={() => setPlayerSettingsMenuOpen(false)}
                                  className="p-0.5 rounded bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              {/* Quality */}
                              <div className="space-y-1.5">
                                <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                                  Quality
                                </p>
                                <div className="flex flex-wrap gap-1.5">
                                  {(isLiveExtractedStream
                                    ? streamQualityOptions.length > 0
                                      ? streamQualityOptions.map((o) => o.label)
                                      : ['1080p', '720p', '480p']
                                    : availableMp4Qualities.length > 0
                                      ? availableMp4Qualities
                                      : ['720p']
                                  ).map((qOpt) => {
                                    const currentVal = isLiveExtractedStream
                                      ? streamQuality
                                      : quality;
                                    const active = currentVal === qOpt;
                                    return (
                                      <button
                                        key={qOpt}
                                        type="button"
                                        onClick={() => handleQualityChange(qOpt)}
                                        className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono cursor-pointer ${
                                          active
                                            ? 'border-madder-500 bg-madder-600/25 text-white font-semibold'
                                            : 'border-white/[0.08] bg-[#0F261E]/75 text-slate-300'
                                        }`}
                                      >
                                        {qOpt}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Speed */}
                              <div className="space-y-1.5 pt-1 border-t border-white/[0.08]">
                                <p className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                                  Speed
                                </p>
                                <div className="grid grid-cols-3 gap-1.5">
                                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((spd) => (
                                    <button
                                      key={spd}
                                      type="button"
                                      onClick={() => {
                                        handleSpeedChange(spd);
                                        emitPartyPlayback('rate', { playbackRate: spd });
                                      }}
                                      className={`py-1 rounded-lg border text-[11px] font-mono cursor-pointer ${
                                        playbackRate === spd
                                          ? 'border-madder-500 bg-madder-600/25 text-white font-semibold'
                                          : 'border-white/[0.08] bg-[#0F261E]/75 text-slate-300'
                                      }`}
                                    >
                                      {spd === 1 ? '1.0x' : `${spd}x`}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {/* Audio & Auto-Next */}
                              <div className="flex items-center justify-between pt-2 border-t border-white/[0.08] gap-2">
                                <div className="flex items-center gap-3">
                                  <button
                                    type="button"
                                    onClick={() => handleAudioTrackChange('sub')}
                                    className={`px-0.5 py-0.5 bg-transparent border-0 border-b-2 text-[11px] font-semibold cursor-pointer ${
                                      resolvedAudioTrack === 'sub'
                                        ? 'border-madder-500 text-white'
                                        : 'border-transparent text-slate-400'
                                    }`}
                                  >
                                    JP Sub
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!hasDubStream}
                                    onClick={() => handleAudioTrackChange('dub')}
                                    className={`px-0.5 py-0.5 bg-transparent border-0 border-b-2 text-[11px] font-semibold ${
                                      resolvedAudioTrack === 'dub'
                                        ? 'border-emerald-400 text-white cursor-pointer'
                                        : hasDubStream
                                          ? 'border-transparent text-slate-400 hover:text-white cursor-pointer'
                                          : 'border-transparent text-slate-600 cursor-not-allowed'
                                    }`}
                                  >
                                    EN Dub
                                  </button>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => setAutoNext((v) => !v)}
                                  className={`p-0 bg-transparent border-0 text-[11px] font-semibold cursor-pointer ${
                                    autoNext ? 'text-madder-300' : 'text-slate-400'
                                  }`}
                                >
                                  Auto-Next: {autoNext ? 'On' : 'Off'}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Desktop Playback Speed */}
                        <label htmlFor="player-speed" className="sr-only">
                          Playback Speed
                        </label>
                        <select
                          id="player-speed"
                          value={playbackRate}
                          onChange={(e) => {
                            const spd = Number(e.target.value);
                            handleSpeedChange(spd);
                            emitPartyPlayback('rate', { playbackRate: spd });
                          }}
                          className="hidden md:inline-block bg-transparent border-0 p-0 text-xs font-mono tabular-nums text-white focus:outline-none cursor-pointer"
                        >
                          <option value={0.5} className="bg-[#0F261E]">0.5x</option>
                          <option value={0.75} className="bg-[#0F261E]">0.75x</option>
                          <option value={1} className="bg-[#0F261E]">1.0x</option>
                          <option value={1.25} className="bg-[#0F261E]">1.25x</option>
                          <option value={1.5} className="bg-[#0F261E]">1.5x</option>
                          <option value={2} className="bg-[#0F261E]">2.0x</option>
                        </select>

                        {/* Desktop Quality Selector */}
                        <div className="hidden md:inline-flex items-center gap-1">
                          <Settings className="w-3.5 h-3.5 text-slate-300" />
                          <label htmlFor="player-quality" className="sr-only">
                            Video Quality
                          </label>
                          {effectiveSource.sourceType === 'unavailable' || videoLoadFailed ? (
                            <select
                              id="player-quality"
                              value={
                                streamQualityOptions.some((o) => o.label === streamQuality)
                                  ? streamQuality
                                  : streamQualityOptions[0]?.label || '720p'
                              }
                              onChange={(e) => handleQualityChange(e.target.value)}
                              className="bg-transparent border-0 p-0 text-xs font-mono text-white focus:outline-none cursor-pointer"
                            >
                              {(streamQualityOptions.length > 0
                                ? streamQualityOptions
                                : [{ label: '1080p' }, { label: '720p' }, { label: '480p' }]
                              ).map((o) => (
                                <option key={o.label} value={o.label} className="bg-[#0F261E]">
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <select
                              id="player-quality"
                              value={
                                availableMp4Qualities.includes(quality as any)
                                  ? quality
                                  : availableMp4Qualities[0] || '720p'
                              }
                              onChange={(e) => handleQualityChange(e.target.value)}
                              className="bg-transparent border-0 p-0 text-xs font-mono text-white focus:outline-none cursor-pointer"
                            >
                              {availableMp4Qualities.map((label) => (
                                <option key={label} value={label} className="bg-[#0F261E]">
                                  {label}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        {/* Unmistakable, Easy-to-Tap Fullscreen Button pinned to far right */}
                        <button
                          type="button"
                          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                          onClick={toggleFullscreen}
                          className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 p-1.5 sm:p-1 rounded-lg bg-white/10 sm:bg-transparent hover:bg-white/20 border-0 text-white hover:text-madder-300 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
                        >
                          {isFullscreen ? (
                            <Minimize className="w-4 h-4" />
                          ) : (
                            <Maximize className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
              </div>
            </div>

            {/* Now Playing Info Bar */}
            <div className="py-2 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-mono text-madder-300">
                  {activeSeasonObj?.title || `Season ${episode.seasonNumber}`} · Episode{' '}
                  {episode.episodeNumber}
                </p>
                <div className="flex flex-wrap items-center gap-4">
                  <div
                    className="inline-flex items-center gap-3"
                    role="group"
                    aria-label="Audio track switcher"
                  >
                    <button
                      type="button"
                      aria-pressed={resolvedAudioTrack === 'sub'}
                      onClick={() => handleAudioTrackChange('sub')}
                      className={`p-0 bg-transparent border-0 text-xs font-semibold transition-colors cursor-pointer ${
                        resolvedAudioTrack === 'sub'
                          ? 'text-madder-400 underline underline-offset-4'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      JP Sub
                    </button>
                    <button
                      type="button"
                      disabled={!hasDubStream}
                      aria-pressed={resolvedAudioTrack === 'dub'}
                      onClick={() => handleAudioTrackChange('dub')}
                      className={`p-0 bg-transparent border-0 text-xs font-semibold transition-colors ${
                        resolvedAudioTrack === 'dub'
                          ? 'text-emerald-400 underline underline-offset-4 cursor-pointer'
                          : hasDubStream
                          ? 'text-slate-300 hover:text-white cursor-pointer'
                          : 'text-slate-500 cursor-not-allowed'
                      }`}
                    >
                      {hasDubStream ? 'EN Dub' : 'No Dub'}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleSaveCurrentEpisodeOffline()}
                    title={
                      activeOfflineDl
                        ? 'Cancel download'
                        : savedOfflineEpisode
                          ? 'Saved offline'
                          : 'Download for offline viewing'
                    }
                    className={`inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold transition-colors cursor-pointer ${
                      savedOfflineEpisode
                        ? 'text-emerald-300 hover:text-emerald-200'
                        : activeOfflineDl
                          ? 'text-madder-300 hover:text-madder-200'
                          : 'text-slate-200 hover:text-white'
                    }`}
                  >
                    {activeOfflineDl ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                        <span>
                          {(() => {
                            const chosenQ = streamQuality !== 'auto' ? streamQuality : '720p';
                            const epMb = formatMbSize(
                              activeOfflineDl.estimatedTotalBytes ||
                                estimateEpisodeDownloadBytes(episode, chosenQ)
                            );
                            if (activeOfflineDl.phase === 'preparing') {
                              return `Preparing ${epMb}`;
                            }
                            return `${activeOfflineDl.progress}% · Cancel`;
                          })()}
                        </span>
                      </>
                    ) : savedOfflineEpisode ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Saved</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 text-madder-400" />
                        <span>
                          Download ·{' '}
                          {formatMbSize(
                            probedEpBytes ??
                              estimateEpisodeDownloadBytes(
                                episode,
                                streamQuality !== 'auto' ? streamQuality : '720p'
                              )
                          )}
                        </span>
                      </>
                    )}
                  </button>

                  {isOnline && (
                    <button
                      type="button"
                      onClick={() => void handleDownloadCurrentEpisode()}
                      title={isDownloadingEpisode ? 'Cancel export' : 'Export video'}
                      className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
                    >
                      {isDownloadingEpisode ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                          <span>
                            {downloadPct !== null ? `${downloadPct}%` : 'Exporting...'}
                          </span>
                        </>
                      ) : (
                        <span>MP4</span>
                      )}
                    </button>
                  )}

                  <span className="text-xs font-mono text-slate-400">
                    Aired {episode.airedDate}
                  </span>
                </div>
              </div>
              <h1 className="font-display text-2xl font-bold text-white">{episode.title}</h1>
              <p className="text-sm text-slate-300 leading-relaxed">{episode.description}</p>
            </div>
          </div>

          {/* Side Panel: Numbered Episodes Grid & Watch Party */}
          <aside className="md:col-span-4 space-y-4 md:border-l md:border-white/[0.08] md:pl-5 pt-2 md:pt-0">
            <div role="tablist" aria-label="Theater sidebar views" className="flex items-center gap-6 border-b border-white/[0.08]">
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'party'}
                onClick={() => {
                  setSidebarTab('party');
                  setUnreadChatCount(0);
                }}
                className={`inline-flex items-center gap-1.5 py-2 px-0 bg-transparent border-0 border-b-2 text-xs font-semibold transition-colors cursor-pointer ${
                  sidebarTab === 'party'
                    ? 'border-madder-500 text-madder-400'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Watch Party</span>
                {partyState && (
                  <span className="font-mono text-[10px] text-madder-300">
                    ({partyState.participants.length})
                  </span>
                )}
                {unreadChatCount > 0 && sidebarTab !== 'party' && (
                  <span className="text-[10px] font-bold text-emerald-400">
                    · {unreadChatCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'episodes'}
                onClick={() => setSidebarTab('episodes')}
                className={`inline-flex items-center gap-1.5 py-2 px-0 bg-transparent border-0 border-b-2 text-xs font-semibold transition-colors cursor-pointer ${
                  sidebarTab === 'episodes'
                    ? 'border-madder-500 text-madder-400'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <span>Episodes</span>
                    <span className="font-mono text-[10px] text-slate-400">
                      ({anime.seasons.reduce((acc, s) => acc + filterRealEpisodes(s.episodes).length, 0)})
                    </span>
                  </button>
                </div>

                {sidebarTab === 'party' ? (
                  <WatchPartyPanel
                    animeSlug={anime.slug}
                    episodeId={episode.id}
                    partyState={partyState}
                    clientId={partyActorId}
                    connectionStatus={partyStatus}
                    displayName={partyDisplayName}
                    onDisplayNameChange={handlePartyDisplayNameChange}
                    onCreateParty={handleCreateParty}
                    onJoinParty={handleJoinParty}
                    onLeaveParty={handleLeaveParty}
                    onToggleHostOnly={handleToggleHostOnly}
                    onSyncNow={handleSyncNow}
                    onSendChat={handleSendChat}
                    partyError={partyError}
                  />
                ) : (
                  <div className="space-y-3">
                    {/* Season Switcher Tabs */}
                    <div className="space-y-2.5 border-b border-white/[0.08] pb-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h2 className="font-display text-sm font-semibold text-white">
                            Episodes
                          </h2>
                          {loadingLiveSeasons && (
                            <Loader2
                              className="w-3.5 h-3.5 text-madder-400 animate-spin"
                              aria-label="Loading seasons"
                            />
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setEpisodeSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))
                          }
                          title={
                            episodeSortOrder === 'asc'
                              ? 'Sorted Lowest to Highest — click to reverse'
                              : 'Sorted Highest to Lowest — click to reverse'
                          }
                          className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-[11px] font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
                        >
                          {episodeSortOrder === 'asc' ? (
                            <>
                              <ArrowUpNarrowWide className="w-3 h-3 text-madder-400" />
                              <span>1 → {filteredSidebarEpisodes.length}</span>
                            </>
                          ) : (
                            <>
                              <ArrowDownWideNarrow className="w-3 h-3 text-madder-400" />
                              <span>{filteredSidebarEpisodes.length} → 1</span>
                            </>
                          )}
                        </button>
                      </div>

                      {/* Season Tabs Bar */}
                      {anime.seasons.length > 1 && (
                        <div
                          role="tablist"
                          aria-label="Select season"
                          className="flex items-center gap-4 overflow-x-auto pb-1 no-scrollbar"
                        >
                          {anime.seasons.map((s) => {
                            const isSelected = s.seasonNumber === sidebarSeasonObj?.seasonNumber;
                            const isPlayingSeason = s.seasonNumber === episode.seasonNumber;
                            return (
                              <button
                                key={s.seasonNumber}
                                type="button"
                                role="tab"
                                aria-selected={isSelected}
                                onClick={() => setSelectedSidebarSeason(s.seasonNumber)}
                                className={`shrink-0 px-0.5 py-1 bg-transparent border-0 border-b-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                                  isSelected
                                    ? 'border-madder-500 text-madder-300'
                                    : isPlayingSeason
                                    ? 'border-transparent text-slate-200 hover:text-white'
                                    : 'border-transparent text-slate-400 hover:text-white'
                                }`}
                              >
                                {s.title}{' '}
                                <span className="font-mono text-[10px] opacity-75">
                                  ({filterRealEpisodes(s.episodes).length})
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Episode Search Input */}
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={episodeSearch}
                          onChange={(e) => setEpisodeSearch(e.target.value)}
                          placeholder="Episode #..."
                          aria-label="Search episodes in season"
                          className="w-full pl-7 pr-7 py-1.5 rounded-none bg-transparent border-0 border-b border-white/[0.08] focus:border-madder-500/70 focus:outline-none text-xs text-white placeholder:text-slate-500"
                        />
                        {episodeSearch && (
                          <button
                            type="button"
                            aria-label="Clear episode search"
                            onClick={() => setEpisodeSearch('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-0 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {/* 50-Episode Pack Tabs */}
                      {sidebarEpisodeRanges.length > 0 && (
                        <div className="flex items-center gap-3 overflow-x-auto pb-0.5 no-scrollbar">
                          {sidebarEpisodeRanges.map((r, idx) => {
                            const safeSidebarRangeIdx = Math.min(
                              sidebarRangeIndex,
                              sidebarEpisodeRanges.length - 1
                            );
                            return (
                            <button
                              key={r.label}
                              type="button"
                              onClick={() => setSidebarRangeIndex(idx)}
                              className={`shrink-0 px-0.5 py-0.5 bg-transparent border-0 border-b-2 text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                                idx === safeSidebarRangeIdx
                                  ? 'border-madder-500 text-madder-400'
                                  : 'border-transparent text-slate-400 hover:text-white'
                              }`}
                            >
                              {r.label}
                            </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Numbered Episode Tiles (Tap directly to open & watch) */}
                    {visibleSidebarEpisodes.length === 0 ? (
                      <div className="py-8 text-center space-y-2">
                        <p className="text-xs text-slate-400">
                          No matches.
                        </p>
                        <button
                          type="button"
                          onClick={() => setEpisodeSearch('')}
                          className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                        >
                          Clear
                        </button>
                      </div>
                    ) : (
                      <div className="max-h-[420px] overflow-y-auto pr-1">
                        <div className="grid grid-cols-5 sm:grid-cols-6 md:grid-cols-4 xl:grid-cols-5 gap-2">
                          {visibleSidebarEpisodes.map((ep) => {
                            const active = ep.id === episode.id;
                            const prog = getEpisodeProgress(anime.id, ep.id);
                            return (
                              <button
                                key={ep.id}
                                type="button"
                                onClick={() => goToEpisode(ep, true)}
                                title={`Episode ${ep.episodeNumber}: ${ep.title}`}
                                className={`relative h-11 rounded-lg border font-mono text-xs font-semibold transition-all flex items-center justify-center cursor-pointer ${
                                  active
                                    ? 'bg-madder-600 border-madder-500 text-white'
                                    : prog?.completed
                                    ? 'bg-emerald-950/45 border-emerald-500/35 text-emerald-300 hover:border-madder-400'
                                    : 'bg-white/[0.03] border-white/[0.06] text-slate-200 hover:bg-madder-600/15 hover:border-madder-400 hover:text-white'
                                }`}
                              >
                                <span className="text-sm">{ep.episodeNumber}</span>
                                {prog?.completed && !active && (
                                  <Check
                                    className="w-2.5 h-2.5 text-emerald-400 absolute top-1 right-1"
                                    aria-label="Watched"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </aside>
        </div>

        {/* Related Anime & Voice Cast */}
        <div className="mt-12 space-y-12">
          {similarAnime.length > 0 && (
            <HorizontalRail
              title="Related"
              items={similarAnime}
              onOpenDetails={(a) => onNavigate(`/anime/${a.slug}`)}
              onQuickPlay={(a) => {
                const ep = a.seasons[0]?.episodes[0];
                onNavigate(ep ? `/watch/${a.slug}/${ep.id}` : `/anime/${a.slug}`);
              }}
            />
          )}

          <AnimeCastSection
            animeTitle={anime.title}
            anilistId={
              anime.anilistId ||
              (() => {
                const m = anime.slug.match(/anilist-(\d+)/i);
                return m ? Number(m[1]) : undefined;
              })()
            }
          />
        </div>
      </div>

      {/* Admin Authorized Source Manager Modal */}
      {adminModalOpen && canAccessAdminConsole && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Authorized Video Source"
          onClick={() => setAdminModalOpen(false)}
          className="fixed inset-0 z-50 bg-[#020303]/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingSource(true);
              try {
                await saveVideoSourceOverride(anime.id, episode.id, adminSourceForm);
                setAdminModalOpen(false);
              } finally {
                setSavingSource(false);
              }
            }}
            className="max-w-lg w-full rounded-2xl border border-white/[0.08] bg-[#071510]/95 backdrop-blur-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-xl font-bold text-white">
                Source — Ep. {episode.episodeNumber}
              </h2>
              <button
                type="button"
                aria-label="Close source modal"
                onClick={() => setAdminModalOpen(false)}
                className="p-1 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label htmlFor="admin-src-type" className="block text-xs text-slate-400 mb-1">
                Source Type
              </label>
              <select
                id="admin-src-type"
                value={adminSourceForm.sourceType}
                onChange={(e) =>
                  setAdminSourceForm((prev) => ({
                    ...prev,
                    sourceType: e.target.value as EpisodeStreamSources['sourceType'],
                  }))
                }
                className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
              >
                <option value="mp4" className="bg-[#0B1C16]">MP4</option>
                <option value="embed" className="bg-[#0B1C16]">Embed</option>
                <option value="unavailable" className="bg-[#0B1C16]">Unavailable</option>
              </select>
            </div>

            {adminSourceForm.sourceType === 'mp4' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="admin-url-1080" className="block text-xs text-slate-400 mb-1">
                      JP Sub 1080p MP4 URL
                    </label>
                    <input
                      id="admin-url-1080"
                      type="text"
                      value={adminSourceForm.url1080p}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, url1080p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-url-720" className="block text-xs text-slate-400 mb-1">
                      JP Sub 720p MP4 URL
                    </label>
                    <input
                      id="admin-url-720"
                      type="text"
                      value={adminSourceForm.url720p}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, url720p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-url-480" className="block text-xs text-slate-400 mb-1">
                      JP Sub 480p MP4 URL
                    </label>
                    <input
                      id="admin-url-480"
                      type="text"
                      value={adminSourceForm.url480p}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, url480p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="admin-url-360" className="block text-xs text-slate-400 mb-1">
                      JP Sub 360p MP4 URL (optional)
                    </label>
                    <input
                      id="admin-url-360"
                      type="text"
                      value={adminSourceForm.url360p || ''}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, url360p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-url-240" className="block text-xs text-slate-400 mb-1">
                      JP Sub 240p MP4 URL (optional)
                    </label>
                    <input
                      id="admin-url-240"
                      type="text"
                      value={adminSourceForm.url240p || ''}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, url240p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="admin-dub-1080" className="block text-xs text-slate-400 mb-1">
                      English Dub 1080p MP4 URL (optional)
                    </label>
                    <input
                      id="admin-dub-1080"
                      type="text"
                      value={adminSourceForm.dubUrl1080p || ''}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, dubUrl1080p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-dub-720" className="block text-xs text-slate-400 mb-1">
                      English Dub 720p MP4 URL (optional)
                    </label>
                    <input
                      id="admin-dub-720"
                      type="text"
                      value={adminSourceForm.dubUrl720p || ''}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, dubUrl720p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                </div>
              </>
            )}

            {adminSourceForm.sourceType === 'embed' && (
              <div className="space-y-3">
                <div>
                  <label htmlFor="admin-embed-url" className="block text-xs text-slate-400 mb-1">
                    Authorized Sub Embed URL
                  </label>
                  <input
                    id="admin-embed-url"
                    type="url"
                    value={adminSourceForm.embedUrl}
                    onChange={(e) =>
                      setAdminSourceForm((prev) => ({ ...prev, embedUrl: e.target.value }))
                    }
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
                <div>
                  <label htmlFor="admin-dub-embed-url" className="block text-xs text-slate-400 mb-1">
                    Authorized English Dub Embed URL (optional)
                  </label>
                  <input
                    id="admin-dub-embed-url"
                    type="url"
                    value={adminSourceForm.dubEmbedUrl || ''}
                    onChange={(e) =>
                      setAdminSourceForm((prev) => ({ ...prev, dubEmbedUrl: e.target.value }))
                    }
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="admin-license-note" className="block text-xs text-slate-400 mb-1">
                License / Availability Notice
              </label>
              <input
                id="admin-license-note"
                type="text"
                value={adminSourceForm.licenseNote}
                onChange={(e) =>
                  setAdminSourceForm((prev) => ({ ...prev, licenseNote: e.target.value }))
                }
                className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-sm text-white focus:outline-none focus:border-madder-500"
              />
            </div>

            {/* Intro & Outro Timestamp Review / Override */}
            <div className="pt-3 border-t border-white/[0.08] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-madder-300">
                  Skip Timestamps
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  {skipTimes.source === 'admin'
                    ? 'Override'
                    : skipTimes.source === 'stream'
                      ? 'Stream'
                      : skipTimes.source === 'detected'
                        ? 'Auto'
                        : skipTimes.source === 'season-reused'
                          ? 'Season'
                          : 'None'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="admin-intro-start" className="block text-[11px] text-slate-400 mb-1">
                    Intro Start (m:ss)
                  </label>
                  <input
                    id="admin-intro-start"
                    type="text"
                    placeholder="e.g. 1:30"
                    value={adminSkipForm.introStart}
                    onChange={(e) =>
                      setAdminSkipForm((prev) => ({ ...prev, introStart: e.target.value }))
                    }
                    className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-xs font-mono text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
                <div>
                  <label htmlFor="admin-intro-end" className="block text-[11px] text-slate-400 mb-1">
                    Intro End (m:ss)
                  </label>
                  <input
                    id="admin-intro-end"
                    type="text"
                    placeholder="e.g. 3:00"
                    value={adminSkipForm.introEnd}
                    onChange={(e) =>
                      setAdminSkipForm((prev) => ({ ...prev, introEnd: e.target.value }))
                    }
                    className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-xs font-mono text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
                <div>
                  <label htmlFor="admin-outro-start" className="block text-[11px] text-slate-400 mb-1">
                    Outro Start (m:ss)
                  </label>
                  <input
                    id="admin-outro-start"
                    type="text"
                    placeholder="e.g. 22:00"
                    value={adminSkipForm.outroStart}
                    onChange={(e) =>
                      setAdminSkipForm((prev) => ({ ...prev, outroStart: e.target.value }))
                    }
                    className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-xs font-mono text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
                <div>
                  <label htmlFor="admin-outro-end" className="block text-[11px] text-slate-400 mb-1">
                    Outro End (m:ss)
                  </label>
                  <input
                    id="admin-outro-end"
                    type="text"
                    placeholder="e.g. 23:30"
                    value={adminSkipForm.outroEnd}
                    onChange={(e) =>
                      setAdminSkipForm((prev) => ({ ...prev, outroEnd: e.target.value }))
                    }
                    className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-xs font-mono text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
              </div>
              <div className="flex items-center justify-end gap-4">
                {skipTimes.source === 'admin' && (
                  <button
                    type="button"
                    disabled={savingSkipOverride}
                    onClick={async () => {
                      if (!firebaseUser) return;
                      setSavingSkipOverride(true);
                      try {
                        const token = await firebaseUser.getIdToken();
                        const res = await fetch(
                          `/api/skip-times/override?animeSlug=${encodeURIComponent(anime.slug)}&episodeId=${encodeURIComponent(episode.id)}`,
                          {
                            method: 'DELETE',
                            headers: { Authorization: `Bearer ${token}` },
                          }
                        );
                        if (!res.ok) throw new Error('Unable to reset timestamps.');
                        for (const key of Array.from(clientSkipTimesCache.keys())) {
                          if (key.startsWith(`${anime.slug}__${episode.id}__`)) {
                            clientSkipTimesCache.delete(key);
                          }
                        }
                        setApiSkipTimes(EMPTY_SKIP_TIMES);
                        notify('info', 'Reset to auto.');
                      } catch {
                        notify('error', 'Reset failed.');
                      } finally {
                        setSavingSkipOverride(false);
                      }
                    }}
                    className="p-0 bg-transparent border-0 text-[11px] font-medium text-slate-400 hover:text-white cursor-pointer"
                  >
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  disabled={savingSkipOverride}
                  onClick={async () => {
                    if (!firebaseUser) return;
                    setSavingSkipOverride(true);
                    try {
                      const token = await firebaseUser.getIdToken();
                      const res = await fetch('/api/skip-times/override', {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({
                          animeSlug: anime.slug,
                          episodeId: episode.id,
                          introStart: parseTimestampInput(adminSkipForm.introStart),
                          introEnd: parseTimestampInput(adminSkipForm.introEnd),
                          outroStart: parseTimestampInput(adminSkipForm.outroStart),
                          outroEnd: parseTimestampInput(adminSkipForm.outroEnd),
                          durationSeconds: duration || episode.durationSeconds,
                        }),
                      });
                      if (!res.ok) throw new Error('Failed to save timestamps');
                      const saved = (await res.json()) as EpisodeSkipTimes;
                      for (const key of Array.from(clientSkipTimesCache.keys())) {
                        if (key.startsWith(`${anime.slug}__${episode.id}__`)) {
                          clientSkipTimesCache.delete(key);
                        }
                      }
                      setApiSkipTimes(saved);
                      notify('success', 'Timestamps saved.');
                    } catch {
                      notify('error', 'Save failed.');
                    } finally {
                      setSavingSkipOverride(false);
                    }
                  }}
                  className="p-0 bg-transparent border-0 text-xs font-semibold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                >
                  {savingSkipOverride ? 'Saving...' : 'Save Timestamps'}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-end gap-5 pt-2">
              <button
                type="button"
                onClick={() => setAdminModalOpen(false)}
                className="p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSource}
                className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
              >
                {savingSource ? 'Saving...' : 'Save Source'}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
