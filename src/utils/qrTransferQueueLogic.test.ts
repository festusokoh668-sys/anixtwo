import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { OfflineEpisodeRecord } from '../lib/offlineDbCore.ts';
import {
  computeBatchSummary,
  computeBufferChecksumHex,
  computeEpisodeIntegrityDigest,
  computeSha256HexFromText,
  computeTransferEtaSeconds,
  createQueueItemsFromEpisodes,
  createQueueItemsFromWire,
  formatEpisodeSubtitle,
  formatQueueStatusLabel,
  formatShareEta,
  generateBatchId,
  generateTransferId,
  hasEnoughDeviceStorageForTransfer,
  MAX_SHARE_ASSET_BYTES,
  MAX_SHARE_EPISODE_ASSETS,
  MAX_SHARE_EPISODE_BYTES,
  MAX_SHARE_QUEUE_BATCH,
  resetFailedQueueItems,
  sanitizeTransferEpisodeRecord,
  serializeQueueItemsForWire,
  updateQueueItem,
  updateQueueItemByEpisodeId,
  validateIncomingBinaryFrameBounds,
  validateTransferMetaBounds,
} from './qrTransferQueueLogic.ts';

function makeEpisode(overrides?: Partial<OfflineEpisodeRecord>): OfflineEpisodeRecord {
  return {
    id: 'frieren__ep-1__sub',
    animeId: 'frieren',
    animeSlug: 'frieren',
    animeTitle: "Frieren: Beyond Journey's End",
    posterImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx154587.jpg',
    episodeId: 'ep-1',
    seasonNumber: 1,
    episodeNumber: 1,
    episodeTitle: "The Journey's End",
    audioTrack: 'sub',
    quality: '1080p',
    isHls: true,
    segmentCount: 12,
    totalBytes: 12_000_000,
    subtitles: [],
    downloadedAt: 1_700_000_000_000,
    status: 'complete',
    ...overrides,
  };
}

