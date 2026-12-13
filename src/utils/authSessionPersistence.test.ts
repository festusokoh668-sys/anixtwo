import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRestoredSessionUser,
  parsePersistedAuthSession,
  serializePersistedAuthSession,
  type PersistedAuthSession,
} from './authSessionPersistence.ts';

describe('authSessionPersistence', () => {
  it('serializes and parses a valid auth session round-trip', () => {
    const sample: PersistedAuthSession = {
      uid: 'uid-abc-123',
      email: 'viewer@sora.app',
      displayName: 'Sora Viewer',
      photoURL: 'https://example.com/avatar.png',
      emailVerified: true,
      isLocalFallback: false,
      profile: {
        uid: 'uid-abc-123',
        email: 'viewer@sora.app',
        displayName: 'Sora Viewer',
        photoURL: 'https://example.com/avatar.png',
        bio: 'Anime fan',
        preferredQuality: '720p',
        autoPlayNext: true,
        createdAt: 1700000000000,
        updatedAt: 1700000005000,
      },
      signedInAt: 1700000000000,
      updatedAt: 1700000005000,
    };

    const json = serializePersistedAuthSession(sample);
    const parsed = parsePersistedAuthSession(json);

    assert.ok(parsed);
    assert.equal(parsed.uid, 'uid-abc-123');
    assert.equal(parsed.email, 'viewer@sora.app');
    assert.equal(parsed.displayName, 'Sora Viewer');
    assert.equal(parsed.emailVerified, true);
    assert.equal(parsed.isLocalFallback, false);
    assert.equal(parsed.profile?.preferredQuality, '720p');
  });

  it('rejects null, malformed JSON, or missing uid payloads', () => {
    assert.equal(parsePersistedAuthSession(null), null);
    assert.equal(parsePersistedAuthSession(''), null);
    assert.equal(parsePersistedAuthSession('{not-json'), null);
    assert.equal(parsePersistedAuthSession(JSON.stringify({ email: 'a@b.com' })), null);
    assert.equal(parsePersistedAuthSession(JSON.stringify({ uid: '   ' })), null);
  });

  it('builds a restored user shim with safe async token and reload methods', async () => {
    const restored = buildRestoredSessionUser<{
      uid: string;
      email: string | null;
      displayName: string | null;
      getIdToken: () => Promise<string>;
      reload: () => Promise<void>;
    }>({
      uid: 'local-1234',
      email: 'fan@sora.app',
      displayName: '',
      photoURL: '',
      emailVerified: false,
      isLocalFallback: true,
      signedInAt: 1000,
      updatedAt: 2000,
    });

    assert.equal(restored.uid, 'local-1234');
    assert.equal(restored.email, 'fan@sora.app');
    assert.equal(restored.displayName, 'fan');
    assert.equal(await restored.getIdToken(), '');
    await restored.reload();
  });
});
