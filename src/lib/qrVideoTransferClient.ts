import {
  cleanupPartialEpisodeSegments,
  getExistingEpisodeSegmentSummary,
  getOfflineEpisode,
  getOfflineVideoSegment,
  listEpisodeAssetDescriptors,
  putVideoSegmentsBatch,
  saveReceivedOfflineEpisode,
  type OfflineEpisodeRecord,
  type StoredVideoSegment,
} from './offlineStorage';
import { buildSegmentStorageKey } from '../utils/offlineManifestLogic';
import {
  base64ToUint8,
  buildQrShareUrl,
  buildReceiverCandidateRelayBases,
  buildSenderCandidateRelayBases,
  buildShareWebSocketUrl,
  decodeDirectP2pQrPayload,
  decodeShareBinaryFrame,
  encodeDirectP2pQrPayload,
  encodeShareBinaryFrame,
  generateQrShareCode,
  normalizeQrShareCode,
  parseQrShareInput,
  QR_SHARE_CHUNK_BYTES,
  resolvePublicShareOrigin,
  uint8ToBase64,
  type ShareAssetKind,
} from '../utils/qrVideoShareLogic';
import {
  computeBatchSummary,
  computeBufferChecksumHex,
  computeEpisodeIntegrityDigest,
  computeTransferEtaSeconds,
  createQueueItemsFromEpisodes,
  createQueueItemsFromWire,
  generateBatchId,
  generateTransferId,
  hasEnoughDeviceStorageForTransfer,
  resetFailedQueueItems,
  sanitizeTransferEpisodeRecord,
  serializeQueueItemsForWire,
  updateQueueItem,
  updateQueueItemByEpisodeId,
  validateIncomingBinaryFrameBounds,
  validateTransferMetaBounds,
  type ShareBatchSummary,
  type ShareQueueItemState,
  type ShareQueueWireItem,
  type ShareTransferMode,
} from '../utils/qrTransferQueueLogic';
import { DEFAULT_MAIN_WEB_URL } from '../utils/liveSyncLogic';
import { isPausedDeploymentResponse } from '../utils/streamFallbackLogic';
import { auth } from './firebase';
import {
  closeQrShareSignal,
  fetchQrShareSignal,
  publishQrShareSignalOffer,
  submitQrShareSignalAnswer,
  subscribeQrShareSignal,
  updateQrShareSignalOfferCandidates,
} from './firestoreService';

export type ShareTransferTransport = 'p2p' | 'relay';

export type ShareTransferStage =
  | 'connecting'
  | 'waiting_peer'
  | 'paired'
  | 'negotiating'
  | 'transferring'
  | 'verifying'
  | 'saving'
  | 'complete'
  | 'error'
  | 'cancelled';

export interface ShareTransferProgress {
  stage: ShareTransferStage;
  code: string;
  relayOrigin?: string;
  qrPayload?: string;
  p2pOfflineMode?: boolean;
  transferMode?: ShareTransferMode;
  peerConnected: boolean;
  transport: ShareTransferTransport | null;
  sendingEpisodeId?: string | null;
  sentEpisodeIds: string[];
  skippedEpisodeIds?: string[];
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds?: number | null;
  episode?: OfflineEpisodeRecord;
  batch?: ShareBatchSummary;
  errorMessage?: string;
}

export interface QrShareController {
  close: () => void;
}

export interface QrSenderSessionController extends QrShareController {
  sendEpisode: (episode: OfflineEpisodeRecord) => Promise<void>;
  sendEpisodes: (episodes: OfflineEpisodeRecord[]) => Promise<void>;
  removeFromQueue: (transferId: string) => void;
  pauseBatch: () => void;
  resumeBatch: () => void;
  retryFailed: () => Promise<void>;
  acceptDirectP2pAnswer: (rawScan: string) => Promise<void>;
}

export interface QrSenderSessionOptions {
  fallbackRelayOrigin?: string | null;
  transferMode?: ShareTransferMode;
}

export interface QrReceiverOptions {
  fallbackRelayOrigin?: string | null;
}

interface ShareMetaMessage {
  type: 'share:meta';
  transferId: string;
  transport: ShareTransferTransport;
  episode: OfflineEpisodeRecord;
  totalBytes: number;
  totalAssets: number;
  defaultSegMimeType?: string;
  skipIfExists?: boolean;
}

interface ShareRelayMessageItem {
  kind: 'json' | 'bin';
  data: unknown;
}

interface SharePollItem {
  seq: number;
  kind: 'json' | 'bin';
  data: unknown;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

const WS_PING_INTERVAL_MS = 15000;
const HTTP_BATCH_MAX_FRAMES = 8;
const HTTP_IDLE_POLL_MS = 220;
const HTTP_ACTIVE_POLL_MS = 15;
const HTTP_RETRY_MAX = 8;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultMimeForAsset(
  kind: ShareAssetKind,
  directMimeType?: string,
  defaultSegMimeType?: string
): string {
  if (kind === 'key') return 'application/octet-stream';
  if (kind === 'map') return 'video/mp4';
  if (kind === 'direct') return directMimeType || 'video/mp4';
  return defaultSegMimeType || 'video/mp2t';
}

function sendWsJson(ws: WebSocket, payload: unknown): boolean {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function getSignedInFirebaseUid(): string | null {
  try {
    const uid = auth.currentUser?.uid || '';
    if (!uid || uid.startsWith('local-')) return null;
    return uid;
  } catch {
    return null;
  }
}

async function safeParseJsonResponse(res: Response): Promise<{
  rawText: string;
  paused: boolean;
  data: Record<string, unknown> | null;
}> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch {
    rawText = '';
  }
  const paused = isPausedDeploymentResponse(res.status, rawText);
  if (!rawText) {
    return { rawText, paused, data: null };
  }
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (parsed && typeof parsed === 'object') {
      return { rawText, paused, data: parsed as Record<string, unknown> };
    }
  } catch {
    // non-JSON body (HTML 404/402/redirect)
  }
  return { rawText, paused, data: null };
}

function parseCandidateStringToInit(raw: string): RTCIceCandidateInit | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (trimmed.charAt(0) === '{') {
    try {
      const parsed = JSON.parse(trimmed) as RTCIceCandidateInit;
      if (parsed && typeof parsed.candidate === 'string') {
        return parsed;
      }
    } catch {
      return null;
    }
  }
  return { candidate: trimmed, sdpMid: '0', sdpMLineIndex: 0 };
}

function buildApiUrl(relayBase: string, path: string): string {
  if (!relayBase) return path;
  return `${relayBase.replace(/\/+$/, '')}${path}`;
}

const RECEIVER_TOKEN_CACHE_PREFIX = 'sora_qr_rx_tok_';
const receiverTokenMemoryCache = new Map<string, string>();

function getRememberedReceiverToken(code: string): string | null {
  const clean = normalizeQrShareCode(code);
  if (!clean) return null;
  const mem = receiverTokenMemoryCache.get(clean);
  if (mem) return mem;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const stored = sessionStorage.getItem(`${RECEIVER_TOKEN_CACHE_PREFIX}${clean}`);
      if (stored) {
        receiverTokenMemoryCache.set(clean, stored);
        return stored;
      }
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function rememberReceiverToken(code: string, token: string): void {
  const clean = normalizeQrShareCode(code);
  if (!clean || !token) return;
  receiverTokenMemoryCache.set(clean, token);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(`${RECEIVER_TOKEN_CACHE_PREFIX}${clean}`, token);
    }
  } catch {
    // ignore storage errors
  }
}

function clearRememberedReceiverToken(code: string): void {
  const clean = normalizeQrShareCode(code);
  if (!clean) return;
  receiverTokenMemoryCache.delete(clean);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(`${RECEIVER_TOKEN_CACHE_PREFIX}${clean}`);
    }
  } catch {
    // ignore storage errors
  }
}

async function createRoomOnRelayBase(
  relayBase: string
): Promise<
  | { ok: true; code: string; token: string; ephemeral?: boolean; supportsWebSocket: boolean }
  | { ok: false; status: number; paused?: boolean; message: string }
> {
  const url = buildApiUrl(relayBase, '/api/share/create');
  let lastStatus = 0;
  let lastPaused = false;
  let lastMessage = 'Unable to reach share relay.';

  // Try POST first, then GET in case a proxy blocks POST bodies with 403/405
  const attempts: Array<() => Promise<Response>> = [
    () =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        cache: 'no-store',
      }),
    () =>
      fetch(url, {
        method: 'GET',
        cache: 'no-store',
      }),
  ];

  for (let i = 0; i < attempts.length; i += 1) {
    try {
      const res = await attempts[i]();
      lastStatus = res.status;
      const persistenceHeader = (res.headers.get('X-Sora-Share-Persistence') || '').toLowerCase();
      const { paused, data } = await safeParseJsonResponse(res);
      if (paused) lastPaused = true;
      if (!res.ok) {
        lastMessage = paused
          ? 'App hosting is temporarily paused (HTTP 402).'
          : (data?.error ? String(data.error) : `HTTP ${res.status}`);
        continue;
      }
      if (data && data.ok && data.code && data.token) {
        const isEphemeral = Boolean(data.ephemeral) || persistenceHeader === 'ephemeral';
        const supportsWebSocket = data.supportsWebSocket !== false;
        return {
          ok: true,
          code: String(data.code),
          token: String(data.token),
          ephemeral: isEphemeral,
          supportsWebSocket,
        };
      }
      lastMessage = data?.error ? String(data.error) : 'Could not create QR share room.';
    } catch (err) {
      lastMessage = err instanceof Error ? err.message : 'Network error';
    }
  }

  return { ok: false, status: lastStatus, paused: lastPaused, message: lastMessage };
}

async function joinRoomOnRelayBase(
  relayBase: string,
  code: string,
  previousToken?: string | null
): Promise<
  | { ok: true; token: string; supportsWebSocket: boolean }
  | { ok: false; status: number; paused?: boolean; notFound?: boolean; conflict?: boolean; error: string }
> {
  const url = buildApiUrl(relayBase, '/api/share/join');
  try {
    const payload: Record<string, unknown> = { code };
    if (previousToken) {
      payload.previousToken = previousToken;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
    const { paused, data } = await safeParseJsonResponse(res);
    if (res.ok && data && data.ok && data.token) {
      return {
        ok: true,
        token: String(data.token),
        supportsWebSocket: data.supportsWebSocket !== false,
      };
    }
    if (paused) {
      return {
        ok: false,
        status: res.status || 402,
        paused: true,
        error: 'App hosting is paused on that link (HTTP 402).',
      };
    }
    const errText = data && typeof data.error === 'string' && data.error.trim()
      ? data.error.trim()
      : res.status === 404
      ? 'Share session expired or sender closed the QR screen.'
      : res.status === 409
      ? 'Another device is already receiving from this QR code.'
      : `HTTP ${res.status || 0}`;
    return {
      ok: false,
      status: res.status,
      notFound: res.status === 404 && Boolean(data),
      conflict: res.status === 409,
      error: errText,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

async function postShareMessages(
  relayBase: string,
  code: string,
  role: 'sender' | 'receiver',
  token: string,
  messages: ShareRelayMessageItem[],
  isCancelled: () => boolean
): Promise<{ ok: boolean; error?: string; fatal?: boolean }> {
  let pending = messages.slice();
  let retries = 0;
  const endpoint = buildApiUrl(relayBase, '/api/share/send');

  while (pending.length > 0 && !isCancelled()) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, role, token, messages: pending }),
        cache: 'no-store',
      });
      if (res.status === 404 || res.status === 403 || res.status === 409) {
        let errText = 'Share session expired or was closed.';
        try {
          const parsed = (await res.json()) as { error?: string };
          if (parsed && parsed.error) errText = String(parsed.error);
        } catch {
          // ignore
        }
        return { ok: false, error: errText, fatal: true };
      }
      if (!res.ok) {
        retries += 1;
        if (retries > HTTP_RETRY_MAX) {
          return { ok: false, error: 'Share relay temporarily unavailable.' };
        }
        await sleepMs(250);
        continue;
      }

      const data = (await res.json()) as {
        ok?: boolean;
        queueFull?: boolean;
        acceptedCount?: number;
      };
      if (data && data.queueFull) {
        const accepted =
          typeof data.acceptedCount === 'number' && data.acceptedCount > 0
            ? data.acceptedCount
            : 0;
        if (accepted > 0) {
          pending = pending.slice(accepted);
        }
        retries += 1;
        if (retries > 120) {
          return { ok: false, error: 'Receiver is too slow or disconnected.' };
        }
        await sleepMs(90);
        continue;
      }
      return { ok: true };
    } catch {
      retries += 1;
      if (retries > HTTP_RETRY_MAX) {
        return { ok: false, error: 'Network connection interrupted during share.' };
      }
      await sleepMs(300);
    }
  }

  return { ok: !isCancelled() };
}

function sendLeaveBeacon(
  relayBase: string,
  code: string,
  role: 'sender' | 'receiver',
  token: string
): void {
  if (!code || !token || typeof fetch !== 'function') return;
  const endpoint = buildApiUrl(relayBase, '/api/share/leave');
  const body = JSON.stringify({ code, role, token });
  try {
    if (!relayBase && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(endpoint, blob)) return;
    }
  } catch {
    // fall through
  }
  try {
    void fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // ignore
  }
}

async function waitForDataChannelDrain(
  dc: RTCDataChannel,
  isCancelled: () => boolean
): Promise<void> {
  const highWater = 512 * 1024;
  while (dc.readyState === 'open' && dc.bufferedAmount > highWater && !isCancelled()) {
    await sleepMs(16);
  }
}

async function waitForWsDrain(ws: WebSocket, isCancelled: () => boolean): Promise<void> {
  const highWater = 1024 * 1024;
  while (ws.readyState === WebSocket.OPEN && ws.bufferedAmount > highWater && !isCancelled()) {
    await sleepMs(20);
  }
}

