import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GUEST_WATCH_CUTOFF_SECONDS,
  IDB_MANIFEST_URI,
  NOVEL_BATCH_SIZE,
  buildMangaPageStorageKey,
  buildNovelBatchDownloadKey,
  buildNovelChapterBatches,
  buildOfflineChapterKey,
  buildOfflineEpisodeKey,
  buildOfflineNovelChapterKey,
  buildSegmentStorageKey,
  ensureProxiedMediaUrl,
  formatOfflineBytes,
  isGuestChapterAllowedOnline,
  isMasterHlsPlaylist,
  parseIdbMediaUri,
  parseMasterHlsVariants,
  pickPreferredMasterVariant,
  rewriteMediaPlaylistForOffline,
  shouldRequireGuestWatchSignIn,
  unwrapProxyTargetUrl,
} from './offlineManifestLogic';

describe('offlineManifestLogic', () => {
  it('builds deterministic IndexedDB storage keys for episodes, segments, manga chapters, and novel chapters', () => {
    const epKey = buildOfflineEpisodeKey('frieren', 'frieren-s1-ep1', 'sub');
    assert.equal(epKey, 'ep::frieren::frieren-s1-ep1::sub');
    assert.equal(buildSegmentStorageKey(epKey, 'seg', 4), 'ep::frieren::frieren-s1-ep1::sub::seg::4');

    const chKey = buildOfflineChapterKey('berserk', 'ch-1');
    assert.equal(chKey, 'ch::berserk::ch-1');
    assert.equal(buildMangaPageStorageKey(chKey, 12), 'ch::berserk::ch-1::page::12');

    assert.equal(buildOfflineNovelChapterKey('shadow-slave', 'ch-42'), 'novel::shadow-slave::ch-42');
    assert.equal(buildNovelBatchDownloadKey('shadow-slave', 1), 'novel_batch::shadow-slave::1');
  });

  it('groups novel chapters into deterministic 100-chapter download batches', () => {
    assert.equal(NOVEL_BATCH_SIZE, 100);
    const chapters = Array.from({ length: 250 }, (_, idx) => ({
      id: `ch-${250 - idx}`,
      number: 250 - idx,
    }));
    const batches = buildNovelChapterBatches(chapters, 100);
    assert.equal(batches.length, 3);
    assert.equal(batches[0].label, 'Ch. 1–100');
    assert.equal(batches[0].chapters.length, 100);
    assert.equal(batches[1].label, 'Ch. 101–200');
    assert.equal(batches[1].chapters.length, 100);
    assert.equal(batches[2].label, 'Ch. 201–250');
    assert.equal(batches[2].chapters.length, 50);
  });

  it('enforces the 5-minute guest video sign-in gate only for online non-saved playback', () => {
    assert.equal(GUEST_WATCH_CUTOFF_SECONDS, 300);

    // Before 5 minutes -> allowed
    assert.equal(
      shouldRequireGuestWatchSignIn({
        isAuthenticated: false,
        isOnline: true,
        isPlayingSavedOffline: false,
        currentTimeSeconds: 299.5,
      }),
      false
    );

    // At 5 minutes online as guest -> require sign in
    assert.equal(
      shouldRequireGuestWatchSignIn({
        isAuthenticated: false,
        isOnline: true,
        isPlayingSavedOffline: false,
        currentTimeSeconds: 300,
      }),
      true
    );

    // Signed-in users never hit guest gate
    assert.equal(
      shouldRequireGuestWatchSignIn({
        isAuthenticated: true,
        isOnline: true,
        isPlayingSavedOffline: false,
        currentTimeSeconds: 900,
      }),
      false
    );

    // Offline / saved offline video works without signing in
    assert.equal(
      shouldRequireGuestWatchSignIn({
        isAuthenticated: false,
        isOnline: false,
        isPlayingSavedOffline: true,
        currentTimeSeconds: 900,
      }),
      false
    );
    assert.equal(
      shouldRequireGuestWatchSignIn({
        isAuthenticated: false,
        isOnline: true,
        isPlayingSavedOffline: true,
        currentTimeSeconds: 900,
      }),
      false
    );
  });

  it('enforces the Chapter-1 online limit for guests while permitting saved offline chapters without sign-in', () => {
    assert.equal(
      isGuestChapterAllowedOnline({
        isAuthenticated: false,
        isOnline: true,
        isSavedOffline: false,
        chapterNumber: 1,
      }),
      true
    );
    assert.equal(
      isGuestChapterAllowedOnline({
        isAuthenticated: false,
        isOnline: true,
        isSavedOffline: false,
        chapterNumber: 2,
      }),
      false
    );
    assert.equal(
      isGuestChapterAllowedOnline({
        isAuthenticated: true,
        isOnline: true,
        isSavedOffline: false,
        chapterNumber: 120,
      }),
      true
    );
    assert.equal(
      isGuestChapterAllowedOnline({
        isAuthenticated: false,
        isOnline: false,
        isSavedOffline: true,
        chapterNumber: 75,
      }),
      true
    );
  });

  it('parses master HLS playlists and selects the preferred quality variant', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2F1080.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2F720.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2F480.m3u8',
    ].join('\n');

    assert.equal(isMasterHlsPlaylist(master), true);
    const variants = parseMasterHlsVariants(master);
    assert.equal(variants.length, 3);

    const picked720 = pickPreferredMasterVariant(variants, '720p');
    assert.equal(picked720?.height, 720);

    const picked1080 = pickPreferredMasterVariant(variants, '1080p');
    assert.equal(picked1080?.height, 1080);
  });

  it('rewrites media HLS playlists including AES-128 keys, init maps, and segments to twintails-idb:// URIs', () => {
    const media = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-KEY:METHOD=AES-128,URI="/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fenc.key"',
      '#EXT-X-MAP:URI="/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Finit.mp4"',
      '#EXTINF:6.000,',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fseg0.ts',
      '#EXTINF:6.000,',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fseg1.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const extracted = rewriteMediaPlaylistForOffline(media);
    assert.equal(extracted.keyUrls.length, 1);
    assert.equal(extracted.mapUrls.length, 1);
    assert.equal(extracted.segmentUrls.length, 2);
    assert.ok(extracted.offlineManifest.includes('URI="twintails-idb://key/0"'));
    assert.ok(extracted.offlineManifest.includes('URI="twintails-idb://map/0"'));
    assert.ok(extracted.offlineManifest.includes('twintails-idb://seg/0'));
    assert.ok(extracted.offlineManifest.includes('twintails-idb://seg/1'));
  });

  it('parses twintails-idb:// URIs cleanly', () => {
    assert.deepEqual(parseIdbMediaUri(IDB_MANIFEST_URI), { kind: 'manifest', index: 0 });
    assert.deepEqual(parseIdbMediaUri('twintails-idb://seg/15'), { kind: 'seg', index: 15 });
    assert.deepEqual(parseIdbMediaUri('twintails-idb://key/0'), { kind: 'key', index: 0 });
    assert.deepEqual(parseIdbMediaUri('twintails-idb://map/2'), { kind: 'map', index: 2 });
    assert.equal(parseIdbMediaUri('https://example.com/seg.ts'), null);
  });

  it('unwraps and ensures proxied media URLs while resolving relative playlist entries against proxy bases', () => {
    const target = 'https://cdn.example.com/hls/720p/index.m3u8';
    const proxied = ensureProxiedMediaUrl(target, 'https://embed.example.com/');
    assert.equal(
      proxied,
      `/api/proxy?url=${encodeURIComponent(target)}&referer=${encodeURIComponent('https://embed.example.com/')}`
    );
    assert.equal(unwrapProxyTargetUrl(proxied), target);
    assert.equal(ensureProxiedMediaUrl(proxied), proxied);
    assert.equal(ensureProxiedMediaUrl('twintails-idb://seg/0'), 'twintails-idb://seg/0');

    const unproxiedMedia = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="../keys/enc.key"',
      '#EXTINF:6.0,',
      'seg-0.ts',
    ].join('\n');
    const resolved = rewriteMediaPlaylistForOffline(unproxiedMedia, proxied);
    assert.deepEqual(resolved.keyUrls, ['https://cdn.example.com/hls/keys/enc.key']);
    assert.deepEqual(resolved.segmentUrls, ['https://cdn.example.com/hls/720p/seg-0.ts']);
  });

  it('formats byte sizes for human-readable storage display', () => {
    assert.equal(formatOfflineBytes(0), '0 B');
    assert.equal(formatOfflineBytes(512), '512 B');
    assert.equal(formatOfflineBytes(2048), '2.0 KB');
    assert.equal(formatOfflineBytes(5 * 1024 * 1024), '5.0 MB');
    assert.equal(formatOfflineBytes(1.5 * 1024 * 1024 * 1024), '1.50 GB');
  });
});
