export type PlayerShortcutCommand =
  | 'toggle_play'
  | 'seek_back'
  | 'seek_forward'
  | 'volume_up'
  | 'volume_down'
  | 'toggle_mute'
  | 'toggle_fullscreen'
  | 'toggle_captions'
  | 'speed_up'
  | 'speed_down'
  | 'next_episode'
  | 'prev_episode'
  | 'toggle_pip'
  | 'skip_segment'
  | 'toggle_audio'
  | 'seek_percent';

export type HelpModalTab = 'about' | 'shortcuts';

export type ShortcutAction =
  | { type: 'open_search' }
  | { type: 'open_help'; tab?: HelpModalTab }
  | { type: 'close_modals' }
  | { type: 'navigate'; path: string }
  | {
      type: 'player';
      command: PlayerShortcutCommand;
      percent?: number;
    }
  | {
      type: 'reader';
      command: 'next_or_scroll' | 'arrow_left' | 'arrow_right' | 'toggle_fullscreen';
    };

export interface ShortcutTargetInfo {
  tagName?: string;
  inputType?: string;
  isContentEditable?: boolean;
  role?: string;
}

const INTERACTIVE_FORM_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);
const NON_TEXT_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset']);

export function shouldIgnoreShortcutTarget(target: ShortcutTargetInfo | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName || '').toUpperCase();
  if (tag === 'INPUT') {
    const type = (target.inputType || '').toLowerCase();
    if (NON_TEXT_INPUT_TYPES.has(type)) return false;
    return true;
  }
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

  if (key === '/') {
    return { action: { type: 'open_search' } };
  }

  if (key === '?') {
    return { action: { type: 'open_help', tab: 'shortcuts' } };
  }

  if (key === 'F1') {
    return { action: { type: 'open_help', tab: 'about' } };
  }

  // Two-key section navigation: G followed by destination key
  if (input.hasPendingGoPrefix) {
    switch (lower) {
      case 'h':
        return { action: { type: 'navigate', path: '/' } };
      case 'a':
        return { action: { type: 'navigate', path: '/series' } };
      case 'm':
        return { action: { type: 'navigate', path: '/manga' } };
      case 'd':
        return { action: { type: 'navigate', path: '/series' } };
      case 'l':
        return { action: { type: 'navigate', path: '/profile?section=watchlist' } };
      default:
        return { action: null };
    }
  }

  if (lower === 'g' && !input.shiftKey) {
    return { action: null, startGoPrefix: true };
  }

  if (lower === 'h' && !input.shiftKey) {
    return { action: { type: 'open_help', tab: 'about' } };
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
    if (key === 'ArrowUp') {
      return { action: { type: 'player', command: 'volume_up' } };
    }
    if (key === 'ArrowDown') {
      return { action: { type: 'player', command: 'volume_down' } };
    }
    if (lower === 'm') {
      return { action: { type: 'player', command: 'toggle_mute' } };
    }
    if (lower === 'f') {
      return { action: { type: 'player', command: 'toggle_fullscreen' } };
    }
    if (lower === 'c') {
      return { action: { type: 'player', command: 'toggle_captions' } };
    }
    if (key === '>' || (key === '.' && input.shiftKey) || (input.code === 'Period' && input.shiftKey)) {
      return { action: { type: 'player', command: 'speed_up' } };
    }
    if (key === '<' || (key === ',' && input.shiftKey) || (input.code === 'Comma' && input.shiftKey)) {
      return { action: { type: 'player', command: 'speed_down' } };
    }
    if (lower === 'n' && input.shiftKey) {
      return { action: { type: 'player', command: 'next_episode' } };
    }
    if (lower === 'p' && input.shiftKey) {
      return { action: { type: 'player', command: 'prev_episode' } };
    }
    if (lower === 'p' && !input.shiftKey) {
      return { action: { type: 'player', command: 'toggle_pip' } };
    }
    if (lower === 's') {
      return { action: { type: 'player', command: 'skip_segment' } };
    }
    if (lower === 'a') {
      return { action: { type: 'player', command: 'toggle_audio' } };
    }
    if (key === 'Home') {
      return { action: { type: 'player', command: 'seek_percent', percent: 0 } };
    }
    if (!input.shiftKey && key.length === 1 && key >= '0' && key <= '9') {
      return { action: { type: 'player', command: 'seek_percent', percent: Number(key) * 10 } };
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
