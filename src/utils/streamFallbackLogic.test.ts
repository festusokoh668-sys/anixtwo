import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyStreamHttpError,
  extractStreamHost,
  isNonRetryableStreamHttpStatus,
  isPausedDeploymentResponse,
  resolveStreamApiOrigins,
  resolveStreamFailureMessage,
} from './streamFallbackLogic.ts';
import { matchesExcludedEmbedOrigin, type StreamProviderId } from './streamExtractor.ts';

describe('streamFallbackLogic', () => {
  it('orders same-origin first followed by distinct public fallback origins', () => {
    const origins = resolveStreamApiOrigins(
      'https://sora-two.vercel.app',
      'https://ais-dev-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app'
    );
    assert.deepEqual(origins, [
      '',
      'https://ais-pre-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
    ]);
  });

  it('deduplicates when already running on the public fallback origin', () => {
    const origins = resolveStreamApiOrigins(
      'https://ais-pre-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
      'https://ais-pre-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app'
    );
    assert.deepEqual(origins, ['']);
  });

  it('detects HTTP 402 and paused deployment HTML responses accurately', () => {
    assert.equal(isPausedDeploymentResponse(402, ''), true);
    assert.equal(
      isPausedDeploymentResponse(503, '<html><body>This deployment is temporarily paused</body></html>'),
      true
    );
    assert.equal(isPausedDeploymentResponse(404, '{"error":"No stream"}'), false);
  });

  it('classifies HTTP 504 timeout, 500 server error, and API error messages cleanly', () => {
    const paused = classifyStreamHttpError(402, 'paused');
    assert.equal(paused.isPaused, true);
    assert.match(paused.message, /HTTP 402/);

    const timeout = classifyStreamHttpError(504, 'FUNCTION_INVOCATION_TIMEOUT');
    assert.equal(timeout.isPaused, false);
    assert.match(timeout.message, /HTTP 504/);

    const serverErr = classifyStreamHttpError(500, 'Internal error');
    assert.equal(serverErr.isPaused, false);
    assert.match(serverErr.message, /HTTP 500/);

    const apiMsg = classifyStreamHttpError(404, '{"error":"No stream"}', 'Episode 1 not found');
    assert.equal(apiMsg.message, 'Episode 1 not found');
  });

  it('extracts normalized CDN hostnames for deduplicated failover', () => {
    assert.equal(
      extractStreamHost('https://fetch1.nexabloom.top/anime/abc/master.m3u8?token=123'),
      'fetch1.nexabloom.top'
    );
    assert.equal(extractStreamHost('not-a-url'), '');
  });

  it('detects excluded embed hosts during template provider failover', () => {
    const excluded = new Set<StreamProviderId>(['megaplay']);
    assert.equal(
      matchesExcludedEmbedOrigin('https://megaplay.buzz/stream/s-2/2142/sub', excluded),
      true
    );
    assert.equal(
      matchesExcludedEmbedOrigin('https://vidtube.site/stream/s-2/2142/sub', excluded),
      false
    );
  });

  it('returns clear paused-hosting error message when sawPausedHost is true', () => {
    const pausedMsg = resolveStreamFailureMessage({ sawPausedHost: true });
    assert.match(pausedMsg, /HTTP 402/);
    const genericMsg = resolveStreamFailureMessage({ sawPausedHost: false });
    assert.equal(genericMsg, 'Video playback is temporarily unavailable. Please try again.');
  });

  it('detects HTML SPA fallback responses separately so missing serverless backends are clearly reported', () => {
    const htmlErr = classifyStreamHttpError(
      200,
      '<!doctype html><html><body>SPA</body></html>',
      undefined,
      'text/html; charset=utf-8'
    );
    assert.equal(htmlErr.isPaused, false);
    assert.equal(htmlErr.isMissingBackend, true);

    const resolved = resolveStreamFailureMessage({
      sawPausedHost: false,
      sawMissingBackend: true,
    });
    assert.match(resolved, /backend functions enabled/i);
  });

  it('flags non-retryable upstream HTTP statuses for immediate failover', () => {
    for (const code of [401, 403, 404, 410, 415]) {
      assert.equal(isNonRetryableStreamHttpStatus(code), true);
    }
    for (const code of [0, 200, 408, 429, 500, 502, 503, 504]) {
      assert.equal(isNonRetryableStreamHttpStatus(code), false);
    }
  });
});
