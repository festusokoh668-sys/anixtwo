import React, { useId } from 'react';
import {
  ST_S_EXTRUDE_PATH,
  ST_S_PATH,
  ST_S_SPECULAR_PATH,
  ST_T_EXTRUDE_PATH,
  ST_T_PATH,
  ST_T_SPECULAR_PATH,
} from './BrandLogo';

interface AmbientLogoBackdropProps {
  className?: string;
}

/**
 * Full-viewport ambient background colored from the Sora Two emerald emblem,
 * with a giant faint sculpted "ST" logo watermark seated quietly behind all content.
 */
export function AmbientLogoBackdrop({ className = '' }: AmbientLogoBackdropProps) {
  const uid = useId().replace(/:/g, '');
  const sGradId = `bg-st-s-${uid}`;
  const tGradId = `bg-st-t-${uid}`;
  const ringGradId = `bg-st-ring-${uid}`;

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none select-none fixed inset-0 z-0 overflow-hidden bg-[#07130F] ${className}`}
    >
      {/* Logo-matched deep emerald gradient base (never flat pure black) */}
      <div
        className="absolute inset-0"
        style={{
          backgroundImage:
            'radial-gradient(65% 55% at 18% 12%, rgba(16, 185, 129, 0.22) 0%, rgba(5, 150, 105, 0.08) 45%, rgba(7, 19, 15, 0) 78%),' +
            'radial-gradient(60% 50% at 86% 88%, rgba(5, 150, 105, 0.2) 0%, rgba(6, 78, 59, 0.1) 48%, rgba(7, 19, 15, 0) 80%),' +
            'radial-gradient(45% 40% at 50% 48%, rgba(52, 211, 153, 0.09) 0%, rgba(7, 19, 15, 0) 70%),' +
            'linear-gradient(155deg, #0D241B 0%, #07130F 48%, #040D0A 100%)',
        }}
      />

      {/* Giant faint sculpted Sora Two "ST" emblem centered behind content */}
      <div className="absolute inset-0 flex items-center justify-center">
        <svg
          viewBox="0 0 36 36"
          fill="none"
          className="w-[min(86vw,640px)] h-[min(86vw,640px)] sm:w-[min(70vw,700px)] sm:h-[min(70vw,700px)] opacity-[0.11] -translate-y-4 sm:translate-y-0"
        >
          <defs>
            <linearGradient id={sGradId} x1="6.5" y1="9.5" x2="17" y2="26.5" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ECFDF5" />
              <stop offset="45%" stopColor="#6EE7B7" />
              <stop offset="100%" stopColor="#10B981" />
            </linearGradient>
            <linearGradient id={tGradId} x1="18.2" y1="9.5" x2="29.5" y2="26.5" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#A7F3D0" />
              <stop offset="50%" stopColor="#10B981" />
              <stop offset="100%" stopColor="#047857" />
            </linearGradient>
            <linearGradient id={ringGradId} x1="2" y1="2" x2="34" y2="34" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#A7F3D0" stopOpacity="0.6" />
              <stop offset="50%" stopColor="#10B981" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#064E3B" stopOpacity="0.55" />
            </linearGradient>
          </defs>

          {/* Subtle rounded outer emblem housing & concentric bezel ring */}
          <rect
            x="1.2"
            y="1.2"
            width="33.6"
            height="33.6"
            rx="8.5"
            stroke={`url(#${ringGradId})`}
            strokeWidth="0.35"
            strokeOpacity="0.55"
          />
          <circle
            cx="18"
            cy="18"
            r="13.5"
            stroke="#10B981"
            strokeOpacity="0.38"
            strokeWidth="0.32"
          />

          {/* Faint sculpted 3D extrusion shadows */}
          <path d={ST_S_EXTRUDE_PATH} fill="#022C22" fillOpacity="0.7" />
          <path d={ST_T_EXTRUDE_PATH} fill="#022C22" fillOpacity="0.7" />

          {/* Main dual-tone ST blades */}
          <path d={ST_S_PATH} fill={`url(#${sGradId})`} />
          <path d={ST_T_PATH} fill={`url(#${tGradId})`} />

          {/* Delicate top-edge chamfer highlights */}
          <path
            d={ST_S_SPECULAR_PATH}
            stroke="#FFFFFF"
            strokeOpacity="0.65"
            strokeWidth="0.35"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d={ST_T_SPECULAR_PATH}
            stroke="#ECFDF5"
            strokeOpacity="0.55"
            strokeWidth="0.35"
            strokeLinecap="round"
            fill="none"
          />
        </svg>
      </div>
    </div>
  );
}
