import React, { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
  variant?: 'tile' | 'mark';
}

/**
 * Shared sculpted 3D "ST" (Sora Two) monogram geometry (36x36 viewBox):
 * Architectural interlocking platinum-mint "S" and vivid emerald "T" blades
 * with crisp studio chamfers, obsidian bevel extrusion, and specular catchlights.
 */
export const ST_S_PATH =
  'M16.6 9.5 H9.8 C7.4 9.5 6.6 10.9 6.6 13.1 V14.8 C6.6 17.2 8.2 18.5 11.4 19.2 C13.8 19.7 14.2 20.3 14.2 21.4 V22.3 C14.2 23.2 13.5 23.6 12.0 23.6 H7.1 L6.5 26.5 H12.9 C15.9 26.5 17.0 24.9 17.0 22.4 V20.7 C17.0 18.3 15.4 17.0 12.1 16.3 C9.8 15.8 9.4 15.2 9.4 14.1 V13.4 C9.4 12.6 10.0 12.3 11.4 12.3 H16.0 L16.6 9.5 Z';

export const ST_S_EXTRUDE_PATH =
  'M16.6 10.5 H9.8 C7.4 10.5 6.6 11.9 6.6 14.1 V15.8 C6.6 18.2 8.2 19.5 11.4 20.2 C13.8 20.7 14.2 21.3 14.2 22.4 V23.3 C14.2 24.2 13.5 24.6 12.0 24.6 H7.1 L6.5 27.5 H12.9 C15.9 27.5 17.0 25.9 17.0 23.4 V21.7 C17.0 19.3 15.4 18.0 12.1 17.3 C9.8 16.8 9.4 16.2 9.4 15.1 V14.4 C9.4 13.6 10.0 13.3 11.4 13.3 H16.0 L16.6 10.5 Z';

export const ST_T_PATH =
  'M18.8 9.5 H29.5 L28.9 12.5 H25.4 V26.5 H22.4 V12.5 H18.2 L18.8 9.5 Z';

export const ST_T_EXTRUDE_PATH =
  'M18.8 10.5 H29.5 L28.9 13.5 H25.4 V27.5 H22.4 V13.5 H18.2 L18.8 10.5 Z';

export const ST_S_SPECULAR_PATH =
  'M8.2 10.6 C8.7 10.2 9.3 10.1 10.1 10.1 H15.8';

export const ST_T_SPECULAR_PATH =
  'M19.2 10.1 H28.7';

/**
 * Sora Two green & black machined emblem: matte carbon-black studio tile,
 * anodized emerald chamfer rim, dark recessed bezel ring, and dual-tone 3D "ST" monogram.
 */
export function BrandLogo({ size = 30, className = '', variant = 'tile' }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const tileBaseId = `st-tile-base-${uid}`;
  const tileGlowId = `st-tile-glow-${uid}`;
  const glassSheenId = `st-glass-sheen-${uid}`;
  const rimGradId = `st-rim-${uid}`;
  const wellGradId = `st-well-${uid}`;
  const sGradId = `st-s-grad-${uid}`;
  const tGradId = `st-t-grad-${uid}`;
  const extrudeGradId = `st-extrude-${uid}`;
  const dropShadowId = `st-shadow-${uid}`;
  const tileClipId = `st-tile-clip-${uid}`;

  const defs = (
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

      <filter id={dropShadowId} x="-22%" y="-22%" width="144%" height="148%">
        <feDropShadow dx="0" dy="1.1" stdDeviation="0.85" floodColor="#000000" floodOpacity="0.9" />
      </filter>
    </defs>
  );

  const markGeometry = () => (
    <g filter={`url(#${dropShadowId})`}>
      {/* Obsidian 3D extruded undersides */}
      <path d={ST_S_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />
      <path d={ST_T_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />

      {/* Main precision-machined "S" and "T" planes */}
      <path d={ST_S_PATH} fill={`url(#${sGradId})`} />
      <path d={ST_T_PATH} fill={`url(#${tGradId})`} />

      {/* Subtle top-edge chamfer specular catchlights */}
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
  );

  if (variant === 'mark') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="4.5 5 27 26"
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

      {/* Machined carbon-black housing */}
      <rect width="36" height="36" rx="9" fill={`url(#${tileBaseId})`} />
      <rect width="36" height="36" rx="9" fill={`url(#${tileGlowId})`} />

      {/* Subtle upper optical glass reflection clipped cleanly to tile */}
      <g clipPath={`url(#${tileClipId})`}>
        <ellipse cx="18" cy="4.2" rx="22" ry="11.5" fill={`url(#${glassSheenId})`} />
      </g>

      {/* Recessed circular bezel well */}
      <circle
        cx="18"
        cy="18"
        r="13.5"
        fill={`url(#${wellGradId})`}
        stroke="#10B981"
        strokeOpacity="0.22"
        strokeWidth="0.55"
      />

      {/* Anodized emerald-black chamfer rim */}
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
