import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  base64ToUint8,
  buildQrShareUrl,
  decodeShareBinaryFrame,
  encodeShareBinaryFrame,
  generateQrShareCode,
  normalizeQrShareCode,
  parseQrShareCode,
  QR_SHARE_CODE_ALPHABET,
  QR_SHARE_CODE_LENGTH,
  uint8ToBase64,
} from './qrVideoShareLogic.ts';
import {
  createShareRoom,
  deleteShareRoom,
  drainShareInbox,
  getShareRoom,
  joinShareRoom,
  pushToShareInbox,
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

  it('parses QR URLs, sora-share URIs, and raw codes reliably', () => {
    assert.equal(
      parseQrShareCode('https://sora.example.com/downloads?receive=ab29kq'),
      'AB29KQ'
    );
    assert.equal(parseQrShareCode('sora-share://xy73mn'), 'XY73MN');
    assert.equal(parseQrShareCode('  k9p-4w2 '), 'K9P4W2');
    assert.equal(parseQrShareCode(''), null);
    assert.equal(parseQrShareCode('abc'), null);
  });

  it('builds normalized QR share URLs', () => {
    assert.equal(
      buildQrShareUrl('https://sora.app/', ' ab29kq '),
      'https://sora.app/downloads?receive=AB29KQ'
    );
    assert.equal(normalizeQrShareCode('q2-w3-e4'), 'Q2W3E4');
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
});
