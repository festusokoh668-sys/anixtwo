import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRotatedSeekRatio,
  enterLandscapeFullscreen,
  exitLandscapeFullscreen,
  isPortraitViewport,
  isTouchMobileViewport,
  lockLandscapeOrientation,
  shouldUseCssLandscapeRotation,
  unlockScreenOrientation,
} from './fullscreenLandscape.ts';

describe('fullscreenLandscape', () => {
  it('locks hardware landscape orientation on mobile when entering native fullscreen', async () => {
    const calls: string[] = [];
    const fakeContainer = {
      requestFullscreen: async () => {
        calls.push('requestFullscreen');
      },
    } as unknown as Element;

    const fakeScreen = {
      orientation: {
        lock: async (dir: string) => {
          calls.push(`lock:${dir}`);
        },
        unlock: () => {
          calls.push('unlock');
        },
      },
    };

    const result = await enterLandscapeFullscreen(fakeContainer, {
      win: { innerWidth: 390, innerHeight: 844 },
      nav: { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile' },
      scr: fakeScreen,
    });

    assert.equal(result.active, true);
    assert.equal(result.mode, 'native');
    assert.equal(result.orientationLocked, true);
    assert.equal(result.needsCssRotation, false);
    assert.deepEqual(calls, ['requestFullscreen', 'lock:landscape']);
  });

  it('enables CSS landscape rotation fallback when a portrait phone blocks orientation.lock', async () => {
    const fakeContainer = {
      requestFullscreen: async () => {},
    } as unknown as Element;

    const fakeScreen = {
      orientation: {
        lock: async () => {
          throw new Error('NotSupportedError');
        },
      },
    };

    const result = await enterLandscapeFullscreen(fakeContainer, {
      win: { innerWidth: 390, innerHeight: 844 },
      nav: { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (Linux; Android 13) Mobile' },
      scr: fakeScreen,
    });

    assert.equal(result.active, true);
    assert.equal(result.mode, 'native');
    assert.equal(result.orientationLocked, false);
    assert.equal(result.needsCssRotation, true);
  });

  it('falls back cleanly to pseudo-landscape fullscreen on iOS Safari where div.requestFullscreen is missing', async () => {
    const fakeContainer = {} as unknown as Element;

    const result = await enterLandscapeFullscreen(fakeContainer, {
      win: { innerWidth: 390, innerHeight: 844 },
      nav: { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' },
      scr: {},
    });

    assert.equal(result.active, true);
    assert.equal(result.mode, 'pseudo-landscape');
    assert.equal(result.orientationLocked, false);
    assert.equal(result.needsCssRotation, true);
  });

  it('does not rotate desktop browsers or phones already held in landscape', async () => {
    const fakeContainer = {
      requestFullscreen: async () => {},
    } as unknown as Element;

    const desktopRes = await enterLandscapeFullscreen(fakeContainer, {
      win: { innerWidth: 1440, innerHeight: 900 },
      nav: { maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
      scr: {},
    });
    assert.equal(desktopRes.mode, 'native');
    assert.equal(desktopRes.needsCssRotation, false);

    const landscapePhoneRes = await enterLandscapeFullscreen(fakeContainer, {
      win: { innerWidth: 844, innerHeight: 390 },
      nav: { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' },
      scr: {},
    });
    assert.equal(landscapePhoneRes.needsCssRotation, false);
  });

  it('exits native fullscreen and unlocks screen orientation safely without throwing', async () => {
    const calls: string[] = [];
    const fakeDoc = {
      fullscreenElement: {} as Element,
      exitFullscreen: async () => {
        calls.push('exitFullscreen');
      },
    };
    const fakeScreen = {
      orientation: {
        unlock: () => {
          calls.push('unlock');
        },
      },
    };

    await exitLandscapeFullscreen({ doc: fakeDoc, scr: fakeScreen });
    assert.deepEqual(calls, ['exitFullscreen', 'unlock']);

    // Should also safely swallow errors when unlock throws
    unlockScreenOrientation({
      orientation: {
        unlock: () => {
          throw new Error('NotAllowedError');
        },
      },
    });
    const locked = await lockLandscapeOrientation({
      orientation: {
        lock: async () => {
          throw new Error('SecurityError');
        },
      },
    });
    assert.equal(locked, false);
  });

  it('detects portrait & mobile viewports and computes rotated seek ratios accurately', () => {
    assert.equal(isPortraitViewport({ innerWidth: 390, innerHeight: 844 }), true);
    assert.equal(isPortraitViewport({ innerWidth: 844, innerHeight: 390 }), false);
    assert.equal(
      isTouchMobileViewport(
        { innerWidth: 390, innerHeight: 844 },
        { maxTouchPoints: 5, userAgent: 'Android Mobile' }
      ),
      true
    );
    assert.equal(
      shouldUseCssLandscapeRotation({
        isFullscreen: true,
        isMobile: true,
        isPortrait: true,
        orientationLocked: false,
      }),
      true
    );
    assert.equal(
      shouldUseCssLandscapeRotation({
        isFullscreen: true,
        isMobile: true,
        isPortrait: false,
        orientationLocked: false,
      }),
      false
    );

    // Normal horizontal seek bar
    assert.equal(
      computeRotatedSeekRatio({
        clientX: 150,
        clientY: 20,
        rect: { left: 100, top: 0, width: 200, height: 10 },
        isCssRotated: false,
      }),
      0.25
    );

    // 90-degree clockwise rotated seek bar (top -> bottom maps to 0 -> 1)
    assert.equal(
      computeRotatedSeekRatio({
        clientX: 20,
        clientY: 250,
        rect: { left: 0, top: 50, width: 10, height: 400 },
        isCssRotated: true,
      }),
      0.5
    );
  });
});