describe('qrTransferQueueLogic', () => {
  it('generates distinct batch and transfer IDs and formats episode subtitles', () => {
    const b1 = generateBatchId();
    const b2 = generateBatchId();
    assert.ok(b1.startsWith('batch-'));
    assert.ok(b2.startsWith('batch-'));

    const t1 = generateTransferId(0);
    const t2 = generateTransferId(1);
    assert.ok(t1.startsWith('tx-'));
    assert.notEqual(t1, t2);

    assert.equal(
      formatEpisodeSubtitle({ seasonNumber: 1, episodeNumber: 3, episodeTitle: 'Episode 3' }),
      'S1 · Ep 3'
    );
    assert.equal(
      formatEpisodeSubtitle({ seasonNumber: 2, episodeNumber: 7, episodeTitle: 'Aurora' }),
      'S2 · Ep 7 — Aurora'
    );
  });

  it('deduplicates, caps batches, and round-trips queue items via wire serialization', () => {
    const ep1 = makeEpisode();
    const ep2 = makeEpisode({
      id: 'frieren__ep-2__dub',
      episodeId: 'ep-2',
      episodeNumber: 2,
      episodeTitle: 'Episode 2',
      audioTrack: 'dub',
      totalBytes: 18_000_000,
    });
    const queue = createQueueItemsFromEpisodes([ep1, ep1, ep2], 'sender');
    assert.equal(queue.length, 2);
    assert.equal(queue[0].status, 'waiting');
    assert.equal(queue[1].audioTrack, 'dub');

    const wire = serializeQueueItemsForWire(queue);
    const restored = createQueueItemsFromWire(wire);
    assert.equal(restored.length, 2);
    assert.equal(restored[0].episodeId, ep1.id);
    assert.equal(restored[1].episodeId, ep2.id);

    const overflow = Array.from({ length: MAX_SHARE_QUEUE_BATCH + 15 }, (_, idx) =>
      makeEpisode({ id: `ep-${idx}`, episodeId: `ep-${idx}`, episodeNumber: idx + 1 })
    );
    assert.equal(createQueueItemsFromEpisodes(overflow).length, MAX_SHARE_QUEUE_BATCH);
  });

  it('updates queue items cleanly and resets failed items with incremented retry counts', () => {
    const ep1 = makeEpisode();
    const ep2 = makeEpisode({ id: 'ep-2', episodeId: 'ep-2', episodeNumber: 2 });
    let items = createQueueItemsFromEpisodes([ep1, ep2]);

    items = updateQueueItem(items, items[0].transferId, {
      status: 'completed',
      percent: 100,
      transferredBytes: ep1.totalBytes,
      skippedDuplicate: true,
    });
    items = updateQueueItemByEpisodeId(items, 'ep-2', {
      status: 'failed',
      errorMessage: 'Network drop',
    });

    assert.equal(formatQueueStatusLabel(items[0].status, items[0].skippedDuplicate), 'Skipped (Already Saved)');
    assert.equal(formatQueueStatusLabel(items[1].status), 'Failed');

    const { updatedItems, retryTransferIds } = resetFailedQueueItems(items);
    assert.deepEqual(retryTransferIds, [items[1].transferId]);
    assert.equal(updatedItems[0].status, 'completed');
    assert.equal(updatedItems[1].status, 'waiting');
    assert.equal(updatedItems[1].retryCount, 1);
    assert.equal(updatedItems[1].errorMessage, undefined);
  });

  it('computes batch summary, active index, speed, and formatted ETA accurately', () => {
    const ep1 = makeEpisode({ totalBytes: 10_000_000 });
    const ep2 = makeEpisode({ id: 'ep-2', episodeId: 'ep-2', episodeNumber: 2, totalBytes: 20_000_000 });
    let items = createQueueItemsFromEpisodes([ep1, ep2]);

    items = updateQueueItem(items, items[0].transferId, {
      status: 'completed',
      percent: 100,
      transferredBytes: 10_000_000,
    });
    items = updateQueueItem(items, items[1].transferId, {
      status: 'sending',
      percent: 50,
      transferredBytes: 10_000_000,
      speedBytesPerSec: 2_000_000,
    });

    const summary = computeBatchSummary('batch-1', items, false);
    assert.equal(summary.totalCount, 2);
    assert.equal(summary.completedCount, 1);
    assert.equal(summary.failedCount, 0);
    assert.equal(summary.activeIndex, 1);
    assert.equal(summary.totalBytes, 30_000_000);
    assert.equal(summary.transferredBytes, 20_000_000);
    assert.equal(summary.overallPercent, 67);
    assert.equal(summary.etaSeconds, 5);
    assert.equal(formatShareEta(summary.etaSeconds), '5s left');
    assert.equal(formatShareEta(125), '2m 5s left');
    assert.equal(formatShareEta(3720), '1h 2m left');
    assert.equal(computeTransferEtaSeconds(1000, 500), null); // Below 1 KB/s floor

    const pausedSummary = computeBatchSummary('batch-1', items, true);
    assert.equal(pausedSummary.isPaused, true);
    assert.equal(pausedSummary.etaSeconds, null);
  });

  it('computes deterministic buffer checksums and order-independent SHA-256 episode digests', async () => {
    const seg0 = new Uint8Array([1, 2, 3, 4, 5]);
    const seg1 = new Uint8Array([10, 20, 30, 40]);
    const sum0 = computeBufferChecksumHex(seg0);
    const sum1 = computeBufferChecksumHex(seg1);
    assert.equal(sum0, computeBufferChecksumHex(seg0.buffer));
    assert.notEqual(sum0, sum1);

    const textHash = await computeSha256HexFromText('sora-integrity-check');
    assert.ok(textHash.startsWith('sha256:') || textHash.startsWith('fnv:'));

    const digestForward = await computeEpisodeIntegrityDigest([
      { kind: 'key', index: 0, checksum: sum0 },
      { kind: 'seg', index: 0, checksum: sum1 },
    ]);
    const digestReordered = await computeEpisodeIntegrityDigest([
      { kind: 'seg', index: 0, checksum: sum1 },
      { kind: 'key', index: 0, checksum: sum0 },
    ]);
    assert.equal(digestForward, digestReordered);

    const digestCorrupted = await computeEpisodeIntegrityDigest([
      { kind: 'key', index: 0, checksum: computeBufferChecksumHex(new Uint8Array([1, 2, 3, 4, 9])) },
      { kind: 'seg', index: 0, checksum: sum1 },
    ]);
    assert.notEqual(digestForward, digestCorrupted);
  });

  it('sanitizes incoming episode records and rejects path traversal or malformed payloads', () => {
    assert.equal(sanitizeTransferEpisodeRecord(null), null);
    assert.equal(sanitizeTransferEpisodeRecord([]), null);
    assert.equal(
      sanitizeTransferEpisodeRecord({
        id: '../etc/passwd',
        animeSlug: 'bad',
        episodeId: 'ep-1',
        animeTitle: 'Bad',
      }),
      null
    );
    assert.equal(
      sanitizeTransferEpisodeRecord({
        id: 'ok/slash',
        animeSlug: 'bad',
        episodeId: 'ep-1',
        animeTitle: 'Bad',
      }),
      null
    );

    const sanitized = sanitizeTransferEpisodeRecord({
      id: 'frieren__ep-1__sub',
      animeSlug: 'frieren',
      episodeId: 'ep-1',
      animeTitle: 'Frieren',
      seasonNumber: 999,
      episodeNumber: -5,
      audioTrack: 'dub',
      segmentCount: MAX_SHARE_EPISODE_ASSETS + 50,
      totalBytes: MAX_SHARE_EPISODE_BYTES + 1024,
      subtitles: [{ lang: 'English', vttText: 'WEBVTT\n' }, { invalid: true }],
    });
    assert.ok(sanitized);
    assert.equal(sanitized.seasonNumber, 200);
    assert.equal(sanitized.episodeNumber, 1);
    assert.equal(sanitized.audioTrack, 'dub');
    assert.equal(sanitized.segmentCount, MAX_SHARE_EPISODE_ASSETS);
    assert.equal(sanitized.totalBytes, MAX_SHARE_EPISODE_BYTES);
    assert.equal(sanitized.subtitles.length, 1);
    assert.equal(sanitized.status, 'complete');
  });

  it('enforces transfer metadata, incoming binary frame, and device storage bounds', () => {
    assert.equal(validateTransferMetaBounds({ totalBytes: 1024, totalAssets: 4 }).ok, true);
    assert.equal(validateTransferMetaBounds({ totalBytes: 0, totalAssets: 1 }).ok, false);
    assert.equal(
      validateTransferMetaBounds({ totalBytes: MAX_SHARE_EPISODE_BYTES + 1, totalAssets: 1 }).ok,
      false
    );
    assert.equal(
      validateTransferMetaBounds({ totalBytes: 1024, totalAssets: MAX_SHARE_EPISODE_ASSETS + 1 }).ok,
      false
    );

    const validFrame = {
      kind: 'seg' as const,
      index: 0,
      offset: 0,
      totalLength: 4096,
      payload: new Uint8Array(1024),
    };
    assert.equal(validateIncomingBinaryFrameBounds(validFrame, 4096).ok, true);
    assert.equal(validateIncomingBinaryFrameBounds(validFrame, 2048).ok, false);
    assert.equal(
      validateIncomingBinaryFrameBounds({ ...validFrame, offset: 3500 }, 4096).ok,
      false
    );
    assert.equal(
      validateIncomingBinaryFrameBounds({
        ...validFrame,
        totalLength: MAX_SHARE_ASSET_BYTES + 1,
      }).ok,
      false
    );

    assert.equal(
      hasEnoughDeviceStorageForTransfer({
        requiredBytes: 10_000_000,
        quotaBytes: 500_000_000,
        usageBytes: 100_000_000,
      }).ok,
      true
    );
    const lowDisk = hasEnoughDeviceStorageForTransfer({
      requiredBytes: 50_000_000,
      quotaBytes: 100_000_000,
      usageBytes: 90_000_000,
    });
    assert.equal(lowDisk.ok, false);
  });
});
