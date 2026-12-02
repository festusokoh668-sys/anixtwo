import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Film, Play, Tv } from 'lucide-react';
import type { Anime } from '../types/anime';
import {
  buildHeroTrailerEmbedUrl,
  formatSeasonSummary,
  pickRandomSlideIndex,
  sanitizeYoutubeVideoId,
} from '../utils/catalogLogic';

const HERO_LAST_START_KEY = 'twintails_hero_last_start_idx';
const TRAILER_SLIDE_DURATION_MS = 16_000;
const STATIC_SLIDE_DURATION_MS = 8_000;
// Wait after YouTube reports active playback so its initial overlay chrome fully disappears
const CHROME_CLEAR_DELAY_MS = 4_600;

interface HeroBannerProps {
  featured: Anime[];
  onWatch: (anime: Anime) => void;
  onDetails?: (anime: Anime) => void;
}

function getInitialRandomSlideIndex(length: number): number {
  if (length <= 1) return 0;
  let lastIndex: number | null = null;
  try {
    const raw = sessionStorage.getItem(HERO_LAST_START_KEY);
    if (raw !== null) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isInteger(parsed)) lastIndex = parsed;
    }
  } catch {
    // ignore storage access issues
  }
  const chosen = pickRandomSlideIndex(length, lastIndex);
  try {
    sessionStorage.setItem(HERO_LAST_START_KEY, String(chosen));
  } catch {
    // ignore storage access issues
  }
  return chosen;
}

