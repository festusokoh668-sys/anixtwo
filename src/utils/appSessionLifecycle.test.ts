import assert from 'node:assert/strict';
import test from 'node:test';
import {
  shouldShowEntranceIntro,
  shouldSkipWaitingOnSwInstall,
} from './appSessionLifecycle.ts';

test('shouldShowEntranceIntro shows intro only on fresh session without autostart=1', () => {
  assert.equal(
    shouldShowEntranceIntro({ search: '', sessionSeen: null }),
    true
  );
  assert.equal(
    shouldShowEntranceIntro({ search: '?foo=bar', sessionSeen: undefined }),
    true
  );
  assert.equal(
    shouldShowEntranceIntro({ search: '?autostart=1', sessionSeen: null }),
    false
  );
  assert.equal(
    shouldShowEntranceIntro({ search: '', sessionSeen: '1' }),
    false
  );
});

test('shouldSkipWaitingOnSwInstall skips waiting only when zero controlled windows are open', () => {
  assert.equal(shouldSkipWaitingOnSwInstall(0), true);
  assert.equal(shouldSkipWaitingOnSwInstall(1), false);
  assert.equal(shouldSkipWaitingOnSwInstall(3), false);
});
