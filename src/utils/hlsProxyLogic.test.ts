import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertSafeRemoteUrl,
  inferContentType,
  isM3u8Manifest,
  isPrivateOrReservedIp,
  resolveSafeImageContentType,
  rewriteM3u8Manifest,
} from './hlsProxyLogic.ts';
import {
  appendMasterAudioTypeParam,
  isEnglishAudioMediaLine,
  isJapaneseAudioMediaLine,
  normalizeTitleForMatch,
  scoreTitleMatch,
} from './streamExtractor.ts';
import {
  buildSearchQueries,
  decodeLiveChapterId,
  encodeLiveChapterId,
  parseChapterNumber,
} from './mangaExtractor.ts';

test('isPrivateOrReservedIp rejects loopback, private, link-local, and metadata IPs', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.12.4'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fd12:3456:789a::1'), true);

  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
  assert.equal(isPrivateOrReservedIp('104.26.10.233'), false);
});

test('assertSafeRemoteUrl rejects non-HTTP schemes, credentials, localhost, and private IPs', async () => {
  await assert.rejects(() => assertSafeRemoteUrl('file:///etc/passwd'));
  await assert.rejects(() => assertSafeRemoteUrl('http://user:pass@example.com/a.m3u8'));
  await assert.rejects(() => assertSafeRemoteUrl('http://localhost:3000/a.m3u8'));
  await assert.rejects(() => assertSafeRemoteUrl('http://127.0.0.1/a.m3u8'));
  await assert.rejects(() => assertSafeRemoteUrl('http://169.254.169.254/latest/meta-data/'));
});

test('rewriteM3u8Manifest rewrites relative segments, nested playlists, and tag URI attributes', () => {
  const sampleManifest = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080',
    '1080p/index.m3u8',
    '#EXTINF:6.000,',
    'seg-001.ts',
    '#EXTINF:6.000,',
    'https://cdn.example.net/media/seg-002.ts',
  ].join('\n');

  const rewritten = rewriteM3u8Manifest(
    sampleManifest,
    'https://origin.example.com/hls/master.m3u8',
    'https://provider.example.org/'
  );

  assert.match(
    rewritten,
    /URI="\/api\/proxy\?url=https%3A%2F%2Forigin\.example\.com%2Fhls%2Fkeys%2Fenc\.key&referer=https%3A%2F%2Fprovider\.example\.org%2F"/
  );
  assert.match(
    rewritten,
    /^\/api\/proxy\?url=https%3A%2F%2Forigin\.example\.com%2Fhls%2F1080p%2Findex\.m3u8&referer=https%3A%2F%2Fprovider\.example\.org%2F$/m
  );
  assert.match(
    rewritten,
    /^\/api\/proxy\?url=https%3A%2F%2Forigin\.example\.com%2Fhls%2Fseg-001\.ts&referer=https%3A%2F%2Fprovider\.example\.org%2F$/m
  );
  assert.match(
    rewritten,
    /^\/api\/proxy\?url=https%3A%2F%2Fcdn\.example\.net%2Fmedia%2Fseg-002\.ts&referer=https%3A%2F%2Fprovider\.example\.org%2F$/m
  );

  assert.equal(
    isM3u8Manifest('https://cdn.example.com/stream?token=123', 'application/octet-stream', '  \n#EXTM3U\n#EXT-X-TARGETDURATION:6'),
    true
  );
  const extless = rewriteM3u8Manifest(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720\nvariant?token=abc',
    'https://cdn.example.com/hls/master?id=42',
    'https://provider.example.org/'
  );
  assert.match(
    extless,
    /^\/api\/proxy\?url=https%3A%2F%2Fcdn\.example\.com%2Fhls%2Fvariant%3Ftoken%3Dabc&referer=https%3A%2F%2Fprovider\.example\.org%2F$/m
  );
});

test('rewriteM3u8Manifest isolates requested Sub or Dub audio track in multi-audio master playlists', () => {
  const multiAudioManifest = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="Italian",DEFAULT=NO,AUTOSELECT=NO,LANGUAGE="it",URI="audio/it/index.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="Japanese",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="ja",URI="audio/ja/index.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",DEFAULT=NO,AUTOSELECT=NO,LANGUAGE="en",URI="audio/en/index.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,AUDIO="aac"',
    'index-f1.m3u8',
  ].join('\n');

  const dubPlaylist = rewriteM3u8Manifest(
    multiAudioManifest,
    'https://cdn.example.com/anime/master.m3u8',
    'https://megaplay.buzz/',
    'dub'
  );
  assert.doesNotMatch(dubPlaylist, /NAME="Japanese"/);
  assert.doesNotMatch(dubPlaylist, /NAME="Italian"/);
  assert.match(dubPlaylist, /NAME="English",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en"/);
  assert.match(dubPlaylist, /audio%2Fen%2Findex\.m3u8&referer=https%3A%2F%2Fmegaplay\.buzz%2F&audio=dub/);

  const subPlaylist = rewriteM3u8Manifest(
    multiAudioManifest,
    'https://cdn.example.com/anime/master.m3u8',
    'https://megaplay.buzz/',
    'sub'
  );
  assert.doesNotMatch(subPlaylist, /NAME="English"/);
  assert.doesNotMatch(subPlaylist, /NAME="Italian"/);
  assert.match(subPlaylist, /NAME="Japanese",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="ja"/);
  assert.match(subPlaylist, /audio%2Fja%2Findex\.m3u8&referer=https%3A%2F%2Fmegaplay\.buzz%2F&audio=sub/);
});