export function HeroBanner({ featured, onWatch, onDetails }: HeroBannerProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const handshakeTimersRef = useRef<number[]>([]);
  const isPlayingRef = useRef<boolean>(false);
  const initializedRandomRef = useRef(featured.length > 0);
  const touchStartX = useRef<number | null>(null);

  const [index, setIndex] = useState<number>(() => getInitialRandomSlideIndex(featured.length));
  const [trailerReady, setTrailerReady] = useState<boolean>(false);
  const [trailerFailed, setTrailerFailed] = useState<boolean>(false);
  const [isInView, setIsInView] = useState<boolean>(true);
  const [isTabVisible, setIsTabVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : !document.hidden
  );
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const clearTimers = () => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    for (const tid of handshakeTimersRef.current) {
      window.clearTimeout(tid);
    }
    handshakeTimersRef.current = [];
  };

  // If featured list hydrates asynchronously after mount, pick a random starting slide once
  useEffect(() => {
    if (!initializedRandomRef.current && featured.length > 0) {
      initializedRandomRef.current = true;
      setIndex(getInitialRandomSlideIndex(featured.length));
    }
  }, [featured.length]);

  useEffect(() => {
    if (index >= featured.length && featured.length > 0) {
      setIndex(0);
    }
  }, [featured.length, index]);

  // Track reduced-motion preference, online state, and tab visibility
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const onMotionChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq?.addEventListener?.('change', onMotionChange);

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onVisibility = () => setIsTabVisible(!document.hidden);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      mq?.removeEventListener?.('change', onMotionChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Unmount background playback & pause slide cycling when hero scrolls out of view
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsInView(entry.isIntersecting);
        }
      },
      { threshold: 0.2 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const current = featured[index] || featured[0];
  const targetHeroImg = current
    ? current.coverImage || current.fallbackCoverImage || current.posterImage || ''
    : '';
  const [heroImgSrc, setHeroImgSrc] = useState(targetHeroImg);

  useEffect(() => {
    setHeroImgSrc(targetHeroImg);
  }, [current?.id, targetHeroImg]);

  const activeTrailerId = useMemo(
    () => sanitizeYoutubeVideoId(current?.trailerYoutubeId),
    [current?.trailerYoutubeId]
  );

  const isPlaybackActive = isInView && isTabVisible;

  const shouldRenderTrailer = Boolean(
    activeTrailerId && isOnline && !prefersReducedMotion && !trailerFailed && isPlaybackActive
  );

  const trailerEmbedUrl = useMemo(() => {
    if (!shouldRenderTrailer || !activeTrailerId) return null;
    const origin =
      typeof window !== 'undefined' && window.location?.origin ? window.location.origin : undefined;
    return buildHeroTrailerEmbedUrl(activeTrailerId, { startSeconds: 6, origin });
  }, [shouldRenderTrailer, activeTrailerId]);

  // Reset trailer state whenever the active slide or visibility changes
  useEffect(() => {
    clearTimers();
    isPlayingRef.current = false;
    setTrailerReady(false);
    setTrailerFailed(false);
    return () => {
      clearTimers();
    };
  }, [current?.id, activeTrailerId, isPlaybackActive]);

  // Only reveal trailer after YouTube confirms active playback (state 1) and chrome clears
  useEffect(() => {
    if (!shouldRenderTrailer) return;

    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== 'https://www.youtube-nocookie.com' &&
        event.origin !== 'https://www.youtube.com'
      ) {
        return;
      }
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) {
        return;
      }

      let payload: { event?: string; info?: number | { playerState?: number } } | null = null;
      if (typeof event.data === 'string') {
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }
      } else if (event.data && typeof event.data === 'object') {
        payload = event.data;
      }
      if (!payload) return;

      if (payload.event === 'onError') {
        clearTimers();
        isPlayingRef.current = false;
        setTrailerFailed(true);
        setTrailerReady(false);
        return;
      }

      const playerState =
        payload.event === 'onStateChange' && typeof payload.info === 'number'
          ? payload.info
          : payload.event === 'infoDelivery' &&
              payload.info &&
              typeof payload.info === 'object' &&
              typeof payload.info.playerState === 'number'
            ? payload.info.playerState
            : null;

      if (playerState === 1) {
        // Stop handshake retries once playback state is confirmed
        for (const tid of handshakeTimersRef.current) {
          window.clearTimeout(tid);
        }
        handshakeTimersRef.current = [];

        if (!isPlayingRef.current) {
          isPlayingRef.current = true;
          if (revealTimerRef.current !== null) {
            window.clearTimeout(revealTimerRef.current);
          }
          revealTimerRef.current = window.setTimeout(() => {
            revealTimerRef.current = null;
            if (isPlayingRef.current) {
              setTrailerReady(true);
            }
          }, CHROME_CLEAR_DELAY_MS);
        }
      } else if (playerState !== null && playerState !== 1) {
        // Never show a paused, ended, unstarted, or buffering YouTube overlay
        isPlayingRef.current = false;
        if (revealTimerRef.current !== null) {
          window.clearTimeout(revealTimerRef.current);
          revealTimerRef.current = null;
        }
        setTrailerReady(false);
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [shouldRenderTrailer]);

  // Auto-advance slideshow timer (resets whenever slide index changes or hero leaves view)
  const slideDurationMs = shouldRenderTrailer ? TRAILER_SLIDE_DURATION_MS : STATIC_SLIDE_DURATION_MS;
  useEffect(() => {
    if (featured.length <= 1 || !isPlaybackActive) return;
    const timer = window.setTimeout(() => {
      setIndex((prev) => (prev + 1) % featured.length);
    }, slideDurationMs);
    return () => window.clearTimeout(timer);
  }, [featured.length, index, isPlaybackActive, slideDurationMs]);

  if (!current) return null;

  const openDetailsHandler = () => {
    if (onDetails) {
      onDetails(current);
    } else {
      onWatch(current);
    }
  };

  const seasonSummary = formatSeasonSummary(current);
  const briefGenres = current.genres.slice(0, 3).join(', ');
  const isMovie = current.type === 'Movie';

  const goPrev = () => {
    if (featured.length <= 1) return;
    setIndex((prev) => (prev - 1 + featured.length) % featured.length);
  };

  const goNext = () => {
    if (featured.length <= 1) return;
    setIndex((prev) => (prev + 1) % featured.length);
  };

  const sendListeningHandshake = () => {
    const targetWindow = iframeRef.current?.contentWindow;
    if (!targetWindow) return;
    try {
      targetWindow.postMessage(
        JSON.stringify({ event: 'listening', id: current.id }),
        'https://www.youtube-nocookie.com'
      );
      targetWindow.postMessage(
        JSON.stringify({ event: 'command', func: 'mute', args: [] }),
        'https://www.youtube-nocookie.com'
      );
    } catch {
      // ignore cross-origin timing errors
    }
  };

  const handleIframeLoad = () => {
    sendListeningHandshake();
    // Retry handshake briefly in case YouTube's inner player script initializes right after onLoad
    for (const delay of [300, 900, 1800]) {
      const tid = window.setTimeout(() => {
        if (!isPlayingRef.current) {
          sendListeningHandshake();
        }
      }, delay);
      handshakeTimersRef.current.push(tid);
    }
  };

  return (
    <section
      ref={sectionRef}
      aria-label="Trending anime trailer slideshow"
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null || featured.length <= 1) return;
        const delta = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
        touchStartX.current = null;
        if (Math.abs(delta) > 40) {
          setIndex((prev) =>
            delta < 0 ? (prev + 1) % featured.length : (prev - 1 + featured.length) % featured.length
          );
        }
      }}
      className="group relative w-full min-h-[360px] sm:min-h-[520px] lg:min-h-[600px] flex items-end overflow-hidden bg-[#04140E]"
    >
      {/* Instant Cover Artwork Backdrop & Graceful Fallback */}
      <img
        key={current.id}
        src={heroImgSrc}
        alt={current.title}
        referrerPolicy="no-referrer"
        onError={() => {
          const fallback = current.fallbackCoverImage || current.fallbackPosterImage;
          if (fallback && heroImgSrc !== fallback) {
            setHeroImgSrc(fallback);
          }
        }}
        className="absolute inset-0 w-full h-full object-cover object-center transition-transform duration-700 group-hover:scale-[1.02]"
      />

      {/* Full-Bleed Silent Background Trailer (Overscanned to Crop All YouTube Chrome) */}
      {trailerEmbedUrl && (
        <div
          aria-hidden="true"
          className={`pointer-events-none select-none absolute inset-0 overflow-hidden transition-opacity duration-700 ease-out ${
            trailerReady ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <iframe
            ref={iframeRef}
            key={`${current.id}-${activeTrailerId}`}
            src={trailerEmbedUrl}
            title={`${current.title} background trailer`}
            allow="autoplay; encrypted-media; picture-in-picture"
            tabIndex={-1}
            loading="eager"
            referrerPolicy="strict-origin-when-cross-origin"
            onLoad={handleIframeLoad}
            onError={() => setTrailerFailed(true)}
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[max(100%,680px)] sm:w-[max(100%,1000px)] lg:w-[max(100%,1180px)] aspect-video scale-[1.38] border-0"
          />
        </div>
      )}

      {/* Measured Contrast Scrims preserving original anime artwork colors */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/75 via-black/25 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[#04140E] via-[#04140E]/55 to-transparent" />

      {/* Click-to-Details Backdrop Surface */}
      <button
        type="button"
        onClick={openDetailsHandler}
        aria-label={`View details for ${current.title}`}
        className="absolute inset-0 z-10 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-madder-500"
      />

      <div className="pointer-events-none relative z-20 max-w-[1440px] w-full mx-auto px-4 sm:px-8 pt-20 sm:pt-28 pb-6 sm:pb-12 lg:pb-14">
        <div className="max-w-2xl space-y-2.5 sm:space-y-3.5">
          {/* Title */}
          <h1 className="font-display text-2xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.08] text-balance drop-shadow-[0_2px_12px_rgba(0,0,0,0.65)]">
            {current.title}
          </h1>

          {/* Brief Info Line: [Icon] | Seasons | Brief Genres */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-200 font-medium">
            <span
              className="inline-flex items-center text-slate-100 shrink-0"
              aria-hidden="true"
            >
              {isMovie ? <Film className="w-4 h-4" /> : <Tv className="w-4 h-4" />}
            </span>
            <span className="text-slate-500" aria-hidden="true">|</span>
            <span className="text-slate-100 font-mono tabular-nums whitespace-nowrap">
              {seasonSummary}
            </span>
            {briefGenres && (
              <>
                <span className="text-slate-500" aria-hidden="true">|</span>
                <span className="text-slate-200 truncate max-w-[230px] sm:max-w-md">
                  {briefGenres}
                </span>
              </>
            )}
          </div>

          {/* Single Primary CTA: Watch Now -> Details Page */}
          <div className="pointer-events-auto relative z-30 flex items-center pt-1.5">
            <button
              type="button"
              onClick={openDetailsHandler}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 sm:px-6 sm:py-3 rounded-lg bg-madder-600 hover:bg-madder-500 active:scale-[0.98] text-white text-sm font-semibold whitespace-nowrap shrink-0 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-300 shadow-lg shadow-madder-950/50"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Watch Now</span>
            </button>
          </div>
        </div>

        {/* Slide Controls */}
        {featured.length > 1 && (
          <div className="pointer-events-auto relative z-30 mt-5 sm:mt-7 flex items-center justify-between gap-4">
            <div
              className="flex flex-wrap items-center gap-1.5 sm:gap-2"
              role="tablist"
              aria-label="Trending anime slides"
            >
              {featured.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={i === index}
                  aria-label={`Show ${item.title}`}
                  onClick={() => setIndex(i)}
                  className={`h-1.5 sm:h-2 rounded-full transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-400 ${
                    i === index
                      ? 'w-6 sm:w-8 bg-madder-500'
                      : 'w-1.5 sm:w-2.5 bg-white/30 hover:bg-white/60'
                  }`}
                />
              ))}
            </div>

            <div className="hidden sm:flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={goPrev}
                aria-label="Previous trending anime"
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center backdrop-blur-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-400"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={goNext}
                aria-label="Next trending anime"
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center backdrop-blur-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-400"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
