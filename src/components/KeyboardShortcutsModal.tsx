import React, { useEffect } from 'react';
import { Command, Film, BookOpen, Navigation, X } from 'lucide-react';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

export function KeyboardShortcutsModal({ open, onClose }: KeyboardShortcutsModalProps) {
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
    { keys: ['/'], description: 'Focus quick search bar' },
    { keys: ['?'], description: 'Toggle this keyboard shortcuts cheatsheet' },
    { keys: ['Esc'], description: 'Close active overlays, modals, and search' },
    { keys: ['G', 'H'], description: 'Jump to Home' },
    { keys: ['G', 'A'], description: 'Jump to Anime catalogue' },
    { keys: ['G', 'M'], description: 'Jump to Manga library' },
    { keys: ['G', 'D'], description: 'Jump to Discover catalogue' },
    { keys: ['G', 'L'], description: 'Jump to My List & History' },
  ];

  const playerShortcuts: ShortcutItem[] = [
    { keys: ['Space', 'or', 'K'], description: 'Toggle video playback (Play / Pause)' },
    { keys: ['←', 'or', 'J'], description: 'Rewind 10 seconds (repeat to accumulate)' },
    { keys: ['→', 'or', 'L'], description: 'Skip forward 10 seconds (repeat to accumulate)' },
    { keys: ['Hold'], description: 'Press & hold player for temporary 2x speed' },
    { keys: ['M'], description: 'Toggle audio mute' },
    { keys: ['F'], description: 'Toggle player fullscreen' },
  ];

  const readerShortcuts: ShortcutItem[] = [
    { keys: ['←', '→', 'or', 'J', 'L'], description: 'Turn page forward / back (RTL & LTR aware)' },
    { keys: ['Space'], description: 'Advance to next page or smooth scroll strip' },
    { keys: ['F'], description: 'Toggle immersive reader fullscreen' },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#020303]/85 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-[#0A0F0D] border border-emerald-400/20 shadow-2xl p-6 sm:p-8 space-y-6 text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-4 border-b border-emerald-400/20">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-madder-600/20 border border-madder-500/30 flex items-center justify-center text-madder-400">
              <Command className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-display font-bold text-white">Keyboard Shortcuts</h2>
              <p className="text-xs text-slate-400">Professional streaming & manga navigation controls</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-lg bg-[#121B16]/75 hover:bg-white/10 border border-emerald-400/20 flex items-center justify-center text-slate-300 hover:text-white transition-colors"
            aria-label="Close shortcuts modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sections */}
        <div className="space-y-6">
          {/* Navigation */}
          <div>
            <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-madder-400 mb-3">
              <Navigation className="w-4 h-4" />
              <span>Global Navigation</span>
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {navigationShortcuts.map((item, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between py-1"
                >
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
              <span>Anime Video Playback</span>
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {playerShortcuts.map((item, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between py-1"
                >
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
              <span>Manga Reader Controls</span>
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {readerShortcuts.map((item, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between py-1"
                >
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

        <div className="pt-3 border-t border-emerald-400/20 flex items-center justify-between text-xs text-slate-400">
          <span>Shortcuts are automatically paused while typing inside inputs.</span>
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
  );
}
