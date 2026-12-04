import React, { useEffect, useState } from 'react';
import { ArrowRight, Clock, X } from 'lucide-react';
import { DAILY_FREE_EPISODE_LIMIT } from '../utils/dailyAllowanceLogic';
import { BrandLogo } from './BrandLogo';
import welcomeCharacterImg from '../assets/images/anixtwo_welcome_character_1796231373793.jpg';

const WELCOME_MODAL_STORAGE_KEY = 'anixtwo_welcome_allowance_seen_v1';

export function WelcomeAllowanceModal({ blocked = false }: { blocked?: boolean }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    try {
      const seen = localStorage.getItem(WELCOME_MODAL_STORAGE_KEY);
      if (!seen) {
        setOpen(true);
      }
    } catch {
      // ignore storage restrictions
    }
  }, []);

  const handleDismiss = () => {
    setOpen(false);
    try {
      localStorage.setItem(WELCOME_MODAL_STORAGE_KEY, '1');
    } catch {
      // ignore storage restrictions
    }
  };

  if (!open || blocked) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[#020B08]/85 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-sora-title"
    >
      <div className="relative w-full max-w-[540px] overflow-hidden rounded-[28px] border border-emerald-400/20 bg-[#082117] shadow-[0_28px_80px_rgba(0,0,0,0.88)]">
        {/* Background Character Artwork & Signature Emerald Sweeping Ribbon Arc */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          {/* Subtle top-right ambient emerald glow */}
          <div className="absolute -top-16 -right-16 h-80 w-80 rounded-full bg-[#10B981]/25 blur-3xl" />

          {/* Character artwork positioned on the right with native emerald forest palette */}
          <div className="absolute top-2 right-0 h-[370px] w-[62%] sm:w-[58%]">
            <img
              src={welcomeCharacterImg}
              alt=""
              className="h-full w-full object-cover object-center opacity-95 select-none"
            />
            {/* Smooth left & bottom gradient blends into the emerald card */}
            <div className="absolute inset-0 bg-gradient-to-r from-[#082117] via-[#082117]/45 to-transparent" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#082117] via-[#082117]/25 to-transparent" />
          </div>

          {/* Diagonal signature emerald ribbon wave under the character */}
          <svg
            viewBox="0 0 540 160"
            fill="none"
            className="absolute top-[235px] inset-x-0 w-full h-40 opacity-90"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id="ax-welcome-ribbon" x1="220" y1="120" x2="540" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#082117" stopOpacity="0" />
                <stop offset="45%" stopColor="#047857" stopOpacity="0.6" />
                <stop offset="100%" stopColor="#34D399" stopOpacity="0.9" />
              </linearGradient>
            </defs>
            <path
              d="M160 140 C 310 135, 430 92, 540 38 L 540 72 C 425 122, 300 150, 160 152 Z"
              fill="url(#ax-welcome-ribbon)"
            />
          </svg>
        </div>

        {/* Close Button */}
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Close welcome notification"
          className="absolute top-5 right-5 z-20 inline-flex h-10 w-10 items-center justify-center rounded-full bg-emerald-950/70 border border-emerald-400/20 text-emerald-100 backdrop-blur-sm transition-colors hover:bg-emerald-800/60 hover:text-white cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>

        {/* Foreground Content */}
        <div className="relative z-10 p-6 sm:p-8">
          {/* Sora Logo Emblem */}
          <div className="mb-4">
            <BrandLogo size={54} variant="mark" />
          </div>

          {/* Hero Copy */}
          <div className="max-w-[305px] sm:max-w-[330px]">
            <h2
              id="welcome-sora-title"
              className="font-display text-3xl sm:text-[38px] font-extrabold leading-[1.12] tracking-tight text-white"
            >
              Yay! Welcome to
              <span className="block bg-gradient-to-r from-[#34D399] via-[#10B981] to-[#6EE7B7] bg-clip-text text-transparent">
                Sora!
              </span>
            </h2>

            <p className="mt-4 text-lg sm:text-[21px] font-medium leading-snug text-white">
              You have{' '}
              <strong className="font-extrabold text-emerald-400">
                {DAILY_FREE_EPISODE_LIMIT} free episodes
              </strong>{' '}
              to watch today.
            </p>

            <p className="mt-3.5 text-xs sm:text-sm leading-relaxed text-[#A7C7BA]">
              No advertisements. No annoying redirects.
              <br />
              Just you and the stories you love!
            </p>
          </div>

          {/* Reset Schedule Box */}
          <div className="mt-7 rounded-2xl border border-emerald-500/40 bg-[#0C2E20]/90 px-4 py-4 sm:px-5 sm:py-4 backdrop-blur-md">
            <div className="flex items-center gap-3.5 sm:gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
                <Clock className="h-6 w-6 stroke-[2.2]" />
              </div>
              <div className="min-w-0">
                <p className="text-sm sm:text-base font-bold text-white">
                  Daily 8:00 AM Reset (West Africa Time)
                </p>
                <p className="mt-0.5 text-xs sm:text-[13.5px] leading-relaxed text-[#A7C7BA]">
                  Your {DAILY_FREE_EPISODE_LIMIT}-episode daily anime allowance refreshes
                  automatically every morning at 8:00 AM WAT.
                </p>
              </div>
            </div>
          </div>

          {/* CTA Button */}
          <div className="mt-6">
            <button
              type="button"
              onClick={handleDismiss}
              className="inline-flex w-full items-center justify-center gap-2.5 rounded-full bg-gradient-to-r from-[#047857] via-[#059669] to-[#10B981] px-6 py-4 text-base sm:text-lg font-bold text-white shadow-[0_10px_28px_rgba(16,185,129,0.42)] transition-all hover:brightness-110 active:scale-[0.99] cursor-pointer border-0"
            >
              <span>Start Exploring Sora</span>
              <ArrowRight className="h-5 w-5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
