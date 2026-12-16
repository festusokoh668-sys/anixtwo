import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_AUTO_REQUEUE_ATTEMPTS,
  buildBgFetchId,
  buildOfflineStorageUsageBreakdown,
  buildSafeLocalStorageQueueMirror,
  calculateDeviceStorageBreakdown,
  computePerEpisodeSegmentCap,
  computeResumedProgress,
  filterMissingIndices,
  getAutoRequeueDelayMs,
  hasBlockingActiveEpisode,
  hasBlockingSwTakeoverEpisode,
  hasEarlierPausedEpisode,
  isRetryableEpisodeDownloadError,
  isSoraBgFetchId,
  isTransientBackgroundSuspensionError,
  mergeRestoredDownloadJobs,
  parseMultiDownloadPreference,
  parseQueueJobsMirror,
  reconcileCatalogWithVault,
  resolveMultiDownloadConcurrencyLimit,
  serializeQueueJobsMirror,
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
    assert.equal(res.progress, 49);
    assert.equal(res.estimatedTotalBytes, 50_000_000);

    const stabilized = computeResumedProgress(10, 100, 15_000_000, 140_000_000);
    assert.equal(stabilized.estimatedTotalBytes, 140_000_000);

    const exceeded = computeResumedProgress(95, 100, 155_000_000, 140_000_000);
    assert.ok((exceeded.estimatedTotalBytes ?? 0) >= 155_000_000);

    const empty = computeResumedProgress(0, 100, 0);
    assert.equal(empty.progress, 0);
    assert.equal(empty.estimatedTotalBytes, undefined);
  });

  await t.test('bounds automatic retry backoff so preparing/3% failures settle cleanly instead of looping forever', () => {
    assert.equal(MAX_AUTO_REQUEUE_ATTEMPTS, 2);
    assert.equal(getAutoRequeueDelayMs(0), 2500);
    assert.equal(getAutoRequeueDelayMs(1), 5000);
    assert.equal(getAutoRequeueDelayMs(2), null);
    assert.equal(getAutoRequeueDelayMs(5), null);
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
    assert.equal(
      shouldServiceWorkerTakeOverDownloads(
        [
          { id: 'tab-closing', visibilityState: 'visible' },
          { id: 'tab-hidden', visibilityState: 'hidden' },
        ],
        new Set(['tab-closing'])
      ),
      true
    );
    assert.equal(
      shouldServiceWorkerTakeOverDownloads(
        [
          { id: 'tab-closing', visibilityState: 'visible' },
          { id: 'tab-other', visibilityState: 'visible' },
        ],
        ['tab-closing']
      ),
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

    // Failed episode 1 MUST block episode 2 from skipping ahead out of order
    const failedHead = [
      { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, phase: 'failed' as const },
      { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
    ];
    assert.equal(hasBlockingActiveEpisode(failedHead), true);
    assert.equal(hasEarlierPausedEpisode(failedHead[1], failedHead), true);

    // Queued or downloading earlier episode 1 MUST also block episode 2 from skipping ahead
    const downloadingHead = [
      { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, phase: 'downloading' as const },
      { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
    ];
    assert.equal(hasEarlierPausedEpisode(downloadingHead[1], downloadingHead), true);
    assert.equal(
      hasEarlierPausedEpisode(
        { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
        [
          { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, phase: 'queued' as const },
          { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
        ]
      ),
      true
    );

    // SW takeover allows resuming abandoned foreground 'downloading'/'preparing'/'saving' jobs
    // while respecting 'background' and 'failed' heads
    assert.equal(hasBlockingSwTakeoverEpisode([{ phase: 'downloading' }]), false);
    assert.equal(hasBlockingSwTakeoverEpisode([{ phase: 'preparing' }, { phase: 'queued' }]), false);
    assert.equal(hasBlockingSwTakeoverEpisode([{ phase: 'paused' }]), false);
    assert.equal(hasBlockingSwTakeoverEpisode([{ phase: 'background' }]), true);
    assert.equal(hasBlockingSwTakeoverEpisode([{ phase: 'failed' }]), true);

    // Once Ep 1 is synchronously cleared from active state, Ep 2 unblocks immediately
    const afterCompletion = [
      { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
    ];
    assert.equal(hasBlockingActiveEpisode(afterCompletion), false);
    assert.equal(hasEarlierPausedEpisode(afterCompletion[0], afterCompletion), false);
  });

  await t.test('supports multi-download parallel episode slots while still blocking failed or paused heads', () => {
    assert.equal(parseMultiDownloadPreference('auto'), 'auto');
    assert.equal(parseMultiDownloadPreference('3'), 3);
    assert.equal(parseMultiDownloadPreference('99'), 'auto');

    assert.equal(
      resolveMultiDownloadConcurrencyLimit('auto', {
        online: true,
        profileEpisodeConcurrency: 2,
        effectiveMbps: 8,
        deviceMemoryGb: 2,
      }),
      2
    );
    assert.equal(
      resolveMultiDownloadConcurrencyLimit('auto', {
        online: true,
        profileEpisodeConcurrency: 3,
        effectiveMbps: 25,
        deviceMemoryGb: 8,
      }),
      3
    );
    assert.equal(
      resolveMultiDownloadConcurrencyLimit(4, {
        online: true,
        profileEpisodeConcurrency: 1,
        effectiveMbps: 1.5,
      }),
      4
    );
    assert.equal(
      resolveMultiDownloadConcurrencyLimit('auto', {
        online: false,
        profileEpisodeConcurrency: 3,
      }),
      0
    );

    assert.equal(computePerEpisodeSegmentCap(1, 6, 8), undefined);
    assert.equal(computePerEpisodeSegmentCap(1, 6, 2), 4);
    assert.equal(computePerEpisodeSegmentCap(3, 6, 8), 2);
    assert.equal(computePerEpisodeSegmentCap(2, 6, 2), 2);

    // Multi-download mode allows Ep 2 to run beside active downloading Ep 1, up to maxConcurrent=3
    const activeParallel = [
      { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, phase: 'downloading' as const },
      { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
    ];
    assert.equal(hasBlockingActiveEpisode(activeParallel, 3), false);
    assert.equal(hasEarlierPausedEpisode(activeParallel[1], activeParallel, true), false);

    // Even in multi-download mode, Ep 2 MUST NOT skip ahead if Ep 1 is failed, paused, or still queued
    assert.equal(
      hasEarlierPausedEpisode(
        { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
        [
          { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, phase: 'failed' as const },
          { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
        ],
        true
      ),
      true
    );
    assert.equal(
      hasEarlierPausedEpisode(
        { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
        [
          { id: 'op-1', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 1, phase: 'queued' as const },
          { id: 'op-2', animeSlug: 'one-piece', seasonNumber: 1, episodeNumber: 2, phase: 'queued' as const },
        ],
        true
      ),
      true
    );
  });

  await t.test('classifies retryable stream resolution errors and background aborts accurately', () => {
    assert.equal(
      isRetryableEpisodeDownloadError(
        new Error('This episode is temporarily unavailable for offline download.'),
        { isHidden: false, isOnline: true, abortedByUser: false }
      ),
      true
    );
    assert.equal(
      isRetryableEpisodeDownloadError(
        new Error('This episode is currently unavailable for download.'),
        { isHidden: false, isOnline: true, abortedByUser: false }
      ),
      true
    );
    assert.equal(
      isRetryableEpisodeDownloadError(
        new Error('No playable stream quality found.'),
        { isHidden: false, isOnline: true, abortedByUser: false }
      ),
      true
    );
    assert.equal(
      isRetryableEpisodeDownloadError(
        new Error('Unable to download episode right now.'),
        { isHidden: false, isOnline: true, abortedByUser: false }
      ),
      true
    );
    assert.equal(
      isTransientBackgroundSuspensionError(
        new DOMException('The user aborted a request.', 'AbortError'),
        { isHidden: false, isOnline: true, abortedByUser: false }
      ),
      true
    );
    assert.equal(
      isRetryableEpisodeDownloadError(
        new DOMException('The user aborted a request.', 'AbortError'),
        { isHidden: false, isOnline: true, abortedByUser: true }
      ),
      false
    );
  });

  await t.test('preserves full payloads across synchronous mirror serialization and IDB merge', () => {
    const mirrorRaw = serializeQueueJobsMirror([
      {
        id: 'bleach::ep-2::sub',
        kind: 'episode',
        phase: 'queued',
        progress: 0,
        title: 'Bleach',
        subtitle: 'S1 · Ep 2 (SUB)',
        animeSlug: 'bleach',
        seasonNumber: 1,
        episodeNumber: 2,
        payload: { episodeId: 'ep-2', animeTitle: 'Bleach', episodeNumber: 2 },
        createdAt: 200,
        updatedAt: 200,
      },
      {
        id: 'bleach::ep-1::sub',
        kind: 'episode',
        phase: 'downloading',
        progress: 24,
        receivedBytes: 4_000_000,
        title: 'Bleach',
        subtitle: 'S1 · Ep 1 (SUB)',
        animeSlug: 'bleach',
        seasonNumber: 1,
        episodeNumber: 1,
        payload: { episodeId: 'ep-1', animeTitle: 'Bleach', episodeNumber: 1 },
        createdAt: 100,
        updatedAt: 300,
      },
    ]);

    const parsedMirror = parseQueueJobsMirror(mirrorRaw);
    assert.equal(parsedMirror.length, 2);

    // Simulate Ep 1 flushed to IDB with higher progress while Ep 2 wasn't flushed before app kill
    const merged = mergeRestoredDownloadJobs(
      [
        {
          ...parsedMirror[1],
          progress: 45,
          receivedBytes: 9_000_000,
          updatedAt: 500,
          payload: null,
        },
      ],
      parsedMirror
    );

    assert.deepEqual(
      merged.map((j) => j.id),
      ['bleach::ep-1::sub', 'bleach::ep-2::sub']
    );
    assert.equal(merged[0].progress, 45);
    assert.equal(merged[0].receivedBytes, 9_000_000);
    assert.ok(merged[0].payload);
    assert.ok(merged[1].payload);
  });

  await t.test('preserves pausedByUser flag across mirror serialization and IDB merge', () => {
    const pausedMirror = serializeQueueJobsMirror([
      {
        id: 'naruto::ep-1::sub',
        kind: 'episode',
        phase: 'paused',
        pausedByUser: true,
        progress: 12,
        title: 'Naruto',
        subtitle: 'S1 · Ep 1 (SUB)',
        animeSlug: 'naruto',
        seasonNumber: 1,
        episodeNumber: 1,
        payload: { episodeId: 'ep-1', animeTitle: 'Naruto', episodeNumber: 1 },
        createdAt: 100,
        updatedAt: 250,
      },
    ]);

    const parsed = parseQueueJobsMirror(pausedMirror);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].pausedByUser, true);

    const merged = mergeRestoredDownloadJobs(
      [
        {
          ...parsed[0],
          pausedByUser: undefined,
          updatedAt: 200,
        },
      ],
      parsed
    );
    assert.equal(merged[0].pausedByUser, true);
  });

  await t.test('compacts oversized novel_batch payloads while preserving queued episode payloads', () => {
    const oversizedChapters = Array.from({ length: 100 }, (_, i) => ({
      id: `ch-${i + 1}`,
      number: i + 1,
      title: `Chapter ${i + 1}`,
      url: `https://example.com/ch/${i + 1}`,
      sourceId: 'src-1',
      extraHugeField: 'x'.repeat(250),
    }));

    const safeJson = buildSafeLocalStorageQueueMirror(
      [
        {
          id: 'ep-one-piece-1',
          kind: 'episode',
          phase: 'queued',
          progress: 0,
          title: 'One Piece',
          subtitle: 'S1 · Ep 1',
          payload: { animeSlug: 'one-piece', episodeId: '1', episodeNumber: 1 },
          createdAt: 100,
          updatedAt: 100,
        },
        {
          id: 'novel_batch::re-zero::0',
          kind: 'novel_batch',
          phase: 'paused',
          progress: 40,
          title: 'Re:Zero',
          subtitle: 'Ch. 1-100',
          payload: { chapters: oversizedChapters },
          createdAt: 200,
          updatedAt: 200,
        },
      ],
      18_000
    );

    const parsed = parseQueueJobsMirror(safeJson);
    assert.equal(parsed.length, 2);
    assert.deepEqual(parsed[0].payload, {
      animeSlug: 'one-piece',
      episodeId: '1',
      episodeNumber: 1,
    });
  });

  await t.test('reconciles IndexedDB and Vault catalogs for self-healing after DB loss and legacy backup', () => {
    const ep1 = { id: 'ep::naruto::1::sub', downloadedAt: 1000, title: 'Ep 1' };
    const ep2 = { id: 'ep::naruto::2::sub', downloadedAt: 2000, title: 'Ep 2' };
    const ep3Legacy = { id: 'ep::naruto::3::sub', downloadedAt: 3000, title: 'Ep 3' };

    // Case 1: IDB wiped after crash (`idbRecords` empty), Vault still has ep1 and ep2
    const crashRecovery = reconcileCatalogWithVault([], [ep1, ep2]);
    assert.deepEqual(
      crashRecovery.merged.map((e) => e.id),
      [ep2.id, ep1.id]
    );
    assert.deepEqual(
      crashRecovery.missingFromIdb.map((e) => e.id),
      [ep1.id, ep2.id]
    );
    assert.equal(crashRecovery.missingFromVault.length, 0);

    // Case 2: Legacy episode downloaded before Vault existed backs up automatically
    const legacyBackup = reconcileCatalogWithVault([ep1, ep3Legacy], [ep1]);
    assert.deepEqual(
      legacyBackup.merged.map((e) => e.id),
      [ep3Legacy.id, ep1.id]
    );
    assert.equal(legacyBackup.missingFromIdb.length, 0);
    assert.deepEqual(
      legacyBackup.missingFromVault.map((e) => e.id),
      [ep3Legacy.id]
    );
  });
});

