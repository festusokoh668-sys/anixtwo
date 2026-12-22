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
import {
  canRelaySharePayload,
  createShareRoom,
  deleteShareRoom,
  drainShareInbox,
  exportShareRoomsSnapshot,
  getShareRoom,
  joinShareRoom,
  pushToShareInbox,
  restoreShareRoomsSnapshot,
  verifyRoomParticipant,
} from './qrShareServerStore.ts';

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

describe('qrShareServerStore', () => {
  it('enforces receiver QR scan before allowing sender video transfer frames', () => {
    const room = createShareRoom();
    const metaGuardBefore = canRelaySharePayload(room, 'sender', 'json', 'share:meta');
    assert.equal(metaGuardBefore.ok, false);
    if (!metaGuardBefore.ok) assert.equal(metaGuardBefore.status, 409);

    const binGuardBefore = canRelaySharePayload(room, 'sender', 'bin');
    assert.equal(binGuardBefore.ok, false);

    const joined = joinShareRoom(room.code);
    assert.equal(joined.ok, true);
    assert.equal(canRelaySharePayload(room, 'sender', 'json', 'share:meta').ok, true);
    assert.equal(canRelaySharePayload(room, 'sender', 'bin').ok, true);
    deleteShareRoom(room.code);
  });

  it('supports create, join, participant verification, ordered inbox drain, and delete', () => {
    const room = createShareRoom();
    assert.ok(room.code.length >= 6);
    assert.ok(verifyRoomParticipant(room, 'sender', room.senderToken));
    assert.equal(verifyRoomParticipant(room, 'sender', 'wrong'), false);

    const joined = joinShareRoom(room.code);
    assert.equal(joined.ok, true);
    if (!joined.ok) return;

    assert.equal(verifyRoomParticipant(room, 'receiver', joined.receiverToken), true);
    const secondJoin = joinShareRoom(room.code);
    assert.equal(secondJoin.ok, false);
    if (!secondJoin.ok) assert.equal(secondJoin.status, 409);

    const senderDrain = drainShareInbox(room, 'sender', 0);
    assert.equal(senderDrain.items.length, 1);
    assert.deepEqual(senderDrain.items[0].data, {
      type: 'share:peer_joined',
      code: room.code,
    });

    pushToShareInbox(room, 'receiver', 'json', { type: 'share:meta', totalAssets: 2 });
    pushToShareInbox(room, 'receiver', 'bin', 'AQID');
    const firstDrain = drainShareInbox(room, 'receiver', 0);
    assert.equal(firstDrain.items.length, 2);
    assert.equal(firstDrain.latestSeq, 2);

    const secondDrain = drainShareInbox(room, 'receiver', firstDrain.latestSeq);
    assert.equal(secondDrain.items.length, 0);
    assert.equal(room.receiverInbox.length, 0);

    deleteShareRoom(room.code);
    assert.equal(getShareRoom(room.code), null);
  });

  it('reclaims stale receiver slot when socket is closed and activity expired', () => {
    const room = createShareRoom();
    const first = joinShareRoom(room.code);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    // Fresh active receiver still rejects duplicate joins
    const freshBlocked = joinShareRoom(room.code, {
      allowReclaimIfReceiverSocketClosed: true,
    });
    assert.equal(freshBlocked.ok, false);
    if (!freshBlocked.ok) assert.equal(freshBlocked.status, 409);

    // Simulate receiver inactive beyond 8s stale threshold
    room.receiverLastActiveAt = Date.now() - 10_000;
    const reclaimed = joinShareRoom(room.code, {
      allowReclaimIfReceiverSocketClosed: true,
    });
    assert.equal(reclaimed.ok, true);
    if (reclaimed.ok) {
      assert.notEqual(reclaimed.receiverToken, first.receiverToken);
      assert.equal(verifyRoomParticipant(room, 'receiver', first.receiverToken), false);
      assert.equal(verifyRoomParticipant(room, 'receiver', reclaimed.receiverToken), true);
    }

    deleteShareRoom(room.code);
  });

  it('allows immediate receiver reclaim when reconnecting with matching previousToken and round-trips snapshots', () => {
    const room = createShareRoom();
    const first = joinShareRoom(room.code);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    // Immediate rejoin using the same receiver token succeeds even within the 8s window
    const rejoined = joinShareRoom(room.code, {
      allowReclaimIfReceiverSocketClosed: false,
      previousToken: first.receiverToken,
    });
    assert.equal(rejoined.ok, true);
    if (rejoined.ok) {
      assert.equal(rejoined.receiverToken, first.receiverToken);
    }

    // Export snapshot, clear room from memory, and restore cleanly
    const snapshot = exportShareRoomsSnapshot();
    deleteShareRoom(room.code);
    assert.equal(getShareRoom(room.code), null);

    const restoredCount = restoreShareRoomsSnapshot(snapshot);
    assert.ok(restoredCount >= 1);
    const restoredRoom = getShareRoom(room.code);
    assert.ok(restoredRoom);
    assert.equal(verifyRoomParticipant(restoredRoom, 'sender', room.senderToken), true);
    assert.equal(verifyRoomParticipant(restoredRoom, 'receiver', first.receiverToken), true);

    deleteShareRoom(room.code);
  });
});
