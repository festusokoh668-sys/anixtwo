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
  const alphabetLen = QR_SHARE_CODE_ALPHABET.length;
  const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen;
  let out = '';
  const hasCrypto =
    typeof globalThis !== 'undefined' &&
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function';

  if (hasCrypto) {
    const buf = new Uint8Array(Math.max(16, length * 3));
    while (out.length < length) {
      globalThis.crypto.getRandomValues(buf);
      for (let i = 0; i < buf.length && out.length < length; i += 1) {
        const byteVal = buf[i];
        if (byteVal < maxUnbiased) {
          out += QR_SHARE_CODE_ALPHABET.charAt(byteVal % alphabetLen);
        }
      }
    }
    return out;
  }

  for (let i = 0; i < length; i += 1) {
    const idx = Math.floor(Math.random() * alphabetLen);
    out += QR_SHARE_CODE_ALPHABET.charAt(idx);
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

export function resolvePublicShareOrigin(rawOrigin: string): string {
  const clean = String(rawOrigin || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return clean;
    const host = parsed.host.replace(/^ais-dev-/i, 'ais-pre-');
    return `${parsed.protocol}//${host}`;
  } catch {
    return clean;
  }
}

export function isDevPreviewOrigin(rawOrigin?: string | null): boolean {
  const clean = String(rawOrigin || '').trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return /^ais-dev-/i.test(parsed.hostname || parsed.host || '');
  } catch {
    return false;
  }
}

