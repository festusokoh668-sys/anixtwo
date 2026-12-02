import React from 'react';
import { ArrowRight, Lock, UserPlus, X } from 'lucide-react';
import { useAuth, type SignInGateReason } from '../context/AuthContext';
import { BrandLogo } from './BrandLogo';
import welcomeCharacterImg from '../assets/images/anixtwo_welcome_character_1796231373793.jpg';

export const SIGN_IN_RETURN_STORAGE_KEY = 'anixtwo_signin_return_path';

export function saveSignInReturnPath(path?: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const raw =
      path || `${window.location.pathname || '/'}${window.location.search || ''}`;
    if (!raw || raw.startsWith('/login') || raw.startsWith('/register') || raw.startsWith('/reset-password')) {
      return;
    }
    sessionStorage.setItem(SIGN_IN_RETURN_STORAGE_KEY, raw);
  } catch {
    // ignore storage errors
  }
}

export function consumeSignInReturnPath(): string {
  try {
    if (typeof sessionStorage === 'undefined') return '/';
    const raw = sessionStorage.getItem(SIGN_IN_RETURN_STORAGE_KEY);
    sessionStorage.removeItem(SIGN_IN_RETURN_STORAGE_KEY);
    if (
      raw &&
      raw.startsWith('/') &&
      !raw.startsWith('/login') &&
      !raw.startsWith('/register') &&
      !raw.startsWith('/reset-password')
    ) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return '/';
}

const GATE_COPY: Record<
  SignInGateReason,
  {
    eyebrow: string;
    headlinePrefix: string;
    headlineAccent: string;
    subtitle: string;
    detailTitle: string;
    detailBody: string;
  }
> = {
  video_5min: {
    eyebrow: '5-Minute Preview Complete',
    headlinePrefix: 'Sign in to keep',
    headlineAccent: 'watching!',
    subtitle:
      'Please sign in or create a free account to continue watching your anime or movie beyond the 5-minute preview.',
    detailTitle: 'Continue with Google or Email',
    detailBody:
      'Saved offline episodes already downloaded on your device can still be watched offline anytime without signing in.',
  },
  manga_ch1: {
    eyebrow: 'Chapter 1 Preview Complete',
    headlinePrefix: 'Sign in to keep',
    headlineAccent: 'reading!',
    subtitle:
      'Please sign in or sign up for free to unlock Chapter 2 and all remaining manga chapters.',
    detailTitle: 'Continue with Google or Email',
    detailBody:
      'Chapters you already saved offline remain readable without an internet connection.',
  },
  novel_ch1: {
    eyebrow: 'Chapter 1 Preview Complete',
    headlinePrefix: 'Sign in to keep',
    headlineAccent: 'reading!',
    subtitle:
      'You have reached the end of Chapter 1. Sign in or create a free account to continue reading this light novel.',
    detailTitle: 'Continue with Google or Email',
    detailBody:
      'Sync reading progress across devices and download 100-chapter novel packs for offline reading.',
  },
  offline_download: {
    eyebrow: 'Account Required for Downloads',
    headlinePrefix: 'Sign in to save',
    headlineAccent: 'offline!',
    subtitle:
      'Please sign in or create a free AniXTwo account to download anime episodes, manga chapters, and novels for offline use.',
    detailTitle: 'Continue with Google or Email',
    detailBody:
      'Once signed in, you can save episodes, manga, and 100-chapter novel batches directly onto this device.',
  },
};

interface SignInGateModalProps {
  onNavigate: (path: string) => void;
}

export function SignInGateModal({ onNavigate }: SignInGateModalProps) {
  const { signInGate, closeSignInGate, firebaseUser } = useAuth();

  if (!signInGate.open || firebaseUser) return null;

  const copy = GATE_COPY[signInGate.reason] || GATE_COPY.video_5min;

  const handleGoToAuth = (target: '/login' | '/register') => {
    saveSignInReturnPath(signInGate.returnTo);
    closeSignInGate();
    onNavigate(target);
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-[#020B08]/85 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="signin-gate-anixtwo-title"
      onClick={closeSignInGate}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[540px] overflow-hidden rounded-[28px] border border-emerald-400/20 bg-[#082117] shadow-[0_28px_80px_rgba(0,0,0,0.88)]"
      >
        {/* Background Character Artwork & Signature Emerald Sweeping Ribbon Arc */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <div className="absolute -top-16 -right-16 h-80 w-80 rounded-full bg-[#10B981]/25 blur-3xl" />

          <div className="absolute top-2 right-0 h-[370px] w-[62%] sm:w-[58%]">
            <img
              src={welcomeCharacterImg}
              alt=""
              className="h-full w-full object-cover object-center opacity-95 select-none"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#082117] via-[#082117]/45 to-transparent" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#082117] via-[#082117]/25 to-transparent" />
          </div>

          <svg
            viewBox="0 0 540 160"
            fill="none"
            className="absolute top-[235px] inset-x-0 w-full h-40 opacity-90"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient
                id="ax-signin-gate-ribbon"
                x1="220"
                y1="120"
                x2="540"
                y2="20"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#082117" stopOpacity="0" />
                <stop offset="45%" stopColor="#047857" stopOpacity="0.6" />
                <stop offset="100%" stopColor="#34D399" stopOpacity="0.9" />
              </linearGradient>
            </defs>
            <path
              d="M160 140 C 310 135, 430 92, 540 38 L 540 72 C 425 122, 300 150, 160 152 Z"
              fill="url(#ax-signin-gate-ribbon)"
            />
          </svg>
        </div>

        {/* Close Button */}
        <button
          type="button"
          onClick={closeSignInGate}
          aria-label="Close sign-in prompt"
          className="absolute top-5 right-5 z-20 inline-flex h-10 w-10 items-center justify-center rounded-full bg-emerald-950/70 border border-emerald-400/20 text-emerald-100 backdrop-blur-sm transition-colors hover:bg-emerald-800/60 hover:text-white cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>

        {/* Foreground Content */}
        <div className="relative z-10 p-6 sm:p-8">
          <div className="mb-4 flex items-center gap-3">
            <BrandLogo size={54} variant="mark" />
            <span className="text-[11px] font-mono font-semibold uppercase tracking-widest text-emerald-300">
              {copy.eyebrow}
            </span>
          </div>

          <div className="max-w-[320px] sm:max-w-[350px]">
            <h2
              id="signin-gate-anixtwo-title"
              className="font-display text-3xl sm:text-[36px] font-extrabold leading-[1.12] tracking-tight text-white"
            >
              {signInGate.title || copy.headlinePrefix}
              {!signInGate.title && (
                <span className="block bg-gradient-to-r from-[#34D399] via-[#10B981] to-[#6EE7B7] bg-clip-text text-transparent">
                  {copy.headlineAccent}
                </span>
              )}
            </h2>

            <p className="mt-4 text-sm sm:text-base font-medium leading-relaxed text-emerald-50/90">
              {signInGate.message || copy.subtitle}
            </p>
          </div>

          <div className="mt-6 rounded-2xl border border-emerald-500/40 bg-[#0C2E20]/90 px-4 py-4 sm:px-5 backdrop-blur-md">
            <div className="flex items-center gap-3.5 sm:gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
                <Lock className="h-5 w-5 stroke-[2.2]" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold text-white">{copy.detailTitle}</p>
                <p className="mt-0.5 text-xs sm:text-[13px] leading-relaxed text-[#A7C7BA]">
                  {copy.detailBody}
                </p>
              </div>
            </div>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={() => handleGoToAuth('/login')}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#047857] via-[#059669] to-[#10B981] px-6 py-3.5 text-sm sm:text-base font-bold text-white shadow-[0_10px_28px_rgba(16,185,129,0.45)] transition-all hover:brightness-110 active:scale-[0.99] cursor-pointer border-0"
            >
              <span>Sign In</span>
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => handleGoToAuth('/register')}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-full border border-emerald-500/50 bg-[#0C2E20]/90 hover:bg-emerald-600/25 px-5 py-3.5 text-sm sm:text-base font-bold text-white transition-colors cursor-pointer"
            >
              <UserPlus className="h-4 w-4 text-emerald-400" />
              <span>Sign Up Free</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
