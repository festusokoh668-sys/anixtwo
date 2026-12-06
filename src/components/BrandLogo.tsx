import React, { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
  variant?: 'tile' | 'mark';
}

/**
 * Shared sculpted 3D Sora monogram geometry (36x36 viewBox, exact 180° rotational symmetry around (18, 18)):
 * Precision-beveled twin sky-wings with 3D extruded under-lip and studio specular catchlights.
 */
export const SORA_UPPER_WING_PATH =
  'M24.8 9.4 C20.4 6.2 11.4 6.6 8.8 11.2 C7.3 13.9 9.8 16.9 20.6 17.5 C15.2 15.8 13.0 13.6 13.8 11.4 C14.6 9.4 19.6 9.3 24.8 9.4 Z';

export const SORA_UPPER_EXTRUDE_PATH =
  'M8.5 12.6 C8.0 15.2 11.2 17.6 20.6 17.5 C16.0 17.0 11.8 15.5 8.5 12.6 Z';

export const SORA_LOWER_WING_PATH =
  'M11.2 26.6 C15.6 29.8 24.6 29.4 27.2 24.8 C28.7 22.1 26.2 19.1 15.4 18.5 C20.8 20.2 23.0 22.4 22.2 24.6 C21.4 26.6 16.4 26.7 11.2 26.6 Z';

export const SORA_LOWER_EXTRUDE_PATH =
  'M27.5 23.4 C28.0 20.8 24.8 18.4 15.4 18.5 C20.0 19.0 24.2 20.5 27.5 23.4 Z';

export const SORA_UPPER_SPECULAR_PATH =
  'M23.6 9.1 C19.5 6.8 12.0 7.2 9.4 11.1';

export const SORA_LOWER_SPECULAR_PATH =
  'M12.4 26.9 C16.5 29.2 24.0 28.8 26.6 24.9';

/**
 * Sora precision-lit 3D emblem: machined obsidian-emerald housing, glass top
 * reflection, recessed optical ring, and beveled metallic-emerald wings.
 */
export function BrandLogo({ size = 30, className = '', variant = 'tile' }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const tileBaseId = `sora-tile-base-${uid}`;
  const tileGlowId = `sora-tile-glow-${uid}`;
  const glassSheenId = `sora-glass-sheen-${uid}`;
  const rimGradId = `sora-rim-${uid}`;
  const wellGradId = `sora-well-${uid}`;
  const upperGradId = `sora-upper-${uid}`;
  const lowerGradId = `sora-lower-${uid}`;
  const extrudeGradId = `sora-extrude-${uid}`;
  const dropShadowId = `sora-shadow-${uid}`;
  const tileClipId = `sora-tile-clip-${uid}`;

  const defs = (
    <defs>
      <clipPath id={tileClipId}>
        <rect width="36" height="36" rx="9" />
      </clipPath>

      <linearGradient id={tileBaseId} x1="2" y1="2" x2="34" y2="34" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#0E3B2B" />
        <stop offset="48%" stopColor="#061E15" />
        <stop offset="100%" stopColor="#020C08" />
      </linearGradient>

      <radialGradient id={tileGlowId} cx="30%" cy="22%" r="72%">
        <stop offset="0%" stopColor="#34D399" stopOpacity="0.24" />
        <stop offset="55%" stopColor="#059669" stopOpacity="0.07" />
        <stop offset="100%" stopColor="#020C08" stopOpacity="0" />
      </radialGradient>

      <linearGradient id={glassSheenId} x1="18" y1="0" x2="18" y2="18" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#ECFDF5" stopOpacity="0.14" />
        <stop offset="55%" stopColor="#6EE7B7" stopOpacity="0.03" />
        <stop offset="100%" stopColor="#04140E" stopOpacity="0" />
      </linearGradient>

      <linearGradient id={rimGradId} x1="2" y1="1" x2="34" y2="35" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#D1FAE5" stopOpacity="0.62" />
        <stop offset="35%" stopColor="#34D399" stopOpacity="0.34" />
        <stop offset="75%" stopColor="#065F46" stopOpacity="0.45" />
        <stop offset="100%" stopColor="#022C22" stopOpacity="0.65" />
      </linearGradient>

      <radialGradient id={wellGradId} cx="50%" cy="50%" r="50%">
        <stop offset="66%" stopColor="#020B07" stopOpacity="0.42" />
        <stop offset="100%" stopColor="#34D399" stopOpacity="0.11" />
      </radialGradient>

      <linearGradient id={upperGradId} x1="8" y1="7" x2="23" y2="17.5" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="24%" stopColor="#A7F3D0" />
        <stop offset="68%" stopColor="#10B981" />
        <stop offset="100%" stopColor="#047857" />
      </linearGradient>

      <linearGradient id={lowerGradId} x1="13" y1="18.5" x2="28" y2="29" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#047857" />
        <stop offset="34%" stopColor="#10B981" />
        <stop offset="76%" stopColor="#A7F3D0" />
        <stop offset="100%" stopColor="#ECFDF5" />
      </linearGradient>

      <linearGradient id={extrudeGradId} x1="9" y1="13" x2="27" y2="23" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#022C22" />
        <stop offset="50%" stopColor="#064E3B" />
        <stop offset="100%" stopColor="#022C22" />
      </linearGradient>

      <filter id={dropShadowId} x="-22%" y="-22%" width="144%" height="148%">
        <feDropShadow dx="0" dy="1.05" stdDeviation="0.85" floodColor="#010906" floodOpacity="0.78" />
      </filter>
    </defs>
  );

  const markGeometry = () => (
    <g filter={`url(#${dropShadowId})`}>
      {/* 3D extruded bevel thickness along wing undersides */}
      <path d={SORA_UPPER_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />
      <path d={SORA_LOWER_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />

      {/* Main precision-lit sculpted metallic-emerald wings */}
      <path d={SORA_UPPER_WING_PATH} fill={`url(#${upperGradId})`} />
      <path d={SORA_LOWER_WING_PATH} fill={`url(#${lowerGradId})`} />

      {/* Studio crown specular highlights */}
      <path
        d={SORA_UPPER_SPECULAR_PATH}
        stroke="#FFFFFF"
        strokeOpacity="0.82"
        strokeWidth="0.46"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d={SORA_LOWER_SPECULAR_PATH}
        stroke="#ECFDF5"
        strokeOpacity="0.62"
        strokeWidth="0.46"
        strokeLinecap="round"
        fill="none"
      />
    </g>
  );

  if (variant === 'mark') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="4.5 4.5 27 27"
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

      {/* Machined obsidian-emerald glass housing */}
      <rect width="36" height="36" rx="9" fill={`url(#${tileBaseId})`} />
      <rect width="36" height="36" rx="9" fill={`url(#${tileGlowId})`} />

      {/* Curved upper optical glass reflection clipped cleanly to tile */}
      <g clipPath={`url(#${tileClipId})`}>
        <ellipse cx="18" cy="4.5" rx="22" ry="12" fill={`url(#${glassSheenId})`} />
      </g>

      {/* Recessed circular optical well */}
      <circle
        cx="18"
        cy="18"
        r="13.2"
        fill={`url(#${wellGradId})`}
        stroke="#34D399"
        strokeOpacity="0.16"
        strokeWidth="0.55"
      />

      {/* Continuous anodized metallic chamfer rim */}
      <rect
        x="0.65"
        y="0.65"
        width="34.7"
        height="34.7"
        rx="8.35"
        stroke={`url(#${rimGradId})`}
        strokeWidth="1.2"
      />

      {markGeometry()}
    </svg>
  );
}
