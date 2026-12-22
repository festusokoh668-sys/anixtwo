import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClientStreamCacheKey,
  chooseInstantStartLevel,
  clearClientStreamCache,
  getCachedClientStream,
  invalidateClientStream,
  isConstrainedNetwork,
  isFastNetwork,
  setCachedClientStream,
  type StartLevelOption,
} from './instantPlaybackLogic';

const LEVELS: StartLevelOption[] = [
  { label: '1080p', levelIndex: 0, height: 1080 },
  { label: '720p', levelIndex: 1, height: 720 },
  { label: '480p', levelIndex: 2, height: 480 },
  { label: '360p', levelIndex: 3, height: 360 },
];

describe('instantPlaybackLogic', () => {
  it('classifies network speed hints safely', () => {
    assert.equal(isFastNetwork({ downlink: 10, effectiveType: '4g', rtt: 50 }), true);
    assert.equal(isFastNetwork({ downlink: 4, effectiveType: '4g', rtt: 100 }), true);
    assert.equal(isConstrainedNetwork({ effectiveType: '3g', downlink: 1.5 }), true);
    assert.equal(isConstrainedNetwork({ saveData: true, downlink: 10 }), true);
    assert.equal(isFastNetwork({ saveData: true, downlink: 10 }), false);
  });

  it('chooses instant start level matching user preference or connection speed', () => {
    const explicit = chooseInstantStartLevel(LEVELS, '1080p', { effectiveType: '3g' });
    assert.equal(explicit.levelIndex, 0);
    assert.equal(explicit.locked, true);

    const fastAuto = chooseInstantStartLevel(LEVELS, 'auto', {
      downlink: 12,
      effectiveType: '4g',
      rtt: 40,
    });
    assert.equal(fastAuto.levelIndex, 1); // 720p
    assert.equal(fastAuto.locked, false);
    assert.ok(fastAuto.estimatedBandwidthBps >= 4_000_000);

    const moderateAuto = chooseInstantStartLevel(LEVELS, 'auto', {});
    assert.equal(moderateAuto.levelIndex, 2); // 480p for instant frame 1 then ABR climbs
    assert.equal(moderateAuto.locked, false);

    const slowAuto = chooseInstantStartLevel(LEVELS, 'auto', {
      effectiveType: '3g',
      downlink: 1.2,
    });
    assert.equal(slowAuto.levelIndex, 3); // 360p
    assert.equal(slowAuto.locked, false);
  });

  it('caches, retrieves, and invalidates resolved stream entries', () => {
    clearClientStreamCache();
    const key = buildClientStreamCacheKey({
      title: 'Attack on Titan',
      anilistId: 16498,
      seasonNumber: 1,
      episodeNumber: 1,
      audioTrack: 'sub',
    });
    assert.equal(getCachedClientStream(key), null);

    setCachedClientStream(key, '', { sources: [{ url: 'https://cdn.example/master.m3u8' }] }, 5_000);
    const hit = getCachedClientStream<{ sources: Array<{ url: string }> }>(key);
    assert.ok(hit);
    assert.equal(hit?.apiOrigin, '');
    assert.equal(hit?.data.sources[0].url, 'https://cdn.example/master.m3u8');

    invalidateClientStream(key);
    assert.equal(getCachedClientStream(key), null);
  });
});
