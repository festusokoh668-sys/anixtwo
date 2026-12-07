import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OWNER_ADMIN_EMAIL,
  isOwnerAdminEmail,
  isOwnerAdminUser,
  shouldExposeAdminConsole,
} from './adminAccessLogic.ts';

test('OWNER_ADMIN_EMAIL is locked exclusively to festusokoh668@gmail.com', () => {
  assert.equal(OWNER_ADMIN_EMAIL, 'festusokoh668@gmail.com');
  assert.equal(isOwnerAdminEmail('festusokoh668@gmail.com'), true);
  assert.equal(isOwnerAdminEmail('  FESTUSOKOH668@GMAIL.COM '), true);
  assert.equal(isOwnerAdminEmail('johnrufai242@gmail.com'), false);
  assert.equal(isOwnerAdminEmail('other@example.com'), false);
  assert.equal(isOwnerAdminEmail(null), false);
});

test('isOwnerAdminUser requires verified email matching owner account', () => {
  assert.equal(
    isOwnerAdminUser({ email: 'festusokoh668@gmail.com', emailVerified: true }),
    true
  );
  assert.equal(
    isOwnerAdminUser({ email: 'festusokoh668@gmail.com', emailVerified: false }),
    false
  );
  assert.equal(
    isOwnerAdminUser({ email: 'someoneelse@gmail.com', emailVerified: true }),
    false
  );
});

test('shouldExposeAdminConsole allows verified owner inside AI Studio / localhost non-PWA', () => {
  assert.equal(
    shouldExposeAdminConsole({
      isOwnerAdmin: true,
      isStandalonePwa: false,
      hostname: 'ais-dev-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
      isEmbeddedIframe: true,
    }),
    true
  );
  assert.equal(
    shouldExposeAdminConsole({
      isOwnerAdmin: true,
      isStandalonePwa: false,
      hostname: 'ais-dev-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
      isEmbeddedIframe: false,
    }),
    true
  );
  assert.equal(
    shouldExposeAdminConsole({
      isOwnerAdmin: true,
      isStandalonePwa: false,
      hostname: 'localhost',
      isEmbeddedIframe: false,
    }),
    true
  );
});

test('shouldExposeAdminConsole hides admin panel in installed standalone Sora PWA and shared viewer apps', () => {
  assert.equal(
    shouldExposeAdminConsole({
      isOwnerAdmin: true,
      isStandalonePwa: true,
      hostname: 'ais-dev-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
      isEmbeddedIframe: false,
    }),
    false
  );
  assert.equal(
    shouldExposeAdminConsole({
      isOwnerAdmin: true,
      isStandalonePwa: false,
      hostname: 'ais-pre-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
      isEmbeddedIframe: false,
    }),
    false
  );
  assert.equal(
    shouldExposeAdminConsole({
      isOwnerAdmin: false,
      isStandalonePwa: false,
      hostname: 'ais-dev-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
      isEmbeddedIframe: true,
    }),
    false
  );
  assert.equal(
    shouldExposeAdminConsole({
      isOwnerAdmin: true,
      isStandalonePwa: false,
      hostname: 'sora-anime.vercel.app',
      isEmbeddedIframe: false,
    }),
    false
  );
});
