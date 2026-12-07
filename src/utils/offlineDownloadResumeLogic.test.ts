import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBgFetchId,
  buildOfflineStorageUsageBreakdown,
  calculateDeviceStorageBreakdown,
  computeResumedProgress,
  filterMissingIndices,
  isSoraBgFetchId,
  isTransientBackgroundSuspensionError,
  shouldDeferAutoReloadForDownloads,
  shouldServiceWorkerTakeOverDownloads,
} from './offlineDownloadResumeLogic';

test('offlineDownloadResumeLogic', async (t) => {
  await t.test('builds safe, deterministic Background Fetch IDs within length bounds', () => {
    const epId = buildBgFetchId('episode', 'solo-leveling::ep-12::sub');
    const mgId = buildBgFetchId('manga', 'one-piece/chapter:1120?lang=en');
    assert.equal(isSoraBgFetchId(epId), true);
    assert.equal(isSoraBgFetchId(mgId), true);
    assert.match(epId, /^[a-zA-Z0-9_-]+$/);
    assert.match(mgId, /^[a-zA-Z0-9_-]+$/);
    assert.ok(epId.length <= 100);
    assert.equal(epId, buildBgFetchId('episode', 'solo-leveling::ep-12::sub'));
    assert.notEqual(
      buildBgFetchId('episode', 'solo-leveling::ep-12::sub'),
      buildBgFetchId('episode', 'solo-leveling::ep-13::sub')
    );
  });

  await t.test('classifies background socket suspensions as transient unless explicitly cancelled', () => {
    assert.equal(
      isTransientBackgroundSuspensionError(new TypeError('Failed to fetch'), {
        isHidden: false,
        isOnline: true,
        abortedByUser: false,
      }),
      true
    );
    assert.equal(
      isTransientBackgroundSuspensionError(new Error('Any error while backgrounded'), {
        isHidden: true,
        isOnline: true,
        abortedByUser: false,
      }),
      true
    );
    assert.equal(
      isTransientBackgroundSuspensionError(new Error('User cancelled'), {
        isHidden: true,
        isOnline: false,
        abortedByUser: true,
      }),
      false
    );
    assert.equal(
      isTransientBackgroundSuspensionError(new Error('No playable stream quality found'), {
        isHidden: false,
        isOnline: true,
        abortedByUser: false,
      }),
      false
    );
  });

  await t.test('filters missing segment indices for zero-duplicate segment resume', () => {
    const stored = new Set([0, 1, 2, 4, 5]);
    assert.deepEqual(filterMissingIndices(8, stored), [3, 6, 7]);
    assert.deepEqual(filterMissingIndices(6, new Set([0, 1, 2, 3, 4, 5])), []);
  });

  await t.test('computes resumed progress and byte estimate accurately from cached segments', () => {
    const res = computeResumedProgress(50, 100, 25_000_000);
    assert.equal(res.progress, 48);
    assert.equal(res.estimatedTotalBytes, 50_000_000);

    const empty = computeResumedProgress(0, 100, 0);
    assert.equal(empty.progress, 3);
    assert.equal(empty.estimatedTotalBytes, undefined);
  });

  await t.test('defers SW auto-reload only while active in-page downloads are running', () => {
    assert.equal(shouldDeferAutoReloadForDownloads(['downloading']), true);
    assert.equal(shouldDeferAutoReloadForDownloads(['queued', 'saving']), true);
    assert.equal(shouldDeferAutoReloadForDownloads(['paused', 'background', 'failed']), false);
    assert.equal(shouldDeferAutoReloadForDownloads([]), false);
  });

  await t.test('calculates remaining device storage and SW background takeover accurately', () => {
    const storage = calculateDeviceStorageBreakdown(10_000_000_000, 2_500_000_000);
    assert.equal(storage.hasDeviceQuota, true);
    assert.equal(storage.availableBytes, 7_500_000_000);
    assert.equal(storage.usedPercent, 25);

    assert.equal(calculateDeviceStorageBreakdown(null, 500).hasDeviceQuota, false);
    assert.equal(shouldServiceWorkerTakeOverDownloads([]), true);
    assert.equal(shouldServiceWorkerTakeOverDownloads([{ visibilityState: 'hidden' }]), true);
    assert.equal(
      shouldServiceWorkerTakeOverDownloads([
        { visibilityState: 'hidden' },
        { visibilityState: 'visible' },
      ]),
      false
    );
  });

  await t.test('computes Storage Usage breakdown across episodes, manga, and novels', () => {
    const empty = buildOfflineStorageUsageBreakdown({
      episodeCount: 0,
      mangaChapterCount: 0,
      novelChapterCount: 0,
      episodeBytes: 0,
      mangaBytes: 0,
      novelBytes: 0,
      totalOfflineBytes: 0,
      browserUsageBytes: 1_000_000,
      browserQuotaBytes: 10_000_000_000,
    });
    assert.equal(empty.hasCachedMedia, false);
    assert.equal(empty.totalItemsCount, 0);
    assert.equal(empty.totalOfflineBytes, 0);
    assert.equal(empty.offlineShareOfQuotaPercent, 0);
    assert.deepEqual(
      empty.segments.map((s) => s.sharePercent),
      [0, 0, 0]
    );

    const populated = buildOfflineStorageUsageBreakdown({
      episodeCount: 3,
      mangaChapterCount: 4,
      novelChapterCount: 2,
      episodeBytes: 525_000_000,
      mangaBytes: 60_000_000,
      novelBytes: 15_000_000,
      totalOfflineBytes: 600_000_000,
      browserUsageBytes: 1_200_000_000,
      browserQuotaBytes: 6_000_000_000,
    });
    assert.equal(populated.hasCachedMedia, true);
    assert.equal(populated.totalItemsCount, 9);
    assert.equal(populated.totalOfflineBytes, 600_000_000);
    assert.equal(populated.availableDeviceBytes, 4_800_000_000);
    assert.equal(populated.offlineShareOfQuotaPercent, 10);
    assert.equal(populated.segments[0].sharePercent, 88);
    assert.equal(populated.segments[1].sharePercent, 10);
    assert.equal(populated.segments[2].sharePercent, 3);
  });
});


