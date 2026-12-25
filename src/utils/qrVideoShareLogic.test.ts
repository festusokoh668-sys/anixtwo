import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  base64ToUint8,
  buildQrShareUrl,
  buildReceiverCandidateRelayBases,
  buildSenderCandidateRelayBases,
  decodeDirectP2pQrPayload,
  decodeShareBinaryFrame,
  encodeDirectP2pQrPayload,
  encodeShareBinaryFrame,
  generateQrShareCode,
  isDevPreviewOrigin,
  normalizeQrShareCode,
  parseQrShareCode,
  parseQrShareInput,
  QR_SHARE_CODE_ALPHABET,
  QR_SHARE_CODE_LENGTH,
  resolvePublicShareOrigin,
  uint8ToBase64,
} from './qrVideoShareLogic.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendShareMessages,
  canRelaySharePayload,
  createShareRoom,
  deleteShareRoom,
  drainShareInboxForPeer,
  getSharePersistenceInfo,
  getShareRoom,
  joinShareRoom,
  pruneExpiredShareRooms,
  setShareStoreDriverForTesting,
  SHARE_ROOM_TTL_MS,
  verifyRoomParticipant,
  type ShareStoreBackendDriver,
  type SharedRoomRecord,
} from './qrShareServerStore.ts';
import netlifyApiHandler from '../../netlify/functions/api.ts';

