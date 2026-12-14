export type ShareAssetKind = 'seg' | 'key' | 'map' | 'direct';

export const QR_SHARE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const QR_SHARE_CODE_LENGTH = 6;
export const QR_SHARE_CHUNK_BYTES = 48 * 1024;
export const SHARE_BINARY_HEADER_BYTES = 15;
const SHARE_FRAME_MAGIC_0 = 0x53; // 'S'
const SHARE_FRAME_MAGIC_1 = 0x52; // 'R'

const KIND_TO_BYTE: Record<ShareAssetKind, number> = {
  seg: 0,
  key: 1,
  map: 2,
  direct: 3,
};

const BYTE_TO_KIND: ShareAssetKind[] = ['seg', 'key', 'map', 'direct'];

export interface ShareBinaryFrame {
  kind: ShareAssetKind;
  index: number;
  offset: number;
  totalLength: number;
  payload: Uint8Array;
}

export function generateQrShareCode(length = QR_SHARE_CODE_LENGTH): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    const idx = Math.floor(Math.random() * QR_SHARE_CODE_ALPHABET.length);
    out += QR_SHARE_CODE_ALPHABET[idx];
  }
  return out;
}

export function normalizeQrShareCode(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 4 || cleaned.length > 12) return '';
  return cleaned;
}

/**
 * Extracts a normalized share room code from a scanned QR URL, `sora-share://` URI,
 * or raw manual share code.
 */
export function parseQrShareCode(input: string | null | undefined): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (trimmed.indexOf('://') !== -1 || trimmed.indexOf('receive=') !== -1) {
    try {
      const normalizedUri = trimmed.startsWith('sora-share://')
        ? `https://sora.local/?receive=${encodeURIComponent(trimmed.slice('sora-share://'.length))}`
        : trimmed;
      const parsed = new URL(normalizedUri, 'https://sora.local');
      const paramCode = parsed.searchParams.get('receive') || parsed.searchParams.get('code');
      const norm = normalizeQrShareCode(paramCode);
      if (norm) return norm;
    } catch {
      // fall through to raw parsing
    }
  }

  const direct = normalizeQrShareCode(trimmed);
  return direct || null;
}

export function buildQrShareUrl(origin: string, code: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cleanCode = normalizeQrShareCode(code) || code.trim().toUpperCase();
  return `${cleanOrigin}/downloads?receive=${encodeURIComponent(cleanCode)}`;
}

export function encodeShareBinaryFrame(frame: ShareBinaryFrame): ArrayBuffer {
  const payload = frame.payload;
  const buf = new ArrayBuffer(SHARE_BINARY_HEADER_BYTES + payload.byteLength);
  const view = new DataView(buf);
  view.setUint8(0, SHARE_FRAME_MAGIC_0);
  view.setUint8(1, SHARE_FRAME_MAGIC_1);
  view.setUint8(2, KIND_TO_BYTE[frame.kind] ?? 0);
  view.setUint32(3, Math.max(0, Math.floor(frame.index)), false);
  view.setUint32(7, Math.max(0, Math.floor(frame.offset)), false);
  view.setUint32(11, Math.max(0, Math.floor(frame.totalLength)), false);
  new Uint8Array(buf, SHARE_BINARY_HEADER_BYTES).set(payload);
  return buf;
}

export function decodeShareBinaryFrame(buffer: ArrayBuffer): ShareBinaryFrame | null {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < SHARE_BINARY_HEADER_BYTES) {
    return null;
  }
  const view = new DataView(buffer);
  if (view.getUint8(0) !== SHARE_FRAME_MAGIC_0 || view.getUint8(1) !== SHARE_FRAME_MAGIC_1) {
    return null;
  }
  const kindByte = view.getUint8(2);
  const kind = BYTE_TO_KIND[kindByte];
  if (!kind) return null;
  const index = view.getUint32(3, false);
  const offset = view.getUint32(7, false);
  const totalLength = view.getUint32(11, false);
  const payload = new Uint8Array(buffer, SHARE_BINARY_HEADER_BYTES);
  return { kind, index, offset, totalLength, payload };
}

export function buildShareWebSocketUrl(loc?: { protocol: string; host: string }): string {
  const target =
    loc ||
    (typeof window !== 'undefined'
      ? { protocol: window.location.protocol, host: window.location.host }
      : { protocol: 'https:', host: 'localhost:3000' });
  const wsProto = target.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${target.host}/ws/share`;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

