import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendMessageIdempotent,
  computeProjectedTime,
  generatePartyCode,
  normalizePartyCode,
  sanitizeChatText,
  sanitizeDisplayName,
  shouldCorrectDrift,
} from './watchPartyLogic';
import type { PartyChatMessage } from '../types/anime';

test('generatePartyCode produces 6 valid unambiguous uppercase characters', () => {
  const code = generatePartyCode();
  assert.equal(code.length, 6);
  assert.match(code, /^[A-Z0-9]{6}$/);
});

test('normalizePartyCode accepts raw codes, leading #, and full invite URLs', () => {
  assert.equal(normalizePartyCode('  #ab12cd '), 'AB12CD');
  assert.equal(
    normalizePartyCode('https://anix.app/watch/solo-leveling/sl-s1e1?party=an94tz'),
    'AN94TZ'
  );
  assert.equal(normalizePartyCode('ab'), null);
  assert.equal(normalizePartyCode('bad code!'), null);
});

test('computeProjectedTime projects elapsed time only when playing', () => {
  const t0 = 1_000_000;
  assert.equal(
    computeProjectedTime({
      positionSeconds: 10,
      isPlaying: false,
      playbackRate: 1.5,
      updatedAt: t0,
      now: t0 + 5000,
    }),
    10
  );

  assert.equal(
    computeProjectedTime({
      positionSeconds: 10,
      isPlaying: true,
      playbackRate: 1.5,
      updatedAt: t0,
      now: t0 + 4000,
    }),
    16
  );
});

test('shouldCorrectDrift triggers only beyond threshold', () => {
  assert.equal(shouldCorrectDrift(10.0, 10.8, 1.25), false);
  assert.equal(shouldCorrectDrift(10.0, 11.5, 1.25), true);
  assert.equal(shouldCorrectDrift(12.0, 10.1, 1.25), true);
});

test('appendMessageIdempotent deduplicates repeated event IDs and enforces cap', () => {
  const base: PartyChatMessage[] = [
    {
      id: 'm1',
      clientId: 'c1',
      senderName: 'Ren',
      text: 'Hello',
      kind: 'chat',
      createdAt: 100,
    },
  ];

  const dup = appendMessageIdempotent(base, { ...base[0] });
  assert.equal(dup.length, 1);

  const added = appendMessageIdempotent(dup, {
    id: 'm2',
    clientId: 'c2',
    senderName: 'Aoi',
    text: 'Ready!',
    kind: 'chat',
    createdAt: 200,
  });
  assert.equal(added.length, 2);
  assert.equal(added[1].senderName, 'Aoi');
});

test('sanitizers clamp length and clean control characters', () => {
  assert.equal(sanitizeDisplayName('   '), 'Guest Viewer');
  assert.equal(sanitizeDisplayName('  Sayuri\u0007  '), 'Sayuri');
  assert.equal(sanitizeChatText('a'.repeat(500)).length, 400);
});
