import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveGlobalShortcut,
  shouldIgnoreShortcutTarget,
} from './keyboardShortcutsLogic.ts';

describe('keyboardShortcutsLogic', () => {
  it('ignores shortcuts inside input, textarea, select, and contentEditable elements', () => {
    assert.equal(shouldIgnoreShortcutTarget({ tagName: 'INPUT' }), true);
    assert.equal(shouldIgnoreShortcutTarget({ tagName: 'textarea' }), true);
    assert.equal(shouldIgnoreShortcutTarget({ tagName: 'SELECT' }), true);
    assert.equal(shouldIgnoreShortcutTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(shouldIgnoreShortcutTarget({ tagName: 'DIV', role: 'textbox' }), true);
    assert.equal(shouldIgnoreShortcutTarget({ tagName: 'BODY' }), false);
    assert.equal(shouldIgnoreShortcutTarget({ tagName: 'BUTTON' }), false);
  });

  it('handles global /, ?, and Escape across pages', () => {
    assert.deepEqual(
      resolveGlobalShortcut({ key: '/', pathname: '/' }),
      { action: { type: 'open_search' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: '?', shiftKey: true, pathname: '/manga' }),
      { action: { type: 'open_help' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'Escape', pathname: '/watch/naruto/nar-s1e1' }),
      { action: { type: 'close_modals' } }
    );
  });

  it('maps WatchPage playback shortcuts Space, K, J, L, ArrowLeft, ArrowRight, M, F', () => {
    const watchPath = '/watch/solo-leveling/sl-s1e1';
    assert.deepEqual(
      resolveGlobalShortcut({ key: ' ', code: 'Space', pathname: watchPath }),
      { action: { type: 'player', command: 'toggle_play' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'k', pathname: watchPath }),
      { action: { type: 'player', command: 'toggle_play' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'j', pathname: watchPath }),
      { action: { type: 'player', command: 'seek_back' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'ArrowLeft', pathname: watchPath }),
      { action: { type: 'player', command: 'seek_back' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'l', pathname: watchPath }),
      { action: { type: 'player', command: 'seek_forward' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'ArrowRight', pathname: watchPath }),
      { action: { type: 'player', command: 'seek_forward' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'm', pathname: watchPath }),
      { action: { type: 'player', command: 'toggle_mute' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'f', pathname: watchPath }),
      { action: { type: 'player', command: 'toggle_fullscreen' } }
    );
  });

  it('does not hijack playback shortcuts on homepage or with ctrl/meta modifiers', () => {
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'k', pathname: '/' }),
      { action: null }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'k', ctrlKey: true, pathname: '/watch/naruto/nar-s1e1' }),
      { action: null }
    );
  });

  it('handles g+key section navigation chords cleanly', () => {
    const start = resolveGlobalShortcut({ key: 'g', pathname: '/' });
    assert.deepEqual(start, { action: null, startGoPrefix: true });

    const navManga = resolveGlobalShortcut({
      key: 'm',
      pathname: '/',
      hasPendingGoPrefix: true,
    });
    assert.deepEqual(navManga, { action: { type: 'navigate', path: '/manga' } });
  });

  it('maps MangaReaderPage shortcuts', () => {
    const readPath = '/read/one-piece/one-piece__ch-1';
    assert.deepEqual(
      resolveGlobalShortcut({ key: 'ArrowLeft', pathname: readPath }),
      { action: { type: 'reader', command: 'arrow_left' } }
    );
    assert.deepEqual(
      resolveGlobalShortcut({ key: ' ', code: 'Space', pathname: readPath }),
      { action: { type: 'reader', command: 'next_or_scroll' } }
    );
  });
});
