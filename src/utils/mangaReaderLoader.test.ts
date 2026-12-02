import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeInitialLoadedCount,
  computeNextLoadedCount,
  computeSlidePreloadIndices,
  detectHorizontalSwipe,
  shouldPreloadNextChapter,
} from './mangaReaderLoader';

describe('mangaReaderLoader', () => {
  it('loads 6 pages initially (or fewer for short chapters)', () => {
    assert.equal(computeInitialLoadedCount(40), 6);
    assert.equal(computeInitialLoadedCount(4), 4);
    assert.equal(computeInitialLoadedCount(0), 0);
  });

  it('expands the loaded window in batches of 5 as the reader scrolls forward', () => {
    // At page 1 or 2 with 6 loaded: does not prematurely load pages 7..40
    assert.equal(computeNextLoadedCount(1, 40, 6), 6);
    assert.equal(computeNextLoadedCount(2, 40, 6), 6);

    // Reaching page 3 (within 3 pages of 6) triggers loading next 5 pages -> 11
    assert.equal(computeNextLoadedCount(3, 40, 6), 11);

    // Scrolling through pages 4..7 keeps window at 11
    assert.equal(computeNextLoadedCount(5, 40, 11), 11);
    assert.equal(computeNextLoadedCount(7, 40, 11), 11);

    // Reaching page 8 triggers loading next 5 pages -> 16
    assert.equal(computeNextLoadedCount(8, 40, 11), 16);

    // Jumping directly to page 30 opens up to page 35
    assert.equal(computeNextLoadedCount(30, 40, 11), 35);

    // Clamps cleanly at totalPages
    assert.equal(computeNextLoadedCount(38, 40, 36), 40);
  });

  it('computes 5-6 ahead preload indices for slide and side-by-side modes', () => {
    // Single mode on page 1 -> preloads 0-based indices 1..5 (pages 2..6)
    assert.deepEqual(computeSlidePreloadIndices(1, 20, 'single'), [1, 2, 3, 4, 5]);

    // Single mode on page 4 -> preloads 4..8 plus previous page 2
    assert.deepEqual(computeSlidePreloadIndices(4, 20, 'single'), [4, 5, 6, 7, 8, 2]);

    // Double mode on page 1 (showing pages 1 & 2) -> preloads 2..7 (pages 3..8)
    assert.deepEqual(computeSlidePreloadIndices(1, 20, 'double'), [2, 3, 4, 5, 6, 7]);

    // Near end of chapter clamps safely
    assert.deepEqual(computeSlidePreloadIndices(19, 20, 'single'), [19, 17]);
  });

  it('signals next chapter preloading within 5 pages of the chapter end', () => {
    assert.equal(shouldPreloadNextChapter(10, 30), false);
    assert.equal(shouldPreloadNextChapter(24, 30), false);
    assert.equal(shouldPreloadNextChapter(25, 30), true);
    assert.equal(shouldPreloadNextChapter(30, 30), true);
    assert.equal(shouldPreloadNextChapter(1, 4), true);
  });

  it('detects horizontal swipes while ignoring vertical scrolling and short taps', () => {
    assert.equal(detectHorizontalSwipe(-70, 12), 'right');
    assert.equal(detectHorizontalSwipe(75, -10), 'left');
    // Vertical scroll should be ignored
    assert.equal(detectHorizontalSwipe(-50, 90), null);
    // Short tap jitter should be ignored
    assert.equal(detectHorizontalSwipe(20, 4), null);
  });
});
