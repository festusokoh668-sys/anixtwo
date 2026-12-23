import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, BookText, ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { pickRandomSlideIndex } from '../utils/catalogLogic';
import { AnimeBackdropImage } from './AnimeBackdropImage';

const SLIDE_DURATION_MS = 8_000;

export interface MediaSlideItem {
  id: string;
  slug: string;
  title: string;
  coverImage: string;
  posterImage?: string;
  fallbackCoverImage?: string;
  fallbackPosterImage?: string;
  summaryText: string;
  genres: string[];
  linkedAnimeSlug?: string;
}

interface MediaHeroSlideshowProps {
  items: MediaSlideItem[];
  mediaKind: 'manga' | 'novel';
  storageKey: string;
  ariaLabel: string;
  slideListLabel: string;
  onOpen: (item: MediaSlideItem) => void;
  onPrimaryAction?: (item: MediaSlideItem) => void;
  onWatchAnime?: (animeSlug: string) => void;
}

function getInitialRandomSlideIndex(storageKey: string, length: number): number {
  if (length <= 1) return 0;
  let lastIndex: number | null = null;
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (raw !== null) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isInteger(parsed)) lastIndex = parsed;
    }
  } catch {
    // ignore storage access issues
  }
  const chosen = pickRandomSlideIndex(length, lastIndex);
  try {
    sessionStorage.setItem(storageKey, String(chosen));
  } catch {
    // ignore storage access issues
  }
  return chosen;
}

export function MediaHeroSlideshow({
  items,
  mediaKind,
  storageKey,
  ariaLabel,
  slideListLabel,
  onOpen,
  onPrimaryAction,
  onWatchAnime,
}: MediaHeroSlideshowProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const initializedRandomRef = useRef(items.length > 0);
  const touchStartX = useRef<number | null>(null);

  const [index, setIndex] = useState<number>(() =>
    getInitialRandomSlideIndex(storageKey, items.length)
  );
  const [isInView, setIsInView] = useState<boolean>(true);
  const [isTabVisible, setIsTabVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : !document.hidden
  );

  // Pick a random starting slide once if items hydrate asynchronously
  useEffect(() => {
    if (!initializedRandomRef.current && items.length > 0) {
      initializedRandomRef.current = true;
      setIndex(getInitialRandomSlideIndex(storageKey, items.length));
    }
  }, [items.length, storageKey]);

  useEffect(() => {
    if (index >= items.length && items.length > 0) {
      setIndex(0);
    }
  }, [items.length, index]);

  // Pause auto-cycling when tab is hidden
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => setIsTabVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Pause auto-cycling when hero scrolls out of view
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

  const isCyclingActive = isInView && isTabVisible;

  useEffect(() => {
    if (items.length <= 1 || !isCyclingActive) return;
    const timer = window.setTimeout(() => {
      setIndex((prev) => (prev + 1) % items.length);
    }, SLIDE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [items.length, index, isCyclingActive]);

  const current = items[index] || items[0];
  if (!current) return null;

  const briefGenres = current.genres.slice(0, 3).join(', ');
  const handlePrimary = () => {
    if (onPrimaryAction) {
      onPrimaryAction(current);
    } else {
      onOpen(current);
    }
  };

  const goPrev = () => {
    if (items.length <= 1) return;
    setIndex((prev) => (prev - 1 + items.length) % items.length);
  };

  const goNext = () => {
    if (items.length <= 1) return;
    setIndex((prev) => (prev + 1) % items.length);
  };

  return (
    <section
      ref={sectionRef}
      aria-label={ariaLabel}
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null || items.length <= 1) return;
        const delta = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
        touchStartX.current = null;
        if (Math.abs(delta) > 40) {
          setIndex((prev) =>
            delta < 0 ? (prev + 1) % items.length : (prev - 1 + items.length) % items.length
          );
        }
      }}
      className="group relative w-full min-h-[220px] sm:min-h-[360px] lg:min-h-[450px] flex items-end overflow-hidden bg-[#07130F]"
    >
      {/* Artwork Backdrop with Graceful Multi-Stage Fallback */}
      <div className="absolute inset-0">
        <AnimeBackdropImage
          anime={{
            id: current.id,
            slug: current.slug,
            coverImage: current.coverImage,
            posterImage: current.posterImage || current.coverImage,
            fallbackCoverImage: current.fallbackCoverImage,
            fallbackPosterImage: current.fallbackPosterImage,
          }}
          alt={current.title}
          focalAlign="right"
          className="transition-transform duration-700 group-hover:scale-[1.02]"
        />
      </div>

      {/* Measured Contrast Scrims matching Home anime slideshow */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#07130F]/82 via-[#07130F]/28 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-[#07130F] via-[#07130F]/55 to-transparent" />

      {/* Click-to-Details Backdrop Surface */}
      <button
        type="button"
        onClick={() => onOpen(current)}
        aria-label={`View details for ${current.title}`}
        className="absolute inset-0 z-10 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-madder-500"
      />

      <div className="pointer-events-none relative z-20 max-w-[1440px] w-full mx-auto px-3 sm:px-6 pt-14 sm:pt-20 pb-4 sm:pb-7 lg:pb-8">
        <div className="max-w-2xl space-y-2 sm:space-y-3">
          {/* Title */}
          <h1 className="font-display text-2xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.08] text-balance drop-shadow-[0_2px_12px_rgba(0,0,0,0.65)]">
            {current.title}
          </h1>

          {/* Brief Info Line: [Icon] | Count/Status | Brief Genres */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-200 font-medium">
            <span className="inline-flex items-center text-slate-100 shrink-0" aria-hidden="true">
              {mediaKind === 'manga' ? (
                <BookOpen className="w-4 h-4" />
              ) : (
                <BookText className="w-4 h-4" />
              )}
            </span>
            <span className="text-slate-500" aria-hidden="true">|</span>
            <span className="text-slate-100 font-mono tabular-nums whitespace-nowrap">
              {current.summaryText}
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

          {/* Primary CTA */}
          <div className="pointer-events-auto relative z-30 flex flex-wrap items-center gap-3 pt-1.5">
            <button
              type="button"
              onClick={handlePrimary}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 sm:px-6 sm:py-3 rounded-lg bg-madder-500 hover:bg-madder-400 active:scale-[0.98] text-[#05110C] text-sm font-semibold whitespace-nowrap shrink-0 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-300 shadow-lg"
            >
              {mediaKind === 'manga' ? (
                <BookOpen className="w-4 h-4" />
              ) : (
                <BookText className="w-4 h-4" />
              )}
              <span>Read Now</span>
            </button>

            {current.linkedAnimeSlug && onWatchAnime && (
              <button
                type="button"
                onClick={() => onWatchAnime(current.linkedAnimeSlug!)}
                className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs sm:text-sm font-semibold text-slate-200 hover:text-white transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Watch Anime</span>
              </button>
            )}
          </div>
        </div>

        {/* Slide Controls */}
        {items.length > 1 && (
          <div className="pointer-events-auto relative z-30 mt-3 sm:mt-6 flex items-center justify-between gap-4">
            <div
              className="flex flex-wrap items-center gap-1.5 sm:gap-2"
              role="tablist"
              aria-label={slideListLabel}
            >
              {items.map((item, i) => (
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
                aria-label={`Previous featured ${mediaKind}`}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center backdrop-blur-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-400"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={goNext}
                aria-label={`Next featured ${mediaKind}`}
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
