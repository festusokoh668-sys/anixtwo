import {
  generateQrShareCode,
  normalizeQrShareCode,
} from './qrVideoShareLogic.ts';

export type SharePeerRole = 'sender' | 'receiver';

export interface QueuedShareItem {
  seq: number;
  kind: 'json' | 'bin';
  data: unknown;
}

export interface SharedRoomRecord {
  code: string;
  senderToken: string;
  receiverToken: string | null;
  createdAt: number;
  lastActiveAt: number;
  senderOnline: boolean;
  senderLastActiveAt: number;
  receiverJoined: boolean;
  receiverLastActiveAt: number;
  senderSeq: number;
  receiverSeq: number;
  senderInbox: QueuedShareItem[];
  receiverInbox: QueuedShareItem[];
}

const SHARE_ROOM_TTL_MS = 30 * 60 * 1000;
const RECEIVER_STALE_RECLAIM_MS = 8000;
const MAX_INBOX_FRAMES = 450;

declare global {
  var __soraQrShareRooms: Map<string, SharedRoomRecord> | undefined;
}

function getRoomsMap(): Map<string, SharedRoomRecord> {
  if (!globalThis.__soraQrShareRooms) {
    globalThis.__soraQrShareRooms = new Map<string, SharedRoomRecord>();
  }
  return globalThis.__soraQrShareRooms;
}

function generateSessionToken(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const h = bytes[i].toString(16);
    hex += h.length === 1 ? `0${h}` : h;
  }
  return hex;
}

export function pruneExpiredShareRooms(now = Date.now()): void {
  const rooms = getRoomsMap();
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastActiveAt > SHARE_ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}

export function createShareRoom(): SharedRoomRecord {
  pruneExpiredShareRooms();
  const rooms = getRoomsMap();
  let code = '';
  for (let i = 0; i < 16; i += 1) {
    const candidate = generateQrShareCode(6);
    if (!rooms.has(candidate)) {
      code = candidate;
      break;
    }
  }
  if (!code) code = generateQrShareCode(8);
  const now = Date.now();
  const room: SharedRoomRecord = {
    code,
    senderToken: generateSessionToken(),
    receiverToken: null,
    createdAt: now,
    lastActiveAt: now,
    senderOnline: true,
    senderLastActiveAt: now,
    receiverJoined: false,
    receiverLastActiveAt: 0,
    senderSeq: 0,
    receiverSeq: 0,
    senderInbox: [],
    receiverInbox: [],
  };
  rooms.set(code, room);
  return room;
}

export function getShareRoom(rawCode: string): SharedRoomRecord | null {
  pruneExpiredShareRooms();
  const code = normalizeQrShareCode(rawCode);
  if (!code) return null;
  return getRoomsMap().get(code) || null;
}

export function deleteShareRoom(rawCode: string): void {
  const code = normalizeQrShareCode(rawCode);
  if (!code) return;
  getRoomsMap().delete(code);
}

export function exportShareRoomsSnapshot(now = Date.now()): SharedRoomRecord[] {
  pruneExpiredShareRooms(now);
  return Array.from(getRoomsMap().values()).map((room) => ({
    ...room,
    senderInbox: room.senderInbox.slice(-120),
    receiverInbox: room.receiverInbox.slice(-120),
  }));
}

export function restoreShareRoomsSnapshot(records: unknown, now = Date.now()): number {
  if (!Array.isArray(records)) return 0;
  const rooms = getRoomsMap();
  let restored = 0;
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i] as Partial<SharedRoomRecord> | null;
    if (!rec || typeof rec !== 'object') continue;
    const code = normalizeQrShareCode(rec.code);
    if (!code || typeof rec.senderToken !== 'string' || !rec.senderToken) continue;
    const lastActiveAt = typeof rec.lastActiveAt === 'number' ? rec.lastActiveAt : now;
    if (now - lastActiveAt > SHARE_ROOM_TTL_MS) continue;
    if (!rooms.has(code)) {
      rooms.set(code, {
        code,
        senderToken: rec.senderToken,
        receiverToken: typeof rec.receiverToken === 'string' ? rec.receiverToken : null,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : now,
        lastActiveAt,
        senderOnline: rec.senderOnline !== false,
        senderLastActiveAt: typeof rec.senderLastActiveAt === 'number' ? rec.senderLastActiveAt : lastActiveAt,
        receiverJoined: Boolean(rec.receiverJoined && rec.receiverToken),
        receiverLastActiveAt: typeof rec.receiverLastActiveAt === 'number' ? rec.receiverLastActiveAt : 0,
        senderSeq: typeof rec.senderSeq === 'number' ? rec.senderSeq : 0,
        receiverSeq: typeof rec.receiverSeq === 'number' ? rec.receiverSeq : 0,
        senderInbox: Array.isArray(rec.senderInbox) ? rec.senderInbox : [],
        receiverInbox: Array.isArray(rec.receiverInbox) ? rec.receiverInbox : [],
      });
      restored += 1;
    }
  }
  return restored;
}

