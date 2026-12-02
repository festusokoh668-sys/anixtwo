import React, { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
  variant?: 'tile' | 'mark';
}

/**
 * AniXTwo bespoke emblem: an interlocking emerald "X" formed by a deep-jade
 * primary diagonal and twin parallel mint-emerald streaming blades ("Two"),
 * anchored inside an obsidian-emerald badge.
 */
export function BrandLogo({ size = 30, className = '', variant = 'tile' }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const backSlashGradId = `ax2-back-${uid}`;
  const bladePrimaryGradId = `ax2-blade1-${uid}`;
  const bladeTwinGradId = `ax2-blade2-${uid}`;
  const tileGlowId = `ax2-glow-${uid}`;

  const markGeometry = (cutoutColor: string) => (
    <>
      {/* Back diagonal (\) forming the anchor of the X */}
      <path
        d="M8.2 8.8H13.7L27.8 27.2H22.3L8.2 8.8Z"
        fill={`url(#${backSlashGradId})`}
      />

      {/* Primary rising blade (/) weaving over the anchor with crisp separation */}
      <path
        d="M8.2 27.2L19.6 8.8H24.3L12.9 27.2H8.2Z"
        fill={`url(#${bladePrimaryGradId})`}
        stroke={cutoutColor}
        strokeWidth="1.9"
        strokeLinejoin="round"
        paintOrder="stroke"
      />

      {/* Twin parallel streaming blade ("Two") completing the AniXTwo monogram */}
      <path
        d="M14.9 27.2L24.5 11.7H28.3L18.7 27.2H14.9Z"
        fill={`url(#${bladeTwinGradId})`}
        stroke={cutoutColor}
        strokeWidth="1.7"
        strokeLinejoin="round"
        paintOrder="stroke"
      />

      {/* Subtle top-left apex spark */}
      <circle cx="11.2" cy="12.7" r="1.1" fill="#ECFDF5" fillOpacity="0.85" />
    </>
  );

  const defs = (
    <defs>
      <linearGradient id={backSlashGradId} x1="8" y1="8.8" x2="27.8" y2="27.2" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#047857" />
        <stop offset="50%" stopColor="#10B981" />
        <stop offset="100%" stopColor="#34D399" />
      </linearGradient>
      <linearGradient id={bladePrimaryGradId} x1="8.2" y1="27.2" x2="24.3" y2="8.8" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#059669" />
        <stop offset="52%" stopColor="#34D399" />
        <stop offset="100%" stopColor="#D1FAE5" />
      </linearGradient>
      <linearGradient id={bladeTwinGradId} x1="14.9" y1="27.2" x2="28.3" y2="11.7" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#10B981" />
        <stop offset="60%" stopColor="#6EE7B7" />
        <stop offset="100%" stopColor="#ECFDF5" />
      </linearGradient>
      <radialGradient id={tileGlowId} cx="30%" cy="22%" r="75%">
        <stop offset="0%" stopColor="#10B981" stopOpacity="0.22" />
        <stop offset="100%" stopColor="#082117" stopOpacity="0" />
      </radialGradient>
    </defs>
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
        {markGeometry('#04140E')}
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

      {markGeometry('#082117')}
    </svg>
  );
}
