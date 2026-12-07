import React, { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
  variant?: 'tile' | 'mark';
}

/**
 * Shared sculpted 3D Sora Two monogram geometry (36x36 viewBox):
 * Dual ascending sky-blade wings forming a modern "S2" horizon emblem —
 * Upper platinum-sky orbital arc + lower cobalt counter-wing, crisp twin stars,
 * and studio specular catchlights.
 */
export const SORA_UPPER_WING_PATH =
  'M9.2 14.6 C11.4 9.0 17.6 6.8 25.4 8.6 C27.0 9.0 27.6 10.7 26.2 11.9 C24.0 13.7 19.8 14.4 15.2 15.1 C12.4 15.6 10.6 16.5 9.2 14.6 Z';

export const SORA_UPPER_EXTRUDE_PATH =
  'M9.2 14.6 C10.8 16.4 13.2 16.9 16.4 16.4 C20.4 15.8 24.4 14.8 26.2 11.9 C23.8 13.8 19.6 14.4 15.2 15.1 C12.4 15.6 10.6 16.5 9.2 14.6 Z';

export const SORA_LOWER_WING_PATH =
  'M26.8 21.4 C24.6 27.0 18.4 29.2 10.6 27.4 C9.0 27.0 8.4 25.3 9.8 24.1 C12.0 22.3 16.2 21.6 20.8 20.9 C23.6 20.4 25.4 19.5 26.8 21.4 Z';

export const SORA_LOWER_EXTRUDE_PATH =
  'M26.8 21.4 C25.2 19.6 22.8 19.1 19.6 19.6 C15.6 20.2 11.6 21.2 9.8 24.1 C12.2 22.2 16.4 21.6 20.8 20.9 C23.6 20.4 25.4 19.5 26.8 21.4 Z';

export const SORA_TWIN_BEAM_PATH =
  'M11.6 18.0 H24.4';

export const SORA_UPPER_SPECULAR_PATH =
  'M10.4 13.0 C12.6 8.8 18.0 7.4 24.8 8.9';

export const SORA_LOWER_SPECULAR_PATH =
  'M25.6 23.0 C23.4 27.2 18.0 28.6 11.2 27.1';

/**
 * Sora Two precision-lit 3D emblem: machined midnight-cobalt studio housing,
 * recessed sapphire azimuth ring, twin horizon planes, and orbital twin dots.
 */
export function BrandLogo({ size = 30, className = '', variant = 'tile' }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const tileBaseId = `sora2-tile-base-${uid}`;
  const tileGlowId = `sora2-tile-glow-${uid}`;
  const glassSheenId = `sora2-glass-sheen-${uid}`;
  const rimGradId = `sora2-rim-${uid}`;
  const wellGradId = `sora2-well-${uid}`;
  const upperGradId = `sora2-upper-${uid}`;
  const lowerGradId = `sora2-lower-${uid}`;
  const extrudeGradId = `sora2-extrude-${uid}`;
  const dropShadowId = `sora2-shadow-${uid}`;
  const tileClipId = `sora2-tile-clip-${uid}`;

  const defs = (
    <defs>
      <clipPath id={tileClipId}>
        <rect width="36" height="36" rx="9" />
      </clipPath>

      <linearGradient id={tileBaseId} x1="2" y1="2" x2="34" y2="34" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#122347" />
        <stop offset="52%" stopColor="#081124" />
        <stop offset="100%" stopColor="#040711" />
      </linearGradient>

      <radialGradient id={tileGlowId} cx="28%" cy="22%" r="74%">
        <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.28" />
        <stop offset="55%" stopColor="#2563EB" stopOpacity="0.1" />
        <stop offset="100%" stopColor="#040711" stopOpacity="0" />
      </radialGradient>

      <linearGradient id={glassSheenId} x1="18" y1="0" x2="18" y2="18" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#F0F9FF" stopOpacity="0.18" />
        <stop offset="55%" stopColor="#7DD3FC" stopOpacity="0.04" />
        <stop offset="100%" stopColor="#060913" stopOpacity="0" />
      </linearGradient>

      <linearGradient id={rimGradId} x1="2" y1="1" x2="34" y2="35" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#E0F2FE" stopOpacity="0.72" />
        <stop offset="38%" stopColor="#38BDF8" stopOpacity="0.4" />
        <stop offset="76%" stopColor="#2563EB" stopOpacity="0.52" />
        <stop offset="100%" stopColor="#0F172A" stopOpacity="0.75" />
      </linearGradient>

      <radialGradient id={wellGradId} cx="50%" cy="50%" r="50%">
        <stop offset="64%" stopColor="#040711" stopOpacity="0.52" />
        <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.15" />
      </radialGradient>

      <linearGradient id={upperGradId} x1="9" y1="8" x2="26" y2="16" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="36%" stopColor="#E0F2FE" />
        <stop offset="75%" stopColor="#38BDF8" />
        <stop offset="100%" stopColor="#2563EB" />
      </linearGradient>

      <linearGradient id={lowerGradId} x1="10" y1="20" x2="27" y2="28" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#1D4ED8" />
        <stop offset="42%" stopColor="#3B82F6" />
        <stop offset="80%" stopColor="#7DD3FC" />
        <stop offset="100%" stopColor="#E0F2FE" />
      </linearGradient>

      <linearGradient id={extrudeGradId} x1="9" y1="14" x2="27" y2="22" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#0F172A" />
        <stop offset="50%" stopColor="#1E3A8A" />
        <stop offset="100%" stopColor="#0F172A" />
      </linearGradient>

      <filter id={dropShadowId} x="-22%" y="-22%" width="144%" height="148%">
        <feDropShadow dx="0" dy="1.05" stdDeviation="0.85" floodColor="#02050D" floodOpacity="0.85" />
      </filter>
    </defs>
  );

  const markGeometry = () => (
    <g filter={`url(#${dropShadowId})`}>
      {/* 3D extruded bevel undersides */}
      <path d={SORA_UPPER_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />
      <path d={SORA_LOWER_EXTRUDE_PATH} fill={`url(#${extrudeGradId})`} />

      {/* Main sculpted twin Sora Two orbital wings */}
      <path d={SORA_UPPER_WING_PATH} fill={`url(#${upperGradId})`} />
      <path d={SORA_LOWER_WING_PATH} fill={`url(#${lowerGradId})`} />

      {/* Central dual-sky horizon axis + twin orbital star dots */}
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

      {/* Studio crown specular catchlights */}
      <path
        d={SORA_UPPER_SPECULAR_PATH}
        stroke="#FFFFFF"
        strokeOpacity="0.88"
        strokeWidth="0.48"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d={SORA_LOWER_SPECULAR_PATH}
        stroke="#F0F9FF"
        strokeOpacity="0.72"
        strokeWidth="0.48"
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

      {/* Machined obsidian-cobalt housing */}
      <rect width="36" height="36" rx="9" fill={`url(#${tileBaseId})`} />
      <rect width="36" height="36" rx="9" fill={`url(#${tileGlowId})`} />

      {/* Curved upper optical glass reflection clipped cleanly to tile */}
      <g clipPath={`url(#${tileClipId})`}>
        <ellipse cx="18" cy="4.5" rx="22" ry="12" fill={`url(#${glassSheenId})`} />
      </g>

      {/* Recessed circular optical azimuth well */}
      <circle
        cx="18"
        cy="18"
        r="13.2"
        fill={`url(#${wellGradId})`}
        stroke="#38BDF8"
        strokeOpacity="0.24"
        strokeWidth="0.55"
      />

      {/* Continuous anodized metallic sapphire chamfer rim */}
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