export function joinShareRoom(
  rawCode: string,
  options?: { allowReclaimIfReceiverSocketClosed?: boolean; previousToken?: string | null }
):
  | { ok: true; room: SharedRoomRecord; receiverToken: string }
  | { ok: false; status: number; error: string } {
  pruneExpiredShareRooms();
  const code = normalizeQrShareCode(rawCode);
  if (!code) {
    return { ok: false, status: 400, error: 'Invalid QR share code.' };
  }
  const room = getRoomsMap().get(code);
  if (!room || !room.senderOnline) {
    return {
      ok: false,
      status: 404,
      error: 'Share session expired or sender closed the QR screen.',
    };
  }
  const now = Date.now();
  const prevTok = typeof options?.previousToken === 'string' ? options.previousToken.trim() : '';
  const sameReceiverRejoin = Boolean(prevTok && room.receiverToken && room.receiverToken === prevTok);
  const receiverIsStale =
    Boolean(options?.allowReclaimIfReceiverSocketClosed) &&
    room.receiverLastActiveAt > 0 &&
    now - room.receiverLastActiveAt > RECEIVER_STALE_RECLAIM_MS;
  if (room.receiverJoined && room.receiverToken && !receiverIsStale && !sameReceiverRejoin) {
    return {
      ok: false,
      status: 409,
      error: 'Another device is already receiving from this QR code.',
    };
  }
  const token = sameReceiverRejoin && room.receiverToken ? room.receiverToken : generateSessionToken();
  const wasAlreadyPairedSameToken = sameReceiverRejoin && room.receiverJoined;
  room.receiverToken = token;
  room.receiverJoined = true;
  room.receiverLastActiveAt = now;
  room.lastActiveAt = now;
  if (!wasAlreadyPairedSameToken) {
    pushToShareInbox(room, 'sender', 'json', { type: 'share:peer_joined', code });
  }
  return { ok: true, room, receiverToken: token };
}

export function verifyRoomParticipant(
  room: SharedRoomRecord,
  role: SharePeerRole,
  token: string
): boolean {
  if (!token) return false;
  if (role === 'sender') return room.senderToken === token;
  return Boolean(room.receiverToken && room.receiverToken === token);
}

/**
 * Enforces that a sender can only transmit video metadata/chunks after a
 * receiver device has scanned the QR code and joined the room.
 */
export function canRelaySharePayload(
  room: SharedRoomRecord,
  fromRole: SharePeerRole,
  kind: 'json' | 'bin',
  msgType?: string
): { ok: true } | { ok: false; status: number; error: string } {
  if (fromRole === 'sender') {
    const isTransferMessage =
      kind === 'bin' ||
      msgType === 'share:meta' ||
      msgType === 'share:ack' ||
      msgType === 'share:complete';
    if (isTransferMessage && (!room.receiverJoined || !room.receiverToken)) {
      return {
        ok: false,
        status: 409,
        error: 'Receiver must scan the QR code before videos can be sent.',
      };
    }
  }
  return { ok: true };
}

export function pushToShareInbox(
  room: SharedRoomRecord,
  targetRole: SharePeerRole,
  kind: 'json' | 'bin',
  data: unknown
): boolean {
  room.lastActiveAt = Date.now();
  const inbox = targetRole === 'sender' ? room.senderInbox : room.receiverInbox;
  if (kind === 'bin' && inbox.length >= MAX_INBOX_FRAMES) {
    return false;
  }
  const seq =
    targetRole === 'sender' ? (room.senderSeq += 1) : (room.receiverSeq += 1);
  inbox.push({ seq, kind, data });
  if (inbox.length > MAX_INBOX_FRAMES + 40) {
    inbox.splice(0, inbox.length - (MAX_INBOX_FRAMES + 40));
  }
  return true;
}

export function drainShareInbox(
  room: SharedRoomRecord,
  role: SharePeerRole,
  afterSeq: number
): { items: QueuedShareItem[]; latestSeq: number } {
  const now = Date.now();
  room.lastActiveAt = now;
  if (role === 'sender') {
    room.senderLastActiveAt = now;
  } else {
    room.receiverLastActiveAt = now;
  }
  const inbox = role === 'sender' ? room.senderInbox : room.receiverInbox;
  const trimmed = inbox.filter((item) => item.seq > afterSeq);
  // Keep only items above afterSeq so acknowledged frames free RAM immediately
  if (role === 'sender') {
    room.senderInbox = trimmed;
  } else {
    room.receiverInbox = trimmed;
  }
  const latestSeq =
    trimmed.length > 0 ? trimmed[trimmed.length - 1].seq : afterSeq;
  return { items: trimmed, latestSeq };
}