function normalizeHttpOrigin(rawOrigin?: string | null): string {
  const clean = String(rawOrigin || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return `${parsed.protocol}//${parsed.host}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * Computes ordered candidate relay base origins for the sender.
 * When running inside a private `ais-dev-*` preview, public hosts (`ais-pre-*`,
 * configured fallback, default live origin) are tried BEFORE same-origin (`''`)
 * so unauthenticated phones scanning the QR can reach the relay directly.
 */
export function buildSenderCandidateRelayBases(params: {
  currentOrigin?: string | null;
  fallbackRelayOrigin?: string | null;
  defaultMainWebUrl?: string | null;
}): string[] {
  const curNorm = normalizeHttpOrigin(params.currentOrigin);
  const publicFromCur = curNorm ? resolvePublicShareOrigin(curNorm) : '';
  const cleanFallback = normalizeHttpOrigin(
    params.fallbackRelayOrigin ? resolvePublicShareOrigin(params.fallbackRelayOrigin) : ''
  );
  const cleanDefault = normalizeHttpOrigin(
    params.defaultMainWebUrl ? resolvePublicShareOrigin(params.defaultMainWebUrl) : ''
  );

  const publicCandidates: string[] = [];
  const seen = new Set<string>();
  const pushUniquePublic = (origin: string) => {
    if (!origin || origin === curNorm || seen.has(origin)) return;
    seen.add(origin);
    publicCandidates.push(origin);
  };

  pushUniquePublic(publicFromCur);
  pushUniquePublic(cleanFallback);
  pushUniquePublic(cleanDefault);

  if (isDevPreviewOrigin(curNorm)) {
    return publicCandidates.concat(['']);
  }
  return [''].concat(publicCandidates);
}

/**
 * Computes ordered candidate relay base origins for the receiver.
 * Always prioritizes explicit QR relay origin, then same-origin (`''`),
 * followed by public mirror, configured fallback, and default live URL.
 */
export function buildReceiverCandidateRelayBases(params: {
  parsedRelayOrigin?: string | null;
  currentOrigin?: string | null;
  fallbackRelayOrigin?: string | null;
  defaultMainWebUrl?: string | null;
}): string[] {
  const curNorm = normalizeHttpOrigin(params.currentOrigin);
  const out: string[] = [];
  const seenOrigins = new Set<string>();
  let hasSameOrigin = false;

  const pushOrigin = (raw?: string | null, resolvePublic = false) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) {
      if (!hasSameOrigin) {
        hasSameOrigin = true;
        out.push('');
      }
      return;
    }
    const normalized = normalizeHttpOrigin(
      resolvePublic ? resolvePublicShareOrigin(trimmed) : trimmed
    );
    if (!normalized) return;
    if (normalized === curNorm) {
      if (!hasSameOrigin) {
        hasSameOrigin = true;
        out.push('');
      }
      return;
    }
    if (seenOrigins.has(normalized)) return;
    seenOrigins.add(normalized);
    out.push(normalized);
  };

  pushOrigin(params.parsedRelayOrigin, false);
  pushOrigin('', false);
  if (curNorm) {
    pushOrigin(resolvePublicShareOrigin(curNorm), false);
  }
  pushOrigin(params.fallbackRelayOrigin, true);
  pushOrigin(params.defaultMainWebUrl, true);

  return out;
}

export function buildQrShareUrl(
  origin: string,
  code: string,
  relayOrigin?: string | null
): string {
  const cleanOrigin = resolvePublicShareOrigin(origin);
  const cleanCode = normalizeQrShareCode(code) || code.trim().toUpperCase();
  let url = `${cleanOrigin}/downloads?receive=${encodeURIComponent(cleanCode)}`;
  if (relayOrigin && typeof relayOrigin === 'string') {
    const cleanRelay = resolvePublicShareOrigin(relayOrigin);
    if (cleanRelay && cleanRelay !== cleanOrigin) {
      url += `&relay=${encodeURIComponent(cleanRelay)}`;
    }
  }
  return url;
}

export interface ParsedQrShareRoomInput {
  kind: 'room';
  code: string;
  relayOrigin?: string;
}

export interface ParsedQrShareP2pInput {
  kind: 'p2p';
  token: string;
  payload: DirectP2pQrPayload;
}

export type ParsedQrShareInput = ParsedQrShareRoomInput | ParsedQrShareP2pInput;

export interface DirectP2pQrPayload {
  v: 1;
  t: 'o' | 'a';
  c: string;
  s: string;
  k: string[];
}

const P2P_DICT: Array<[string, string]> = [
  ['~0', 'v=0\r\no=- '],
  ['~1', 'IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n'],
  ['~2', 'a=ice-ufrag:'],
  ['~3', 'a=ice-pwd:'],
  ['~4', 'a=fingerprint:sha-256 '],
  ['~5', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\n'],
  ['~6', 'a=ice-options:trickle\r\n'],
  ['~7', 'a=sctp-port:5000\r\n'],
  ['~8', 'a=max-message-size:'],
  ['~9', ' typ host generation 0 '],
  ['~A', ' typ srflx raddr '],
  ['~B', 'network-cost '],
  ['~C', 'candidate:'],
  ['~D', ' 1 udp '],
];

function compressSdpText(sdp: string): string {
  let out = sdp;
  for (let i = 0; i < P2P_DICT.length; i += 1) {
    const [token, phrase] = P2P_DICT[i];
    if (out.indexOf(phrase) !== -1) {
      out = out.split(phrase).join(token);
    }
  }
  return out;
}

function decompressSdpText(compact: string): string {
  let out = compact;
  for (let i = P2P_DICT.length - 1; i >= 0; i -= 1) {
    const [token, phrase] = P2P_DICT[i];
    if (out.indexOf(token) !== -1) {
      out = out.split(token).join(phrase);
    }
  }
  return out;
}

function toBase64Url(str: string): string {
  const bytes =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(str)
      : new Uint8Array(str.split('').map((ch) => ch.charCodeAt(0) & 0xff));
  return uint8ToBase64(bytes)
    .split('+')
    .join('-')
    .split('/')
    .join('_')
    .replace(/=+$/, '');
}

function fromBase64Url(token: string): string {
  let b64 = token.split('-').join('+').split('_').join('/');
  while (b64.length % 4 !== 0) b64 += '=';
  const bytes = base64ToUint8(b64);
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

export function prioritizeOfflineIceCandidates(candidates: string[], limit = 8): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < candidates.length; i += 1) {
    const raw = String(candidates[i] || '').trim();
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    unique.push(raw);
  }
  unique.sort((a, b) => {
    const score = (c: string): number => {
      const lower = c.toLowerCase();
      if (lower.indexOf(' typ host ') !== -1) {
        if (lower.indexOf('.local ') === -1 && /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(c)) {
          return 0; // Best: direct LAN IPv4 host candidate (same Wi-Fi or mobile hotspot)
        }
        return 1; // Host candidate (e.g. mDNS or IPv6)
      }
      if (lower.indexOf(' typ prflx ') !== -1 || lower.indexOf(' typ srflx ') !== -1) {
        return 2;
      }
      return 3;
    };
    return score(a) - score(b);
  });
  return unique.slice(0, Math.max(1, limit));
}

export function encodeDirectP2pQrPayload(payload: DirectP2pQrPayload): string {
  const compactObj = {
    v: 1 as const,
    t: payload.t,
    c: payload.c,
    s: compressSdpText(payload.s),
    k: prioritizeOfflineIceCandidates(payload.k, 8).map((cand) => compressSdpText(cand)),
  };
  return `sora-p2p://${toBase64Url(JSON.stringify(compactObj))}`;
}

export function decodeDirectP2pQrPayload(input: string): DirectP2pQrPayload | null {
  const trimmed = String(input || '').trim();
  if (!trimmed.toLowerCase().startsWith('sora-p2p://')) return null;
  const rawToken = trimmed.slice('sora-p2p://'.length).trim();
  if (!rawToken) return null;
  try {
    const jsonText = fromBase64Url(rawToken);
    const parsed = JSON.parse(jsonText) as Partial<DirectP2pQrPayload>;
    if (
      parsed &&
      parsed.v === 1 &&
      (parsed.t === 'o' || parsed.t === 'a') &&
      typeof parsed.c === 'string' &&
      typeof parsed.s === 'string' &&
      Array.isArray(parsed.k)
    ) {
      return {
        v: 1,
        t: parsed.t,
        c: normalizeQrShareCode(parsed.c) || parsed.c,
        s: decompressSdpText(parsed.s),
        k: parsed.k
          .filter((item): item is string => typeof item === 'string')
          .map((item) => decompressSdpText(item)),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function parseQrShareInput(input: string | null | undefined): ParsedQrShareInput | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (trimmed.toLowerCase().startsWith('sora-p2p://')) {
    const p2pPayload = decodeDirectP2pQrPayload(trimmed);
    if (p2pPayload) {
      return { kind: 'p2p', token: trimmed, payload: p2pPayload };
    }
    return null;
  }

  let relayOrigin: string | undefined;
  if (trimmed.indexOf('://') !== -1 || trimmed.indexOf('receive=') !== -1) {
    try {
      const normalizedUri = trimmed.startsWith('sora-share://')
        ? `https://sora.local/?receive=${encodeURIComponent(trimmed.slice('sora-share://'.length))}`
        : trimmed;
      const parsed = new URL(normalizedUri, 'https://sora.local');
      const paramCode = parsed.searchParams.get('receive') || parsed.searchParams.get('code');
      const relayParam = parsed.searchParams.get('relay');
      if (relayParam && /^https?:\/\//i.test(relayParam)) {
        relayOrigin = resolvePublicShareOrigin(relayParam);
      } else if (trimmed.indexOf('://') !== -1 && !trimmed.startsWith('sora-share://') && parsed.origin !== 'https://sora.local') {
        relayOrigin = resolvePublicShareOrigin(parsed.origin);
      }
      const norm = normalizeQrShareCode(paramCode);
      if (norm) {
        return relayOrigin ? { kind: 'room', code: norm, relayOrigin } : { kind: 'room', code: norm };
      }
    } catch {
      // fall through
    }
  }

  const code = parseQrShareCode(trimmed);
  return code ? { kind: 'room', code } : null;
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

export function buildShareWebSocketUrl(
  loc?: { protocol: string; host: string },
  relayOrigin?: string | null
): string {
  if (relayOrigin) {
    try {
      const parsed = new URL(relayOrigin);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${parsed.host}/ws/share`;
    } catch {
      // fall through
    }
  }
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