describe('qrVideoShareLogic', () => {
  it('generates codes exclusively from the unambiguous alphabet', () => {
    for (let i = 0; i < 20; i += 1) {
      const code = generateQrShareCode();
      assert.equal(code.length, QR_SHARE_CODE_LENGTH);
      for (const ch of code) {
        assert.ok(QR_SHARE_CODE_ALPHABET.includes(ch), `Unexpected char ${ch}`);
      }
    }
  });

  it('parses QR URLs, sora-share URIs, relay params, and raw codes reliably', () => {
    assert.equal(
      parseQrShareCode('https://sora.example.com/downloads?receive=ab29kq'),
      'AB29KQ'
    );
    assert.equal(parseQrShareCode('sora-share://xy73mn'), 'XY73MN');
    assert.equal(parseQrShareCode('  k9p-4w2 '), 'K9P4W2');
    assert.equal(parseQrShareCode(''), null);
    assert.equal(parseQrShareCode('abc'), null);

    const withRelay = parseQrShareInput(
      'https://ais-dev-demo.run.app/downloads?receive=AB29KQ&relay=https%3A%2F%2Frelay.example.com'
    );
    assert.deepEqual(withRelay, {
      kind: 'room',
      code: 'AB29KQ',
      relayOrigin: 'https://relay.example.com',
    });
  });

  it('normalizes ais-dev hosts to ais-pre in QR share URLs', () => {
    assert.equal(
      resolvePublicShareOrigin('https://ais-dev-sample-123.europe-west2.run.app/'),
      'https://ais-pre-sample-123.europe-west2.run.app'
    );
    assert.equal(
      buildQrShareUrl('https://ais-dev-sample-123.europe-west2.run.app/', ' ab29kq '),
      'https://ais-pre-sample-123.europe-west2.run.app/downloads?receive=AB29KQ'
    );
    assert.equal(
      buildQrShareUrl('https://sora.app/', 'ab29kq', 'https://relay.sora.app/'),
      'https://sora.app/downloads?receive=AB29KQ&relay=https%3A%2F%2Frelay.sora.app'
    );
    assert.equal(normalizeQrShareCode('q2-w3-e4'), 'Q2W3E4');
  });

  it('orders sender and receiver candidate relay origins safely across ais-dev and public origins', () => {
    assert.equal(
      isDevPreviewOrigin('https://ais-dev-abc123.europe-west2.run.app'),
      true
    );
    assert.equal(
      isDevPreviewOrigin('https://ais-pre-abc123.europe-west2.run.app'),
      false
    );
    assert.equal(isDevPreviewOrigin('http://localhost:3000'), false);

    assert.deepEqual(
      buildSenderCandidateRelayBases({
        currentOrigin: 'https://ais-dev-demo.europe-west2.run.app',
        fallbackRelayOrigin: 'https://relay.example.com',
        defaultMainWebUrl: 'https://main.example.com',
      }),
      [
        'https://ais-pre-demo.europe-west2.run.app',
        'https://relay.example.com',
        'https://main.example.com',
        '',
      ]
    );

    assert.deepEqual(
      buildSenderCandidateRelayBases({
        currentOrigin: 'https://ais-pre-demo.europe-west2.run.app',
        fallbackRelayOrigin: 'https://relay.example.com',
        defaultMainWebUrl: 'https://ais-pre-demo.europe-west2.run.app',
      }),
      ['', 'https://relay.example.com']
    );

    assert.deepEqual(
      buildReceiverCandidateRelayBases({
        parsedRelayOrigin: 'https://relay.example.com',
        currentOrigin: 'https://ais-dev-demo.europe-west2.run.app',
        fallbackRelayOrigin: 'https://relay.example.com',
        defaultMainWebUrl: 'https://main.example.com',
      }),
      [
        'https://relay.example.com',
        '',
        'https://ais-pre-demo.europe-west2.run.app',
        'https://main.example.com',
      ]
    );
  });

  it('losslessly round-trips Direct P2P offer and answer QR tokens', () => {
    const sampleSdp =
      'v=0\r\no=- 123456 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=ice-ufrag:test\r\na=ice-pwd:supersecretpasswordvalue\r\na=fingerprint:sha-256 AA:BB:CC\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\na=sctp-port:5000\r\n';
    const cand = 'candidate:1 1 udp 2122260223 192.168.1.42 54321 typ host generation 0 ufrag test network-cost 10';
    const token = encodeDirectP2pQrPayload({
      v: 1,
      t: 'o',
      c: 'AB29KQ',
      s: sampleSdp,
      k: [cand],
    });
    assert.ok(token.startsWith('sora-p2p://'));

    const decoded = decodeDirectP2pQrPayload(token);
    assert.ok(decoded);
    assert.equal(decoded.t, 'o');
    assert.equal(decoded.c, 'AB29KQ');
    assert.equal(decoded.s, sampleSdp);
    assert.deepEqual(decoded.k, [cand]);

    const parsedInput = parseQrShareInput(token);
    assert.equal(parsedInput?.kind, 'p2p');
  });

  it('encodes and decodes binary share frames without data loss across all asset kinds', () => {
    const kinds = ['seg', 'key', 'map', 'direct'] as const;
    kinds.forEach((kind, idx) => {
      const payload = new Uint8Array([1, 2, 3, 250, 255, idx]);
      const encoded = encodeShareBinaryFrame({
        kind,
        index: 42 + idx,
        offset: 49152,
        totalLength: 102400,
        payload,
      });

      const decoded = decodeShareBinaryFrame(encoded);
      assert.ok(decoded);
      assert.equal(decoded.kind, kind);
      assert.equal(decoded.index, 42 + idx);
      assert.equal(decoded.offset, 49152);
      assert.equal(decoded.totalLength, 102400);
      assert.deepEqual(Array.from(decoded.payload), Array.from(payload));
    });
  });

  it('round-trips arbitrary bytes cleanly through uint8ToBase64 and base64ToUint8', () => {
    const sample = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) sample[i] = i;
    const sub = sample.subarray(17, 211);
    const b64 = uint8ToBase64(sub);
    const restored = base64ToUint8(b64);
    assert.deepEqual(Array.from(restored), Array.from(sub));
  });

  it('returns null for truncated or non-SR binary buffers', () => {
    assert.equal(decodeShareBinaryFrame(new ArrayBuffer(4)), null);
    const badMagic = new ArrayBuffer(20);
    new Uint8Array(badMagic).set([0x00, 0x00, 0x00]);
    assert.equal(decodeShareBinaryFrame(badMagic), null);
  });
});

