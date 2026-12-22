import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_PRIORITY,
  isValidM3u8ManifestResponse,
  matchesExcludedEmbedOrigin,
  orderEmbedCandidatesByReliability,
  type StreamProviderId,
} from './streamExtractor.ts';

describe('streamExtractor', () => {
  it('prioritizes vidtube ahead of megaplay in PROVIDER_PRIORITY', () => {
    const vidtubeIdx = PROVIDER_PRIORITY.indexOf('vidtube');
    const megaplayIdx = PROVIDER_PRIORITY.indexOf('megaplay');
    assert.notEqual(vidtubeIdx, -1);
    assert.notEqual(megaplayIdx, -1);
    assert.ok(vidtubeIdx < megaplayIdx);
  });

  it('validates #EXTM3U playlist responses and rejects HTTP 403 or Cloudflare HTML challenges', () => {
    assert.equal(
      isValidM3u8ManifestResponse(200, '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nv.m3u8'),
      true
    );
    assert.equal(isValidM3u8ManifestResponse(200, '\n  #EXTM3U\n#EXT-X-TARGETDURATION:6'), true);
    assert.equal(
      isValidM3u8ManifestResponse(403, '#EXTM3U\nfake'),
      false
    );
    assert.equal(
      isValidM3u8ManifestResponse(200, '<!DOCTYPE html><html><body>Just a moment...</body></html>'),
      false
    );
    assert.equal(isValidM3u8ManifestResponse(403, '<!DOCTYPE html><html>Forbidden</html>'), false);
    assert.equal(isValidM3u8ManifestResponse(200, ''), false);
  });

  it('orders vidtube embed candidates ahead of other hosts and pushes megaplay last stably', () => {
    const ordered = orderEmbedCandidatesByReliability([
      { url: 'https://megaplay.buzz/stream/s-2/101/sub', id: 1 },
      { url: 'https://other.example/embed/101', id: 2 },
      { url: 'https://vidtube.site/stream/s-2/101/sub', id: 3 },
      { url: 'https://another.example/embed/101', id: 4 },
    ]);
    assert.deepEqual(
      ordered.map((c) => c.id),
      [3, 2, 4, 1]
    );
  });

  it('matches excluded embed origins accurately', () => {
    const excluded = new Set<StreamProviderId>(['megaplay']);
    assert.equal(matchesExcludedEmbedOrigin('https://megaplay.buzz/stream/s-2/1/sub', excluded), true);
    assert.equal(matchesExcludedEmbedOrigin('https://vidtube.site/stream/s-2/1/sub', excluded), false);
  });
});