async function gatherInitialIceCandidates(
  peer: RTCPeerConnection,
  timeoutMs = 1100
): Promise<string[]> {
  const collected: string[] = [];
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(collected.slice());
    };
    const timer = setTimeout(finish, timeoutMs);
    peer.onicecandidate = (ev) => {
      if (ev.candidate && ev.candidate.candidate) {
        if (collected.length < 24) {
          collected.push(ev.candidate.candidate);
        }
      } else {
        clearTimeout(timer);
        finish();
      }
    };
    peer.onicegatheringstatechange = () => {
      if (peer.iceGatheringState === 'complete') {
        clearTimeout(timer);
        finish();
      }
    };
  });
}

/**
 * Scan-first QR pairing session for sender:
 * 1) Creates room & emits QR code (`stage: 'waiting_peer'`) WITHOUT starting any transfer.
 * 2) Unlocks `stage: 'paired'` ONLY once the receiver device scans the QR code and joins.
 * 3) Allows sending multiple downloaded episodes sequentially over the paired connection.
 * 4) If server WS & HTTP relays all fail (e.g. HTTP 402 or offline), seamlessly generates a
 *    Direct Offline P2P WebRTC Offer QR so QR code generation never breaks.
 */
export function startQrPairSenderSession(
  onProgress: (state: ShareTransferProgress) => void,
  options?: QrSenderSessionOptions
): QrSenderSessionController {
  let closed = false;
  let ws: WebSocket | null = null;
  let wsConnectTimer: ReturnType<typeof setTimeout> | null = null;
  let wsPingTimer: ReturnType<typeof setInterval> | null = null;
  let transportMode: 'connecting' | 'ws' | 'http' | 'fs_p2p' | 'p2p_offline' = 'connecting';
  let httpPollTimer: ReturnType<typeof setTimeout> | null = null;
  let httpPollingActive = false;
  let httpInitStarted = false;
  let lastPollSeq = 0;

  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;
  let fsPc: RTCPeerConnection | null = null;
  let fsDc: RTCDataChannel | null = null;
  let fsUnsubscribe: (() => void) | null = null;
  let fsSignalPublished = false;

  let shareCode = '';
  let participantToken = '';
  let activeRelayBase = '';
  let ephemeralRelay = false;
  let qrPayload = '';
  let p2pOfflineMode = options?.transferMode === 'offline';
  const requestedTransferMode: ShareTransferMode =
    options?.transferMode === 'offline' ? 'offline' : 'online';

  let peerConnected = false;
  let peerLeft = false;
  let sendingEpisode: OfflineEpisodeRecord | null = null;
  let transferInFlight = false;
  let activeTransferId = '';
  let activeTransferResolve: (() => void) | null = null;
  let activeTransferReject: ((err: Error) => void) | null = null;
  let activeTransferSkippedDuplicate = false;
  const sentEpisodeIds: string[] = [];
  const skippedEpisodeIds: string[] = [];

  let batchId = generateBatchId();
  let queueItems: ShareQueueItemState[] = [];
  let queuePaused = false;
  let batchRunning = false;
  const queuedEpisodeMap = new Map<string, OfflineEpisodeRecord>();
  const forceOverwriteTransferIds = new Set<string>();
  const throwOnErrorTransferIds = new Set<string>();

  let currentSpeed = 0;
  let jsonSendChain: Promise<void> = Promise.resolve();

  const isCancelled = () => closed;

  const getPublicPageOrigin = () => {
    if (typeof window !== 'undefined' && window.location) {
      return resolvePublicShareOrigin(window.location.origin);
    }
    return resolvePublicShareOrigin(DEFAULT_MAIN_WEB_URL);
  };

  const buildActiveQrPayload = () => {
    if (qrPayload) return qrPayload;
    if (!shareCode) return '';
    return buildQrShareUrl(getPublicPageOrigin(), shareCode, activeRelayBase || null);
  };

  const buildCurrentBatchSummary = (): ShareBatchSummary | undefined => {
    if (queueItems.length === 0) return undefined;
    return computeBatchSummary(batchId, queueItems, queuePaused);
  };

  const emit = (partial: Partial<ShareTransferProgress>) => {
    if (closed) return;
    const activeTransport: ShareTransferTransport | null =
      partial.transport !== undefined
        ? partial.transport
        : dc && dc.readyState === 'open'
        ? 'p2p'
        : peerConnected
        ? 'relay'
        : null;

    const totalBytesVal = partial.totalBytes ?? (sendingEpisode?.totalBytes || 0);
    const transferredBytesVal = partial.transferredBytes ?? 0;
    const speedVal = partial.speedBytesPerSec ?? currentSpeed;
    const etaVal =
      partial.etaSeconds !== undefined
        ? partial.etaSeconds
        : transferInFlight && !queuePaused
        ? computeTransferEtaSeconds(Math.max(0, totalBytesVal - transferredBytesVal), speedVal)
        : null;

    onProgress({
      stage: partial.stage || (peerConnected ? 'paired' : 'connecting'),
      code: shareCode,
      relayOrigin: activeRelayBase || undefined,
      qrPayload: partial.qrPayload !== undefined ? partial.qrPayload : buildActiveQrPayload(),
      p2pOfflineMode: partial.p2pOfflineMode !== undefined ? partial.p2pOfflineMode : p2pOfflineMode,
      transferMode: requestedTransferMode,
      peerConnected: partial.peerConnected !== undefined ? partial.peerConnected : peerConnected,
      transport: activeTransport,
      sendingEpisodeId:
        partial.sendingEpisodeId !== undefined
          ? partial.sendingEpisodeId
          : sendingEpisode
          ? sendingEpisode.id
          : null,
      sentEpisodeIds: sentEpisodeIds.slice(),
      skippedEpisodeIds: skippedEpisodeIds.slice(),
      percent: partial.percent ?? 0,
      transferredBytes: transferredBytesVal,
      totalBytes: totalBytesVal,
      speedBytesPerSec: speedVal,
      etaSeconds: etaVal,
      episode: partial.episode !== undefined ? partial.episode : sendingEpisode || undefined,
      batch: partial.batch !== undefined ? partial.batch : buildCurrentBatchSummary(),
      errorMessage: partial.errorMessage,
    });
  };

  const clearWsTimers = () => {
    if (wsConnectTimer) {
      clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    if (wsPingTimer) {
      clearInterval(wsPingTimer);
      wsPingTimer = null;
    }
  };

  const cleanupFsPeer = () => {
    if (fsUnsubscribe) {
      try {
        fsUnsubscribe();
      } catch {
        // ignore
      }
      fsUnsubscribe = null;
    }
    if (fsDc) {
      try {
        fsDc.close();
      } catch {
        // ignore
      }
      fsDc = null;
    }
    if (fsPc) {
      try {
        fsPc.close();
      } catch {
        // ignore
      }
      fsPc = null;
    }
  };

  const cleanupPeer = () => {
    if (dc) {
      try {
        dc.close();
      } catch {
        // ignore
      }
      dc = null;
    }
    if (pc) {
      try {
        pc.close();
      } catch {
        // ignore
      }
      pc = null;
    }
    cleanupFsPeer();
  };

  const closeAll = (leaveRoom = true) => {
    if (closed) return;
    closed = true;
    clearWsTimers();
    if (httpPollTimer) {
      clearTimeout(httpPollTimer);
      httpPollTimer = null;
    }
    if (activeTransferReject) {
      activeTransferReject(new Error('Share session closed.'));
      activeTransferResolve = null;
      activeTransferReject = null;
    }
    cleanupPeer();
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (leaveRoom && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'share:leave' }));
        }
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }
    if (leaveRoom && shareCode && participantToken) {
      sendLeaveBeacon(activeRelayBase, shareCode, 'sender', participantToken);
    }
    if (leaveRoom && fsSignalPublished && shareCode) {
      void closeQrShareSignal(shareCode).catch(() => {});
    }
  };

  const sendControlJson = (payload: Record<string, unknown>): Promise<void> => {
    if (closed) return Promise.resolve();
    if (transportMode === 'p2p_offline' || transportMode === 'fs_p2p') {
      if (dc && dc.readyState === 'open') {
        dc.send(JSON.stringify(payload));
      }
      return Promise.resolve();
    }
    if (dc && dc.readyState === 'open') {
      try {
        dc.send(JSON.stringify(payload));
        return Promise.resolve();
      } catch {
        // fall through to WS / HTTP
      }
    }
    if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
      sendWsJson(ws, payload);
      return Promise.resolve();
    }
    if (!shareCode || !participantToken) {
      return Promise.resolve();
    }
    const targetCode = shareCode;
    const targetToken = participantToken;
    const targetRelay = activeRelayBase;
    jsonSendChain = jsonSendChain.then(async () => {
      if (closed) return;
      const result = await postShareMessages(
        targetRelay,
        targetCode,
        'sender',
        targetToken,
        [{ kind: 'json', data: payload }],
        isCancelled
      );
      if (!result.ok && result.fatal && !closed) {
        if (
          (dc && dc.readyState === 'open') ||
          transportMode === 'fs_p2p' ||
          transportMode === 'p2p_offline' ||
          (ws && ws.readyState === WebSocket.OPEN)
        ) {
          return;
        }
        emit({ stage: 'error', errorMessage: result.error || 'Share session closed.' });
      }
    });
    return jsonSendChain;
  };

  const syncQueueToReceiver = () => {
    if (closed || !peerConnected || queueItems.length === 0) return;
    let wireItems = serializeQueueItemsForWire(queueItems);
    let payload: Record<string, unknown> = {
      type: 'share:ack',
      event: 'batch_queue',
      batchId,
      isPaused: queuePaused,
      items: wireItems,
    };
    if (JSON.stringify(payload).length > 50_000) {
      wireItems = wireItems.map((it) => ({
        ...it,
        posterImage: undefined,
      }));
      payload = {
        type: 'share:ack',
        event: 'batch_queue',
        batchId,
        isPaused: queuePaused,
        items: wireItems,
      };
    }
    void sendControlJson(payload);
  };

  const handleTransferCompleteAck = (transferId?: string, skippedDuplicate = false) => {
    if (!transferInFlight) return;
    if (transferId && activeTransferId && transferId !== activeTransferId) return;
    const finishedEpisode = sendingEpisode;
    const finishedTransferId = activeTransferId;
    activeTransferSkippedDuplicate = skippedDuplicate;
    if (finishedEpisode) {
      if (sentEpisodeIds.indexOf(finishedEpisode.id) === -1) {
        sentEpisodeIds.push(finishedEpisode.id);
      }
      if (skippedDuplicate && skippedEpisodeIds.indexOf(finishedEpisode.id) === -1) {
        skippedEpisodeIds.push(finishedEpisode.id);
      }
    }
    if (finishedTransferId) {
      const doneSize = finishedEpisode?.totalBytes || 0;
      queueItems = updateQueueItem(queueItems, finishedTransferId, {
        status: 'completed',
        percent: 100,
        transferredBytes: doneSize,
        speedBytesPerSec: 0,
        etaSeconds: null,
        skippedDuplicate,
        errorMessage: undefined,
      });
    }
    transferInFlight = false;
    activeTransferId = '';
    sendingEpisode = null;
    const resolver = activeTransferResolve;
    activeTransferResolve = null;
    activeTransferReject = null;
    if (resolver) resolver();
    if (!batchRunning) {
      emit({
        stage: 'paired',
        peerConnected: true,
        sendingEpisodeId: null,
        percent: 100,
        transferredBytes: finishedEpisode?.totalBytes || 0,
        totalBytes: finishedEpisode?.totalBytes || 0,
        etaSeconds: null,
        episode: finishedEpisode || undefined,
      });
    }
  };

  const startBackgroundWebRtcUpgrade = () => {
    if (closed || pc || typeof RTCPeerConnection === 'undefined') return;
    try {
      const peer = new RTCPeerConnection(RTC_CONFIG);
      pc = peer;

      const channel = peer.createDataChannel('sora-video', { ordered: true });
      channel.binaryType = 'arraybuffer';
      dc = channel;

      channel.onopen = () => {
        if (!closed && !transferInFlight && peerConnected) {
          emit({ stage: 'paired', transport: 'p2p', peerConnected: true });
        }
      };

      channel.onmessage = (ev) => {
        if (closed || typeof ev.data !== 'string') return;
        try {
          const msg = JSON.parse(ev.data) as Record<string, unknown>;
          handleControlMessage(msg);
        } catch {
          // ignore
        }
      };

      peer.onicecandidate = (event) => {
        if (event.candidate && !closed && transportMode !== 'p2p_offline') {
          void sendControlJson({
            type: 'share:signal',
            signalType: 'candidate',
            candidate: event.candidate.toJSON(),
          });
        }
      };

      peer
        .createOffer()
        .then((offer) => peer.setLocalDescription(offer).then(() => offer))
        .then((offer) => {
          if (closed) return;
          void sendControlJson({
            type: 'share:signal',
            signalType: 'offer',
            sdp: offer,
          });
        })
        .catch(() => {
          // Keep relay active cleanly if P2P upgrade isn't supported
        });
    } catch {
      // Relay handles all transfers seamlessly
    }
  };

  function handleControlMessage(msg: Record<string, unknown>) {
    if (closed) return;
    const type = String(msg.type || '');
    if (type === 'share:pong' || type === 'share:resumed') {
      if (type === 'share:resumed' && transportMode !== 'fs_p2p' && transportMode !== 'p2p_offline') {
        transportMode = 'ws';
      }
      return;
    }

    if (type === 'share:resume_failed') {
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
      clearWsTimers();
      if (transportMode === 'ws' || transportMode === 'connecting') {
        transportMode = 'http';
      }
      startHttpPolling();
      return;
    }

    if (type === 'share:created') {
      shareCode = String(msg.code || '');
      if (msg.token) participantToken = String(msg.token);
      qrPayload = buildQrShareUrl(getPublicPageOrigin(), shareCode, activeRelayBase || null);
      emit({ stage: 'waiting_peer', peerConnected: false, percent: 0 });
      return;
    }

    if (type === 'share:peer_joined') {
      if (peerConnected) return;
      peerConnected = true;
      peerLeft = false;
      cleanupFsPeer();
      emit({
        stage: 'paired',
        peerConnected: true,
        transport: 'relay',
        percent: 0,
      });
      startBackgroundWebRtcUpgrade();
      return;
    }

    if (type === 'share:signal' && pc) {
      const signalType = String(msg.signalType || '');
      if (signalType === 'answer' && msg.sdp) {
        void pc
          .setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit))
          .catch(() => {});
      } else if (signalType === 'candidate' && msg.candidate) {
        void pc
          .addIceCandidate(new RTCIceCandidate(msg.candidate as RTCIceCandidateInit))
          .catch(() => {});
      }
      return;
    }

    if (type === 'share:ack' && msg.event === 'skipped_duplicate') {
      handleTransferCompleteAck(
        typeof msg.transferId === 'string' ? msg.transferId : undefined,
        true
      );
      return;
    }

    if (type === 'share:complete') {
      handleTransferCompleteAck(
        typeof msg.transferId === 'string' ? msg.transferId : undefined,
        false
      );
      return;
    }

    if (type === 'share:peer_left') {
      peerConnected = false;
      if (transferInFlight && activeTransferReject) {
        peerLeft = true;
        activeTransferReject(new Error('Receiver disconnected during transfer.'));
        activeTransferResolve = null;
        activeTransferReject = null;
        transferInFlight = false;
        sendingEpisode = null;
        emit({
          stage: 'error',
          peerConnected: false,
          errorMessage: 'Receiver disconnected during transfer. Generate a new QR code to pair again.',
        });
        return;
      }
      // If no transfer was active yet (e.g. receiver switched browser or tapped retry),
      // return seamlessly to waiting_peer with the SAME QR code ready for re-scan.
      peerLeft = false;
      if (dc || pc) {
        if (dc) {
          try {
            dc.close();
          } catch {
            // ignore
          }
          dc = null;
        }
        if (pc) {
          try {
            pc.close();
          } catch {
            // ignore
          }
          pc = null;
        }
      }
      emit({
        stage: 'waiting_peer',
        peerConnected: false,
        transport: null,
        sendingEpisodeId: null,
        percent: 0,
      });
      return;
    }

    if (type === 'share:error') {
      const errText = String(msg.message || 'Share error occurred.');
      if (
        !transferInFlight &&
        httpPollingActive &&
        /expired|was closed|not found/i.test(errText)
      ) {
        if (ws) {
          try {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onerror = null;
            ws.onclose = null;
            ws.close();
          } catch {
            // ignore
          }
          ws = null;
        }
        clearWsTimers();
        if (transportMode === 'ws') {
          transportMode = 'http';
        }
        return;
      }
      if (activeTransferReject) {
        activeTransferReject(new Error(errText));
        activeTransferResolve = null;
        activeTransferReject = null;
      }
      transferInFlight = false;
      sendingEpisode = null;
      emit({
        stage: 'error',
        errorMessage: errText,
      });
    }
  }

  const startHttpPolling = () => {
    if (closed || httpPollingActive || !shareCode || !participantToken) return;
    httpPollingActive = true;
    let consecutiveFailures = 0;
    let consecutiveNotFound = 0;

    const pollOnce = async () => {
      if (closed) {
        httpPollingActive = false;
        return;
      }
      let nextDelay = HTTP_IDLE_POLL_MS;
      try {
        const path =
          `/api/share/poll?code=${encodeURIComponent(shareCode)}` +
          `&role=sender&token=${encodeURIComponent(participantToken)}` +
          `&after=${lastPollSeq}`;
        const res = await fetch(buildApiUrl(activeRelayBase, path), { cache: 'no-store' });
        if (res.status === 404 || res.status === 403) {
          consecutiveNotFound += 1;
          const maxTransientNotFound = ephemeralRelay ? 1 : 5;
          if (
            consecutiveNotFound <= maxTransientNotFound &&
            !closed &&
            transportMode !== 'fs_p2p' &&
            transportMode !== 'p2p_offline'
          ) {
            nextDelay = consecutiveNotFound * 450;
            httpPollTimer = setTimeout(() => {
              void pollOnce();
            }, nextDelay);
            return;
          }
          // If WebRTC P2P DataChannel is already open, stop polling quietly without interrupting P2P
          if (dc && dc.readyState === 'open') {
            httpPollingActive = false;
            return;
          }
          // If Firestore WebRTC signaling is published & waiting, keep the QR code alive via fs_p2p
          if (!closed && fsSignalPublished && !peerConnected) {
            transportMode = 'fs_p2p';
            httpPollingActive = false;
            emit({
              stage: 'waiting_peer',
              peerConnected: false,
              percent: 0,
            });
            return;
          }
          // On stateless serverless relays where memory is not sticky across requests and user is unsigned,
          // automatically switch to Direct Offline P2P QR before failing so sharing still works.
          if (!closed && !peerConnected && ephemeralRelay) {
            httpPollingActive = false;
            const switched = await initDirectP2pOfferQr();
            if (switched || closed) {
              return;
            }
          }
          if (!closed && transportMode !== 'fs_p2p' && transportMode !== 'p2p_offline') {
            let errMsg = 'Share session expired or was closed.';
            try {
              const errBody = (await res.json()) as { error?: string };
              if (errBody && errBody.error) errMsg = String(errBody.error);
            } catch {
              // ignore
            }
            emit({ stage: 'error', peerConnected: false, errorMessage: errMsg });
            closeAll(false);
          }
          httpPollingActive = false;
          return;
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          ok?: boolean;
          items?: SharePollItem[];
          latestSeq?: number;
        };
        consecutiveFailures = 0;
        consecutiveNotFound = 0;
        const items = Array.isArray(data.items) ? data.items : [];
        if (typeof data.latestSeq === 'number' && data.latestSeq > lastPollSeq) {
          lastPollSeq = data.latestSeq;
        }
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (item.seq > lastPollSeq) lastPollSeq = item.seq;
          if (item.kind === 'json' && item.data && typeof item.data === 'object') {
            handleControlMessage(item.data as Record<string, unknown>);
          }
        }
        if (items.length > 0) {
          nextDelay = HTTP_ACTIVE_POLL_MS;
        }
      } catch {
        consecutiveFailures += 1;
        if (consecutiveFailures > HTTP_RETRY_MAX) {
          if (!closed) {
            emit({
              stage: 'error',
              peerConnected: false,
              errorMessage: 'Unable to reach share relay server. Please try again.',
            });
            closeAll(false);
          }
          httpPollingActive = false;
          return;
        }
        nextDelay = 700;
      }

      if (!closed) {
        httpPollTimer = setTimeout(() => {
          void pollOnce();
        }, nextDelay);
      } else {
        httpPollingActive = false;
      }
    };

    httpPollTimer = setTimeout(() => {
      void pollOnce();
    }, 30);
  };

  const initDirectP2pOfferQr = async (): Promise<boolean> => {
    if (closed || typeof RTCPeerConnection === 'undefined') return false;
    try {
      cleanupPeer();
      const localCode = generateQrShareCode(6);
      const peer = new RTCPeerConnection(RTC_CONFIG);
      pc = peer;

      const channel = peer.createDataChannel('sora-video', { ordered: true });
      channel.binaryType = 'arraybuffer';
      dc = channel;

      channel.onopen = () => {
        if (closed) return;
        peerConnected = true;
        peerLeft = false;
        transportMode = 'p2p_offline';
        emit({
          stage: 'paired',
          peerConnected: true,
          transport: 'p2p',
          p2pOfflineMode: true,
        });
      };

      channel.onclose = () => {
        if (closed || !peerConnected) return;
        peerConnected = false;
        peerLeft = true;
        emit({
          stage: 'error',
          peerConnected: false,
          errorMessage: 'Receiver disconnected.',
        });
      };

      channel.onmessage = (ev) => {
        if (closed || typeof ev.data !== 'string') return;
        try {
          const msg = JSON.parse(ev.data) as Record<string, unknown>;
          handleControlMessage(msg);
        } catch {
          // ignore
        }
      };

      const candPromise = gatherInitialIceCandidates(peer, 1800);
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const candidates = await candPromise;
      if (closed) return false;

      const sdp = (peer.localDescription && peer.localDescription.sdp) || offer.sdp || '';
      const token = encodeDirectP2pQrPayload({
        v: 1,
        t: 'o',
        c: localCode,
        s: sdp,
        k: candidates,
      });

      shareCode = localCode;
      qrPayload = token;
      p2pOfflineMode = true;
      transportMode = 'p2p_offline';
      emit({
        stage: 'waiting_peer',
        peerConnected: false,
        qrPayload: token,
        p2pOfflineMode: true,
        percent: 0,
      });
      return true;
    } catch {
      cleanupPeer();
      return false;
    }
  };

  const startFirestoreSignalPublisher = async (
    targetCode: string,
    senderUid: string
  ): Promise<boolean> => {
    if (closed || peerConnected || typeof RTCPeerConnection === 'undefined') return false;
    try {
      cleanupFsPeer();
      const peer = new RTCPeerConnection(RTC_CONFIG);
      fsPc = peer;

      const channel = peer.createDataChannel('sora-video', { ordered: true });
      channel.binaryType = 'arraybuffer';
      fsDc = channel;

      let remoteApplied = false;
      const appliedCandidateKeys = new Set<string>();
      const collectedCandidates: string[] = [];
      let candidateFlushTimer: ReturnType<typeof setTimeout> | null = null;

      channel.onopen = () => {
        if (closed) return;
        // Stop polling relay / discard relay PC if Firestore P2P won the pairing race
        if (httpPollTimer) {
          clearTimeout(httpPollTimer);
          httpPollTimer = null;
        }
        httpPollingActive = false;
        dc = channel;
        pc = peer;
        peerConnected = true;
        peerLeft = false;
        transportMode = 'fs_p2p';
        emit({
          stage: 'paired',
          peerConnected: true,
          transport: 'p2p',
          p2pOfflineMode: false,
          percent: 0,
        });
      };

      channel.onclose = () => {
        if (closed || transportMode !== 'fs_p2p' || !peerConnected) return;
        peerConnected = false;
        peerLeft = true;
        if (activeTransferReject) {
          activeTransferReject(new Error('Receiver closed the connection.'));
          activeTransferResolve = null;
          activeTransferReject = null;
        }
        transferInFlight = false;
        sendingEpisode = null;
        emit({
          stage: 'error',
          peerConnected: false,
          errorMessage: 'Receiver disconnected. Generate a new QR code to pair again.',
        });
      };

      channel.onmessage = (ev) => {
        if (closed || typeof ev.data !== 'string') return;
        try {
          handleControlMessage(JSON.parse(ev.data) as Record<string, unknown>);
        } catch {
          // ignore
        }
      };

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);

      const initialIceDone = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(finish, 1100);
        peer.onicecandidate = (ev) => {
          if (closed || fsPc !== peer) return;
          if (ev.candidate && ev.candidate.candidate) {
            const serialized = JSON.stringify(ev.candidate.toJSON());
            if (collectedCandidates.length < 14 && collectedCandidates.indexOf(serialized) === -1) {
              collectedCandidates.push(serialized);
              if (fsSignalPublished && !remoteApplied) {
                if (candidateFlushTimer) clearTimeout(candidateFlushTimer);
                candidateFlushTimer = setTimeout(() => {
                  if (closed || fsPc !== peer || remoteApplied) return;
                  const curSdp = (peer.localDescription && peer.localDescription.sdp) || offer.sdp || '';
                  void updateQrShareSignalOfferCandidates({
                    code: targetCode,
                    offerSdp: curSdp,
                    offerCandidates: collectedCandidates.slice(),
                  }).catch(() => {});
                }, 250);
              }
            }
          } else {
            clearTimeout(timer);
            finish();
          }
        };
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === 'complete') {
            clearTimeout(timer);
            finish();
          }
        };
      });

      await initialIceDone;
      if (closed || peerConnected || fsPc !== peer) {
        if (candidateFlushTimer) clearTimeout(candidateFlushTimer);
        return false;
      }

      const finalSdp = (peer.localDescription && peer.localDescription.sdp) || offer.sdp || '';
      const published = await publishQrShareSignalOffer({
        code: targetCode,
        senderUid,
        offerSdp: finalSdp,
        offerCandidates: collectedCandidates.slice(),
      });
      if (!published || closed || peerConnected || fsPc !== peer) {
        if (candidateFlushTimer) clearTimeout(candidateFlushTimer);
        return false;
      }
      fsSignalPublished = true;

      fsUnsubscribe = subscribeQrShareSignal(
        targetCode,
        (sig) => {
          if (closed || !sig || fsPc !== peer) return;
          if (!remoteApplied && sig.answerSdp && sig.status === 'paired') {
            remoteApplied = true;
            void peer
              .setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: sig.answerSdp }))
              .then(async () => {
                for (let i = 0; i < sig.answerCandidates.length; i += 1) {
                  const rawCand = sig.answerCandidates[i];
                  if (appliedCandidateKeys.has(rawCand)) continue;
                  appliedCandidateKeys.add(rawCand);
                  const init = parseCandidateStringToInit(rawCand);
                  if (init) {
                    await peer.addIceCandidate(new RTCIceCandidate(init)).catch(() => {});
                  }
                }
              })
              .catch(() => {});
          } else if (remoteApplied && sig.answerCandidates.length > 0) {
            for (let i = 0; i < sig.answerCandidates.length; i += 1) {
              const rawCand = sig.answerCandidates[i];
              if (appliedCandidateKeys.has(rawCand)) continue;
              appliedCandidateKeys.add(rawCand);
              const init = parseCandidateStringToInit(rawCand);
              if (init) {
                void peer.addIceCandidate(new RTCIceCandidate(init)).catch(() => {});
              }
            }
          }
        },
        () => {
          // Non-fatal; HTTP/WS relay remains active if listening fails
        }
      );
      return true;
    } catch {
      cleanupFsPeer();
      return false;
    }
  };

  const attachRelayWebSocketUpgrade = (relayBase: string) => {
    if (closed || typeof WebSocket === 'undefined' || !shareCode || !participantToken) return;
    try {
      const wsUrl = buildShareWebSocketUrl(undefined, relayBase || null);
      const sock = new WebSocket(wsUrl);
      ws = sock;

      sock.onopen = () => {
        if (closed || ws !== sock || transportMode === 'fs_p2p' || transportMode === 'p2p_offline') {
          try {
            sock.close();
          } catch {
            // ignore
          }
          return;
        }
        sendWsJson(sock, {
          type: 'share:resume',
          code: shareCode,
          role: 'sender',
          token: participantToken,
          after: lastPollSeq,
        });
        wsPingTimer = setInterval(() => {
          if (sock.readyState === WebSocket.OPEN) {
            sendWsJson(sock, { type: 'share:ping' });
          }
        }, WS_PING_INTERVAL_MS);
      };

      sock.onmessage = (event) => {
        if (closed || typeof event.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        handleControlMessage(msg);
      };

      sock.onerror = () => {
        if (ws === sock) {
          clearWsTimers();
          if (transportMode === 'ws') {
            transportMode = 'http';
            startHttpPolling();
          }
        }
      };

      sock.onclose = () => {
        if (ws === sock) {
          ws = null;
          clearWsTimers();
          if (!closed && transportMode === 'ws') {
            transportMode = 'http';
            startHttpPolling();
          }
        }
      };
    } catch {
      // HTTP polling remains cleanly active
    }
  };

  const initHttpOrFallbackSession = async () => {
    if (closed || httpInitStarted || shareCode) return;
    httpInitStarted = true;
    transportMode = 'http';

    const curOrigin =
      typeof window !== 'undefined' && window.location ? window.location.origin : '';
    const relayCandidates = buildSenderCandidateRelayBases({
      currentOrigin: curOrigin,
      fallbackRelayOrigin: options?.fallbackRelayOrigin,
      defaultMainWebUrl: DEFAULT_MAIN_WEB_URL,
    });
    let lastError = 'Unable to connect to share relay.';
    const signedInUid = getSignedInFirebaseUid();

    for (let i = 0; i < relayCandidates.length; i += 1) {
      if (closed) return;
      const base = relayCandidates[i];
      const result = await createRoomOnRelayBase(base);
      if (result.ok) {
        if (closed) return;
        activeRelayBase = base;
        ephemeralRelay = Boolean(result.ephemeral);
        shareCode = result.code;
        participantToken = result.token;
        qrPayload = buildQrShareUrl(getPublicPageOrigin(), shareCode, activeRelayBase || null);
        emit({ stage: 'waiting_peer', peerConnected: false, percent: 0 });
        startHttpPolling();
        if (!ephemeralRelay && result.supportsWebSocket) {
          attachRelayWebSocketUpgrade(activeRelayBase);
        }
        if (signedInUid) {
          void startFirestoreSignalPublisher(shareCode, signedInUid);
        }
        return;
      }
      lastError = result.message;
    }

    // All HTTP relays failed (e.g., serverless host unavailable or offline):
    // Try cloud Firestore signaling first so a single scan works without manual 2-way QR exchange.
    if (signedInUid) {
      const fsCode = generateQrShareCode(6);
      const fsOk = await startFirestoreSignalPublisher(fsCode, signedInUid);
      if (fsOk && !closed) {
        shareCode = fsCode;
        qrPayload = buildQrShareUrl(getPublicPageOrigin(), fsCode, null);
        p2pOfflineMode = false;
        transportMode = 'fs_p2p';
        emit({
          stage: 'waiting_peer',
          peerConnected: false,
          qrPayload,
          p2pOfflineMode: false,
          percent: 0,
        });
        return;
      }
    }

    // Last resort when offline & unsigned: generate Direct Offline P2P Offer QR
    const p2pStarted = await initDirectP2pOfferQr();
    if (!p2pStarted && !closed) {
      emit({
        stage: 'error',
        peerConnected: false,
        errorMessage: lastError,
      });
    }
  };

  const executeSingleEpisodeTransfer = async (
    episode: OfflineEpisodeRecord,
    transferId: string,
    skipIfExists: boolean,
    throwOnError: boolean
  ): Promise<void> => {
    if (closed) {
      throw new Error('Share session was closed.');
    }
    if (!peerConnected || peerLeft) {
      throw new Error('Receiver must scan the QR code before videos can be sent.');
    }
    if (transferInFlight) {
      throw new Error('Another video is already being sent. Please wait for it to finish.');
    }

    transferInFlight = true;
    activeTransferSkippedDuplicate = false;
    sendingEpisode = episode;
    activeTransferId = transferId;

    const useP2p = Boolean(dc && dc.readyState === 'open');
    const transport: ShareTransferTransport = useP2p ? 'p2p' : 'relay';
    let totalTransferBytes = episode.totalBytes || 1;
    let lastSpeedSampleAt = Date.now();
    let lastSpeedSampleBytes = 0;
    currentSpeed = 0;

    queueItems = updateQueueItem(queueItems, transferId, {
      status: 'preparing',
      percent: 0,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      errorMessage: undefined,
    });

    try {
      const { descriptors, totalBytes } = await listEpisodeAssetDescriptors(episode.id);
      if (closed || peerLeft) throw new Error('Share session ended.');
      if (descriptors.length === 0) {
        throw new Error('No offline video segments were found on this device.');
      }

      totalTransferBytes = totalBytes > 0 ? totalBytes : episode.totalBytes || 1;
      const metaBounds = validateTransferMetaBounds({
        totalBytes: totalTransferBytes,
        totalAssets: descriptors.length,
      });
      if (!metaBounds.ok) {
        throw new Error(metaBounds.message);
      }

      let defaultSegMimeType = 'video/mp2t';
      const firstSegDesc = descriptors.find((d) => d.kind === 'seg');
      if (firstSegDesc) {
        const probe = await getOfflineVideoSegment(episode.id, 'seg', firstSegDesc.index);
        if (probe && probe.mimeType) {
          defaultSegMimeType = probe.mimeType;
        }
      }
      if (closed || peerLeft) throw new Error('Share session ended.');

      const ackPromise = new Promise<void>((resolve, reject) => {
        activeTransferResolve = resolve;
        activeTransferReject = reject;
      });

      const metaMsg: ShareMetaMessage = {
        type: 'share:meta',
        transferId,
        transport,
        episode: {
          ...episode,
          totalBytes: totalTransferBytes,
        },
        totalBytes: totalTransferBytes,
        totalAssets: descriptors.length,
        defaultSegMimeType,
        skipIfExists,
      };
      await sendControlJson(metaMsg as unknown as Record<string, unknown>);

      // In case receiver already answered skipped_duplicate asynchronously right as meta landed
      if (!transferInFlight && activeTransferSkippedDuplicate) {
        await ackPromise;
        return;
      }

      let sentBytes = 0;
      const assetChecksums: Array<{ kind: string; index: number; checksum: string }> = [];

      queueItems = updateQueueItem(queueItems, transferId, {
        status: queuePaused ? 'paused' : 'sending',
        sizeBytes: totalTransferBytes,
        transferredBytes: 0,
        percent: 0,
      });

      emit({
        stage: 'transferring',
        transport,
        peerConnected: true,
        sendingEpisodeId: episode.id,
        percent: 0,
        transferredBytes: 0,
        totalBytes: totalTransferBytes,
        speedBytesPerSec: 0,
        etaSeconds: null,
        episode,
      });

      let lastUiEmitAt = 0;
      let httpBatch: ShareRelayMessageItem[] = [];
      let httpBatchBytes = 0;

      const updateTransferProgressMetrics = (pct: number) => {
        const etaSecs = !queuePaused
          ? computeTransferEtaSeconds(Math.max(0, totalTransferBytes - sentBytes), currentSpeed)
          : null;
        queueItems = updateQueueItem(queueItems, transferId, {
          status: queuePaused ? 'paused' : 'sending',
          sizeBytes: totalTransferBytes,
          transferredBytes: sentBytes,
          percent: pct,
          speedBytesPerSec: queuePaused ? 0 : currentSpeed,
          etaSeconds: etaSecs,
        });
        emit({
          stage: 'transferring',
          transport: dc && dc.readyState === 'open' ? 'p2p' : transport,
          peerConnected: true,
          sendingEpisodeId: episode.id,
          percent: pct,
          transferredBytes: sentBytes,
          totalBytes: totalTransferBytes,
          speedBytesPerSec: queuePaused ? 0 : currentSpeed,
          etaSeconds: etaSecs,
          episode,
        });
      };

      const flushHttpBatch = async () => {
        if (httpBatch.length === 0 || closed || peerLeft) return;
        const batch = httpBatch.slice();
        const bytesInBatch = httpBatchBytes;
        httpBatch = [];
        httpBatchBytes = 0;

        await jsonSendChain;
        const res = await postShareMessages(
          activeRelayBase,
          shareCode,
          'sender',
          participantToken,
          batch,
          () => closed || peerLeft
        );
        if (!res.ok) {
          throw new Error(res.error || 'Share transfer interrupted.');
        }

        sentBytes += bytesInBatch;
        const now = Date.now();
        if (now - lastSpeedSampleAt >= 350) {
          const elapsedSec = Math.max(0.05, (now - lastSpeedSampleAt) / 1000);
          const deltaBytes = sentBytes - lastSpeedSampleBytes;
          const instant = deltaBytes / elapsedSec;
          currentSpeed = currentSpeed > 0 ? currentSpeed * 0.65 + instant * 0.35 : instant;
          lastSpeedSampleAt = now;
          lastSpeedSampleBytes = sentBytes;
        }
        const pct = Math.min(99, Math.round((sentBytes / Math.max(1, totalTransferBytes)) * 99));
        updateTransferProgressMetrics(pct);
      };

      const waitIfQueuePaused = async () => {
        if (!queuePaused) return;
        let lastPauseEmitAt = 0;
        while (queuePaused && !closed && !peerLeft && transferInFlight) {
          const now = Date.now();
          if (now - lastPauseEmitAt > 1000) {
            lastPauseEmitAt = now;
            const pct = Math.min(99, Math.round((sentBytes / Math.max(1, totalTransferBytes)) * 99));
            updateTransferProgressMetrics(pct);
          }
          await sleepMs(180);
        }
        if (!closed && !peerLeft && transferInFlight) {
          lastSpeedSampleAt = Date.now();
          lastSpeedSampleBytes = sentBytes;
          const pct = Math.min(99, Math.round((sentBytes / Math.max(1, totalTransferBytes)) * 99));
          updateTransferProgressMetrics(pct);
        }
      };

      for (let i = 0; i < descriptors.length; i += 1) {
        if (closed || peerLeft || !transferInFlight) {
          if (activeTransferSkippedDuplicate) break;
          throw new Error('Share session ended.');
        }
        await waitIfQueuePaused();
        if (!transferInFlight && activeTransferSkippedDuplicate) break;

        const desc = descriptors[i];
        const seg = await getOfflineVideoSegment(episode.id, desc.kind, desc.index);
        if (closed || peerLeft) throw new Error('Share session ended.');
        if (!transferInFlight && activeTransferSkippedDuplicate) break;
        if (!seg || seg.data.byteLength <= 0) {
          throw new Error(`Missing stored segment ${desc.kind}/${desc.index}`);
        }

        assetChecksums.push({
          kind: desc.kind,
          index: desc.index,
          checksum: computeBufferChecksumHex(seg.data),
        });

        const totalAssetLen = seg.data.byteLength;
        const fullView = new Uint8Array(seg.data);

        for (let offset = 0; offset < totalAssetLen; offset += QR_SHARE_CHUNK_BYTES) {
          if (closed || peerLeft) throw new Error('Share session ended.');
          if (!transferInFlight && activeTransferSkippedDuplicate) break;
          await waitIfQueuePaused();
          if (!transferInFlight && activeTransferSkippedDuplicate) break;

          const end = Math.min(offset + QR_SHARE_CHUNK_BYTES, totalAssetLen);
          const slice = fullView.subarray(offset, end);
          const frameBuffer = encodeShareBinaryFrame({
            kind: desc.kind,
            index: desc.index,
            offset,
            totalLength: totalAssetLen,
            payload: slice,
          });

          if (dc && dc.readyState === 'open') {
            await waitForDataChannelDrain(dc, () => closed || peerLeft);
            if (closed || peerLeft || !dc || dc.readyState !== 'open') {
              throw new Error('Peer connection closed during transfer.');
            }
            dc.send(frameBuffer);
          } else if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
            await waitForWsDrain(ws, () => closed || peerLeft);
            if (closed || peerLeft) throw new Error('Share session ended.');
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(frameBuffer);
            } else {
              httpBatch.push({ kind: 'bin', data: uint8ToBase64(new Uint8Array(frameBuffer)) });
              httpBatchBytes += slice.byteLength;
              if (httpBatch.length >= HTTP_BATCH_MAX_FRAMES) {
                await flushHttpBatch();
              }
              continue;
            }
          } else if (transportMode === 'http' || (shareCode && participantToken)) {
            httpBatch.push({ kind: 'bin', data: uint8ToBase64(new Uint8Array(frameBuffer)) });
            httpBatchBytes += slice.byteLength;
            if (httpBatch.length >= HTTP_BATCH_MAX_FRAMES) {
              await flushHttpBatch();
            }
            continue;
          } else {
            throw new Error('Peer connection is not open.');
          }

          sentBytes += slice.byteLength;
          const now = Date.now();
          if (now - lastSpeedSampleAt >= 350) {
            const elapsedSec = Math.max(0.05, (now - lastSpeedSampleAt) / 1000);
            const deltaBytes = sentBytes - lastSpeedSampleBytes;
            const instant = deltaBytes / elapsedSec;
            currentSpeed = currentSpeed > 0 ? currentSpeed * 0.65 + instant * 0.35 : instant;
            lastSpeedSampleAt = now;
            lastSpeedSampleBytes = sentBytes;
          }

          if (now - lastUiEmitAt >= 150 || i === descriptors.length - 1) {
            lastUiEmitAt = now;
            const pct = Math.min(99, Math.round((sentBytes / Math.max(1, totalTransferBytes)) * 99));
            updateTransferProgressMetrics(pct);
          }
        }
        if (!transferInFlight && activeTransferSkippedDuplicate) break;
      }

      if (activeTransferSkippedDuplicate) {
        await ackPromise;
        return;
      }

      if (httpBatch.length > 0 && !closed && !peerLeft) {
        await flushHttpBatch();
      }

      if (!closed && !peerLeft && transferInFlight) {
        queueItems = updateQueueItem(queueItems, transferId, {
          status: 'verifying',
          percent: 99,
          transferredBytes: totalTransferBytes,
          etaSeconds: null,
        });
        const integrityDigest = await computeEpisodeIntegrityDigest(assetChecksums);
        if (closed || peerLeft) throw new Error('Share session ended.');
        await sendControlJson({
          type: 'share:ack',
          event: 'sender_done',
          transferId,
          totalAssets: descriptors.length,
          totalBytes: totalTransferBytes,
          integrityDigest,
        });
        emit({
          stage: 'saving',
          transport,
          peerConnected: true,
          sendingEpisodeId: episode.id,
          percent: 99,
          transferredBytes: totalTransferBytes,
          totalBytes: totalTransferBytes,
          speedBytesPerSec: currentSpeed,
          etaSeconds: null,
          episode,
        });
      }

      await ackPromise;
    } catch (err) {
      transferInFlight = false;
      activeTransferId = '';
      sendingEpisode = null;
      activeTransferResolve = null;
      activeTransferReject = null;
      if (closed) return;
      const msg = err instanceof Error ? err.message : 'Failed to send video.';
      queueItems = updateQueueItem(queueItems, transferId, {
        status: 'failed',
        speedBytesPerSec: 0,
        etaSeconds: null,
        errorMessage: msg,
      });
      if (!peerLeft && !throwOnError) {
        syncQueueToReceiver();
      }
      if (!peerLeft && throwOnError) {
        void sendControlJson({ type: 'share:error', message: msg });
        emit({ stage: 'error', errorMessage: msg });
      }
      if (throwOnError) {
        throw err;
      }
    }
  };

  const processBatchQueue = async (): Promise<void> => {
    if (batchRunning || closed || !peerConnected || peerLeft) return;
    batchRunning = true;
    try {
      while (!closed && peerConnected && !peerLeft && !queuePaused) {
        if (transferInFlight) {
          await sleepMs(100);
          continue;
        }
        const nextItem = queueItems.find((item) => item.status === 'waiting');
        if (!nextItem) break;
        const epRecord = queuedEpisodeMap.get(nextItem.episodeId);
        if (!epRecord) {
          queueItems = updateQueueItem(queueItems, nextItem.transferId, {
            status: 'failed',
            errorMessage: 'Episode record missing from downloads.',
          });
          syncQueueToReceiver();
          continue;
        }
        const shouldSkipIfExists = !forceOverwriteTransferIds.has(nextItem.transferId);
        const shouldThrow = throwOnErrorTransferIds.has(nextItem.transferId);
        forceOverwriteTransferIds.delete(nextItem.transferId);
        throwOnErrorTransferIds.delete(nextItem.transferId);
        try {
          await executeSingleEpisodeTransfer(epRecord, nextItem.transferId, shouldSkipIfExists, shouldThrow);
          syncQueueToReceiver();
        } catch (err) {
          syncQueueToReceiver();
          if (shouldThrow) {
            throw err;
          }
          if (closed || peerLeft || !peerConnected) break;
        }
      }
    } finally {
      batchRunning = false;
      if (!closed && peerConnected && !peerLeft && !transferInFlight) {
        emit({
          stage: 'paired',
          peerConnected: true,
          sendingEpisodeId: null,
          percent: 0,
          transferredBytes: 0,
          totalBytes: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
        });
      }
    }
  };

  const sendEpisode = async (episode: OfflineEpisodeRecord): Promise<void> => {
    if (closed) {
      throw new Error('Share session was closed.');
    }
    if (!peerConnected || peerLeft) {
      throw new Error('Receiver must scan the QR code before videos can be sent.');
    }
    if (transferInFlight || batchRunning) {
      await sendEpisodes([episode]);
      return;
    }
    const created = createQueueItemsFromEpisodes([episode], 'sender');
    if (created.length === 0) return;
    const item = created[0];
    queuedEpisodeMap.set(episode.id, episode);
    forceOverwriteTransferIds.add(item.transferId);
    throwOnErrorTransferIds.add(item.transferId);
    batchId = generateBatchId();
    queueItems = [item];
    queuePaused = false;
    syncQueueToReceiver();
    await processBatchQueue();
    syncQueueToReceiver();
  };

  const sendEpisodes = async (episodes: OfflineEpisodeRecord[]): Promise<void> => {
    if (closed) {
      throw new Error('Share session was closed.');
    }
    if (!peerConnected || peerLeft) {
      throw new Error('Receiver must scan the QR code before videos can be sent.');
    }
    if (episodes.length === 0) return;

    const freshItems = createQueueItemsFromEpisodes(episodes, 'sender');
    if (freshItems.length === 0) return;

    for (let i = 0; i < episodes.length; i += 1) {
      if (episodes[i]?.id) {
        queuedEpisodeMap.set(episodes[i].id, episodes[i]);
      }
    }

    const hasActiveOrWaiting = queueItems.some(
      (it) =>
        it.status === 'waiting' ||
        it.status === 'preparing' ||
        it.status === 'sending' ||
        it.status === 'verifying' ||
        it.status === 'paused'
    );
    if (!hasActiveOrWaiting) {
      batchId = generateBatchId();
      queueItems = freshItems;
    } else {
      const activeOrWaitingEpIds = new Set(
        queueItems
          .filter(
            (it) =>
              it.status === 'waiting' ||
              it.status === 'preparing' ||
              it.status === 'sending' ||
              it.status === 'verifying' ||
              it.status === 'paused'
          )
          .map((it) => it.episodeId)
      );
      const toAppend = freshItems.filter((it) => !activeOrWaitingEpIds.has(it.episodeId));
      if (toAppend.length > 0) {
        const appendEpIds = new Set(toAppend.map((it) => it.episodeId));
        queueItems = queueItems
          .filter((it) => !appendEpIds.has(it.episodeId) || activeOrWaitingEpIds.has(it.episodeId))
          .concat(toAppend);
      }
    }

    queuePaused = false;
    syncQueueToReceiver();
    if (!transferInFlight && !batchRunning) {
      emit({ stage: peerConnected ? 'paired' : 'connecting', peerConnected: true });
    } else if (transferInFlight && sendingEpisode) {
      const activeItem = activeTransferId
        ? queueItems.find((it) => it.transferId === activeTransferId)
        : undefined;
      emit({
        stage: 'transferring',
        peerConnected: true,
        sendingEpisodeId: sendingEpisode.id,
        percent: activeItem ? activeItem.percent : 0,
        transferredBytes: activeItem ? activeItem.transferredBytes : 0,
        totalBytes: activeItem ? activeItem.sizeBytes : sendingEpisode.totalBytes || 0,
        speedBytesPerSec: activeItem ? activeItem.speedBytesPerSec : currentSpeed,
        etaSeconds: activeItem ? activeItem.etaSeconds : null,
        episode: sendingEpisode,
      });
    }
    await processBatchQueue();
  };

  const removeFromQueue = (transferId: string) => {
    if (closed || !transferId) return;
    const target = queueItems.find((it) => it.transferId === transferId);
    if (!target) return;
    if (target.status !== 'waiting' && target.status !== 'failed') return;
    forceOverwriteTransferIds.delete(transferId);
    throwOnErrorTransferIds.delete(transferId);
    queueItems = queueItems.filter((it) => it.transferId !== transferId);
    syncQueueToReceiver();
    if (!transferInFlight) {
      emit({
        stage: peerConnected ? 'paired' : 'connecting',
        peerConnected,
      });
    } else if (sendingEpisode) {
      const activeItem = activeTransferId
        ? queueItems.find((it) => it.transferId === activeTransferId)
        : undefined;
      emit({
        stage: 'transferring',
        peerConnected: true,
        sendingEpisodeId: sendingEpisode.id,
        percent: activeItem ? activeItem.percent : 0,
        transferredBytes: activeItem ? activeItem.transferredBytes : 0,
        totalBytes: activeItem ? activeItem.sizeBytes : sendingEpisode.totalBytes || 0,
        speedBytesPerSec: activeItem ? activeItem.speedBytesPerSec : currentSpeed,
        etaSeconds: activeItem ? activeItem.etaSeconds : null,
        episode: sendingEpisode,
      });
    }
  };

  const pauseBatch = () => {
    if (closed) return;
    queuePaused = true;
    if (activeTransferId) {
      queueItems = updateQueueItem(queueItems, activeTransferId, {
        status: 'paused',
        speedBytesPerSec: 0,
        etaSeconds: null,
      });
    }
    syncQueueToReceiver();
    emit({
      stage: transferInFlight ? 'transferring' : 'paired',
      peerConnected,
      speedBytesPerSec: 0,
      etaSeconds: null,
    });
  };

  const resumeBatch = () => {
    if (closed || !peerConnected || peerLeft) return;
    queuePaused = false;
    if (activeTransferId) {
      queueItems = updateQueueItem(queueItems, activeTransferId, {
        status: 'sending',
      });
    }
    syncQueueToReceiver();
    if (!transferInFlight) {
      emit({
        stage: 'paired',
        peerConnected: true,
      });
    }
    if (!batchRunning && queueItems.some((it) => it.status === 'waiting')) {
      void processBatchQueue();
    }
  };

  const retryFailed = async (): Promise<void> => {
    if (closed || !peerConnected || peerLeft) return;
    const { updatedItems, retryTransferIds } = resetFailedQueueItems(queueItems);
    if (retryTransferIds.length === 0) return;
    queueItems = updatedItems;
    queuePaused = false;
    syncQueueToReceiver();
    if (!transferInFlight) {
      emit({ stage: 'paired', peerConnected: true });
    }
    await processBatchQueue();
  };

  const acceptDirectP2pAnswer = async (rawScan: string): Promise<void> => {
    const parsed = decodeDirectP2pQrPayload(rawScan);
    if (!parsed || parsed.t !== 'a') {
      throw new Error('Please scan the confirmation QR code shown on the receiving phone.');
    }
    if (!pc) {
      throw new Error('Direct pairing session expired. Generate a new QR code.');
    }
    await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: parsed.s }));
    for (let i = 0; i < parsed.k.length; i += 1) {
      const init = parseCandidateStringToInit(parsed.k[i]);
      if (init) {
        await pc.addIceCandidate(new RTCIceCandidate(init)).catch(() => {});
      }
    }
  };

  emit({ stage: 'connecting', peerConnected: false, percent: 0 });
  if (requestedTransferMode === 'offline') {
    void initDirectP2pOfferQr();
  } else {
    void initHttpOrFallbackSession();
  }

  return {
    close: () => closeAll(true),
    sendEpisode,
    sendEpisodes,
    removeFromQueue,
    pauseBatch,
    resumeBatch,
    retryFailed,
    acceptDirectP2pAnswer,
  };
}

