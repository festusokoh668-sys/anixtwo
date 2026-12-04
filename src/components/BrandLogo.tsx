import React, { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
  variant?: 'tile' | 'mark';
}

/**
 * Shared sculpted Sora monogram geometry (36x36 viewBox):
 * Twin symmetrical sky-ribbon wings forming an architectural "S" separated by
 * a crisp diagonal horizon slit, paired with a 4-point celestial star.
 */
export const SORA_UPPER_WING_PATH =
  'M25.4 10.0 C21.8 6.6 11.4 6.8 9.0 11.8 C7.4 15.1 10.6 17.2 18.4 17.3 L20.4 14.3 C14.6 14.1 13.4 12.9 14.2 11.5 C15.4 9.7 20.8 9.7 23.6 12.1 Z';

export const SORA_LOWER_WING_PATH =
  'M10.6 26.0 C14.2 29.4 24.6 29.2 27.0 24.2 C28.6 20.9 25.4 18.8 17.6 18.7 L15.6 21.7 C21.4 21.9 22.6 23.1 21.8 24.5 C20.6 26.3 15.2 26.3 12.4 23.9 Z';

export const SORA_STAR_PATH =
  'M27.6 6.4 L28.25 8.15 L30.0 8.8 L28.25 9.45 L27.6 11.2 L26.95 9.45 L25.2 8.8 L26.95 8.15 Z';

/**
 * Sora bespoke emblem: twin sculpted emerald-mint sky ribbons forming an
 * unmistakable geometric "S" with a crisp celestial star glint inside an
 * obsidian-emerald tile.
 */
export function BrandLogo({ size = 30, className = '', variant = 'tile' }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const upperGradId = `sora-upper-${uid}`;
  const lowerGradId = `sora-lower-${uid}`;
  const tileGlowId = `sora-glow-${uid}`;

  const defs = (
    <defs>
      <linearGradient id={upperGradId} x1="8.5" y1="7.5" x2="25" y2="17.5" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#A7F3D0" />
        <stop offset="48%" stopColor="#34D399" />
        <stop offset="100%" stopColor="#059669" />
      </linearGradient>
      <linearGradient id={lowerGradId} x1="11" y1="18.5" x2="27.5" y2="28.5" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#047857" />
        <stop offset="52%" stopColor="#10B981" />
        <stop offset="100%" stopColor="#6EE7B7" />
      </linearGradient>
      <radialGradient id={tileGlowId} cx="28%" cy="22%" r="76%">
        <stop offset="0%" stopColor="#10B981" stopOpacity="0.24" />
        <stop offset="100%" stopColor="#082117" stopOpacity="0" />
      </radialGradient>
    </defs>
  );

  const markGeometry = () => (
    <>
      <path d={SORA_UPPER_WING_PATH} fill={`url(#${upperGradId})`} />
      <path d={SORA_LOWER_WING_PATH} fill={`url(#${lowerGradId})`} />
      <path d={SORA_STAR_PATH} fill="#ECFDF5" />
    </>
  );

  if (variant === 'mark') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="5 5 26 26"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        {defs}
        {markGeometry()}
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      {defs}

      {/* Obsidian-Emerald Crest Tile */}
      <rect width="36" height="36" rx="9" fill="#082117" />
      <rect width="36" height="36" rx="9" fill={`url(#${tileGlowId})`} />
      <rect
        x="0.75"
        y="0.75"
        width="34.5"
        height="34.5"
        rx="8.25"
        stroke="#34D399"
        strokeOpacity="0.35"
        strokeWidth="1.2"
      />

      {markGeometry()}
    </svg>
  );
}
