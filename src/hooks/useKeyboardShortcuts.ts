import { useEffect, useRef } from 'react';
import {
  resolveGlobalShortcut,
  shouldIgnoreShortcutTarget,
} from '../utils/keyboardShortcutsLogic';

export const PLAYER_SHORTCUT_EVENT = 'anix:player-shortcut';
export const READER_SHORTCUT_EVENT = 'anix:reader-shortcut';

interface UseKeyboardShortcutsOptions {
  pathname: string;
  onOpenSearch: () => void;
  onToggleHelp: () => void;
  onCloseModals: () => void;
  onNavigate: (path: string) => void;
}

export function useKeyboardShortcuts({
  pathname,
  onOpenSearch,
  onToggleHelp,
  onCloseModals,
  onNavigate,
}: UseKeyboardShortcutsOptions) {
  const goPrefixTimerRef = useRef<number | null>(null);
  const pendingGoRef = useRef(false);

  useEffect(() => {
    const clearGoPrefix = () => {
      pendingGoRef.current = false;
      if (goPrefixTimerRef.current !== null) {
        window.clearTimeout(goPrefixTimerRef.current);
        goPrefixTimerRef.current = null;
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const targetInfo = target
        ? {
            tagName: target.tagName,
            isContentEditable: target.isContentEditable,
            role: target.getAttribute?.('role') || undefined,
          }
        : null;

      // Always allow Escape cleanly even inside modals
      if (e.key === 'Escape') {
        clearGoPrefix();
        onCloseModals();
        return;
      }

      if (shouldIgnoreShortcutTarget(targetInfo)) {
        return;
      }

      const result = resolveGlobalShortcut({
        key: e.key,
        code: e.code,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        pathname,
        hasPendingGoPrefix: pendingGoRef.current,
      });

      if (result.startGoPrefix) {
        clearGoPrefix();
        pendingGoRef.current = true;
        goPrefixTimerRef.current = window.setTimeout(() => {
          pendingGoRef.current = false;
        }, 1200);
        return;
      }

      clearGoPrefix();

      if (!result.action) return;

      switch (result.action.type) {
        case 'open_search':
          e.preventDefault();
          onOpenSearch();
          break;
        case 'open_help':
          e.preventDefault();
          onToggleHelp();
          break;
        case 'close_modals':
          onCloseModals();
          break;
        case 'navigate':
          e.preventDefault();
          onNavigate(result.action.path);
          break;
        case 'player':
          // Prevent page scrolling on Space or Arrow keys when controlling video playback
          if (result.action.command === 'toggle_play' && (e.code === 'Space' || e.key === ' ')) {
            // Avoid double toggle if focus is directly on a button that handles Space natively
            if (target?.tagName?.toUpperCase() !== 'BUTTON') {
              e.preventDefault();
            } else {
              return;
            }
          }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
          }
          window.dispatchEvent(
            new CustomEvent(PLAYER_SHORTCUT_EVENT, { detail: { command: result.action.command } })
          );
          break;
        case 'reader':
          if (e.code === 'Space' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
          }
          window.dispatchEvent(
            new CustomEvent(READER_SHORTCUT_EVENT, { detail: { command: result.action.command } })
          );
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearGoPrefix();
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [pathname, onOpenSearch, onToggleHelp, onCloseModals, onNavigate]);
}
