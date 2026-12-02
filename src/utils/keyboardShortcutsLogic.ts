export type ShortcutAction =
  | { type: 'open_search' }
  | { type: 'open_help' }
  | { type: 'close_modals' }
  | { type: 'navigate'; path: string }
  | {
      type: 'player';
      command: 'toggle_play' | 'seek_back' | 'seek_forward' | 'toggle_mute' | 'toggle_fullscreen';
    }
  | {
      type: 'reader';
      command: 'next_or_scroll' | 'arrow_left' | 'arrow_right' | 'toggle_fullscreen';
    };

export interface ShortcutTargetInfo {
  tagName?: string;
  isContentEditable?: boolean;
  role?: string;
}

const INTERACTIVE_FORM_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);

export function shouldIgnoreShortcutTarget(target: ShortcutTargetInfo | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName || '').toUpperCase();
  if (INTERACTIVE_FORM_TAGS.has(tag)) return true;
  const role = (target.role || '').toLowerCase();
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  return false;
}

export function resolveGlobalShortcut(input: {
  key: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  pathname: string;
  hasPendingGoPrefix?: boolean;
}): { action: ShortcutAction | null; startGoPrefix?: boolean } {
  if (input.ctrlKey || input.metaKey || input.altKey) {
    return { action: null };
  }

  const key = input.key;
  const lower = key.toLowerCase();
  const onWatchPage = input.pathname.startsWith('/watch/');
  const onReadPage = input.pathname.startsWith('/read/');

  if (key === 'Escape') {
    return { action: { type: 'close_modals' } };
  }

  if (key === '/' || (key === '?' && !onWatchPage)) {
    if (key === '/') return { action: { type: 'open_search' } };
    return { action: { type: 'open_help' } };
  }

  if (key === '?') {
    return { action: { type: 'open_help' } };
  }

  // Two-key section navigation: G followed by destination key
  if (input.hasPendingGoPrefix) {
    switch (lower) {
      case 'h':
        return { action: { type: 'navigate', path: '/' } };
      case 'a':
        return { action: { type: 'navigate', path: '/anime' } };
      case 'm':
        return { action: { type: 'navigate', path: '/manga' } };
      case 'd':
        return { action: { type: 'navigate', path: '/discover' } };
      case 'l':
        return { action: { type: 'navigate', path: '/my-list' } };
      default:
        return { action: null };
    }
  }

  if (lower === 'g') {
    return { action: null, startGoPrefix: true };
  }

  // Playback shortcuts on WatchPage
  if (onWatchPage) {
    if (input.code === 'Space' || key === ' ') {
      return { action: { type: 'player', command: 'toggle_play' } };
    }
    if (lower === 'k') {
      return { action: { type: 'player', command: 'toggle_play' } };
    }
    if (key === 'ArrowLeft' || lower === 'j') {
      return { action: { type: 'player', command: 'seek_back' } };
    }
    if (key === 'ArrowRight' || lower === 'l') {
      return { action: { type: 'player', command: 'seek_forward' } };
    }
    if (lower === 'm') {
      return { action: { type: 'player', command: 'toggle_mute' } };
    }
    if (lower === 'f') {
      return { action: { type: 'player', command: 'toggle_fullscreen' } };
    }
  }

  // Manga Reader shortcuts on MangaReaderPage
  if (onReadPage) {
    if (input.code === 'Space' || key === ' ') {
      return { action: { type: 'reader', command: 'next_or_scroll' } };
    }
    if (key === 'ArrowLeft' || lower === 'j') {
      return { action: { type: 'reader', command: 'arrow_left' } };
    }
    if (key === 'ArrowRight' || lower === 'l') {
      return { action: { type: 'reader', command: 'arrow_right' } };
    }
    if (lower === 'f') {
      return { action: { type: 'reader', command: 'toggle_fullscreen' } };
    }
  }

  return { action: null };
}
