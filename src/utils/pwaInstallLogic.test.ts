import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStandaloneInstallHref,
  detectPWAEnvironment,
  stripInstallQueryParam,
} from './pwaInstallLogic.ts';

test('detectPWAEnvironment identifies Windows Chrome laptop supporting native install prompt', () => {
  const env = detectPWAEnvironment({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32',
    isEmbeddedFrame: false,
  });

  assert.equal(env.isDesktop, true);
  assert.equal(env.isIOS, false);
  assert.equal(env.isAndroid, false);
  assert.equal(env.osKind, 'windows');
  assert.equal(env.browserKind, 'chrome');
  assert.equal(env.supportsNativeInstallPrompt, true);
});

test('detectPWAEnvironment identifies Windows/Mac Edge laptop supporting native install prompt', () => {
  const env = detectPWAEnvironment({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    platform: 'Win32',
  });

  assert.equal(env.isDesktop, true);
  assert.equal(env.browserKind, 'edge');
  assert.equal(env.supportsNativeInstallPrompt, true);
});

test('detectPWAEnvironment identifies macOS Safari laptop without native prompt', () => {
  const env = detectPWAEnvironment({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  });

  assert.equal(env.isDesktop, true);
  assert.equal(env.isIOS, false);
  assert.equal(env.osKind, 'macos');
  assert.equal(env.browserKind, 'safari');
  assert.equal(env.supportsNativeInstallPrompt, false);
});

test('detectPWAEnvironment identifies iPadOS Safari as iOS', () => {
  const env = detectPWAEnvironment({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
  });

  assert.equal(env.isIOS, true);
  assert.equal(env.isDesktop, false);
  assert.equal(env.supportsNativeInstallPrompt, false);
});

test('detectPWAEnvironment identifies Android Chrome phone and embedded iframe suppression', () => {
  const topPhone = detectPWAEnvironment({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    isEmbeddedFrame: false,
  });
  assert.equal(topPhone.isAndroid, true);
  assert.equal(topPhone.browserKind, 'chrome');
  assert.equal(topPhone.supportsNativeInstallPrompt, true);

  const framedLaptop = detectPWAEnvironment({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    isEmbeddedFrame: true,
  });
  assert.equal(framedLaptop.isEmbedded, true);
  assert.equal(framedLaptop.supportsNativeInstallPrompt, false);
});

test('buildStandaloneInstallHref & stripInstallQueryParam roundtrip cleanly', () => {
  const href = buildStandaloneInstallHref('https://sora-two.app/downloads?tab=offline');
  assert.equal(href, 'https://sora-two.app/downloads?tab=offline&install=1');
  assert.equal(stripInstallQueryParam(href), '/downloads?tab=offline');
});
