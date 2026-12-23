import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ST_S_EXTRUDE_PATH,
  ST_S_PATH,
  ST_S_SPECULAR_PATH,
  ST_T_EXTRUDE_PATH,
  ST_T_PATH,
  ST_T_SPECULAR_PATH,
} from './BrandLogo';

interface EntranceIntroProps {
  onComplete: () => void;
}

const INTRO_EMERALD_MOTES = [
  { left: '16%', top: '62%', size: 3, delay: '0.05s' },
  { left: '28%', top: '34%', size: 2.5, delay: '0.28s' },
  { left: '39%', top: '68%', size: 3.5, delay: '0.15s' },
  { left: '52%', top: '26%', size: 2.5, delay: '0.45s' },
  { left: '64%', top: '64%', size: 3, delay: '0.22s' },
  { left: '74%', top: '36%', size: 4, delay: '0.36s' },
  { left: '83%', top: '58%', size: 2.5, delay: '0.12s' },
  { left: '22%', top: '48%', size: 2, delay: '0.52s' },
];

/**
 * Clean, animated Sora Two entrance sequence shown whenever entering the app.
 * Uses pure GPU compositor animations (transform, opacity, filter, SVG stroke-dashoffset)
 * and lifts cleanly into the main viewport or immediately on user skip.
 */