/**
 * Legacy single-episode helper kept for compatibility; opens a scan-first paired session
 * and begins sending the given episode as soon as the receiver scans and joins.
 */
export function startQrEpisodeSender(
  episode: OfflineEpisodeRecord,
  onProgress: (state: ShareTransferProgress) => void
): QrShareController {
  let triggered = false;
  const session = startQrPairSenderSession((next) => {
    onProgress(next);
    if (next.stage === 'paired' && !triggered) {
      triggered = true;
      void session.sendEpisode(episode);
    }
  });
  return { close: () => session.close() };
}

/**
 * Joins a sender's QR code or Direct P2P offer QR as receiver, confirms pairing (`stage: 'paired'`),
 * and accepts one or multiple sequential episodes saved cleanly to IndexedDB.
 */
export function startQrEpisodeReceiver(
  rawInputOrCode: string,
  onProgress: (state: ShareTransferProgress) => void,
  onEpisodeSaved?: (episode: OfflineEpisodeRecord) => Promise<void> | void,
  options?: QrReceiverOptions
): QrShareController {
  const parsedInput = parseQrShareInput(rawInputOrCode);
  const code =
    parsedInput?.kind === 'room'
      ? parsedInput.code
      : parsedInput?.kind === 'p2p'
      ? parsedInput.payload.c
      : normalizeQrShareCode(rawInputOrCode);
  const parsedRelayOrigin = parsedInput?.kind === 'room' ? parsedInput.relayOrigin || '' : '';
  let activeRelayBase = parsedRelayOrigin;

  let closed = false;
  let ws: WebSocket | null = null;
  let wsPingTimer: ReturnType<typeof setInterval> | null = null;
  let fsConnectTimer: ReturnType<typeof setTimeout> | null = null;
  let transportMode: 'connecting' | 'ws' | 'http' | 'fs_p2p' | 'p2p_offline' = 'connecting';
  let httpPollTimer: ReturnType<typeof setTimeout> | null = null;
  let httpPollingActive = false;
  let participantToken = '';
  let lastPollSeq = 0;

  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;

  let peerConnected = false;
  let everPaired = false;
  let hadFatalError = false;
  let activeTransport: ShareTransferTransport | null = null;
  let activeTransferId = '';
  let episodeMeta: OfflineEpisodeRecord | null = null;
  let expectedAssets = 0;
  let expectedBytes = 0;
  let defaultSegMimeType = 'video/mp2t';
  const receivedEpisodeIds: string[] = [];
  const skippedEpisodeIds: string[] = [];

  let receiverBatchId = generateBatchId();
  let receiverQueueItems: ShareQueueItemState[] = [];
  let receiverBatchPaused = false;
  let expectedIntegrityDigest: string | null = null;
  let receivedChecksums: Array<{ kind: string; index: number; checksum: string }> = [];
  let metaPreparationInFlight = false;
  let pendingPreMetaFrames: Array<{ buffer: ArrayBuffer; transport: ShareTransferTransport }> = [];

  let receivedBytes = 0;
  let receivedAssetsCount = 0;
  let senderDeclaredDone = false;
  let lastSpeedSampleAt = Date.now();
  let lastSpeedSampleBytes = 0;
  let currentSpeed = 0;
  let lastUiEmitAt = 0;
  let jsonSendChain: Promise<void> = Promise.resolve();

  interface PartialAssetBuffer {
    kind: ShareAssetKind;
    index: number;
    totalLength: number;
    receivedLength: number;
    rawBuffer: ArrayBuffer;
    buffer: Uint8Array;
    seenOffsets: Set<number>;
  }

  const partialMap = new Map<string, PartialAssetBuffer>();
  let writeChain: Promise<void> = Promise.resolve();
  let pendingWriteSegments: StoredVideoSegment[] = [];
  let pendingWriteBytes = 0;
  let finalizing = false;

  const isCancelled = () => closed;

  const buildReceiverBatchSummary = (): ShareBatchSummary | undefined => {
    if (receiverQueueItems.length === 0) return undefined;
    return computeBatchSummary(receiverBatchId, receiverQueueItems, receiverBatchPaused);
  };

  const emit = (partial: Partial<ShareTransferProgress>) => {
    if (closed) return;
    if (partial.peerConnected === true || partial.stage === 'paired') {
      everPaired = true;
    }
    if (partial.stage === 'error') {
      hadFatalError = true;
    } else if (partial.stage === 'paired' || partial.stage === 'transferring') {
      hadFatalError = false;
    }
    const totalBytesVal = partial.totalBytes ?? expectedBytes;
    const transferredBytesVal = partial.transferredBytes ?? receivedBytes;
    const speedVal = partial.speedBytesPerSec ?? currentSpeed;
    const etaVal =
      partial.etaSeconds !== undefined
        ? partial.etaSeconds
        : Boolean(episodeMeta) && !finalizing && !receiverBatchPaused
        ? computeTransferEtaSeconds(Math.max(0, totalBytesVal - transferredBytesVal), speedVal)
        : null;

    onProgress({
      stage: partial.stage || (peerConnected ? 'paired' : 'connecting'),
      code,
      relayOrigin: activeRelayBase || undefined,
      qrPayload: partial.qrPayload,
      p2pOfflineMode: partial.p2pOfflineMode,
      peerConnected: partial.peerConnected !== undefined ? partial.peerConnected : peerConnected,
      transport: partial.transport !== undefined ? partial.transport : activeTransport,
      sendingEpisodeId: episodeMeta ? episodeMeta.id : null,
      sentEpisodeIds: receivedEpisodeIds.slice(),
      skippedEpisodeIds: skippedEpisodeIds.slice(),
      percent: partial.percent ?? 0,
      transferredBytes: transferredBytesVal,
      totalBytes: totalBytesVal,
      speedBytesPerSec: speedVal,
      etaSeconds: etaVal,
      episode: partial.episode !== undefined ? partial.episode : episodeMeta || undefined,
      batch: partial.batch !== undefined ? partial.batch : buildReceiverBatchSummary(),
      errorMessage: partial.errorMessage,
    });
  };

  const resetTransferState = () => {
    partialMap.clear();
    pendingWriteSegments = [];
    pendingWriteBytes = 0;
    receivedBytes = 0;
    receivedAssetsCount = 0;
    senderDeclaredDone = false;
    expectedIntegrityDigest = null;
    receivedChecksums = [];
    finalizing = false;
    lastSpeedSampleAt = Date.now();
    lastSpeedSampleBytes = 0;
    currentSpeed = 0;
    lastUiEmitAt = 0;
  };

  const clearWsTimers = () => {
    if (wsPingTimer) {
      clearInterval(wsPingTimer);
      wsPingTimer = null;
    }
  };

  const closeAll = (leaveRoom = true) => {
    if (closed) return;
    closed = true;
    clearWsTimers();
    if (fsConnectTimer) {
      clearTimeout(fsConnectTimer);
      fsConnectTimer = null;
    }
    if (httpPollTimer) {
      clearTimeout(httpPollTimer);
      httpPollTimer = null;
    }
    partialMap.clear();
    pendingWriteSegments = [];
    pendingPreMetaFrames = [];
    if (dc) {
      try {
        dc.close();
      } catch {
        // ignore
      }
      dc = null;
    }
    if (pc) {
      try {
        pc.close();
      } catch {
        // ignore
      }
      pc = null;
    }
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (leaveRoom && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'share:leave' }));
        }
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }
    if (leaveRoom && everPaired && !hadFatalError && code && participantToken) {
      clearRememberedReceiverToken(code);
      sendLeaveBeacon(activeRelayBase, code, 'receiver', participantToken);
    }
  };

  const sendControlJson = (payload: Record<string, unknown>): Promise<void> => {
    if (closed) return Promise.resolve();
    if (transportMode === 'p2p_offline' || transportMode === 'fs_p2p') {
      if (dc && dc.readyState === 'open') {
        dc.send(JSON.stringify(payload));
      }
      return Promise.resolve();
    }
    if (dc && dc.readyState === 'open') {
      try {
        dc.send(JSON.stringify(payload));
        return Promise.resolve();
      } catch {
        // fall through to WS / HTTP
      }
    }
    if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
      sendWsJson(ws, payload);
      return Promise.resolve();
    }
    if (!code || !participantToken) {
      return Promise.resolve();
    }
    const targetToken = participantToken;
    const targetRelay = activeRelayBase;
    jsonSendChain = jsonSendChain.then(async () => {
      if (closed) return;
      await postShareMessages(
        targetRelay,
        code,
        'receiver',
        targetToken,
        [{ kind: 'json', data: payload }],
        isCancelled
      );
    });
    return jsonSendChain;
  };

  const flushPendingSegments = (forceAll = false) => {
    if (pendingWriteSegments.length === 0) return;
    if (!forceAll && pendingWriteSegments.length < 4 && pendingWriteBytes < 1536 * 1024) {
      return;
    }
    const batch = pendingWriteSegments.slice();
    pendingWriteSegments = [];
    pendingWriteBytes = 0;
    writeChain = writeChain.then(async () => {
      if (closed || batch.length === 0) return;
      await putVideoSegmentsBatch(batch);
    });
  };

  const maybeFinalizeEpisode = () => {
    if (closed || finalizing || !episodeMeta) return;
    if (expectedAssets <= 0) return;
    const allAssetsReceived =
      receivedAssetsCount >= expectedAssets || (senderDeclaredDone && partialMap.size === 0);
    if (!allAssetsReceived) return;

    if (!senderDeclaredDone) {
      flushPendingSegments(true);
      if (activeTransferId) {
        receiverQueueItems = updateQueueItem(receiverQueueItems, activeTransferId, {
          status: 'verifying',
          percent: 99,
          etaSeconds: null,
        });
      }
      emit({
        stage: 'verifying',
        percent: 99,
        transferredBytes: receivedBytes,
        totalBytes: Math.max(expectedBytes, receivedBytes),
        etaSeconds: null,
        episode: episodeMeta,
      });
      return;
    }

    finalizing = true;
    const targetEpisode = episodeMeta;
    const transferId = activeTransferId;
    const finalBytes = Math.max(expectedBytes, receivedBytes);
    const digestToVerify = expectedIntegrityDigest;
    const checksumsSnapshot = receivedChecksums.slice();
    flushPendingSegments(true);

    if (transferId) {
      receiverQueueItems = updateQueueItem(receiverQueueItems, transferId, {
        status: 'verifying',
        percent: 99,
        transferredBytes: finalBytes,
        etaSeconds: null,
      });
    }
    emit({
      stage: digestToVerify ? 'verifying' : 'saving',
      percent: 99,
      transferredBytes: receivedBytes,
      totalBytes: finalBytes,
      etaSeconds: null,
      episode: targetEpisode,
    });

    writeChain = writeChain
      .then(async () => {
        if (closed) return;
        if (digestToVerify) {
          const actualDigest = await computeEpisodeIntegrityDigest(checksumsSnapshot);
          if (closed) return;
          if (actualDigest !== digestToVerify) {
            await cleanupPartialEpisodeSegments(targetEpisode.id).catch(() => {});
            throw new Error('Video integrity verification failed. Please ask sender to retry.');
          }
        }
        emit({
          stage: 'saving',
          percent: 99,
          transferredBytes: finalBytes,
          totalBytes: finalBytes,
          etaSeconds: null,
          episode: targetEpisode,
        });
        const savedRecord: OfflineEpisodeRecord = {
          ...targetEpisode,
          totalBytes: finalBytes,
        };
        await saveReceivedOfflineEpisode(savedRecord);
        if (receivedEpisodeIds.indexOf(savedRecord.id) === -1) {
          receivedEpisodeIds.push(savedRecord.id);
        }
        if (transferId) {
          receiverQueueItems = updateQueueItem(receiverQueueItems, transferId, {
            status: 'completed',
            percent: 100,
            transferredBytes: finalBytes,
            speedBytesPerSec: 0,
            etaSeconds: null,
          });
        } else {
          receiverQueueItems = updateQueueItemByEpisodeId(receiverQueueItems, savedRecord.id, {
            status: 'completed',
            percent: 100,
            transferredBytes: finalBytes,
            speedBytesPerSec: 0,
            etaSeconds: null,
          });
        }
        await sendControlJson({
          type: 'share:complete',
          transferId,
          receivedBytes,
        });
        if (onEpisodeSaved) {
          await onEpisodeSaved(savedRecord);
        }
        episodeMeta = null;
        activeTransferId = '';
        resetTransferState();
        // Return cleanly to paired idle state so the sender can immediately send more videos
        emit({
          stage: 'paired',
          peerConnected: true,
          percent: 100,
          transferredBytes: finalBytes,
          totalBytes: finalBytes,
          etaSeconds: null,
          episode: savedRecord,
        });
      })
      .catch((err) => {
        finalizing = false;
        const message = err instanceof Error ? err.message : 'Failed to save received episode.';
        if (transferId) {
          receiverQueueItems = updateQueueItem(receiverQueueItems, transferId, {
            status: 'failed',
            speedBytesPerSec: 0,
            etaSeconds: null,
            errorMessage: message,
          });
        }
        void sendControlJson({ type: 'share:error', message });
        emit({ stage: 'error', errorMessage: message });
      });
  };

  const handleBinaryFrameBuffer = (arrayBuffer: ArrayBuffer, transport: ShareTransferTransport) => {
    if (closed) return;
    if (metaPreparationInFlight) {
      if (pendingPreMetaFrames.length < 512) {
        pendingPreMetaFrames.push({ buffer: arrayBuffer, transport });
      }
      return;
    }
    if (!episodeMeta) return;
    activeTransport = transport;
    const frame = decodeShareBinaryFrame(arrayBuffer);
    if (!frame) return;

    const assetKey = `${frame.kind}:${frame.index}`;
    let entry = partialMap.get(assetKey);
    const frameBounds = validateIncomingBinaryFrameBounds(frame, entry?.totalLength);
    if (!frameBounds.ok) {
      partialMap.clear();
      pendingWriteSegments = [];
      void cleanupPartialEpisodeSegments(episodeMeta.id).catch(() => {});
      void sendControlJson({ type: 'share:error', message: frameBounds.message });
      emit({ stage: 'error', errorMessage: frameBounds.message });
      return;
    }

    if (!entry) {
      const rawBuffer = new ArrayBuffer(frame.totalLength);
      entry = {
        kind: frame.kind,
        index: frame.index,
        totalLength: frame.totalLength,
        receivedLength: 0,
        rawBuffer,
        buffer: new Uint8Array(rawBuffer),
        seenOffsets: new Set<number>(),
      };
      partialMap.set(assetKey, entry);
    }

    if (!entry.seenOffsets.has(frame.offset)) {
      entry.seenOffsets.add(frame.offset);
      entry.buffer.set(frame.payload, frame.offset);
      entry.receivedLength += frame.payload.byteLength;
      receivedBytes += frame.payload.byteLength;
    }

    const now = Date.now();
    if (now - lastSpeedSampleAt >= 350) {
      const elapsedSec = Math.max(0.05, (now - lastSpeedSampleAt) / 1000);
      const deltaBytes = receivedBytes - lastSpeedSampleBytes;
      const instant = deltaBytes / elapsedSec;
      currentSpeed = currentSpeed > 0 ? currentSpeed * 0.65 + instant * 0.35 : instant;
      lastSpeedSampleAt = now;
      lastSpeedSampleBytes = receivedBytes;
    }

    if (entry.receivedLength >= entry.totalLength) {
      partialMap.delete(assetKey);
      receivedAssetsCount += 1;
      receivedChecksums.push({
        kind: entry.kind,
        index: entry.index,
        checksum: computeBufferChecksumHex(entry.rawBuffer),
      });
      const storedSeg: StoredVideoSegment = {
        key: buildSegmentStorageKey(episodeMeta.id, entry.kind, entry.index),
        episodeKey: episodeMeta.id,
        kind: entry.kind,
        index: entry.index,
        data: entry.rawBuffer,
        mimeType: defaultMimeForAsset(entry.kind, episodeMeta.directMimeType, defaultSegMimeType),
      };
      pendingWriteSegments.push(storedSeg);
      pendingWriteBytes += entry.buffer.byteLength;
      flushPendingSegments(false);
    }

    if (now - lastUiEmitAt >= 150 || receivedAssetsCount >= expectedAssets) {
      lastUiEmitAt = now;
      const pct = Math.min(98, Math.round((receivedBytes / Math.max(1, expectedBytes)) * 98));
      const etaSecs = computeTransferEtaSeconds(
        Math.max(0, expectedBytes - receivedBytes),
        currentSpeed
      );
      if (activeTransferId) {
        receiverQueueItems = updateQueueItem(receiverQueueItems, activeTransferId, {
          status: 'receiving',
          sizeBytes: expectedBytes,
          transferredBytes: receivedBytes,
          percent: pct,
          speedBytesPerSec: currentSpeed,
          etaSeconds: etaSecs,
        });
      }
      emit({
        stage: 'transferring',
        transport,
        percent: pct,
        transferredBytes: receivedBytes,
        totalBytes: expectedBytes,
        speedBytesPerSec: currentSpeed,
        etaSeconds: etaSecs,
      });
    }

    maybeFinalizeEpisode();
  };

  function handleControlMessage(msg: Record<string, unknown>) {
    if (closed) return;
    const type = String(msg.type || '');
    if (type === 'share:pong' || type === 'share:resumed') {
      if (type === 'share:resumed' && transportMode !== 'fs_p2p' && transportMode !== 'p2p_offline') {
        transportMode = 'ws';
      }
      return;
    }

    if (type === 'share:resume_failed') {
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
      clearWsTimers();
      if (transportMode === 'ws' || transportMode === 'connecting') {
        transportMode = 'http';
      }
      startHttpPolling();
      return;
    }

    if (type === 'share:joined') {
      if (msg.token) participantToken = String(msg.token);
      peerConnected = true;
      activeTransport = 'relay';
      emit({ stage: 'paired', peerConnected: true, percent: 0 });
      return;
    }

    if (type === 'share:signal') {
      const signalType = String(msg.signalType || '');
      if (signalType === 'offer' && msg.sdp && typeof RTCPeerConnection !== 'undefined') {
        try {
          if (!pc) {
            const peer = new RTCPeerConnection(RTC_CONFIG);
            pc = peer;
            peer.onicecandidate = (iceEv) => {
              if (iceEv.candidate && !closed) {
                void sendControlJson({
                  type: 'share:signal',
                  signalType: 'candidate',
                  candidate: iceEv.candidate.toJSON(),
                });
              }
            };
            peer.ondatachannel = (dcEv) => {
              const channel = dcEv.channel;
              channel.binaryType = 'arraybuffer';
              dc = channel;
              channel.onopen = () => {
                if (!closed && !episodeMeta) {
                  activeTransport = 'p2p';
                  emit({ stage: 'paired', transport: 'p2p', peerConnected: true });
                }
              };
              channel.onmessage = (binEv) => {
                if (typeof binEv.data === 'string') {
                  try {
                    handleControlMessage(JSON.parse(binEv.data) as Record<string, unknown>);
                  } catch {
                    // ignore
                  }
                } else if (binEv.data instanceof ArrayBuffer) {
                  handleBinaryFrameBuffer(binEv.data, 'p2p');
                } else if (typeof Blob !== 'undefined' && binEv.data instanceof Blob) {
                  void binEv.data.arrayBuffer().then((buf) => handleBinaryFrameBuffer(buf, 'p2p'));
                }
              };
            };
          }

          const activePeer = pc;
          void activePeer
            .setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit))
            .then(() => activePeer.createAnswer())
            .then((answer) => activePeer.setLocalDescription(answer).then(() => answer))
            .then((answer) => {
              if (!closed) {
                void sendControlJson({
                  type: 'share:signal',
                  signalType: 'answer',
                  sdp: answer,
                });
              }
            })
            .catch(() => {
              // Relay fallback handles transfer cleanly
            });
        } catch {
          // Relay fallback handles transfer cleanly
        }
      } else if (signalType === 'candidate' && msg.candidate && pc) {
        void pc
          .addIceCandidate(new RTCIceCandidate(msg.candidate as RTCIceCandidateInit))
          .catch(() => {});
      }
      return;
    }

    if (type === 'share:ack' && msg.event === 'batch_queue') {
      if (typeof msg.batchId === 'string' && msg.batchId) {
        receiverBatchId = msg.batchId;
      }
      receiverBatchPaused = Boolean(msg.isPaused);
      if (Array.isArray(msg.items)) {
        const parsedWire = createQueueItemsFromWire(msg.items as ShareQueueWireItem[]);
        const prevById = new Map(receiverQueueItems.map((it) => [it.transferId, it]));
        receiverQueueItems = parsedWire.map((item) => {
          const prev = prevById.get(item.transferId);
          if (
            prev &&
            prev.status === 'receiving' &&
            item.status === 'sending'
          ) {
            return {
              ...prev,
              status: receiverBatchPaused ? 'paused' : 'receiving',
            };
          }
          if (prev && prev.skippedDuplicate && item.status === 'completed') {
            return { ...item, skippedDuplicate: true };
          }
          return item;
        });
      }
      emit({
        stage: episodeMeta ? (finalizing ? 'saving' : 'transferring') : 'paired',
        peerConnected: true,
      });
      return;
    }

    if (type === 'share:meta') {
      const sanitizedEp = sanitizeTransferEpisodeRecord(msg.episode);
      if (!sanitizedEp) {
        const errMsg = 'Invalid or unsafe episode metadata received.';
        void sendControlJson({ type: 'share:error', message: errMsg });
        emit({ stage: 'error', errorMessage: errMsg });
        return;
      }

      const declaredAssets = Math.floor(Number(msg.totalAssets || sanitizedEp.segmentCount || 1));
      const declaredBytes = Math.floor(Number(msg.totalBytes || sanitizedEp.totalBytes || 1));
      const metaBounds = validateTransferMetaBounds({
        totalBytes: declaredBytes,
        totalAssets: declaredAssets,
      });
      if (!metaBounds.ok) {
        void sendControlJson({ type: 'share:error', message: metaBounds.message });
        emit({ stage: 'error', errorMessage: metaBounds.message });
        return;
      }

      resetTransferState();
      const incomingTransferId = typeof msg.transferId === 'string' ? msg.transferId : '';
      const skipIfExists = Boolean(msg.skipIfExists);
      const nextDefaultSegMimeType = String(msg.defaultSegMimeType || 'video/mp2t');
      const nextTransport = (msg.transport as ShareTransferTransport) || 'relay';

      metaPreparationInFlight = true;
      pendingPreMetaFrames = [];

      void (async () => {
        try {
          if (skipIfExists) {
            const existingEp = await getOfflineEpisode(
              sanitizedEp.animeSlug,
              sanitizedEp.episodeId,
              sanitizedEp.audioTrack
            ).catch(() => null);
            if (closed) return;
            if (existingEp && existingEp.status === 'complete') {
              const summary = await getExistingEpisodeSegmentSummary(existingEp.id).catch(() => null);
              if (closed) return;
              if (summary && summary.totalBytes > 0) {
                metaPreparationInFlight = false;
                pendingPreMetaFrames = [];
                if (receivedEpisodeIds.indexOf(sanitizedEp.id) === -1) {
                  receivedEpisodeIds.push(sanitizedEp.id);
                }
                if (skippedEpisodeIds.indexOf(sanitizedEp.id) === -1) {
                  skippedEpisodeIds.push(sanitizedEp.id);
                }
                if (incomingTransferId) {
                  receiverQueueItems = updateQueueItem(receiverQueueItems, incomingTransferId, {
                    status: 'completed',
                    percent: 100,
                    transferredBytes: sanitizedEp.totalBytes,
                    speedBytesPerSec: 0,
                    etaSeconds: null,
                    skippedDuplicate: true,
                  });
                }
                await sendControlJson({
                  type: 'share:ack',
                  event: 'skipped_duplicate',
                  transferId: incomingTransferId,
                  episodeId: sanitizedEp.id,
                });
                emit({
                  stage: 'paired',
                  peerConnected: true,
                  percent: 100,
                  transferredBytes: sanitizedEp.totalBytes,
                  totalBytes: sanitizedEp.totalBytes,
                  etaSeconds: null,
                  episode: existingEp,
                });
                return;
              }
            }
          }

          let quotaBytes: number | null = null;
          let usageBytes: number | null = null;
          if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
            const est = await navigator.storage.estimate().catch(() => null);
            if (est) {
              quotaBytes = typeof est.quota === 'number' ? est.quota : null;
              usageBytes = typeof est.usage === 'number' ? est.usage : null;
            }
          }
          if (closed) return;

          const storageCheck = hasEnoughDeviceStorageForTransfer({
            requiredBytes: declaredBytes,
            quotaBytes,
            usageBytes,
          });
          if (!storageCheck.ok) {
            metaPreparationInFlight = false;
            pendingPreMetaFrames = [];
            if (incomingTransferId) {
              receiverQueueItems = updateQueueItem(receiverQueueItems, incomingTransferId, {
                status: 'failed',
                speedBytesPerSec: 0,
                etaSeconds: null,
                errorMessage: storageCheck.message,
              });
            }
            void sendControlJson({ type: 'share:error', message: storageCheck.message });
            emit({ stage: 'error', errorMessage: storageCheck.message });
            return;
          }

          activeTransferId = incomingTransferId;
          episodeMeta = sanitizedEp;
          expectedAssets = declaredAssets;
          expectedBytes = declaredBytes;
          defaultSegMimeType = nextDefaultSegMimeType;
          activeTransport = nextTransport;
          metaPreparationInFlight = false;

          if (incomingTransferId) {
            receiverQueueItems = updateQueueItem(receiverQueueItems, incomingTransferId, {
              status: 'receiving',
              sizeBytes: declaredBytes,
              percent: 0,
              transferredBytes: 0,
            });
          }

          emit({
            stage: 'transferring',
            transport: activeTransport,
            percent: 0,
            transferredBytes: 0,
            totalBytes: expectedBytes,
            etaSeconds: null,
            episode: sanitizedEp,
          });

          const buffered = pendingPreMetaFrames.slice();
          pendingPreMetaFrames = [];
          for (let i = 0; i < buffered.length && !closed; i += 1) {
            handleBinaryFrameBuffer(buffered[i].buffer, buffered[i].transport);
          }
          if (senderDeclaredDone) {
            maybeFinalizeEpisode();
          }
        } catch (err) {
          metaPreparationInFlight = false;
          pendingPreMetaFrames = [];
          if (closed) return;
          const errMsg = err instanceof Error ? err.message : 'Unable to prepare incoming video.';
          void sendControlJson({ type: 'share:error', message: errMsg });
          emit({ stage: 'error', errorMessage: errMsg });
        }
      })();
      return;
    }

    if (type === 'share:ack' && msg.event === 'sender_done') {
      senderDeclaredDone = true;
      expectedIntegrityDigest =
        typeof msg.integrityDigest === 'string' && msg.integrityDigest.trim()
          ? msg.integrityDigest.trim()
          : null;
      if (!metaPreparationInFlight) {
        maybeFinalizeEpisode();
      }
      return;
    }

    if (type === 'share:peer_left') {
      peerConnected = false;
      emit({
        stage: 'error',
        peerConnected: false,
        errorMessage: 'Sender closed the sharing session.',
      });
      return;
    }

    if (type === 'share:error') {
      const errText = String(msg.message || 'Transfer failed.');
      // If a stale/mismatched WS worker says the room expired while HTTP polling is active,
      // stay alive on HTTP polling instead of tearing down a working session.
      if (
        !episodeMeta &&
        httpPollingActive &&
        /expired|was closed|not found/i.test(errText)
      ) {
        if (ws) {
          try {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onerror = null;
            ws.onclose = null;
            ws.close();
          } catch {
            // ignore
          }
          ws = null;
        }
        clearWsTimers();
        if (transportMode === 'ws') {
          transportMode = 'http';
        }
        return;
      }
      emit({
        stage: 'error',
        errorMessage: errText,
      });
    }
  }

  const startHttpPolling = () => {
    if (closed || httpPollingActive || !code || !participantToken) return;
    httpPollingActive = true;
    let consecutiveFailures = 0;
    let consecutiveNotFound = 0;

    const pollOnce = async () => {
      if (closed) {
        httpPollingActive = false;
        return;
      }
      let nextDelay = HTTP_IDLE_POLL_MS;
      try {
        const path =
          `/api/share/poll?code=${encodeURIComponent(code)}` +
          `&role=receiver&token=${encodeURIComponent(participantToken)}` +
          `&after=${lastPollSeq}`;
        const res = await fetch(buildApiUrl(activeRelayBase, path), { cache: 'no-store' });
        if (res.status === 404 || res.status === 403) {
          consecutiveNotFound += 1;
          if (dc && dc.readyState === 'open') {
            httpPollingActive = false;
            return;
          }
          if (consecutiveNotFound <= 5 && !closed && !finalizing && transportMode !== 'fs_p2p' && transportMode !== 'p2p_offline') {
            nextDelay = consecutiveNotFound * 400;
            httpPollTimer = setTimeout(() => {
              void pollOnce();
            }, nextDelay);
            return;
          }
          if (!closed && !finalizing && transportMode !== 'fs_p2p' && transportMode !== 'p2p_offline') {
            // Attempt cross-device Firestore WebRTC rescue before giving up on a vanished relay room
            if (!episodeMeta) {
              const rescued = await tryFirestoreSignalJoin(code).catch(() => false);
              if (rescued) {
                httpPollingActive = false;
                return;
              }
            }
            let errMsg = 'Share session expired or sender closed the QR screen.';
            try {
              const errBody = (await res.json()) as { error?: string };
              if (errBody && errBody.error) errMsg = String(errBody.error);
            } catch {
              // ignore
            }
            emit({ stage: 'error', peerConnected: false, errorMessage: errMsg });
            closeAll(false);
          }
          httpPollingActive = false;
          return;
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          ok?: boolean;
          items?: SharePollItem[];
          latestSeq?: number;
        };
        consecutiveFailures = 0;
        consecutiveNotFound = 0;
        const items = Array.isArray(data.items) ? data.items : [];
        if (typeof data.latestSeq === 'number' && data.latestSeq > lastPollSeq) {
          lastPollSeq = data.latestSeq;
        }
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (item.seq > lastPollSeq) lastPollSeq = item.seq;
          if (item.kind === 'json' && item.data && typeof item.data === 'object') {
            handleControlMessage(item.data as Record<string, unknown>);
          } else if (item.kind === 'bin' && typeof item.data === 'string') {
            const bytes = base64ToUint8(item.data);
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            handleBinaryFrameBuffer(copy.buffer, 'relay');
          }
        }
        if (items.length > 0) {
          nextDelay = HTTP_ACTIVE_POLL_MS;
        }
      } catch {
        consecutiveFailures += 1;
        if (consecutiveFailures > HTTP_RETRY_MAX) {
          if (!closed && !finalizing) {
            emit({
              stage: 'error',
              peerConnected: false,
              errorMessage: 'Unable to reach sender over share relay.',
            });
            closeAll(false);
          }
          httpPollingActive = false;
          return;
        }
        nextDelay = 700;
      }

      if (!closed) {
        httpPollTimer = setTimeout(() => {
          void pollOnce();
        }, nextDelay);
      } else {
        httpPollingActive = false;
      }
    };

    httpPollTimer = setTimeout(() => {
      void pollOnce();
    }, 30);
  };

  const attachRelayWebSocketUpgrade = (relayBase: string) => {
    if (closed || typeof WebSocket === 'undefined' || !code || !participantToken) return;
    try {
      const wsUrl = buildShareWebSocketUrl(undefined, relayBase || null);
      const sock = new WebSocket(wsUrl);
      sock.binaryType = 'arraybuffer';
      ws = sock;

      sock.onopen = () => {
        if (closed || ws !== sock || transportMode === 'fs_p2p' || transportMode === 'p2p_offline') {
          try {
            sock.close();
          } catch {
            // ignore
          }
          return;
        }
        sendWsJson(sock, {
          type: 'share:resume',
          code,
          role: 'receiver',
          token: participantToken,
          after: lastPollSeq,
        });
        wsPingTimer = setInterval(() => {
          if (sock.readyState === WebSocket.OPEN) {
            sendWsJson(sock, { type: 'share:ping' });
          }
        }, WS_PING_INTERVAL_MS);
      };

      sock.onmessage = (event) => {
        if (closed) return;
        if (event.data instanceof ArrayBuffer) {
          handleBinaryFrameBuffer(event.data, 'relay');
          return;
        }
        if (typeof Blob !== 'undefined' && event.data instanceof Blob) {
          void event.data.arrayBuffer().then((buf) => handleBinaryFrameBuffer(buf, 'relay'));
          return;
        }
        if (typeof event.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        handleControlMessage(msg);
      };

      sock.onerror = () => {
        if (ws === sock) {
          clearWsTimers();
          if (transportMode === 'ws') {
            transportMode = 'http';
            startHttpPolling();
          }
        }
      };

      sock.onclose = () => {
        if (ws === sock) {
          ws = null;
          clearWsTimers();
          if (!closed && !finalizing && transportMode === 'ws') {
            transportMode = 'http';
            startHttpPolling();
          }
        }
      };
    } catch {
      // HTTP polling handles transfers cleanly
    }
  };

  const tryFirestoreSignalJoin = async (targetCode: string): Promise<boolean> => {
    const uid = getSignedInFirebaseUid();
    if (!uid || closed || typeof RTCPeerConnection === 'undefined') return false;

    let signalDoc = await fetchQrShareSignal(targetCode).catch(() => null);
    for (let attempt = 0; attempt < 4 && !closed && (!signalDoc || !signalDoc.offerSdp); attempt += 1) {
      await sleepMs(450);
      if (closed) return false;
      signalDoc = await fetchQrShareSignal(targetCode).catch(() => null);
    }

    if (
      closed ||
      !signalDoc ||
      signalDoc.status === 'closed' ||
      !signalDoc.offerSdp ||
      (signalDoc.receiverUid && signalDoc.receiverUid !== uid)
    ) {
      return false;
    }

    try {
      const peer = new RTCPeerConnection(RTC_CONFIG);
      pc = peer;
      transportMode = 'fs_p2p';

      const collectedAnswerCandidates: string[] = [];

      peer.ondatachannel = (dcEv) => {
        const channel = dcEv.channel;
        channel.binaryType = 'arraybuffer';
        dc = channel;
        channel.onopen = () => {
          if (closed) return;
          if (fsConnectTimer) {
            clearTimeout(fsConnectTimer);
            fsConnectTimer = null;
          }
          peerConnected = true;
          activeTransport = 'p2p';
          transportMode = 'fs_p2p';
          emit({
            stage: 'paired',
            peerConnected: true,
            transport: 'p2p',
            percent: 0,
          });
        };
        channel.onclose = () => {
          if (closed || !peerConnected) return;
          peerConnected = false;
          emit({
            stage: 'error',
            peerConnected: false,
            errorMessage: 'Sender closed the connection.',
          });
        };
        channel.onmessage = (binEv) => {
          if (typeof binEv.data === 'string') {
            try {
              handleControlMessage(JSON.parse(binEv.data) as Record<string, unknown>);
            } catch {
              // ignore
            }
          } else if (binEv.data instanceof ArrayBuffer) {
            handleBinaryFrameBuffer(binEv.data, 'p2p');
          } else if (typeof Blob !== 'undefined' && binEv.data instanceof Blob) {
            void binEv.data.arrayBuffer().then((buf) => handleBinaryFrameBuffer(buf, 'p2p'));
          }
        };
      };

      const icePromise = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(finish, 1500);
        peer.onicecandidate = (ev) => {
          if (ev.candidate && ev.candidate.candidate) {
            const serialized = JSON.stringify(ev.candidate.toJSON());
            if (
              collectedAnswerCandidates.length < 14 &&
              collectedAnswerCandidates.indexOf(serialized) === -1
            ) {
              collectedAnswerCandidates.push(serialized);
            }
          } else {
            clearTimeout(timer);
            finish();
          }
        };
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === 'complete') {
            clearTimeout(timer);
            finish();
          }
        };
      });

      await peer.setRemoteDescription(
        new RTCSessionDescription({ type: 'offer', sdp: signalDoc.offerSdp })
      );

      for (let i = 0; i < signalDoc.offerCandidates.length; i += 1) {
        const init = parseCandidateStringToInit(signalDoc.offerCandidates[i]);
        if (init) {
          await peer.addIceCandidate(new RTCIceCandidate(init)).catch(() => {});
        }
      }

      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      await icePromise;
      if (closed) return false;

      const finalAnswerSdp = (peer.localDescription && peer.localDescription.sdp) || answer.sdp || '';
      await submitQrShareSignalAnswer({
        code: targetCode,
        receiverUid: uid,
        answerSdp: finalAnswerSdp,
        answerCandidates: collectedAnswerCandidates.slice(),
      });

      fsConnectTimer = setTimeout(() => {
        if (!closed && !peerConnected) {
          emit({
            stage: 'error',
            peerConnected: false,
            errorMessage:
              'Could not complete direct connection between devices. Connect both devices to the same Wi-Fi or live app URL and try again.',
          });
          closeAll(false);
        }
      }, 15000);

      return true;
    } catch {
      if (pc) {
        try {
          pc.close();
        } catch {
          // ignore
        }
        pc = null;
      }
      return false;
    }
  };

  const startReceiverDiscovery = async () => {
    const curOrigin =
      typeof window !== 'undefined' && window.location ? window.location.origin : '';
    const candidates = buildReceiverCandidateRelayBases({
      parsedRelayOrigin,
      currentOrigin: curOrigin,
      fallbackRelayOrigin: options?.fallbackRelayOrigin,
      defaultMainWebUrl: DEFAULT_MAIN_WEB_URL,
    });

    let sawPausedHost = false;
    let sawNotFound = false;
    let sawConflict = false;
    let lastError = 'Unable to connect to sender.';

    for (let pass = 0; pass < 2; pass += 1) {
      if (pass === 1) {
        await sleepMs(450);
      }
      if (closed) return;

      const previousReceiverToken = getRememberedReceiverToken(code);

      for (let i = 0; i < candidates.length; i += 1) {
        if (closed) return;
        const base = candidates[i];
        const joined = await joinRoomOnRelayBase(base, code, previousReceiverToken);
        if (joined.ok) {
          if (closed) return;
          activeRelayBase = base;
          participantToken = joined.token;
          rememberReceiverToken(code, joined.token);
          peerConnected = true;
          activeTransport = 'relay';
          transportMode = 'http';
          emit({
            stage: 'paired',
            peerConnected: true,
            relayOrigin: activeRelayBase || undefined,
            percent: 0,
          });
          startHttpPolling();
          if (joined.supportsWebSocket) {
            attachRelayWebSocketUpgrade(activeRelayBase);
          }
          return;
        }
        if (joined.paused) sawPausedHost = true;
        if (joined.notFound) sawNotFound = true;
        if (joined.conflict) sawConflict = true;
        if (joined.error) lastError = joined.error;
      }

      // If relay endpoints didn't find/reach the room (e.g. cross-container ais-dev/ais-pre or serverless),
      // automatically attempt cross-device Firestore WebRTC signaling on pass 0.
      if (pass === 0) {
        const fsJoined = await tryFirestoreSignalJoin(code);
        if (fsJoined) {
          return;
        }
      }
    }

    if (closed) return;

    let finalMessage = lastError || 'Unable to connect to sender.';
    if (sawConflict) {
      finalMessage = 'Another device is already connected to this QR code. Generate a new QR code on the sender.';
    } else if (sawNotFound) {
      finalMessage = 'Share session expired or sender closed the QR screen.';
    } else if (sawPausedHost && !sawNotFound) {
      finalMessage = 'App hosting is paused on that link. Open the active live app URL on both devices.';
    } else if (!finalMessage || finalMessage === 'Network error' || /^HTTP \d+$/.test(finalMessage)) {
      finalMessage = 'Unable to connect to sender. Keep the sender QR screen open and check your connection.';
    }

    emit({
      stage: 'error',
      peerConnected: false,
      errorMessage: finalMessage,
    });
  };

  // Direct Offline P2P QR Offer flow (when sender had HTTP 402 / offline fallback)
  if (parsedInput?.kind === 'p2p' && parsedInput.payload.t === 'o') {
    const offerPayload = parsedInput.payload;
    transportMode = 'p2p_offline';
    emit({ stage: 'connecting', peerConnected: false, p2pOfflineMode: true });

    if (typeof RTCPeerConnection === 'undefined') {
      emit({
        stage: 'error',
        errorMessage: 'Direct P2P WebRTC is not supported in this browser.',
      });
      return { close: () => closeAll(false) };
    }

    const peer = new RTCPeerConnection(RTC_CONFIG);
    pc = peer;
    peer.ondatachannel = (dcEv) => {
      const channel = dcEv.channel;
      channel.binaryType = 'arraybuffer';
      dc = channel;
      channel.onopen = () => {
        if (closed) return;
        peerConnected = true;
        activeTransport = 'p2p';
        emit({
          stage: 'paired',
          peerConnected: true,
          transport: 'p2p',
          p2pOfflineMode: true,
          qrPayload: undefined,
        });
      };
      channel.onclose = () => {
        if (closed || !peerConnected) return;
        peerConnected = false;
        emit({
          stage: 'error',
          peerConnected: false,
          errorMessage: 'Sender closed the connection.',
        });
      };
      channel.onmessage = (binEv) => {
        if (typeof binEv.data === 'string') {
          try {
            handleControlMessage(JSON.parse(binEv.data) as Record<string, unknown>);
          } catch {
            // ignore
          }
        } else if (binEv.data instanceof ArrayBuffer) {
          handleBinaryFrameBuffer(binEv.data, 'p2p');
        } else if (typeof Blob !== 'undefined' && binEv.data instanceof Blob) {
          void binEv.data.arrayBuffer().then((buf) => handleBinaryFrameBuffer(buf, 'p2p'));
        }
      };
    };

    const candPromise = gatherInitialIceCandidates(peer, 1800);
    void peer
      .setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerPayload.s }))
      .then(async () => {
        for (let i = 0; i < offerPayload.k.length; i += 1) {
          const init = parseCandidateStringToInit(offerPayload.k[i]);
          if (init) {
            await peer.addIceCandidate(new RTCIceCandidate(init)).catch(() => {});
          }
        }
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        const candidates = await candPromise;
        if (closed) return;
        const answerSdp = (peer.localDescription && peer.localDescription.sdp) || answer.sdp || '';
        const answerQr = encodeDirectP2pQrPayload({
          v: 1,
          t: 'a',
          c: offerPayload.c,
          s: answerSdp,
          k: candidates,
        });
        emit({
          stage: 'waiting_peer',
          peerConnected: false,
          p2pOfflineMode: true,
          qrPayload: answerQr,
        });
      })
      .catch((err) => {
        if (!closed) {
          emit({
            stage: 'error',
            errorMessage: err instanceof Error ? err.message : 'Failed to accept P2P QR offer.',
          });
        }
      });

    return {
      close: () => closeAll(false),
    };
  }

  if (!code) {
    emit({ stage: 'error', peerConnected: false, errorMessage: 'Invalid QR code.' });
    return { close: () => closeAll(false) };
  }

  emit({ stage: 'connecting', peerConnected: false, percent: 0 });
  void startReceiverDiscovery();

  return {
    close: () => closeAll(true),
  };
}