function createSimulatedSharedEtagDriver(options?: {
  injectFirstConflictOnKey?: Set<string>;
}): {
  driver: ShareStoreBackendDriver;
  records: Map<string, { room: SharedRoomRecord; etag: string }>;
} {
  const records = new Map<string, { room: SharedRoomRecord; etag: string }>();
  let seq = 1;
  const cloneRoom = (room: SharedRoomRecord): SharedRoomRecord =>
    JSON.parse(JSON.stringify(room)) as SharedRoomRecord;

  const driver: ShareStoreBackendDriver = {
    mode: 'custom',
    maxInboxBytes: 2_600_000,
    async createExclusive(code, room) {
      if (records.has(code)) return false;
      records.set(code, { room: cloneRoom(room), etag: `etag-${seq++}` });
      return true;
    },
    async getWithEtag(code) {
      const hit = records.get(code);
      if (!hit) return null;
      return { room: cloneRoom(hit.room), etag: hit.etag };
    },
    async replaceIfMatch(code, room, expectedEtag) {
      const hit = records.get(code);
      if (!hit || hit.etag !== expectedEtag) return false;
      if (options?.injectFirstConflictOnKey && options.injectFirstConflictOnKey.has(code)) {
        options.injectFirstConflictOnKey.delete(code);
        // Simulate another Netlify Function instance updating the blob first
        hit.etag = `etag-${seq++}`;
        return false;
      }
      records.set(code, { room: cloneRoom(room), etag: `etag-${seq++}` });
      return true;
    },
    async remove(code) {
      records.delete(code);
    },
    async listCodes() {
      return Array.from(records.keys());
    },
  };

  return { driver, records };
}

