import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  accumulateSeekDelta,
  brightnessToPercent,
  clampContextMenuPosition,
  computeAdjustedBrightness,
  computeAdjustedVolume,
  computeSwipeSliderFillPercent,
  computeVisualSwipeDeltas,
  formatSeekBadgeLabel,
  isVerticalSwipeGesture,
  mapSurfaceCoordinates,
  resolveDesktopClickZone,
  resolveEpisodeInitialPosition,
  resolveMobileSwipeZone,
  resolveSurfaceSingleTapAction,
} from './playerGestureLogic.ts';

describe('playerGestureLogic', () => {
  it('resolves desktop left, center, and right click zones accurately', () => {
    assert.equal(resolveDesktopClickZone(0.1), 'left');
    assert.equal(resolveDesktopClickZone(0.29), 'left');
    assert.equal(resolveDesktopClickZone(0.3), 'center');
    assert.equal(resolveDesktopClickZone(0.5), 'center');
    assert.equal(resolveDesktopClickZone(0.7), 'center');
    assert.equal(resolveDesktopClickZone(0.71), 'right');
    assert.equal(resolveDesktopClickZone(0.95), 'right');
  });

  it('resolves mobile fullscreen left (volume) and right (brightness) halves', () => {
    assert.equal(resolveMobileSwipeZone(0.2), 'volume');
    assert.equal(resolveMobileSwipeZone(0.49), 'volume');
    assert.equal(resolveMobileSwipeZone(0.5), 'brightness');
    assert.equal(resolveMobileSwipeZone(0.85), 'brightness');
  });

  it('maps coordinates and upward swipe deltas correctly for normal and 90deg CSS-rotated fullscreen', () => {
    const rect = { left: 0, top: 0, width: 400, height: 800 };

    // Normal unrotated
    const normalPos = mapSurfaceCoordinates({
      clientX: 320,
      clientY: 400,
      rect,
      isCssRotated: false,
    });
    assert.equal(normalPos.normalizedX, 0.8);
    assert.equal(resolveMobileSwipeZone(normalPos.normalizedX), 'brightness');

    const normalUp = computeVisualSwipeDeltas({
      startX: 300,
      startY: 500,
      currentX: 302,
      currentY: 410,
      isCssRotated: false,
    });
    assert.equal(normalUp.deltaUpPx, 90);
    assert.equal(isVerticalSwipeGesture(normalUp.deltaRightPx, normalUp.deltaUpPx), true);

    // 90deg clockwise rotated on portrait phone:
    // Top half of screen (clientY = 200 / 800 = 0.25) is visual LEFT (volume)
    const rotLeft = mapSurfaceCoordinates({
      clientX: 200,
      clientY: 200,
      rect,
      isCssRotated: true,
    });
    assert.equal(rotLeft.normalizedX, 0.25);
    assert.equal(resolveMobileSwipeZone(rotLeft.normalizedX), 'volume');

    // Bottom half of screen (clientY = 600 / 800 = 0.75) is visual RIGHT (brightness)
    const rotRight = mapSurfaceCoordinates({
      clientX: 200,
      clientY: 600,
      rect,
      isCssRotated: true,
    });
    assert.equal(rotRight.normalizedX, 0.75);
    assert.equal(resolveMobileSwipeZone(rotRight.normalizedX), 'brightness');

    // Moving finger visually upward under 90deg clockwise rotation increases screen X
    const rotUp = computeVisualSwipeDeltas({
      startX: 150,
      startY: 600,
      currentX: 230,
      currentY: 605,
      isCssRotated: true,
    });
    assert.equal(rotUp.deltaUpPx, 80);
    assert.equal(isVerticalSwipeGesture(rotUp.deltaRightPx, rotUp.deltaUpPx), true);
  });

  it('clamps continuous volume and brightness swipe calculations cleanly', () => {
    assert.equal(computeAdjustedVolume(0.5, 90, 180), 1);
    assert.equal(computeAdjustedVolume(0.5, 300, 180), 1);
    assert.equal(computeAdjustedVolume(0.5, -200, 180), 0);

    assert.equal(computeAdjustedBrightness(1.0, 180, 180), 1.5);
    assert.equal(computeAdjustedBrightness(1.0, -300, 180), 0.2);
    assert.equal(brightnessToPercent(1.0), 100);
    assert.equal(brightnessToPercent(0.2), 20);
    assert.equal(brightnessToPercent(1.5), 150);
  });

  it('accumulates repeated seek clicks and resets when switching direction', () => {
    let acc = accumulateSeekDelta(0, 10);
    assert.equal(acc, 10);
    assert.equal(formatSeekBadgeLabel(acc), '+10 seconds');

    acc = accumulateSeekDelta(acc, 10);
    assert.equal(acc, 20);
    assert.equal(formatSeekBadgeLabel(acc), '+20 seconds');

    acc = accumulateSeekDelta(acc, -10);
    assert.equal(acc, -10);
    assert.equal(formatSeekBadgeLabel(acc), '-10 seconds');

    acc = accumulateSeekDelta(acc, -10);
    assert.equal(acc, -20);
    assert.equal(formatSeekBadgeLabel(acc), '-20 seconds');
  });

  it('preserves position on same-episode Sub/Dub switch but starts at 0 on new episode', () => {
    // Switching Sub -> Dub on Episode 12 preserves Episode 12 timestamp
    assert.equal(
      resolveEpisodeInitialPosition({
        currentEpisodeId: 'ep-12',
        resumeTargetSeconds: 0,
        pendingTrackSwitch: {
          episodeId: 'ep-12',
          positionSeconds: 742,
          wasPlaying: true,
          rate: 1,
        },
      }),
      742
    );

    // Moving from Episode 12 -> Episode 13 MUST ignore Episode 12's track switch timestamp
    assert.equal(
      resolveEpisodeInitialPosition({
        currentEpisodeId: 'ep-13',
        resumeTargetSeconds: 0,
        pendingTrackSwitch: {
          episodeId: 'ep-12',
          positionSeconds: 1410,
          wasPlaying: true,
          rate: 1,
        },
      }),
      0
    );

    // Moving to an episode that has its own unfinished saved progress resumes that episode's progress
    assert.equal(
      resolveEpisodeInitialPosition({
        currentEpisodeId: 'ep-13',
        resumeTargetSeconds: 315,
        pendingTrackSwitch: null,
      }),
      315
    );
  });

  it('always toggles play/pause when clicking or tapping the center zone on desktop and touch', () => {
    assert.equal(resolveSurfaceSingleTapAction('center', false), 'toggle_play');
    assert.equal(resolveSurfaceSingleTapAction('center', true), 'toggle_play');
    assert.equal(resolveSurfaceSingleTapAction('left', false), 'seek_back');
    assert.equal(resolveSurfaceSingleTapAction('right', false), 'seek_forward');
    assert.equal(resolveSurfaceSingleTapAction('left', true), 'toggle_controls');
    assert.equal(resolveSurfaceSingleTapAction('right', true), 'toggle_controls');
  });

  it('computes vertical swipe slider fill percentages accurately for volume and brightness', () => {
    assert.equal(computeSwipeSliderFillPercent('volume', 0), 0);
    assert.equal(computeSwipeSliderFillPercent('volume', 50), 50);
    assert.equal(computeSwipeSliderFillPercent('volume', 100), 100);
    assert.equal(computeSwipeSliderFillPercent('brightness', 20), 0);
    assert.equal(computeSwipeSliderFillPercent('brightness', 150), 100);
    assert.equal(Math.round(computeSwipeSliderFillPercent('brightness', 85)), 50);
  });

  it('clamps right-click context menu coordinates cleanly inside viewport bounds', () => {
    // Normal position inside viewport
    assert.deepEqual(
      clampContextMenuPosition({
        x: 200,
        y: 180,
        menuWidth: 232,
        menuHeight: 260,
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
      { left: 200, top: 180 }
    );

    // Near bottom-right corner gets clamped with margin
    assert.deepEqual(
      clampContextMenuPosition({
        x: 1250,
        y: 700,
        menuWidth: 232,
        menuHeight: 260,
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
      { left: 1036, top: 448 }
    );

    // Negative / top-left edge gets clamped to margin
    assert.deepEqual(
      clampContextMenuPosition({
        x: -10,
        y: 2,
        menuWidth: 232,
        menuHeight: 260,
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
      { left: 12, top: 12 }
    );
  });
});

