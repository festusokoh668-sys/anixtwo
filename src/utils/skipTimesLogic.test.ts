import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatTimestampMmSs,
  isWithinSkipSegment,
  parseTimestampInput,
  resolveSkipOutroAction,
  shouldShowEndOfSeriesOverlay,
  shouldShowNextEpisodePreview,
  validateSkipSegment,
} from './skipTimesLogic.ts';

describe('skipTimesLogic', () => {
  it('validates realistic intro/outro intervals and rejects unreliable spans', () => {
    const op = validateSkipSegment(85, 175, 1440);
    assert.deepEqual(op, { start: 85, end: 175, duration: 90 });

    // Too short for automatic detection
    assert.equal(validateSkipSegment(10, 15, 1440), null);
    // Inverted range
    assert.equal(validateSkipSegment(120, 90, 1440), null);
    // Custom admin range allows shorter intro
    assert.deepEqual(validateSkipSegment(5, 20, 1440, true), {
      start: 5,
      end: 20,
      duration: 15,
    });
  });

  it('shows Skip Intro / Skip Outro strictly inside their active segment window', () => {
    const intro = { start: 90, end: 180, duration: 90 };
    assert.equal(isWithinSkipSegment(89.9, intro), false);
    assert.equal(isWithinSkipSegment(90, intro), true);
    assert.equal(isWithinSkipSegment(150, intro), true);
    assert.equal(isWithinSkipSegment(179.6, intro), false);
    assert.equal(isWithinSkipSegment(180, intro), false);
    assert.equal(isWithinSkipSegment(100, null), false);
  });

  it('triggers Next Episode preview at outro start or fallback threshold when no outro exists', () => {
    const outro = { start: 1310, end: 1400, duration: 90 };

    // With detected outro
    assert.equal(
      shouldShowNextEpisodePreview({
        currentTime: 1300,
        duration: 1440,
        outro,
        dismissed: false,
        hasNextEpisode: true,
      }),
      false
    );
    assert.equal(
      shouldShowNextEpisodePreview({
        currentTime: 1315,
        duration: 1440,
        outro,
        dismissed: false,
        hasNextEpisode: true,
      }),
      true
    );

    // Respects user dismissal
    assert.equal(
      shouldShowNextEpisodePreview({
        currentTime: 1350,
        duration: 1440,
        outro,
        dismissed: true,
        hasNextEpisode: true,
      }),
      false
    );

    // No outro detected -> falls back to configurable threshold (90s)
    assert.equal(
      shouldShowNextEpisodePreview({
        currentTime: 1340,
        duration: 1440,
        outro: null,
        dismissed: false,
        hasNextEpisode: true,
      }),
      false
    );
    assert.equal(
      shouldShowNextEpisodePreview({
        currentTime: 1355,
        duration: 1440,
        outro: null,
        dismissed: false,
        hasNextEpisode: true,
      }),
      true
    );

    // Final episode -> never shows Next Episode preview, shows End-of-Series instead
    assert.equal(
      shouldShowNextEpisodePreview({
        currentTime: 1410,
        duration: 1440,
        outro,
        dismissed: false,
        hasNextEpisode: false,
      }),
      false
    );
    assert.equal(
      shouldShowEndOfSeriesOverlay({
        currentTime: 1410,
        duration: 1440,
        outro,
        dismissed: false,
        hasNextEpisode: false,
      }),
      true
    );
  });

  it('handles Skip Outro with post-credits scenes vs direct next episode transition', () => {
    // 40s post-credits scene after outro -> seek to outro.end
    assert.deepEqual(
      resolveSkipOutroAction({
        duration: 1440,
        outro: { start: 1310, end: 1400, duration: 90 },
        hasNextEpisode: true,
      }),
      { action: 'seek', targetSeconds: 1400 }
    );

    // Outro ends right at episode end -> move to next episode
    assert.deepEqual(
      resolveSkipOutroAction({
        duration: 1405,
        outro: { start: 1310, end: 1400, duration: 90 },
        hasNextEpisode: true,
      }),
      { action: 'next_episode' }
    );

    // Final episode with no post-credits -> end_series
    assert.deepEqual(
      resolveSkipOutroAction({
        duration: 1403,
        outro: { start: 1310, end: 1400, duration: 90 },
        hasNextEpisode: false,
      }),
      { action: 'end_series' }
    );
  });

  it('parses and formats mm:ss timestamps cleanly for admin overrides', () => {
    assert.equal(formatTimestampMmSs(90), '1:30');
    assert.equal(formatTimestampMmSs(1325), '22:05');
    assert.equal(parseTimestampInput('1:30'), 90);
    assert.equal(parseTimestampInput('22:05'), 1325);
    assert.equal(parseTimestampInput('85'), 85);
    assert.equal(parseTimestampInput('invalid'), null);
  });
});
