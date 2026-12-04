import React from 'react';
import { BrandLogo } from './BrandLogo';

interface FooterProps {
  onNavigate: (path: string) => void;
  onReplayIntro?: () => void;
}

export function Footer({ onNavigate, onReplayIntro }: FooterProps) {
  return (
    <footer className="mt-12 border-t border-emerald-400/15 pb-24 lg:pb-10">
      <div className="mx-auto max-w-[1440px] px-4 pt-6 pb-4 sm:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2.5">
            <BrandLogo size={20} />
            <p className="text-xs font-medium text-slate-400">© 2026 Sora</p>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
            <button
              type="button"
              onClick={() => onNavigate('/anime')}
              className="bg-transparent border-0 p-0 text-xs text-slate-400 transition-colors hover:text-white cursor-pointer"
            >
              Anime
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/manga')}
              className="bg-transparent border-0 p-0 text-xs text-slate-400 transition-colors hover:text-white cursor-pointer"
            >
              Manga
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/novels')}
              className="bg-transparent border-0 p-0 text-xs text-slate-400 transition-colors hover:text-white cursor-pointer"
            >
              Novels
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/profile')}
              className="bg-transparent border-0 p-0 text-xs text-slate-400 transition-colors hover:text-white cursor-pointer"
            >
              Membership & Student Verification
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/privacy')}
              className="bg-transparent border-0 p-0 text-xs text-slate-400 transition-colors hover:text-white cursor-pointer"
            >
              Privacy Policy
            </button>
            {onReplayIntro && (
              <button
                type="button"
                onClick={onReplayIntro}
                className="bg-transparent border-0 p-0 text-xs text-emerald-400/85 transition-colors hover:text-emerald-300 cursor-pointer"
              >
                Replay Intro
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 border-t border-white/[0.04] pt-4">
          <p className="text-[11px] leading-relaxed text-slate-500">
            This is a practical software development project by{' '}
            <a
              href="https://jaystarblissstudios.com"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-slate-400 underline decoration-white/25 underline-offset-2 transition-colors hover:text-white"
            >
              Jaystarbliss Studios
            </a>
            .
          </p>
        </div>
      </div>
    </footer>
  );
}
