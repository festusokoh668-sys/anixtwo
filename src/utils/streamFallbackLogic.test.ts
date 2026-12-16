import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPausedDeploymentResponse,
  resolveStreamApiOrigins,
  resolveStreamFailureMessage,
} from './streamFallbackLogic.ts';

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

  it('returns clear paused-hosting error message when sawPausedHost is true', () => {
    const pausedMsg = resolveStreamFailureMessage({ sawPausedHost: true });
    assert.match(pausedMsg, /HTTP 402/);
    const genericMsg = resolveStreamFailureMessage({ sawPausedHost: false });
    assert.equal(genericMsg, 'Video playback is temporarily unavailable. Please try again.');
  });
});
