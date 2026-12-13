import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEtaSeconds,
  computeNetworkFlowProfile,
  formatEtaDuration,
  resolveNetworkAdaptiveQuality,
  runAdaptiveSegmentPool,
  updateSpeedEwma,
} from './adaptiveNetworkDownloader';

describe('adaptiveNetworkDownloader', () => {
  it('scales segment/episode concurrency and quality strictly with network conditions', () => {
    const offline = computeNetworkFlowProfile({
      connection: { online: false },
    });
    assert.equal(offline.tier, 'offline');
    assert.equal(offline.segmentConcurrency, 0);
    assert.equal(offline.episodeConcurrency, 0);

    const slow2g = computeNetworkFlowProfile({
      connection: { online: true, effectiveType: '2g', downlinkMbps: 0.4 },
    });
    assert.equal(slow2g.tier, 'constrained');
    assert.equal(slow2g.segmentConcurrency, 1);
    assert.equal(slow2g.episodeConcurrency, 1);
    assert.equal(slow2g.recommendedQuality, '360p');

    const saveData = computeNetworkFlowProfile({
      connection: { online: true, effectiveType: '4g', downlinkMbps: 25, saveData: true },
    });
    assert.equal(saveData.tier, 'constrained');
    assert.equal(saveData.segmentConcurrency, 1);
    assert.equal(saveData.recommendedQuality, '360p');

    const mid3g = computeNetworkFlowProfile({
      connection: { online: true, effectiveType: '3g', downlinkMbps: 1.6 },
    });
    assert.equal(mid3g.tier, 'moderate');
    assert.equal(mid3g.segmentConcurrency, 2);
    assert.equal(mid3g.episodeConcurrency, 1);
    assert.equal(mid3g.recommendedQuality, '480p');

    const fast4g = computeNetworkFlowProfile({
      connection: { online: true, effectiveType: '4g', downlinkMbps: 6 },
    });
    assert.equal(fast4g.tier, 'fast');
    assert.equal(fast4g.segmentConcurrency, 4);
    assert.equal(fast4g.episodeConcurrency, 2);
    assert.equal(fast4g.recommendedQuality, '720p');

    const ultraFiber = computeNetworkFlowProfile({
      observedBytesPerSec: 6 * 1024 * 1024, // 48 Mbps
      connection: { online: true, effectiveType: '4g', downlinkMbps: 35 },
    });
    assert.equal(ultraFiber.tier, 'ultra');
    assert.equal(ultraFiber.segmentConcurrency, 8);
    assert.equal(ultraFiber.episodeConcurrency, 3);
    assert.equal(ultraFiber.recommendedQuality, '1080p');
  });

  it('resolves Auto quality dynamically and computes EWMA throughput + ETA cleanly', () => {
    assert.equal(
      resolveNetworkAdaptiveQuality('auto', undefined, { online: true, downlinkMbps: 10 }),
      '1080p'
    );
    assert.equal(
      resolveNetworkAdaptiveQuality('auto', undefined, { online: true, effectiveType: '3g' }),
      '480p'
    );
    assert.equal(resolveNetworkAdaptiveQuality('720p', undefined, { online: true }), '720p');

    const first = updateSpeedEwma(undefined, 1_000_000, 1000);
    assert.equal(first, 1_000_000);
    const second = updateSpeedEwma(first, 2_000_000, 1000);
    assert.equal(Math.round(second), 1_350_000);

    assert.equal(computeEtaSeconds(10_000_000, 2_000_000), 5);
    assert.equal(formatEtaDuration(45), '45s left');
    assert.equal(formatEtaDuration(135), '2m 15s left');
  });

  it('dynamically adjusts active worker parallelism as network speed changes mid-stream', async () => {
    let simulatedDownlink = 0.5; // Starts constrained (1 worker max)
    let inFlight = 0;
    let peakWhileSlow = 0;
    let peakWhileFast = 0;
    const flushed: number[] = [];

    const result = await runAdaptiveSegmentPool<number>({
      indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      getConnection: () => ({
        online: true,
        effectiveType: simulatedDownlink >= 4 ? '4g' : '2g',
        downlinkMbps: simulatedDownlink,
      }),
      fetchItem: async (segIndex) => {
        inFlight += 1;
        if (simulatedDownlink < 1) {
          peakWhileSlow = Math.max(peakWhileSlow, inFlight);
        } else {
          peakWhileFast = Math.max(peakWhileFast, inFlight);
        }
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;

        if (segIndex === 1) {
          // Network switches from 2G -> fast 4G/Wi-Fi mid-download
          simulatedDownlink = 18;
        }
        return { item: segIndex, byteLength: 100_000 };
      },
      onFlushBatch: async (items) => {
        flushed.push(...items);
      },
    });

    assert.equal(result.completedCount, 10);
    assert.equal(result.totalBytesAdded, 1_000_000);
    assert.equal(peakWhileSlow, 1);
    assert.ok(peakWhileFast >= 2, `Expected fast phase concurrency >= 2, got ${peakWhileFast}`);
    assert.deepEqual([...flushed].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('aligns measured speed to aggregate device throughput and avoids 3G throttling on 1 MB/s links', async () => {
    const oneMbProfile = computeNetworkFlowProfile({
      observedBytesPerSec: 1_048_576, // 1 MB/s (~8.39 Mbps)
      connection: { online: true, effectiveType: '3g', downlinkMbps: 1.5, rttMs: 400 },
    });
    assert.equal(oneMbProfile.tier, 'fast');
    assert.equal(oneMbProfile.segmentConcurrency, 6);

    const poolResult = await runAdaptiveSegmentPool<number>({
      indices: [0, 1, 2, 3, 4, 5],
      getConnection: () => ({ online: true, effectiveType: '4g', downlinkMbps: 10 }),
      fetchItem: async (segIndex) => {
        await new Promise((r) => setTimeout(r, 40));
        return { item: segIndex, byteLength: 250_000 };
      },
      onFlushBatch: async () => {},
    });

    // 6 workers complete 1.5 MB concurrently in ~40ms (~37.5 MB/s aggregate, definitely >> 1 item / 40ms = 6.25 MB/s)
    assert.equal(poolResult.totalBytesAdded, 1_500_000);
    assert.ok(
      poolResult.speedBytesPerSec > 10_000_000,
      `Expected aggregate multi-worker throughput > 10 MB/s, got ${Math.round(poolResult.speedBytesPerSec)}`
    );
  });

  it('enforces dynamic segment worker cap when sharing bandwidth across parallel downloads', async () => {
    let inFlight = 0;
    let peak = 0;

    const result = await runAdaptiveSegmentPool<number>({
      indices: [0, 1, 2, 3, 4, 5],
      getConnection: () => ({ online: true, effectiveType: '4g', downlinkMbps: 30 }),
      getDynamicConcurrencyCap: () => 2,
      fetchItem: async (segIndex) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return { item: segIndex, byteLength: 100_000 };
      },
      onFlushBatch: async () => {},
    });

    assert.equal(result.completedCount, 6);
    assert.equal(peak, 2);
  });
});
