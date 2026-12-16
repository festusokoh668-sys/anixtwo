import {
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
import { DEFAULT_MAIN_WEB_URL } from '../utils/liveSyncLogic';

export type ShareTransferTransport = 'p2p' | 'relay';

export type ShareTransferStage =
  | 'connecting'
  | 'waiting_peer'
  | 'paired'
  | 'negotiating'
  | 'transferring'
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
  peerConnected: boolean;
  transport: ShareTransferTransport | null;
  sendingEpisodeId?: string | null;
  sentEpisodeIds: string[];
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  episode?: OfflineEpisodeRecord;
  errorMessage?: string;
}

export interface QrShareController {
  close: () => void;
}

export interface QrSenderSessionController extends QrShareController {
  sendEpisode: (episode: OfflineEpisodeRecord) => Promise<void>;
  acceptDirectP2pAnswer: (rawScan: string) => Promise<void>;
}

export interface QrSenderSessionOptions {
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
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

const WS_CONNECT_TIMEOUT_MS = 2500;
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

function buildApiUrl(relayBase: string, path: string): string {
  if (!relayBase) return path;
  return `${relayBase.replace(/\/+$/, '')}${path}`;
}

function buildCandidateRelayBases(fallbackRelayOrigin?: string | null): string[] {
  const candidates: string[] = [''];
  if (typeof window !== 'undefined' && window.location) {
    const curOrigin = window.location.origin.replace(/\/+$/, '');
    const publicFromCurrent = resolvePublicShareOrigin(curOrigin);
    if (publicFromCurrent && publicFromCurrent !== curOrigin && candidates.indexOf(publicFromCurrent) === -1) {
      candidates.push(publicFromCurrent);
    }
    const cleanFallback = fallbackRelayOrigin ? resolvePublicShareOrigin(fallbackRelayOrigin) : '';
    if (cleanFallback && cleanFallback !== curOrigin && candidates.indexOf(cleanFallback) === -1) {
      candidates.push(cleanFallback);
    }
    const cleanDefault = resolvePublicShareOrigin(DEFAULT_MAIN_WEB_URL);
    if (cleanDefault && cleanDefault !== curOrigin && candidates.indexOf(cleanDefault) === -1) {
      candidates.push(cleanDefault);
    }
  }
  return candidates;
}

async function createRoomOnRelayBase(
  relayBase: string
): Promise<{ ok: true; code: string; token: string } | { ok: false; status: number; message: string }> {
  const url = buildApiUrl(relayBase, '/api/share/create');
  let lastStatus = 0;
  let lastMessage = 'Unable to reach share relay.';

  // Try POST first, then GET in case a proxy blocks POST bodies with 402/403/405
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
      if (!res.ok) {
        lastMessage = `HTTP ${res.status}`;
        continue;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        token?: string;
        error?: string;
      };
      if (data && data.ok && data.code && data.token) {
        return { ok: true, code: String(data.code), token: String(data.token) };
      }
      lastMessage = data?.error || 'Could not create QR share room.';
    } catch (err) {
      lastMessage = err instanceof Error ? err.message : 'Network error';
    }
  }

  return { ok: false, status: lastStatus, message: lastMessage };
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
        if (collected.length < 6) {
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
  let transportMode: 'connecting' | 'ws' | 'http' | 'p2p_offline' = 'connecting';
  let httpPollTimer: ReturnType<typeof setTimeout> | null = null;
  let httpPollingActive = false;
  let httpInitStarted = false;
  let lastPollSeq = 0;

  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;
  let shareCode = '';
  let participantToken = '';
  let activeRelayBase = '';
  let qrPayload = '';
  let p2pOfflineMode = false;

  let peerConnected = false;
  let peerLeft = false;
  let sendingEpisode: OfflineEpisodeRecord | null = null;
  let transferInFlight = false;
  let activeTransferId = '';
  let activeTransferResolve: (() => void) | null = null;
  let activeTransferReject: ((err: Error) => void) | null = null;
  const sentEpisodeIds: string[] = [];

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

    onProgress({
      stage: partial.stage || (peerConnected ? 'paired' : 'connecting'),
      code: shareCode,
      relayOrigin: activeRelayBase || undefined,
      qrPayload: partial.qrPayload !== undefined ? partial.qrPayload : buildActiveQrPayload(),
      p2pOfflineMode: partial.p2pOfflineMode !== undefined ? partial.p2pOfflineMode : p2pOfflineMode,
      peerConnected: partial.peerConnected !== undefined ? partial.peerConnected : peerConnected,
      transport: activeTransport,
      sendingEpisodeId:
        partial.sendingEpisodeId !== undefined
          ? partial.sendingEpisodeId
          : sendingEpisode
          ? sendingEpisode.id
          : null,
      sentEpisodeIds: sentEpisodeIds.slice(),
      percent: partial.percent ?? 0,
      transferredBytes: partial.transferredBytes ?? 0,
      totalBytes: partial.totalBytes ?? (sendingEpisode?.totalBytes || 0),
      speedBytesPerSec: partial.speedBytesPerSec ?? currentSpeed,
      episode: partial.episode !== undefined ? partial.episode : sendingEpisode || undefined,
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
  };

  const sendControlJson = (payload: Record<string, unknown>): Promise<void> => {
    if (closed) return Promise.resolve();
    if (transportMode === 'p2p_offline') {
      if (dc && dc.readyState === 'open') {
        dc.send(JSON.stringify(payload));
      }
      return Promise.resolve();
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
        emit({ stage: 'error', errorMessage: result.error || 'Share session closed.' });
      }
    });
    return jsonSendChain;
  };

  const handleTransferCompleteAck = (transferId?: string) => {
    if (!transferInFlight) return;
    if (transferId && activeTransferId && transferId !== activeTransferId) return;
    const finishedEpisode = sendingEpisode;
    if (finishedEpisode && sentEpisodeIds.indexOf(finishedEpisode.id) === -1) {
      sentEpisodeIds.push(finishedEpisode.id);
    }
    transferInFlight = false;
    activeTransferId = '';
    sendingEpisode = null;
    const resolver = activeTransferResolve;
    activeTransferResolve = null;
    activeTransferReject = null;
    if (resolver) resolver();
    emit({
      stage: 'paired',
      peerConnected: true,
      sendingEpisodeId: null,
      percent: 100,
      transferredBytes: finishedEpisode?.totalBytes || 0,
      totalBytes: finishedEpisode?.totalBytes || 0,
      episode: finishedEpisode || undefined,
    });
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
    if (type === 'share:pong') return;

    if (type === 'share:created') {
      shareCode = String(msg.code || '');
      if (msg.token) participantToken = String(msg.token);
      qrPayload = buildQrShareUrl(getPublicPageOrigin(), shareCode, activeRelayBase || null);
      emit({ stage: 'waiting_peer', peerConnected: false, percent: 0 });
      return;
    }

    if (type === 'share:peer_joined') {
      peerConnected = true;
      peerLeft = false;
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

    if (type === 'share:complete') {
      handleTransferCompleteAck(typeof msg.transferId === 'string' ? msg.transferId : undefined);
      return;
    }

    if (type === 'share:peer_left') {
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
      return;
    }

    if (type === 'share:error') {
      const errText = String(msg.message || 'Share error occurred.');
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
          if (!closed) {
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

      const candPromise = gatherInitialIceCandidates(peer, 1100);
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

  const initHttpOrFallbackSession = async () => {
    if (closed || httpInitStarted || shareCode) return;
    httpInitStarted = true;
    transportMode = 'http';

    const relayCandidates = buildCandidateRelayBases(options?.fallbackRelayOrigin);
    let lastError = 'Unable to connect to share relay.';

    for (let i = 0; i < relayCandidates.length; i += 1) {
      if (closed) return;
      const base = relayCandidates[i];
      const result = await createRoomOnRelayBase(base);
      if (result.ok) {
        if (closed) return;
        activeRelayBase = base;
        shareCode = result.code;
        participantToken = result.token;
        qrPayload = buildQrShareUrl(getPublicPageOrigin(), shareCode, activeRelayBase || null);
        emit({ stage: 'waiting_peer', peerConnected: false, percent: 0 });
        startHttpPolling();
        return;
      }
      lastError = result.message;
    }

    // All server relays unreachable / 402: seamlessly generate Direct Offline P2P Offer QR
    const p2pStarted = await initDirectP2pOfferQr();
    if (!p2pStarted && !closed) {
      emit({
        stage: 'error',
        peerConnected: false,
        errorMessage: lastError,
      });
    }
  };

  const switchToHttpTransport = () => {
    if (closed || transportMode === 'p2p_offline') return;
    clearWsTimers();
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }
    transportMode = 'http';
    if (shareCode && participantToken) {
      startHttpPolling();
    } else {
      void initHttpOrFallbackSession();
    }
  };

  const sendEpisode = async (episode: OfflineEpisodeRecord): Promise<void> => {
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
    sendingEpisode = episode;
    const transferId = `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    activeTransferId = transferId;

    const useP2p = Boolean(dc && dc.readyState === 'open');
    const transport: ShareTransferTransport = useP2p ? 'p2p' : 'relay';
    let totalTransferBytes = episode.totalBytes || 1;
    let lastSpeedSampleAt = Date.now();
    let lastSpeedSampleBytes = 0;
    currentSpeed = 0;

    try {
      const { descriptors, totalBytes } = await listEpisodeAssetDescriptors(episode.id);
      if (closed || peerLeft) throw new Error('Share session ended.');
      if (descriptors.length === 0) {
        throw new Error('No offline video segments were found on this device.');
      }

      totalTransferBytes = totalBytes > 0 ? totalBytes : episode.totalBytes || 1;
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
      };
      await sendControlJson(metaMsg as unknown as Record<string, unknown>);

      let sentBytes = 0;
      emit({
        stage: 'transferring',
        transport,
        peerConnected: true,
        sendingEpisodeId: episode.id,
        percent: 0,
        transferredBytes: 0,
        totalBytes: totalTransferBytes,
        speedBytesPerSec: 0,
        episode,
      });

      let lastUiEmitAt = 0;
      let httpBatch: ShareRelayMessageItem[] = [];
      let httpBatchBytes = 0;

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
        emit({
          stage: 'transferring',
          transport,
          peerConnected: true,
          sendingEpisodeId: episode.id,
          percent: pct,
          transferredBytes: sentBytes,
          totalBytes: totalTransferBytes,
          speedBytesPerSec: currentSpeed,
          episode,
        });
      };

      for (let i = 0; i < descriptors.length; i += 1) {
        if (closed || peerLeft) throw new Error('Share session ended.');
        const desc = descriptors[i];
        const seg = await getOfflineVideoSegment(episode.id, desc.kind, desc.index);
        if (closed || peerLeft) throw new Error('Share session ended.');
        if (!seg || seg.data.byteLength <= 0) {
          throw new Error(`Missing stored segment ${desc.kind}/${desc.index}`);
        }

        const totalAssetLen = seg.data.byteLength;
        const fullView = new Uint8Array(seg.data);

        for (let offset = 0; offset < totalAssetLen; offset += QR_SHARE_CHUNK_BYTES) {
          if (closed || peerLeft) throw new Error('Share session ended.');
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
            emit({
              stage: 'transferring',
              transport: dc && dc.readyState === 'open' ? 'p2p' : transport,
              peerConnected: true,
              sendingEpisodeId: episode.id,
              percent: pct,
              transferredBytes: sentBytes,
              totalBytes: totalTransferBytes,
              speedBytesPerSec: currentSpeed,
              episode,
            });
          }
        }
      }

      if (httpBatch.length > 0 && !closed && !peerLeft) {
        await flushHttpBatch();
      }

      if (!closed && !peerLeft) {
        await sendControlJson({
          type: 'share:ack',
          event: 'sender_done',
          transferId,
          totalAssets: descriptors.length,
          totalBytes: totalTransferBytes,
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
      if (!peerLeft) {
        void sendControlJson({ type: 'share:error', message: msg });
      }
      emit({ stage: 'error', errorMessage: msg });
    }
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
      await pc
        .addIceCandidate(
          new RTCIceCandidate({ candidate: parsed.k[i], sdpMid: '0', sdpMLineIndex: 0 })
        )
        .catch(() => {});
    }
  };

  emit({ stage: 'connecting', peerConnected: false, percent: 0 });

  if (typeof WebSocket === 'undefined') {
    void initHttpOrFallbackSession();
    return {
      close: () => closeAll(true),
      sendEpisode,
      acceptDirectP2pAnswer,
    };
  }

  try {
    ws = new WebSocket(buildShareWebSocketUrl());
  } catch {
    void initHttpOrFallbackSession();
    return {
      close: () => closeAll(true),
      sendEpisode,
      acceptDirectP2pAnswer,
    };
  }

  wsConnectTimer = setTimeout(() => {
    if (!closed && transportMode === 'connecting') {
      switchToHttpTransport();
    }
  }, WS_CONNECT_TIMEOUT_MS);

  ws.onopen = () => {
    if (wsConnectTimer) {
      clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    if (closed || !ws || transportMode === 'http' || transportMode === 'p2p_offline') {
      try {
        if (ws) ws.close();
      } catch {
        // ignore
      }
      return;
    }
    transportMode = 'ws';
    sendWsJson(ws, { type: 'share:create' });
    wsPingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendWsJson(ws, { type: 'share:ping' });
      }
    }, WS_PING_INTERVAL_MS);
  };

  ws.onmessage = (event) => {
    if (closed || typeof event.data !== 'string') return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(event.data) as Record<string, unknown>;
    } catch {
      return;
    }
    handleControlMessage(msg);
  };

  ws.onerror = () => {
    if (!closed && transportMode !== 'p2p_offline') {
      switchToHttpTransport();
    }
  };

  ws.onclose = () => {
    if (!closed && transportMode !== 'p2p_offline') {
      switchToHttpTransport();
    }
  };

  return {
    close: () => closeAll(true),
    sendEpisode,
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
  onEpisodeSaved?: (episode: OfflineEpisodeRecord) => Promise<void> | void
): QrShareController {
  const parsedInput = parseQrShareInput(rawInputOrCode);
  const code =
    parsedInput?.kind === 'room'
      ? parsedInput.code
      : parsedInput?.kind === 'p2p'
      ? parsedInput.payload.c
      : normalizeQrShareCode(rawInputOrCode);
  const relayOrigin = parsedInput?.kind === 'room' ? parsedInput.relayOrigin || '' : '';

  let closed = false;
  let ws: WebSocket | null = null;
  let wsConnectTimer: ReturnType<typeof setTimeout> | null = null;
  let wsPingTimer: ReturnType<typeof setInterval> | null = null;
  let transportMode: 'connecting' | 'ws' | 'http' | 'p2p_offline' = 'connecting';
  let httpPollTimer: ReturnType<typeof setTimeout> | null = null;
  let httpPollingActive = false;
  let httpInitStarted = false;
  let participantToken = '';
  let lastPollSeq = 0;

  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;

  let peerConnected = false;
  let activeTransport: ShareTransferTransport | null = null;
  let activeTransferId = '';
  let episodeMeta: OfflineEpisodeRecord | null = null;
  let expectedAssets = 0;
  let expectedBytes = 0;
  let defaultSegMimeType = 'video/mp2t';
  const receivedEpisodeIds: string[] = [];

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
  }

  const partialMap = new Map<string, PartialAssetBuffer>();
  let writeChain: Promise<void> = Promise.resolve();
  let pendingWriteSegments: StoredVideoSegment[] = [];
  let pendingWriteBytes = 0;
  let finalizing = false;

  const isCancelled = () => closed;

  const emit = (partial: Partial<ShareTransferProgress>) => {
    if (closed) return;
    onProgress({
      stage: partial.stage || (peerConnected ? 'paired' : 'connecting'),
      code,
      relayOrigin: relayOrigin || undefined,
      qrPayload: partial.qrPayload,
      p2pOfflineMode: partial.p2pOfflineMode,
      peerConnected: partial.peerConnected !== undefined ? partial.peerConnected : peerConnected,
      transport: partial.transport !== undefined ? partial.transport : activeTransport,
      sendingEpisodeId: episodeMeta ? episodeMeta.id : null,
      sentEpisodeIds: receivedEpisodeIds.slice(),
      percent: partial.percent ?? 0,
      transferredBytes: partial.transferredBytes ?? receivedBytes,
      totalBytes: partial.totalBytes ?? expectedBytes,
      speedBytesPerSec: partial.speedBytesPerSec ?? currentSpeed,
      episode: partial.episode !== undefined ? partial.episode : episodeMeta || undefined,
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
    finalizing = false;
    lastSpeedSampleAt = Date.now();
    lastSpeedSampleBytes = 0;
    currentSpeed = 0;
    lastUiEmitAt = 0;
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

  const closeAll = (leaveRoom = true) => {
    if (closed) return;
    closed = true;
    clearWsTimers();
    if (httpPollTimer) {
      clearTimeout(httpPollTimer);
      httpPollTimer = null;
    }
    partialMap.clear();
    pendingWriteSegments = [];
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
    if (leaveRoom && code && participantToken) {
      sendLeaveBeacon(relayOrigin, code, 'receiver', participantToken);
    }
  };

  const sendControlJson = (payload: Record<string, unknown>): Promise<void> => {
    if (closed) return Promise.resolve();
    if (transportMode === 'p2p_offline') {
      if (dc && dc.readyState === 'open') {
        dc.send(JSON.stringify(payload));
      }
      return Promise.resolve();
    }
    if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
      sendWsJson(ws, payload);
      return Promise.resolve();
    }
    if (!code || !participantToken) {
      return Promise.resolve();
    }
    const targetToken = participantToken;
    jsonSendChain = jsonSendChain.then(async () => {
      if (closed) return;
      await postShareMessages(
        relayOrigin,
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

    finalizing = true;
    const targetEpisode = episodeMeta;
    const transferId = activeTransferId;
    const finalBytes = Math.max(expectedBytes, receivedBytes);
    flushPendingSegments(true);
    emit({
      stage: 'saving',
      percent: 99,
      transferredBytes: receivedBytes,
      totalBytes: finalBytes,
      episode: targetEpisode,
    });

    writeChain = writeChain
      .then(async () => {
        if (closed) return;
        const savedRecord: OfflineEpisodeRecord = {
          ...targetEpisode,
          totalBytes: finalBytes,
        };
        await saveReceivedOfflineEpisode(savedRecord);
        if (receivedEpisodeIds.indexOf(savedRecord.id) === -1) {
          receivedEpisodeIds.push(savedRecord.id);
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
          episode: savedRecord,
        });
      })
      .catch((err) => {
        finalizing = false;
        const message = err instanceof Error ? err.message : 'Failed to save received episode.';
        void sendControlJson({ type: 'share:error', message });
        emit({ stage: 'error', errorMessage: message });
      });
  };

  const handleBinaryFrameBuffer = (arrayBuffer: ArrayBuffer, transport: ShareTransferTransport) => {
    if (closed || !episodeMeta) return;
    activeTransport = transport;
    const frame = decodeShareBinaryFrame(arrayBuffer);
    if (!frame) return;

    const assetKey = `${frame.kind}:${frame.index}`;
    let entry = partialMap.get(assetKey);
    if (!entry) {
      const rawBuffer = new ArrayBuffer(frame.totalLength);
      entry = {
        kind: frame.kind,
        index: frame.index,
        totalLength: frame.totalLength,
        receivedLength: 0,
        rawBuffer,
        buffer: new Uint8Array(rawBuffer),
      };
      partialMap.set(assetKey, entry);
    }

    if (frame.offset + frame.payload.byteLength <= entry.buffer.byteLength) {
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
      emit({
        stage: 'transferring',
        transport,
        percent: pct,
        transferredBytes: receivedBytes,
        totalBytes: expectedBytes,
        speedBytesPerSec: currentSpeed,
      });
    }

    maybeFinalizeEpisode();
  };

  function handleControlMessage(msg: Record<string, unknown>) {
    if (closed) return;
    const type = String(msg.type || '');
    if (type === 'share:pong') return;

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

    if (type === 'share:meta') {
      const incomingEp = msg.episode as OfflineEpisodeRecord | undefined;
      if (!incomingEp || !incomingEp.id) {
        emit({ stage: 'error', errorMessage: 'Invalid episode metadata received.' });
        return;
      }
      resetTransferState();
      activeTransferId = typeof msg.transferId === 'string' ? msg.transferId : '';
      episodeMeta = incomingEp;
      expectedAssets = Number(msg.totalAssets || incomingEp.segmentCount || 1);
      expectedBytes = Number(msg.totalBytes || incomingEp.totalBytes || 1);
      defaultSegMimeType = String(msg.defaultSegMimeType || 'video/mp2t');
      activeTransport = (msg.transport as ShareTransferTransport) || 'relay';
      emit({
        stage: 'transferring',
        transport: activeTransport,
        percent: 0,
        transferredBytes: 0,
        totalBytes: expectedBytes,
        episode: incomingEp,
      });
      return;
    }

    if (type === 'share:ack' && msg.event === 'sender_done') {
      senderDeclaredDone = true;
      maybeFinalizeEpisode();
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
      emit({
        stage: 'error',
        errorMessage: String(msg.message || 'Transfer failed.'),
      });
    }
  }

  const startHttpPolling = () => {
    if (closed || httpPollingActive || !code || !participantToken) return;
    httpPollingActive = true;
    let consecutiveFailures = 0;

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
        const res = await fetch(buildApiUrl(relayOrigin, path), { cache: 'no-store' });
        if (res.status === 404 || res.status === 403) {
          if (!closed && !finalizing) {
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

  const initHttpSession = async () => {
    if (closed || httpInitStarted || participantToken) return;
    httpInitStarted = true;
    transportMode = 'http';
    try {
      const res = await fetch(buildApiUrl(relayOrigin, '/api/share/join'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
        cache: 'no-store',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        token?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.token) {
        emit({
          stage: 'error',
          peerConnected: false,
          errorMessage: data.error || 'Share session expired or sender closed the QR screen.',
        });
        closeAll(false);
        return;
      }
      if (closed) return;
      participantToken = String(data.token);
      peerConnected = true;
      activeTransport = 'relay';
      emit({ stage: 'paired', peerConnected: true, percent: 0 });
      startHttpPolling();
    } catch {
      if (!closed) {
        emit({
          stage: 'error',
          peerConnected: false,
          errorMessage: 'Unable to connect to sender.',
        });
      }
    }
  };

  const switchToHttpTransport = () => {
    if (closed || finalizing || transportMode === 'p2p_offline') return;
    clearWsTimers();
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }
    transportMode = 'http';
    if (participantToken) {
      startHttpPolling();
    } else {
      void initHttpSession();
    }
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

    const candPromise = gatherInitialIceCandidates(peer, 1100);
    void peer
      .setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: offerPayload.s }))
      .then(async () => {
        for (let i = 0; i < offerPayload.k.length; i += 1) {
          await peer
            .addIceCandidate(
              new RTCIceCandidate({ candidate: offerPayload.k[i], sdpMid: '0', sdpMLineIndex: 0 })
            )
            .catch(() => {});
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

  if (typeof WebSocket === 'undefined') {
    void initHttpSession();
    return { close: () => closeAll(true) };
  }

  try {
    ws = new WebSocket(buildShareWebSocketUrl(undefined, relayOrigin || null));
    ws.binaryType = 'arraybuffer';
  } catch {
    void initHttpSession();
    return { close: () => closeAll(true) };
  }

  wsConnectTimer = setTimeout(() => {
    if (!closed && transportMode === 'connecting') {
      switchToHttpTransport();
    }
  }, WS_CONNECT_TIMEOUT_MS);

  ws.onopen = () => {
    if (wsConnectTimer) {
      clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    if (closed || !ws || transportMode === 'http') {
      try {
        if (ws) ws.close();
      } catch {
        // ignore
      }
      return;
    }
    transportMode = 'ws';
    sendWsJson(ws, { type: 'share:join', code });
    wsPingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendWsJson(ws, { type: 'share:ping' });
      }
    }, WS_PING_INTERVAL_MS);
  };

  ws.onmessage = (event) => {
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

  ws.onerror = () => {
    if (!closed && !finalizing) {
      switchToHttpTransport();
    }
  };

  ws.onclose = () => {
    if (!closed && !finalizing) {
      switchToHttpTransport();
    }
  };

  return {
    close: () => closeAll(true),
  };
}