test('appendMasterAudioTypeParam and audio media helpers strictly enforce sub vs dub params', () => {
  assert.equal(
    appendMasterAudioTypeParam('https://cdn.example.com/ep1/master.m3u8?token=abc&t=sub', 'dub'),
    'https://cdn.example.com/ep1/master.m3u8?token=abc&t=dub'
  );
  assert.equal(
    appendMasterAudioTypeParam('https://cdn.example.com/ep1/master.m3u8?token=abc&t=dub', 'sub'),
    'https://cdn.example.com/ep1/master.m3u8?token=abc&t=sub'
  );
  assert.equal(
    isEnglishAudioMediaLine('#EXT-X-MEDIA:TYPE=AUDIO,NAME="English",LANGUAGE="en",URI="audio/en/index.m3u8"'),
    true
  );
  assert.equal(
    isEnglishAudioMediaLine('#EXT-X-MEDIA:TYPE=AUDIO,NAME="Japanese",LANGUAGE="ja",URI="audio/ja/index.m3u8"'),
    false
  );
  assert.equal(
    isJapaneseAudioMediaLine('#EXT-X-MEDIA:TYPE=AUDIO,NAME="Japanese",LANGUAGE="ja",URI="audio/ja/index.m3u8"'),
    true
  );
});

test('inferContentType serves disguised HLS binary segments as application/octet-stream', () => {
  assert.equal(
    inferContentType('https://cdn.example.com/seg-f1-00000.jpg?token=abc', 'image/jpeg'),
    'application/octet-stream'
  );
  assert.equal(
    inferContentType('https://cdn.example.com/seg-f1-00001.html', 'text/html; charset=utf-8'),
    'application/octet-stream'
  );
  assert.equal(
    inferContentType('https://cdn.example.com/seg-f1-00002.js', 'application/javascript'),
    'application/octet-stream'
  );
  assert.equal(
    inferContentType('https://cdn.example.com/seg-f1-00003.txt?mod=1', 'text/plain'),
    'application/octet-stream'
  );
  assert.equal(
    inferContentType('https://cdn.example.com/seg-f1-00004.ico', 'image/x-icon'),
    'application/octet-stream'
  );
  assert.equal(
    inferContentType('https://cdn.example.com/subs/en.vtt', 'text/plain'),
    'text/vtt; charset=utf-8'
  );
});

test('resolveSafeImageContentType permits raster manga images and rejects SVG/HTML', () => {
  assert.equal(resolveSafeImageContentType('https://cdn.example.com/1.png', 'image/png'), 'image/png');
  assert.equal(resolveSafeImageContentType('https://cdn.example.com/1.jpg', 'image/jpeg; charset=binary'), 'image/jpeg');
  assert.equal(resolveSafeImageContentType('https://cdn.example.com/1.webp', 'application/octet-stream'), 'image/webp');
  assert.equal(resolveSafeImageContentType('https://cdn.example.com/x.svg', 'image/svg+xml'), null);
  assert.equal(resolveSafeImageContentType('https://cdn.example.com/x.html', 'text/html'), null);
});

test('mangaExtractor validates chapter IDs, parses chapter numbers, and builds clean queries', () => {
  const wcEncoded = encodeLiveChapterId('weebcentral', '01J76XYYR7VK2XCSHBZT8BZ4C2');
  assert.deepEqual(decodeLiveChapterId(wcEncoded), {
    provider: 'weebcentral',
    providerChapterId: '01J76XYYR7VK2XCSHBZT8BZ4C2',
  });
  assert.equal(decodeLiveChapterId('live-wc-../../etc/passwd'), null);
  assert.equal(parseChapterNumber('Chapter 104.5'), 104.5);
  assert.deepEqual(buildSearchQueries("Frieren: Beyond Journey's End", 'Sousou no Frieren'), [
    'Frieren Beyond Journeys End',
    'Frieren',
    'Sousou no Frieren',
  ]);
});

test('normalizeTitleForMatch and scoreTitleMatch accurately rank closest anime titles', () => {
  assert.equal(normalizeTitleForMatch('Solo Leveling (TV)'), 'solo leveling');
  assert.equal(scoreTitleMatch('Solo Leveling', 'Solo Leveling'), 1.0);
  assert.ok(
    scoreTitleMatch('Jujutsu Kaisen', { romaji: 'Jujutsu Kaisen', english: 'Jujutsu Kaisen' }) >
      scoreTitleMatch('Jujutsu Kaisen', 'Jujutsu Kaisen 0 Movie')
  );
});
