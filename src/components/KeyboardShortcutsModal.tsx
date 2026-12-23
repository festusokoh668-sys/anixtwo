import React, { useEffect } from 'react';
import {
  BookOpen,
  Command,
  Download,
  Film,
  HelpCircle,
  Info,
  Navigation,
  Sparkles,
  Subtitles,
  Users,
  X,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import type { HelpModalTab } from '../utils/keyboardShortcutsLogic';

interface KeyboardShortcutsModalProps {
  open: boolean;
  activeTab?: HelpModalTab;
  onTabChange?: (tab: HelpModalTab) => void;
  onNavigate?: (path: string) => void;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

export function KeyboardShortcutsModal({
  open,
  activeTab = 'shortcuts',
  onTabChange,
  onNavigate,
  onClose,
}: KeyboardShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const navigationShortcuts: ShortcutItem[] = [
    { keys: ['H', 'or', 'F1'], description: 'Help & About' },
    { keys: ['?'], description: 'Shortcuts' },
    { keys: ['/'], description: 'Search' },
    { keys: ['Esc'], description: 'Close overlay' },
    { keys: ['G', 'H'], description: 'Home' },
    { keys: ['G', 'A'], description: 'Series' },
    { keys: ['G', 'M'], description: 'Manga' },
    { keys: ['G', 'D'], description: 'Series' },
    { keys: ['G', 'L'], description: 'Watchlist' },
  ];

  const playerShortcuts: ShortcutItem[] = [
    { keys: ['Space', 'or', 'K'], description: 'Play / Pause' },
    { keys: ['←', 'or', 'J'], description: 'Back 10s' },
    { keys: ['→', 'or', 'L'], description: 'Forward 10s' },
    { keys: ['↑', '/', '↓'], description: 'Volume ±5%' },
    { keys: ['M'], description: 'Mute' },
    { keys: ['F'], description: 'Fullscreen' },
    { keys: ['C'], description: 'Captions' },
    { keys: ['<', '/', '>'], description: 'Playback speed' },
    { keys: ['0', '–', '9'], description: 'Seek 0%–90%' },
    { keys: ['Shift', 'N'], description: 'Next episode' },
    { keys: ['Shift', 'P'], description: 'Previous episode' },
    { keys: ['S'], description: 'Skip Intro / Outro' },
    { keys: ['A'], description: 'Sub / Dub' },
    { keys: ['P'], description: 'Picture-in-Picture' },
    { keys: ['Hold'], description: 'Hold for 2x speed' },
  ];

  const readerShortcuts: ShortcutItem[] = [
    { keys: ['←', '→', 'or', 'J', 'L'], description: 'Next / previous page' },
    { keys: ['Space'], description: 'Next page / scroll' },
    { keys: ['F'], description: 'Fullscreen' },
  ];

  const appHighlights = [
    {
      icon: Film,
      title: 'Adaptive Streaming',
      body: '1080p–240p playback with Sub/Dub switching and intro skip.',
    },
    {
      icon: Subtitles,
      title: 'Captions & Speed',
      body: 'Custom subtitles, 0.5x–2x speed, and keyboard shortcuts.',
    },
    {
      icon: Download,
      title: 'Offline Library',
      body: 'Save episodes, manga, and novels for offline viewing.',
    },
    {
      icon: Users,
      title: 'Watch Parties',
      body: 'Synced rooms with friends and cross-device progress.',
    },
  ];

  const isAbout = activeTab === 'about';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isAbout ? 'Help and About Sora Two' : 'Keyboard Shortcuts'}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#020303]/85 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-[#0B1C16] border border-white/[0.08] shadow-2xl p-6 sm:p-8 space-y-6 text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header + Tab Switcher */}
        <div className="space-y-4 pb-4 border-b border-white/[0.08]">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {isAbout ? (
                <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-white/[0.1] flex items-center justify-center">
                  <BrandLogo size={26} />
                </div>
              ) : (
                <div className="w-10 h-10 rounded-xl bg-madder-600/20 border border-madder-500/30 flex items-center justify-center text-madder-400">
                  <Command className="w-5 h-5" />
                </div>
              )}
              <div>
                <h2 className="text-xl font-display font-bold text-white">
                  {isAbout ? 'About Sora Two' : 'Keyboard Shortcuts'}
                </h2>
                <p className="text-xs text-slate-400">
                  {isAbout
                    ? 'Anime, manga & light novels'
                    : 'Player, reader & navigation'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 rounded-lg bg-[#0F261E]/75 hover:bg-white/10 border border-white/[0.08] flex items-center justify-center text-slate-300 hover:text-white transition-colors cursor-pointer"
              aria-label="Close help dialog"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-2" role="tablist" aria-label="Help sections">
            <button
              type="button"
              role="tab"
              aria-selected={isAbout}
              onClick={() => onTabChange?.('about')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                isAbout
                  ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                  : 'bg-transparent border-white/10 text-slate-400 hover:text-white'
              }`}
            >
              <Info className="w-3.5 h-3.5" />
              <span>About the App</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!isAbout}
              onClick={() => onTabChange?.('shortcuts')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                !isAbout
                  ? 'bg-madder-600/20 border-madder-500/40 text-madder-300'
                  : 'bg-transparent border-white/10 text-slate-400 hover:text-white'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5" />
              <span>Keyboard Shortcuts</span>
            </button>
          </div>
        </div>

        {isAbout ? (
          <div className="space-y-5">
            <div className="rounded-xl bg-[#101814] border border-white/[0.08] p-4 sm:p-5 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
                <Sparkles className="w-4 h-4" />
                <span>Welcome to Sora Two</span>
              </div>
              <p className="text-sm text-slate-200 leading-relaxed">
                Anime streaming, manga reader, and light novel library built for fast online and offline playback.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {appHighlights.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="rounded-xl bg-[#0F1613] border border-white/[0.08] p-4 space-y-1.5"
                  >
                    <div className="flex items-center gap-2 text-sm font-semibold text-white">
                      <Icon className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>{item.title}</span>
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed">{item.body}</p>
                  </div>
                );
              })}
            </div>

            <div className="rounded-xl bg-[#0F1613] border border-white/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-white">Shortcuts</p>
                <p className="text-xs text-slate-400">
                  <kbd className="font-mono text-emerald-300">H</kbd> /{' '}
                  <kbd className="font-mono text-emerald-300">F1</kbd> About ·{' '}
                  <kbd className="font-mono text-madder-300">?</kbd> Shortcuts
                </p>
              </div>
              <button
                type="button"
                onClick={() => onTabChange?.('shortcuts')}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                Shortcuts
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Navigation */}
            <div>
              <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-madder-400 mb-3">
                <Navigation className="w-4 h-4" />
                <span>Navigation</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {navigationShortcuts.map((item, idx) => (
                  <div key={idx} className="flex items-center justify-between py-1">
                    <span className="text-xs text-slate-300">{item.description}</span>
                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {item.keys.map((k, ki) =>
                        k === 'or' ? (
                          <span key={ki} className="text-[10px] text-slate-500 font-mono">
                            or
                          </span>
                        ) : (
                          <kbd
                            key={ki}
                            className="p-0 bg-transparent border-0 text-[11px] font-mono font-semibold text-madder-300"
                          >
                            {k}
                          </kbd>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Video Player */}
            <div>
              <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-400 mb-3">
                <Film className="w-4 h-4" />
                <span>Video Player</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {playerShortcuts.map((item, idx) => (
                  <div key={idx} className="flex items-center justify-between py-1">
                    <span className="text-xs text-slate-300">{item.description}</span>
                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {item.keys.map((k, ki) =>
                        k === 'or' ? (
                          <span key={ki} className="text-[10px] text-slate-500 font-mono">
                            or
                          </span>
                        ) : (
                          <kbd
                            key={ki}
                            className="p-0 bg-transparent border-0 text-[11px] font-mono font-semibold text-emerald-300"
                          >
                            {k}
                          </kbd>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Manga Reader */}
            <div>
              <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-madder-400 mb-3">
                <BookOpen className="w-4 h-4" />
                <span>Manga Reader</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {readerShortcuts.map((item, idx) => (
                  <div key={idx} className="flex items-center justify-between py-1">
                    <span className="text-xs text-slate-300">{item.description}</span>
                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {item.keys.map((k, ki) =>
                        k === 'or' ? (
                          <span key={ki} className="text-[10px] text-slate-500 font-mono">
                            or
                          </span>
                        ) : (
                          <kbd
                            key={ki}
                            className="p-0 bg-transparent border-0 text-[11px] font-mono font-semibold text-madder-300"
                          >
                            {k}
                          </kbd>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="pt-3 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
          <span>Disabled while typing.</span>
          <div className="flex items-center gap-4">
            {isAbout && onNavigate && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onNavigate('/privacy');
                }}
                className="p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
              >
                Privacy Policy
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
