import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBgFetchId,
  buildOfflineStorageUsageBreakdown,
  calculateDeviceStorageBreakdown,
  computeResumedProgress,
  filterMissingIndices,
  hasBlockingActiveEpisode,
  hasEarlierPausedEpisode,
  isSoraBgFetchId,
  isTransientBackgroundSuspensionError,
  shouldDeferAutoReloadForDownloads,
  shouldServiceWorkerTakeOverDownloads,
  sortEpisodeQueueItems,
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

  await t.test('calculates remaining device storage accurately even when mobile est.usage lags or is null', () => {
    const storage = calculateDeviceStorageBreakdown(10_000_000_000, 2_500_000_000);
    assert.equal(storage.hasDeviceQuota, true);
    assert.equal(storage.availableBytes, 7_500_000_000);
    assert.equal(storage.usedPercent, 25);

    // When mobile est.usage is null or under-reports saved IndexedDB bytes
    const mobileNullUsage = calculateDeviceStorageBreakdown(4_000_000_000, null, 1_000_000_000);
    assert.equal(mobileNullUsage.hasDeviceQuota, true);
    assert.equal(mobileNullUsage.effectiveUsageBytes, 1_000_000_000);
    assert.equal(mobileNullUsage.availableBytes, 3_000_000_000);
    assert.equal(mobileNullUsage.usedPercent, 25);

    const laggingBrowserUsage = calculateDeviceStorageBreakdown(
      5_000_000_000,
      100_000_000,
      2_000_000_000
    );
    assert.equal(laggingBrowserUsage.effectiveUsageBytes, 2_000_000_000);
    assert.equal(laggingBrowserUsage.availableBytes, 3_000_000_000);
    assert.equal(laggingBrowserUsage.usedPercent, 40);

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

  await t.test('computes Storage Usage breakdown across episodes, manga, novels, and partial downloads', () => {
    const empty = buildOfflineStorageUsageBreakdown({
      episodeCount: 0,
      mangaChapterCount: 0,
      novelChapterCount: 0,
      episodeBytes: 0,
      mangaBytes: 0,
      novelBytes: 0,
      partialOfflineBytes: 0,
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
      partialOfflineBytes: 100_000_000,
      totalOfflineBytes: 700_000_000,
      browserUsageBytes: 500_000_000, // stale lower value
      browserQuotaBytes: 7_000_000_000,
    });
    assert.equal(populated.hasCachedMedia, true);
    assert.equal(populated.totalItemsCount, 9);
    assert.equal(populated.totalOfflineBytes, 700_000_000);
    assert.equal(populated.partialOfflineBytes, 100_000_000);
    assert.equal(populated.deviceUsageBytes, 700_000_000);
    assert.equal(populated.availableDeviceBytes, 6_300_000_000);
    assert.equal(populated.offlineShareOfQuotaPercent, 10);
  });

  await t.test('sorts queued episodes strictly 1-to-10 in ascending order and blocks skipping past paused head', () => {
    const unordered = [
      { id: 'op-5', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 5, createdAt: 100 },
      { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, createdAt: 101 },
      { id: 'op-10', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 10, createdAt: 102 },
      { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, createdAt: 103 },
      { id: 'op-3', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 3, createdAt: 104 },
      { id: 'op-s2-1', animeSlug: 'one-piece', seasonNumber: 2, episodeNumber: 1, createdAt: 105 },
      { id: 'jjk-2', animeSlug: 'jujutsu-kaisen', seasonNumber: 1, episodeNumber: 2, createdAt: 200 },
      { id: 'jjk-1', animeSlug: 'jujutsu-kaisen', seasonNumber: 1, episodeNumber: 1, createdAt: 201 },
    ];

    const ordered = sortEpisodeQueueItems(unordered);
    assert.deepEqual(
      ordered.map((x) => x.id),
      ['op-1', 'op-2', 'op-3', 'op-5', 'op-10', 'op-s2-1', 'jjk-1', 'jjk-2']
    );

    const activeSnapshot = [
      { id: 'op-3', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 3, phase: 'paused' as const },
      { id: 'op-5', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 5, phase: 'queued' as const },
      { id: 'jjk-1', animeSlug: 'jujutsu-kaisen', seasonNumber: 1, episodeNumber: 1, phase: 'queued' as const },
    ];
    assert.equal(hasEarlierPausedEpisode(activeSnapshot[1], activeSnapshot), true);
    assert.equal(hasEarlierPausedEpisode(activeSnapshot[2], activeSnapshot), false);
  });

  await t.test('hands off immediately to late-queued episodes once active episode finishes', () => {
    const midDownload = [
      { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, phase: 'saving' as const },
      { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
    ];
    assert.equal(hasBlockingActiveEpisode(midDownload), true);

    // Once Ep 1 is synchronously cleared from active state, Ep 2 unblocks immediately
    const afterCompletion = [
      { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
    ];
    assert.equal(hasBlockingActiveEpisode(afterCompletion), false);
    assert.equal(hasEarlierPausedEpisode(afterCompletion[0], afterCompletion), false);
  });
});