describe('qrShareServerStore (persistent cross-instance & security)', () => {
  it('enforces receiver QR scan before allowing sender video transfer frames', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sora-qr-test-'));
    const prevDir = process.env.SORA_QR_SHARE_DIR;
    process.env.SORA_QR_SHARE_DIR = tmpDir;
    try {
      const room = await createShareRoom();
      const metaGuardBefore = canRelaySharePayload(room, 'sender', 'json', 'share:meta');
      assert.equal(metaGuardBefore.ok, false);
      if (!metaGuardBefore.ok) assert.equal(metaGuardBefore.status, 409);

      const binGuardBefore = canRelaySharePayload(room, 'sender', 'bin');
      assert.equal(binGuardBefore.ok, false);

      const preSend = await appendShareMessages({
        code: room.code,
        role: 'sender',
        token: room.senderToken,
        messages: [{ kind: 'json', data: { type: 'share:meta', totalAssets: 1 } }],
      });
      assert.equal(preSend.ok, false);
      if (!preSend.ok) assert.equal(preSend.status, 409);

      const joined = await joinShareRoom(room.code);
      assert.equal(joined.ok, true);
      if (!joined.ok) return;

      assert.equal(canRelaySharePayload(joined.room, 'sender', 'json', 'share:meta').ok, true);
      assert.equal(canRelaySharePayload(joined.room, 'sender', 'bin').ok, true);

      await deleteShareRoom(room.code);
    } finally {
      if (prevDir === undefined) delete process.env.SORA_QR_SHARE_DIR;
      else process.env.SORA_QR_SHARE_DIR = prevDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports create, join, participant verification, ordered inbox drain, and delete', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sora-qr-test-'));
    const prevDir = process.env.SORA_QR_SHARE_DIR;
    process.env.SORA_QR_SHARE_DIR = tmpDir;
    try {
      const room = await createShareRoom();
      assert.ok(room.code.length >= 6);
      assert.ok(room.senderToken.length >= 32);
      assert.ok(verifyRoomParticipant(room, 'sender', room.senderToken));
      assert.equal(verifyRoomParticipant(room, 'sender', 'wrong'), false);

      const joined = await joinShareRoom(room.code);
      assert.equal(joined.ok, true);
      if (!joined.ok) return;

      assert.ok(joined.receiverToken.length >= 32);
      assert.notEqual(joined.receiverToken, room.senderToken);
      assert.equal(verifyRoomParticipant(joined.room, 'receiver', joined.receiverToken), true);
      assert.equal(verifyRoomParticipant(joined.room, 'receiver', room.senderToken), false);

      const secondJoin = await joinShareRoom(room.code);
      assert.equal(secondJoin.ok, false);
      if (!secondJoin.ok) assert.equal(secondJoin.status, 409);

      const senderDrain = await drainShareInboxForPeer({
        code: room.code,
        role: 'sender',
        token: room.senderToken,
        afterSeq: 0,
      });
      assert.equal(senderDrain.ok, true);
      if (!senderDrain.ok) return;
      assert.equal(senderDrain.items.length, 1);
      assert.deepEqual(senderDrain.items[0].data, {
        type: 'share:peer_joined',
        code: room.code,
      });

      const sendRes = await appendShareMessages({
        code: room.code,
        role: 'sender',
        token: room.senderToken,
        messages: [
          { kind: 'json', data: { type: 'share:meta', totalAssets: 2 } },
          { kind: 'bin', data: 'AQID' },
        ],
      });
      assert.equal(sendRes.ok, true);

      const firstDrain = await drainShareInboxForPeer({
        code: room.code,
        role: 'receiver',
        token: joined.receiverToken,
        afterSeq: 0,
      });
      assert.equal(firstDrain.ok, true);
      if (!firstDrain.ok) return;
      assert.equal(firstDrain.items.length, 2);
      assert.equal(firstDrain.latestSeq, 2);

      const secondDrain = await drainShareInboxForPeer({
        code: room.code,
        role: 'receiver',
        token: joined.receiverToken,
        afterSeq: firstDrain.latestSeq,
      });
      assert.equal(secondDrain.ok, true);
      if (!secondDrain.ok) return;
      assert.equal(secondDrain.items.length, 0);

      const latestRoom = await getShareRoom(room.code);
      assert.ok(latestRoom);
      assert.equal(latestRoom.receiverInbox.length, 0);

      await deleteShareRoom(room.code);
      assert.equal(await getShareRoom(room.code), null);
    } finally {
      if (prevDir === undefined) delete process.env.SORA_QR_SHARE_DIR;
      else process.env.SORA_QR_SHARE_DIR = prevDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reclaims stale receiver slot when socket is closed and activity expired, and allows rejoin with previousToken', async () => {
    const { driver, records } = createSimulatedSharedEtagDriver();
    setShareStoreDriverForTesting(driver);
    try {
      const room = await createShareRoom();
      const first = await joinShareRoom(room.code);
      assert.equal(first.ok, true);
      if (!first.ok) return;

      // Fresh active receiver still rejects duplicate joins
      const freshBlocked = await joinShareRoom(room.code, {
        allowReclaimIfReceiverSocketClosed: true,
      });
      assert.equal(freshBlocked.ok, false);
      if (!freshBlocked.ok) assert.equal(freshBlocked.status, 409);

      // Immediate rejoin using the same receiver token succeeds even while active
      const rejoined = await joinShareRoom(room.code, {
        allowReclaimIfReceiverSocketClosed: false,
        previousToken: first.receiverToken,
      });
      assert.equal(rejoined.ok, true);
      if (rejoined.ok) {
        assert.equal(rejoined.receiverToken, first.receiverToken);
      }

      // Simulate receiver inactive beyond 10s stale threshold in shared DB
      const stored = records.get(room.code);
      assert.ok(stored);
      stored.room.receiverLastActiveAt = Date.now() - 12_000;

      const reclaimed = await joinShareRoom(room.code, {
        allowReclaimIfReceiverSocketClosed: true,
      });
      assert.equal(reclaimed.ok, true);
      if (reclaimed.ok) {
        assert.notEqual(reclaimed.receiverToken, first.receiverToken);
        assert.equal(verifyRoomParticipant(reclaimed.room, 'receiver', first.receiverToken), false);
        assert.equal(verifyRoomParticipant(reclaimed.room, 'receiver', reclaimed.receiverToken), true);
      }
    } finally {
      setShareStoreDriverForTesting(null);
    }
  });

  it('handles ETag CAS conflicts and concurrent parallel writes safely across invocations', async () => {
    const conflictCodes = new Set<string>();
    const { driver } = createSimulatedSharedEtagDriver({ injectFirstConflictOnKey: conflictCodes });
    setShareStoreDriverForTesting(driver);
    try {
      const room = await createShareRoom();
      const join = await joinShareRoom(room.code);
      assert.equal(join.ok, true);
      if (!join.ok) return;

      // Inject an ETag mismatch on the very next save
      conflictCodes.add(room.code);
      const [sendA, sendB, sendC] = await Promise.all([
        appendShareMessages({
          code: room.code,
          role: 'sender',
          token: room.senderToken,
          messages: [{ kind: 'json', data: { type: 'share:meta', seqTag: 'A' } }],
        }),
        appendShareMessages({
          code: room.code,
          role: 'sender',
          token: room.senderToken,
          messages: [{ kind: 'json', data: { type: 'share:signal', seqTag: 'B' } }],
        }),
        appendShareMessages({
          code: room.code,
          role: 'sender',
          token: room.senderToken,
          messages: [{ kind: 'json', data: { type: 'share:complete', seqTag: 'C' } }],
        }),
      ]);

      assert.equal(sendA.ok, true);
      assert.equal(sendB.ok, true);
      assert.equal(sendC.ok, true);

      const drained = await drainShareInboxForPeer({
        code: room.code,
        role: 'receiver',
        token: join.receiverToken,
        afterSeq: 0,
      });
      assert.equal(drained.ok, true);
      if (!drained.ok) return;
      assert.equal(drained.items.length, 3);
      const tags = drained.items
        .map((item) => (item.data as Record<string, unknown>).seqTag)
        .sort();
      assert.deepEqual(tags, ['A', 'B', 'C']);

      // Concurrent duplicate joins on a fresh room allow exactly one winner
      const raceRoom = await createShareRoom();
      const [race1, race2] = await Promise.all([
        joinShareRoom(raceRoom.code),
        joinShareRoom(raceRoom.code),
      ]);
      const winners = [race1, race2].filter((r) => r.ok);
      const conflicts = [race1, race2].filter((r) => !r.ok);
      assert.equal(winners.length, 1);
      assert.equal(conflicts.length, 1);
    } finally {
      setShareStoreDriverForTesting(null);
    }
  });

  it('expires abandoned rooms automatically and prunes them', async () => {
    const { driver, records } = createSimulatedSharedEtagDriver();
    setShareStoreDriverForTesting(driver);
    try {
      const activeRoom = await createShareRoom();
      const expiredRoom = await createShareRoom();

      const storedExpired = records.get(expiredRoom.code);
      assert.ok(storedExpired);
      storedExpired.room.lastActiveAt = Date.now() - (SHARE_ROOM_TTL_MS + 5_000);
      storedExpired.room.expiresAt = Date.now() - 5_000;

      // Accessing expired room returns null and deletes it
      assert.equal(await getShareRoom(expiredRoom.code), null);
      assert.equal(records.has(expiredRoom.code), false);

      // Recreate expired entry and test background sweep
      records.set(expiredRoom.code, storedExpired);
      const prunedCount = await pruneExpiredShareRooms(Date.now(), { force: true });
      assert.equal(prunedCount, 1);
      assert.equal(records.has(expiredRoom.code), false);
      assert.ok(await getShareRoom(activeRoom.code));
    } finally {
      setShareStoreDriverForTesting(null);
    }
  });

  it('handles Netlify Functions /api/share/* lifecycle across stateless invocations with full security checks', async () => {
    const { driver } = createSimulatedSharedEtagDriver();
    setShareStoreDriverForTesting(driver);
    try {
      // Simulate separate stateless Netlify Function calls (create -> join -> poll -> send -> transfer -> disconnect -> close)
      const createRes = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/.netlify/functions/api', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-nf-original-path': '/api/share/create',
          },
          body: '{}',
        })
      );
      assert.equal(createRes.status, 200);
      assert.equal(createRes.headers.get('X-Sora-Share-Persistence'), 'persistent');
      const createJson = (await createRes.json()) as {
        ok: boolean;
        code: string;
        token: string;
        ephemeral: boolean;
        persistence: string;
        supportsWebSocket: boolean;
      };
      assert.equal(createJson.ok, true);
      assert.equal(createJson.ephemeral, false);
      assert.equal(createJson.supportsWebSocket, false);
      assert.ok(createJson.code.length >= 6);
      assert.ok(createJson.token.length >= 32);

      // Second simultaneous session stays isolated
      const createRes2 = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/.netlify/functions/api', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-nf-original-path': '/api/share/create',
          },
          body: '{}',
        })
      );
      const createJson2 = (await createRes2.json()) as { ok: boolean; code: string; token: string };
      assert.equal(createJson2.ok, true);
      assert.notEqual(createJson2.code, createJson.code);

      // Sender poll across a separate invocation (before receiver scans) returns 200 empty
      const pollBeforeJoin = await netlifyApiHandler(
        new Request(
          `https://sora-two.netlify.app/api/share/poll?code=${encodeURIComponent(
            createJson.code
          )}&role=sender&token=${encodeURIComponent(createJson.token)}&after=0`,
          { method: 'GET' }
        )
      );
      assert.equal(pollBeforeJoin.status, 200);
      const pollBeforeBody = (await pollBeforeJoin.json()) as { ok: boolean; items: unknown[] };
      assert.equal(pollBeforeBody.ok, true);
      assert.equal(pollBeforeBody.items.length, 0);

      // Invalid QR code on join returns 400/404 cleanly
      const invalidJoinRes = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: 'ZZ' }),
        })
      );
      assert.equal(invalidJoinRes.status, 400);

      const unknownJoinRes = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: 'ZZZZ99' }),
        })
      );
      assert.equal(unknownJoinRes.status, 404);

      // Second device scans & joins session 1
      const joinRes = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: createJson.code }),
        })
      );
      assert.equal(joinRes.status, 200);
      const joinJson = (await joinRes.json()) as {
        ok: boolean;
        code: string;
        token: string;
        ephemeral: boolean;
        supportsWebSocket: boolean;
      };
      assert.equal(joinJson.ok, true);
      assert.equal(joinJson.ephemeral, false);
      assert.equal(joinJson.supportsWebSocket, false);
      assert.notEqual(joinJson.token, createJson.token);

      // Sender polls and receives share:peer_joined
      const senderPollAfterJoin = await netlifyApiHandler(
        new Request(
          `https://sora-two.netlify.app/api/share/poll?code=${encodeURIComponent(
            createJson.code
          )}&role=sender&token=${encodeURIComponent(createJson.token)}&after=0`,
          { method: 'GET' }
        )
      );
      assert.equal(senderPollAfterJoin.status, 200);
      const senderJoinedItems = (await senderPollAfterJoin.json()) as {
        ok: boolean;
        items: Array<{ seq: number; kind: string; data: { type?: string } }>;
        latestSeq: number;
      };
      assert.equal(senderJoinedItems.items.length, 1);
      assert.equal(senderJoinedItems.items[0].data.type, 'share:peer_joined');

      // Unauthorized token is rejected with 403
      const badTokenPoll = await netlifyApiHandler(
        new Request(
          `https://sora-two.netlify.app/api/share/poll?code=${encodeURIComponent(
            createJson.code
          )}&role=receiver&token=forged-token&after=0`,
          { method: 'GET' }
        )
      );
      assert.equal(badTokenPoll.status, 403);

      // Disallowed control type is rejected with 400
      const badMsgTypeRes = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: createJson.code,
            role: 'sender',
            token: createJson.token,
            messages: [{ kind: 'json', data: { type: 'evil:inject' } }],
          }),
        })
      );
      assert.equal(badMsgTypeRes.status, 400);

      // Video transfer: sender sends share:meta + binary video segment frame + sender_done ack
      const rawChunk = new Uint8Array([10, 20, 30, 40, 200, 255]);
      const encodedFrame = encodeShareBinaryFrame({
        kind: 'seg',
        index: 0,
        offset: 0,
        totalLength: rawChunk.byteLength,
        payload: rawChunk,
      });
      const b64Frame = uint8ToBase64(new Uint8Array(encodedFrame));

      const sendVideoRes = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: createJson.code,
            role: 'sender',
            token: createJson.token,
            messages: [
              {
                kind: 'json',
                data: {
                  type: 'share:ack',
                  event: 'batch_queue',
                  batchId: 'batch-1',
                  items: [
                    {
                      transferId: 'tx-1',
                      episodeId: 'ep-1',
                      title: 'Episode 1',
                      subtitle: 'S1 · Ep 1',
                      audioTrack: 'sub',
                      quality: '720p',
                      sizeBytes: rawChunk.byteLength,
                    },
                  ],
                },
              },
              {
                kind: 'json',
                data: {
                  type: 'share:meta',
                  transferId: 'tx-1',
                  totalAssets: 1,
                  totalBytes: rawChunk.byteLength,
                  episode: { id: 'ep-1', title: 'Episode 1' },
                },
              },
              { kind: 'bin', data: b64Frame },
              {
                kind: 'json',
                data: {
                  type: 'share:ack',
                  event: 'sender_done',
                  transferId: 'tx-1',
                  integrityDigest: 'sha256:abcd',
                },
              },
            ],
          }),
        })
      );
      assert.equal(sendVideoRes.status, 200);
      const sendVideoJson = (await sendVideoRes.json()) as { ok: boolean; acceptedCount: number };
      assert.equal(sendVideoJson.ok, true);
      assert.equal(sendVideoJson.acceptedCount, 4);

      // Session 2's receiver did NOT join session 1 and session 2 sees zero leakage
      const s2Join = await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: createJson2.code }),
        })
      );
      const s2JoinJson = (await s2Join.json()) as { token: string };
      const s2Poll = await netlifyApiHandler(
        new Request(
          `https://sora-two.netlify.app/api/share/poll?code=${encodeURIComponent(
            createJson2.code
          )}&role=receiver&token=${encodeURIComponent(s2JoinJson.token)}&after=0`,
          { method: 'GET' }
        )
      );
      const s2PollJson = (await s2Poll.json()) as { items: unknown[] };
      assert.equal(s2PollJson.items.length, 0);

      // Receiver polls session 1 and receives meta + binary video frame + sender_done
      const rxPoll = await netlifyApiHandler(
        new Request(
          `https://sora-two.netlify.app/api/share/poll?code=${encodeURIComponent(
            createJson.code
          )}&role=receiver&token=${encodeURIComponent(joinJson.token)}&after=0`,
          { method: 'GET' }
        )
      );
      assert.equal(rxPoll.status, 200);
      const rxJson = (await rxPoll.json()) as {
        ok: boolean;
        items: Array<{ seq: number; kind: 'json' | 'bin'; data: unknown }>;
        latestSeq: number;
      };
      assert.equal(rxJson.items.length, 4);
      assert.equal((rxJson.items[0].data as { event?: string }).event, 'batch_queue');
      assert.equal((rxJson.items[1].data as { type?: string }).type, 'share:meta');
      const restoredBytes = base64ToUint8(String(rxJson.items[2].data));
      const frameCopy = new Uint8Array(restoredBytes.byteLength);
      frameCopy.set(restoredBytes);
      const decodedFrame = decodeShareBinaryFrame(frameCopy.buffer);
      assert.ok(decodedFrame);
      assert.deepEqual(Array.from(decodedFrame.payload), Array.from(rawChunk));
      assert.equal((rxJson.items[3].data as { event?: string }).event, 'sender_done');
      assert.equal((rxJson.items[3].data as { integrityDigest?: string }).integrityDigest, 'sha256:abcd');

      // Receiver disconnects gracefully: sender receives share:peer_left and room accepts new receiver
      await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/leave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: createJson.code,
            role: 'receiver',
            token: joinJson.token,
          }),
        })
      );
      const senderPollLeave = await netlifyApiHandler(
        new Request(
          `https://sora-two.netlify.app/api/share/poll?code=${encodeURIComponent(
            createJson.code
          )}&role=sender&token=${encodeURIComponent(createJson.token)}&after=${senderJoinedItems.latestSeq}`,
          { method: 'GET' }
        )
      );
      const senderLeaveItems = (await senderPollLeave.json()) as {
        items: Array<{ data: { type?: string; role?: string } }>;
      };
      assert.equal(senderLeaveItems.items.length, 1);
      assert.equal(senderLeaveItems.items[0].data.type, 'share:peer_left');
      assert.equal(senderLeaveItems.items[0].data.role, 'receiver');

      // Sender closes session: room is deleted and subsequent poll gets 404
      await netlifyApiHandler(
        new Request('https://sora-two.netlify.app/api/share/leave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: createJson.code,
            role: 'sender',
            token: createJson.token,
          }),
        })
      );
      const pollAfterClose = await netlifyApiHandler(
        new Request(
          `https://sora-two.netlify.app/api/share/poll?code=${encodeURIComponent(
            createJson.code
          )}&role=sender&token=${encodeURIComponent(createJson.token)}&after=0`,
          { method: 'GET' }
        )
      );
      assert.equal(pollAfterClose.status, 404);
      assert.equal(getSharePersistenceInfo().persistent, true);
    } finally {
      setShareStoreDriverForTesting(null);
    }
  });
});