export function EntranceIntro({ onComplete }: EntranceIntroProps) {
  const uid = useId().replace(/:/g, '');
  const [exiting, setExiting] = useState(false);
  const completedRef = useRef(false);
  const exitTimerRef = useRef<number | null>(null);
  const doneTimerRef = useRef<number | null>(null);

  const triggerExit = useCallback(() => {
    if (completedRef.current) return;
    setExiting(true);
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (doneTimerRef.current !== null) {
      window.clearTimeout(doneTimerRef.current);
    }
    doneTimerRef.current = window.setTimeout(() => {
      if (!completedRef.current) {
        completedRef.current = true;
        onComplete();
      }
    }, 440);
  }, [onComplete]);

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const holdMs = prefersReducedMotion ? 750 : 2800;
    exitTimerRef.current = window.setTimeout(() => {
      triggerExit();
    }, holdMs);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerExit();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
      if (doneTimerRef.current !== null) {
        window.clearTimeout(doneTimerRef.current);
      }
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [triggerExit]);

  const tileBaseId = `st-intro-tile-${uid}`;
  const tileGlowId = `st-intro-glow-${uid}`;
  const glassSheenId = `st-intro-glass-${uid}`;
  const tileClipId = `st-intro-clip-${uid}`;
  const rimGradId = `st-intro-rim-${uid}`;
  const wellGradId = `st-intro-well-${uid}`;
  const sGradId = `st-intro-s-${uid}`;
  const tGradId = `st-intro-t-${uid}`;
  const extrudeGradId = `st-intro-extrude-${uid}`;
  const ringGradId = `st-intro-ring-${uid}`;

  return (
    <div
      data-intro-state={exiting ? 'exiting' : 'active'}
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Sora Two"
      onClick={triggerExit}
      className={`fixed inset-0 z-[120] flex h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-[#07130F] select-none transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        exiting ? 'pointer-events-none opacity-0 scale-[1.035]' : 'opacity-100 scale-100'
      }`}
    >
      {/* Atmospheric carbon-black vignette and emerald horizon glow */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 50% 46%, rgba(16, 185, 129, 0.16) 0%, rgba(10, 15, 13, 0.82) 40%, rgba(3, 5, 4, 0.98) 78%)',
          }}
        />

        {/* Soft expanding emerald bloom behind center ST crest */}
        <div className="sora-halo-bloom absolute top-1/2 left-1/2 h-[340px] w-[340px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#10B981]/18 blur-3xl sm:h-[440px] sm:w-[440px]" />

        {/* Sweeping horizon emerald beam */}
        <div className="sora-horizon-line absolute top-1/2 left-1/2 h-[1px] w-[min(88vw,780px)] -translate-x-1/2 -translate-y-1/2 bg-gradient-to-r from-transparent via-[#34D399] to-transparent" />

        {/* Subtle ascending emerald motes */}
        {INTRO_EMERALD_MOTES.map((mote, index) => (
          <span
            key={index}
            className="sora-mote-drift absolute rounded-full bg-[#A7F3D0]"
            style={{
              left: mote.left,
              top: mote.top,
              width: `${mote.size}px`,
              height: `${mote.size}px`,
              animationDelay: mote.delay,
              boxShadow: '0 0 10px rgba(16, 185, 129, 0.6)',
            }}
          />
        ))}
      </div>

      {/* Center Stage: Animated ST Monogram + Sora Two Wordmark */}
      <div className="relative z-10 flex flex-col items-center px-6 text-center">
        <div className="relative flex items-center justify-center">
          {/* Outer orbital ring */}
          <svg
            width="136"
            height="136"
            viewBox="0 0 100 100"
            fill="none"
            aria-hidden="true"
            className="h-28 w-28 sm:h-34 sm:w-34"
          >
            <defs>
              <linearGradient id={ringGradId} x1="10" y1="10" x2="90" y2="90" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#6EE7B7" stopOpacity="0.9" />
                <stop offset="55%" stopColor="#10B981" stopOpacity="0.5" />
                <stop offset="100%" stopColor="#047857" stopOpacity="0.12" />
              </linearGradient>
            </defs>
            <circle
              cx="50"
              cy="50"
              r="42"
              stroke={`url(#${ringGradId})`}
              strokeWidth="1.25"
              strokeLinecap="round"
              className="sora-orbital-ring"
            />
          </svg>

          {/* Animated ST Monogram Badge */}
          <div className="sora-tile-settle absolute flex items-center justify-center">
            <svg
              width="78"
              height="78"
              viewBox="0 0 36 36"
              fill="none"
              aria-hidden="true"
              className="h-16 w-16 drop-shadow-[0_12px_32px_rgba(16,185,129,0.35)] sm:h-20 sm:w-20"
            >
              <defs>
                <clipPath id={tileClipId}>
                  <rect width="36" height="36" rx="9" />
                </clipPath>
                <linearGradient id={tileBaseId} x1="2" y1="2" x2="34" y2="34" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#121B16" />
                  <stop offset="52%" stopColor="#070B09" />
                  <stop offset="100%" stopColor="#020303" />
                </linearGradient>
                <radialGradient id={tileGlowId} cx="30%" cy="22%" r="74%">
                  <stop offset="0%" stopColor="#10B981" stopOpacity="0.24" />
                  <stop offset="58%" stopColor="#059669" stopOpacity="0.08" />
                  <stop offset="100%" stopColor="#020303" stopOpacity="0" />
                </radialGradient>
                <linearGradient id={glassSheenId} x1="18" y1="0" x2="18" y2="18" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#ECFDF5" stopOpacity="0.14" />
                  <stop offset="55%" stopColor="#34D399" stopOpacity="0.03" />
                  <stop offset="100%" stopColor="#050706" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={rimGradId} x1="2" y1="1" x2="34" y2="35" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#A7F3D0" stopOpacity="0.72" />
                  <stop offset="38%" stopColor="#10B981" stopOpacity="0.48" />
                  <stop offset="76%" stopColor="#059669" stopOpacity="0.52" />
                  <stop offset="100%" stopColor="#064E3B" stopOpacity="0.75" />
                </linearGradient>
                <radialGradient id={wellGradId} cx="50%" cy="50%" r="50%">
                  <stop offset="64%" stopColor="#020303" stopOpacity="0.6" />
                  <stop offset="100%" stopColor="#10B981" stopOpacity="0.14" />
                </radialGradient>
                <linearGradient id={sGradId} x1="6.5" y1="9.5" x2="17" y2="26.5" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFFFFF" />
                  <stop offset="40%" stopColor="#D1FAE5" />
                  <stop offset="78%" stopColor="#34D399" />
                  <stop offset="100%" stopColor="#10B981" />
                </linearGradient>
                <linearGradient id={tGradId} x1="18.2" y1="9.5" x2="29.5" y2="26.5" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#6EE7B7" />
                  <stop offset="45%" stopColor="#10B981" />
                  <stop offset="100%" stopColor="#047857" />
                </linearGradient>
                <linearGradient id={extrudeGradId} x1="6" y1="10" x2="29" y2="27" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#022C22" />
                  <stop offset="55%" stopColor="#011510" />
                  <stop offset="100%" stopColor="#000000" />
                </linearGradient>
              </defs>

              <rect width="36" height="36" rx="9" fill={`url(#${tileBaseId})`} />
              <rect width="36" height="36" rx="9" fill={`url(#${tileGlowId})`} />
              <g clipPath={`url(#${tileClipId})`}>
                <ellipse cx="18" cy="4.2" rx="22" ry="11.5" fill={`url(#${glassSheenId})`} />
              </g>
              <circle
                cx="18"
                cy="18"
                r="13.5"
                fill={`url(#${wellGradId})`}
                stroke="#10B981"
                strokeOpacity="0.22"
                strokeWidth="0.55"
              />
              <rect
                x="0.65"
                y="0.65"
                width="34.7"
                height="34.7"
                rx="8.35"
                stroke={`url(#${rimGradId})`}
                strokeWidth="1.2"
              />

              {/* Animated vector outline draw-in */}
              <path
                d={ST_S_PATH}
                stroke="#A7F3D0"
                strokeWidth="0.75"
                strokeLinejoin="round"
                fill="none"
                className="sora-crest-stroke"
              />
              <path
                d={ST_T_PATH}
                stroke="#34D399"
                strokeWidth="0.75"
                strokeLinejoin="round"
                fill="none"
                className="sora-crest-stroke"
              />

              {/* 3D extruded bevel thickness & precision-lit ST monogram */}
              <g className="sora-wing-fill">
                <path d={ST_S_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />
                <path d={ST_T_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />
                <path d={ST_S_PATH} fill={`url(#${sGradId})`} />
                <path d={ST_T_PATH} fill={`url(#${tGradId})`} />
                <path
                  d={ST_S_SPECULAR_PATH}
                  stroke="#FFFFFF"
                  strokeOpacity="0.85"
                  strokeWidth="0.45"
                  strokeLinecap="round"
                  fill="none"
                />
                <path
                  d={ST_T_SPECULAR_PATH}
                  stroke="#ECFDF5"
                  strokeOpacity="0.72"
                  strokeWidth="0.45"
                  strokeLinecap="round"
                  fill="none"
                />
              </g>
            </svg>
          </div>
        </div>

        {/* Masked Wordmark Reveal */}
        <div className="mt-5 overflow-hidden py-1">
          <h1 className="sora-wordmark-rise font-display text-3xl font-extrabold tracking-[0.22em] text-white sm:text-5xl pl-[0.22em]">
            <span className="bg-gradient-to-b from-white via-[#ECFDF5] to-[#6EE7B7] bg-clip-text text-transparent">
              SORA TWO
            </span>
          </h1>
        </div>

        <p className="sora-subtitle-fade mt-2 font-mono text-[11px] font-semibold uppercase tracking-[0.28em] text-[#A7F3D0]/85 sm:text-xs pl-[0.28em]">
          空 · Anime · Manga · Novels
        </p>

        {/* Bottom slim progress sweep */}
        <div className="mt-8 h-[2px] w-40 overflow-hidden rounded-full bg-zinc-900 sm:w-48">
          <div className="sora-progress-fill h-full w-full rounded-full bg-gradient-to-r from-[#047857] via-[#10B981] to-[#D1FAE5]" />
        </div>
      </div>
    </div>
  );
}
