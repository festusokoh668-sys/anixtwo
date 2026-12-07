import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  SORA_LOWER_EXTRUDE_PATH,
  SORA_LOWER_SPECULAR_PATH,
  SORA_LOWER_WING_PATH,
  SORA_TWIN_BEAM_PATH,
  SORA_UPPER_EXTRUDE_PATH,
  SORA_UPPER_SPECULAR_PATH,
  SORA_UPPER_WING_PATH,
} from './BrandLogo';

interface EntranceIntroProps {
  onComplete: () => void;
}

const INTRO_SKY_MOTES = [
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

  const tileBaseId = `sora2-intro-tile-${uid}`;
  const glassSheenId = `sora2-intro-glass-${uid}`;
  const tileClipId = `sora2-intro-clip-${uid}`;
  const rimGradId = `sora2-intro-rim-${uid}`;
  const upperGradId = `sora2-intro-upper-${uid}`;
  const lowerGradId = `sora2-intro-lower-${uid}`;
  const extrudeGradId = `sora2-intro-extrude-${uid}`;
  const ringGradId = `sora2-intro-ring-${uid}`;

  return (
    <div
      data-intro-state={exiting ? 'exiting' : 'active'}
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Sora Two"
      className={`fixed inset-0 z-[120] flex h-[100dvh] w-full flex-col items-center justify-center overflow-hidden bg-[#060913] select-none transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        exiting ? 'pointer-events-none opacity-0 scale-[1.035]' : 'opacity-100 scale-100'
      }`}
    >
      {/* Atmospheric midnight-sky vignette and cobalt horizon glow */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 50% 46%, rgba(56, 189, 248, 0.18) 0%, rgba(12, 19, 36, 0.78) 38%, rgba(6, 9, 19, 0.98) 76%)',
          }}
        />

        {/* Soft expanding aurora bloom behind center crest */}
        <div className="sora-halo-bloom absolute top-1/2 left-1/2 h-[340px] w-[340px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#3B82F6]/20 blur-3xl sm:h-[440px] sm:w-[440px]" />

        {/* Sweeping horizon dawn beam */}
        <div className="sora-horizon-line absolute top-1/2 left-1/2 h-[1px] w-[min(88vw,780px)] -translate-x-1/2 -translate-y-1/2 bg-gradient-to-r from-transparent via-[#7DD3FC] to-transparent" />

        {/* Subtle ascending celestial motes */}
        {INTRO_SKY_MOTES.map((mote, index) => (
          <span
            key={index}
            className="sora-mote-drift absolute rounded-full bg-[#BAE6FD]"
            style={{
              left: mote.left,
              top: mote.top,
              width: `${mote.size}px`,
              height: `${mote.size}px`,
              animationDelay: mote.delay,
              boxShadow: '0 0 10px rgba(56, 189, 248, 0.65)',
            }}
          />
        ))}
      </div>

      {/* Center Stage: Animated Sora Two Crest + Wordmark */}
      <div className="relative z-10 flex flex-col items-center px-6 text-center">
        <div className="relative flex items-center justify-center">
          {/* Outer orbital sky ring */}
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
                <stop offset="0%" stopColor="#7DD3FC" stopOpacity="0.9" />
                <stop offset="55%" stopColor="#3B82F6" stopOpacity="0.5" />
                <stop offset="100%" stopColor="#1D4ED8" stopOpacity="0.12" />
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

          {/* Animated Sora Two Crest Badge */}
          <div className="sora-tile-settle absolute flex items-center justify-center">
            <svg
              width="78"
              height="78"
              viewBox="0 0 36 36"
              fill="none"
              aria-hidden="true"
              className="h-16 w-16 drop-shadow-[0_12px_32px_rgba(37,99,235,0.45)] sm:h-20 sm:w-20"
            >
              <defs>
                <clipPath id={tileClipId}>
                  <rect width="36" height="36" rx="9" />
                </clipPath>
                <linearGradient id={tileBaseId} x1="2" y1="2" x2="34" y2="34" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#13264D" />
                  <stop offset="50%" stopColor="#091328" />
                  <stop offset="100%" stopColor="#040812" />
                </linearGradient>
                <linearGradient id={glassSheenId} x1="18" y1="0" x2="18" y2="18" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#F0F9FF" stopOpacity="0.16" />
                  <stop offset="55%" stopColor="#7DD3FC" stopOpacity="0.04" />
                  <stop offset="100%" stopColor="#060913" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={rimGradId} x1="2" y1="1" x2="34" y2="35" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#E0F2FE" stopOpacity="0.68" />
                  <stop offset="35%" stopColor="#38BDF8" stopOpacity="0.38" />
                  <stop offset="75%" stopColor="#1D4ED8" stopOpacity="0.48" />
                  <stop offset="100%" stopColor="#0F172A" stopOpacity="0.72" />
                </linearGradient>
                <linearGradient id={upperGradId} x1="8" y1="7" x2="23" y2="17.5" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFFFFF" />
                  <stop offset="28%" stopColor="#BAE6FD" />
                  <stop offset="68%" stopColor="#3B82F6" />
                  <stop offset="100%" stopColor="#1D4ED8" />
                </linearGradient>
                <linearGradient id={lowerGradId} x1="13" y1="18.5" x2="28" y2="29" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#1D4ED8" />
                  <stop offset="34%" stopColor="#38BDF8" />
                  <stop offset="76%" stopColor="#BAE6FD" />
                  <stop offset="100%" stopColor="#F0F9FF" />
                </linearGradient>
                <linearGradient id={extrudeGradId} x1="9" y1="13" x2="27" y2="23" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#0F172A" />
                  <stop offset="50%" stopColor="#1E3A8A" />
                  <stop offset="100%" stopColor="#0F172A" />
                </linearGradient>
              </defs>

              <rect width="36" height="36" rx="9" fill={`url(#${tileBaseId})`} />
              <g clipPath={`url(#${tileClipId})`}>
                <ellipse cx="18" cy="4.5" rx="22" ry="12" fill={`url(#${glassSheenId})`} />
              </g>
              <circle
                cx="18"
                cy="18"
                r="13.2"
                stroke="#38BDF8"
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
                d={SORA_UPPER_WING_PATH}
                stroke="#BAE6FD"
                strokeWidth="0.85"
                strokeLinejoin="round"
                fill="none"
                className="sora-crest-stroke"
              />
              <path
                d={SORA_LOWER_WING_PATH}
                stroke="#7DD3FC"
                strokeWidth="0.85"
                strokeLinejoin="round"
                fill="none"
                className="sora-crest-stroke"
              />

              {/* 3D extruded bevel thickness & precision-lit wings */}
              <g className="sora-wing-fill">
                <path d={SORA_UPPER_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />
                <path d={SORA_LOWER_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />
                <path d={SORA_UPPER_WING_PATH} fill={`url(#${upperGradId})`} />
                <path d={SORA_LOWER_WING_PATH} fill={`url(#${lowerGradId})`} />
                <path
                  d={SORA_TWIN_BEAM_PATH}
                  stroke="#BAE6FD"
                  strokeOpacity="0.58"
                  strokeWidth="0.65"
                  strokeLinecap="round"
                  fill="none"
                />
                <circle cx="25.8" cy="15.9" r="1.05" fill="#7DD3FC" />
                <circle cx="10.2" cy="20.1" r="1.05" fill="#38BDF8" />
                <path
                  d={SORA_UPPER_SPECULAR_PATH}
                  stroke="#FFFFFF"
                  strokeOpacity="0.86"
                  strokeWidth="0.46"
                  strokeLinecap="round"
                  fill="none"
                />
                <path
                  d={SORA_LOWER_SPECULAR_PATH}
                  stroke="#F0F9FF"
                  strokeOpacity="0.68"
                  strokeWidth="0.46"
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
            <span className="bg-gradient-to-b from-white via-[#F0F9FF] to-[#7DD3FC] bg-clip-text text-transparent">
              SORA TWO
            </span>
          </h1>
        </div>

        <p className="sora-subtitle-fade mt-2 font-mono text-[11px] font-semibold uppercase tracking-[0.28em] text-[#BAE6FD]/85 sm:text-xs pl-[0.28em]">
          空 · Anime · Manga · Novels
        </p>

        {/* Bottom slim progress sweep */}
        <div className="mt-8 h-[2px] w-40 overflow-hidden rounded-full bg-slate-900 sm:w-48">
          <div className="sora-progress-fill h-full w-full rounded-full bg-gradient-to-r from-[#1D4ED8] via-[#38BDF8] to-[#E0F2FE]" />
        </div>
      </div>
    </div>
  );
}
