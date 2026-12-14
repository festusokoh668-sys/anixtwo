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
  buildShareWebSocketUrl,
  decodeShareBinaryFrame,
  encodeShareBinaryFrame,
  normalizeQrShareCode,
  QR_SHARE_CHUNK_BYTES,
  uint8ToBase64,
  type ShareAssetKind,
} from '../utils/qrVideoShareLogic';

export type ShareTransferTransport = 'p2p' | 'relay';

export type ShareTransferStage =
  | 'connecting'
  | 'waiting_peer'
  | 'negotiating'
  | 'transferring'
  | 'saving'
  | 'complete'
  | 'error'
  | 'cancelled';

export interface ShareTransferProgress {
  stage: ShareTransferStage;
  code: string;
  transport: ShareTransferTransport | null;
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

interface ShareMetaMessage {
  type: 'share:meta';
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

async function postShareMessages(
  code: string,
  role: 'sender' | 'receiver',
  token: string,
  messages: ShareRelayMessageItem[],
  isCancelled: () => boolean
): Promise<{ ok: boolean; error?: string; fatal?: boolean }> {
  let pending = messages.slice();
  let retries = 0;

  while (pending.length > 0 && !isCancelled()) {
    try {
      const res = await fetch('/api/share/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, role, token, messages: pending }),
        cache: 'no-store',
      });
      if (res.status === 404 || res.status === 403) {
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

function sendLeaveBeacon(code: string, role: 'sender' | 'receiver', token: string): void {
  if (!code || !token || typeof fetch !== 'function') return;
  const body = JSON.stringify({ code, role, token });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon('/api/share/leave', blob)) return;
    }
  } catch {
    // fall through to keepalive fetch
  }
  try {
    void fetch('/api/share/leave', {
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

/**
 * Starts a QR video sender session for an already-downloaded offline episode.
 * Connects via /ws/share first and automatically falls back or resumes via
 * /api/share/* HTTP relay whenever proxies/mobile browsers block WebSockets.
 */
export function startQrEpisodeSender(
  episode: OfflineEpisodeRecord,
  onProgress: (state: ShareTransferProgress) => void
): QrShareController {
  let closed = false;
  let completed = false;
  let ws: WebSocket | null = null;
  let wsConnectTimer: ReturnType<typeof setTimeout> | null = null;
  let wsPingTimer: ReturnType<typeof setInterval> | null = null;
  let transportMode: 'connecting' | 'ws' | 'http' = 'connecting';
  let httpPollTimer: ReturnType<typeof setTimeout> | null = null;
  let httpPollingActive = false;
  let httpInitStarted = false;
  let lastPollSeq = 0;

  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  let transferStarted = false;
  let shareCode = '';
  let participantToken = '';
  let totalTransferBytes = episode.totalBytes || 0;
  let activeTransport: ShareTransferTransport | null = null;
  let senderDoneSent = false;
  let lastSpeedSampleAt = Date.now();
  let lastSpeedSampleBytes = 0;
  let currentSpeed = 0;
  let jsonSendChain: Promise<void> = Promise.resolve();

  const isCancelled = () => closed;

  const emit = (partial: Partial<ShareTransferProgress>) => {
    if (closed) return;
    onProgress({
      stage: partial.stage || 'connecting',
      code: shareCode,
      transport: partial.transport !== undefined ? partial.transport : activeTransport,
      percent: partial.percent ?? 0,
      transferredBytes: partial.transferredBytes ?? 0,
      totalBytes: partial.totalBytes ?? totalTransferBytes,
      speedBytesPerSec: partial.speedBytesPerSec ?? currentSpeed,
      episode,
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
    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }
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
      sendLeaveBeacon(shareCode, 'sender', participantToken);
    }
  };

  const sendControlJson = (payload: Record<string, unknown>): Promise<void> => {
    if (closed) return Promise.resolve();
    if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
      sendWsJson(ws, payload);
      return Promise.resolve();
    }
    if (!shareCode || !participantToken) {
      return Promise.resolve();
    }
    const targetCode = shareCode;
    const targetToken = participantToken;
    jsonSendChain = jsonSendChain.then(async () => {
      if (closed) return;
      const result = await postShareMessages(
        targetCode,
        'sender',
        targetToken,
        [{ kind: 'json', data: payload }],
        isCancelled
      );
      if (!result.ok && result.fatal && !closed && !completed) {
        emit({ stage: 'error', errorMessage: result.error || 'Share session closed.' });
      }
    });
    return jsonSendChain;
  };

  const startHttpPolling = () => {
    if (closed || httpPollingActive || !shareCode || !participantToken) return;
    httpPollingActive = true;
    let consecutiveFailures = 0;

    const pollOnce = async () => {
      if (closed || completed) {
        httpPollingActive = false;
        return;
      }
      let nextDelay = HTTP_IDLE_POLL_MS;
      try {
        const url =
          `/api/share/poll?code=${encodeURIComponent(shareCode)}` +
          `&role=sender&token=${encodeURIComponent(participantToken)}` +
          `&after=${lastPollSeq}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (res.status === 404 || res.status === 403) {
          if (!closed && !completed) {
            let errMsg = 'Share session expired or was closed.';
            try {
              const errBody = (await res.json()) as { error?: string };
              if (errBody && errBody.error) errMsg = String(errBody.error);
            } catch {
              // ignore
            }
            emit({ stage: 'error', errorMessage: errMsg });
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
          if (!closed && !completed) {
            emit({
              stage: 'error',
              errorMessage: 'Unable to reach share relay server. Please try again.',
            });
            closeAll(false);
          }
          httpPollingActive = false;
          return;
        }
        nextDelay = 700;
      }

      if (!closed && !completed) {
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
    if (closed || httpInitStarted || shareCode) return;
    httpInitStarted = true;
    transportMode = 'http';
    try {
      const res = await fetch('/api/share/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as { ok?: boolean; code?: string; token?: string; error?: string };
      if (!data.ok || !data.code || !data.token) {
        throw new Error(data.error || 'Could not create QR share room.');
      }
      if (closed) return;
      shareCode = String(data.code);
      participantToken = String(data.token);
      emit({ stage: 'waiting_peer', percent: 0 });
      startHttpPolling();
    } catch (err) {
      if (!closed && !completed) {
        emit({
          stage: 'error',
          errorMessage: err instanceof Error ? err.message : 'Unable to connect to share relay.',
        });
      }
    }
  };

  const switchToHttpTransport = () => {
    if (closed || completed) return;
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
      void initHttpSession();
    }
  };

  const beginStreaming = async (transport: ShareTransferTransport) => {
    if (closed || transferStarted) return;
    transferStarted = true;
    activeTransport = transport;
    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }

    try {
      const { descriptors, totalBytes } = await listEpisodeAssetDescriptors(episode.id);
      if (closed) return;
      if (descriptors.length === 0) {
        await sendControlJson({
          type: 'share:error',
          message: 'No offline video segments were found on this device.',
        });
        emit({
          stage: 'error',
          percent: 0,
          errorMessage: 'No offline video segments were found for this episode.',
        });
        return;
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
      if (closed) return;

      const metaMsg: ShareMetaMessage = {
        type: 'share:meta',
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
      lastSpeedSampleAt = Date.now();
      lastSpeedSampleBytes = 0;
      currentSpeed = 0;

      emit({
        stage: 'transferring',
        transport,
        percent: 0,
        transferredBytes: 0,
        totalBytes: totalTransferBytes,
        speedBytesPerSec: 0,
      });

      let lastUiEmitAt = 0;
      let httpBatch: ShareRelayMessageItem[] = [];
      let httpBatchBytes = 0;

      const flushHttpBatch = async () => {
        if (httpBatch.length === 0 || closed) return;
        const batch = httpBatch.slice();
        const bytesInBatch = httpBatchBytes;
        httpBatch = [];
        httpBatchBytes = 0;

        await jsonSendChain;
        const res = await postShareMessages(
          shareCode,
          'sender',
          participantToken,
          batch,
          isCancelled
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
          percent: pct,
          transferredBytes: sentBytes,
          totalBytes: totalTransferBytes,
          speedBytesPerSec: currentSpeed,
        });
      };

      for (let i = 0; i < descriptors.length; i += 1) {
        if (closed) return;
        const desc = descriptors[i];
        const seg = await getOfflineVideoSegment(episode.id, desc.kind, desc.index);
        if (closed) return;
        if (!seg || seg.data.byteLength <= 0) {
          throw new Error(`Missing stored segment ${desc.kind}/${desc.index}`);
        }

        const totalAssetLen = seg.data.byteLength;
        const fullView = new Uint8Array(seg.data);

        for (let offset = 0; offset < totalAssetLen; offset += QR_SHARE_CHUNK_BYTES) {
          if (closed) return;
          const end = Math.min(offset + QR_SHARE_CHUNK_BYTES, totalAssetLen);
          const slice = fullView.subarray(offset, end);
          const frameBuffer = encodeShareBinaryFrame({
            kind: desc.kind,
            index: desc.index,
            offset,
            totalLength: totalAssetLen,
            payload: slice,
          });

          if (transport === 'p2p' && dc && dc.readyState === 'open') {
            await waitForDataChannelDrain(dc, isCancelled);
            if (closed || !dc || dc.readyState !== 'open') {
              throw new Error('Peer connection closed during transfer.');
            }
            dc.send(frameBuffer);
          } else if (transportMode === 'ws' && ws && ws.readyState === WebSocket.OPEN) {
            await waitForWsDrain(ws, isCancelled);
            if (closed) return;
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(frameBuffer);
            } else {
              // Seamless mid-stream fallback to HTTP if WS dropped during waitForWsDrain
              httpBatch.push({ kind: 'bin', data: uint8ToBase64(new Uint8Array(frameBuffer)) });
              httpBatchBytes += slice.byteLength;
              if (httpBatch.length >= HTTP_BATCH_MAX_FRAMES) {
                await flushHttpBatch();
              }
              continue;
            }
          } else {
            httpBatch.push({ kind: 'bin', data: uint8ToBase64(new Uint8Array(frameBuffer)) });
            httpBatchBytes += slice.byteLength;
            if (httpBatch.length >= HTTP_BATCH_MAX_FRAMES) {
              await flushHttpBatch();
            }
            continue;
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
              transport,
              percent: pct,
              transferredBytes: sentBytes,
              totalBytes: totalTransferBytes,
              speedBytesPerSec: currentSpeed,
            });
          }
        }
      }

      if (httpBatch.length > 0 && !closed) {
        await flushHttpBatch();
      }

      if (!closed) {
        senderDoneSent = true;
        await sendControlJson({
          type: 'share:ack',
          event: 'sender_done',
          totalAssets: descriptors.length,
          totalBytes: totalTransferBytes,
        });
        emit({
          stage: 'saving',
          transport,
          percent: 99,
          transferredBytes: totalTransferBytes,
          totalBytes: totalTransferBytes,
          speedBytesPerSec: currentSpeed,
        });
      }
    } catch (err) {
      if (closed) return;
      const msg = err instanceof Error ? err.message : 'Failed to send video.';
      await sendControlJson({ type: 'share:error', message: msg });
      emit({ stage: 'error', errorMessage: msg });
    }
  };

  const startWebRtcOrFallback = () => {
    if (closed || transferStarted) return;
    emit({ stage: 'negotiating', percent: 0 });

    const triggerRelayFallback = () => {
      if (closed || transferStarted) return;
      cleanupPeer();
      void beginStreaming('relay');
    };

    handshakeTimer = setTimeout(triggerRelayFallback, 3500);

    if (typeof RTCPeerConnection === 'undefined') {
      triggerRelayFallback();
      return;
    }

    try {
      const peer = new RTCPeerConnection(RTC_CONFIG);
      pc = peer;

      const channel = peer.createDataChannel('sora-video', { ordered: true });
      channel.binaryType = 'arraybuffer';
      dc = channel;

      channel.onopen = () => {
        if (!closed && !transferStarted) {
          void beginStreaming('p2p');
        }
      };

      channel.onerror = () => {
        if (!transferStarted) triggerRelayFallback();
      };

      peer.onicecandidate = (event) => {
        if (event.candidate && !closed) {
          void sendControlJson({
            type: 'share:signal',
            signalType: 'candidate',
            candidate: event.candidate.toJSON(),
          });
        }
      };

      peer.oniceconnectionstatechange = () => {
        if (
          !transferStarted &&
          (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'disconnected')
        ) {
          triggerRelayFallback();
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
          triggerRelayFallback();
        });
    } catch {
      triggerRelayFallback();
    }
  };

  function handleControlMessage(msg: Record<string, unknown>) {
    if (closed) return;
    const type = String(msg.type || '');
    if (type === 'share:pong') return;

    if (type === 'share:created') {
      shareCode = String(msg.code || '');
      if (msg.token) participantToken = String(msg.token);
      emit({ stage: 'waiting_peer', percent: 0 });
      return;
    }

    if (type === 'share:peer_joined') {
      startWebRtcOrFallback();
      return;
    }

    if (type === 'share:signal' && pc && !transferStarted) {
      const signalType = String(msg.signalType || '');
      if (signalType === 'answer' && msg.sdp) {
        void pc
          .setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit))
          .catch(() => {});
      } else if (signalType === 'candidate' && msg.candidate) {
        void pc.addIceCandidate(new RTCIceCandidate(msg.candidate as RTCIceCandidateInit)).catch(() => {});
      }
      return;
    }

    if (type === 'share:complete') {
      completed = true;
      emit({
        stage: 'complete',
        percent: 100,
        transferredBytes: totalTransferBytes,
        totalBytes: totalTransferBytes,
      });
      closeAll(false);
      return;
    }

    if (type === 'share:peer_left') {
      if (!completed) {
        emit({
          stage: 'error',
          errorMessage: senderDoneSent
            ? 'Receiver disconnected before saving finished.'
            : 'Receiver closed the connection.',
        });
      }
      return;
    }

    if (type === 'share:error') {
      emit({
        stage: 'error',
        errorMessage: String(msg.message || 'Share error occurred.'),
      });
    }
  }

  emit({ stage: 'connecting', percent: 0 });

  if (typeof WebSocket === 'undefined') {
    void initHttpSession();
    return { close: () => closeAll(true) };
  }

  try {
    ws = new WebSocket(buildShareWebSocketUrl());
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
    if (!closed && !completed) {
      switchToHttpTransport();
    }
  };

  ws.onclose = () => {
    if (!closed && !completed) {
      switchToHttpTransport();
    }
  };

  return {
    close: () => closeAll(true),
  };
}

/**
 * Joins an active QR share code as receiver, accepts chunks via WebRTC DataChannel,
 * /ws/share binary relay, or automatic /api/share/* HTTP relay fallback,
 * flushes segments progressively to disk, and saves the complete episode.
 */
export function startQrEpisodeReceiver(
  rawCode: string,
  onProgress: (state: ShareTransferProgress) => void
): QrShareController {
  const code = normalizeQrShareCode(rawCode);
  let closed = false;
  let completed = false;
  let ws: WebSocket | null = null;
  let wsConnectTimer: ReturnType<typeof setTimeout> | null = null;
  let wsPingTimer: ReturnType<typeof setInterval> | null = null;
  let transportMode: 'connecting' | 'ws' | 'http' = 'connecting';
  let httpPollTimer: ReturnType<typeof setTimeout> | null = null;
  let httpPollingActive = false;
  let httpInitStarted = false;
  let participantToken = '';
  let lastPollSeq = 0;

  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;

  let activeTransport: ShareTransferTransport | null = null;
  let episodeMeta: OfflineEpisodeRecord | null = null;
  let expectedAssets = 0;
  let expectedBytes = 0;
  let defaultSegMimeType = 'video/mp2t';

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
      stage: partial.stage || 'connecting',
      code,
      transport: partial.transport !== undefined ? partial.transport : activeTransport,
      percent: partial.percent ?? 0,
      transferredBytes: partial.transferredBytes ?? receivedBytes,
      totalBytes: partial.totalBytes ?? expectedBytes,
      speedBytesPerSec: partial.speedBytesPerSec ?? currentSpeed,
      episode: episodeMeta || undefined,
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
      sendLeaveBeacon(code, 'receiver', participantToken);
    }
  };

  const sendControlJson = (payload: Record<string, unknown>): Promise<void> => {
    if (closed) return Promise.resolve();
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
    if (closed || finalizing || completed || !episodeMeta) return;
    if (expectedAssets <= 0) return;
    const allAssetsReceived =
      receivedAssetsCount >= expectedAssets || (senderDeclaredDone && partialMap.size === 0);
    if (!allAssetsReceived) return;

    finalizing = true;
    const targetEpisode = episodeMeta;
    flushPendingSegments(true);
    emit({
      stage: 'saving',
      percent: 99,
      transferredBytes: receivedBytes,
      totalBytes: Math.max(expectedBytes, receivedBytes),
    });

    writeChain = writeChain
      .then(async () => {
        if (closed) return;
        await saveReceivedOfflineEpisode({
          ...targetEpisode,
          totalBytes: Math.max(expectedBytes, receivedBytes),
        });
        completed = true;
        await sendControlJson({
          type: 'share:complete',
          receivedBytes,
        });
        emit({
          stage: 'complete',
          percent: 100,
          transferredBytes: Math.max(expectedBytes, receivedBytes),
          totalBytes: Math.max(expectedBytes, receivedBytes),
        });
        closeAll(false);
      })
      .catch((err) => {
        finalizing = false;
        const message = err instanceof Error ? err.message : 'Failed to save received episode.';
        void sendControlJson({ type: 'share:error', message });
        emit({ stage: 'error', errorMessage: message });
      });
  };

  const handleBinaryFrameBuffer = (arrayBuffer: ArrayBuffer, transport: ShareTransferTransport) => {
    if (closed || completed || !episodeMeta) return;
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
      emit({ stage: 'negotiating', percent: 0 });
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
              channel.onmessage = (binEv) => {
                if (binEv.data instanceof ArrayBuffer) {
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
              // Relay fallback handles transfer automatically if P2P negotiation fails
            });
        } catch {
          // Relay fallback handles transfer automatically
        }
      } else if (signalType === 'candidate' && msg.candidate && pc) {
        void pc.addIceCandidate(new RTCIceCandidate(msg.candidate as RTCIceCandidateInit)).catch(() => {});
      }
      return;
    }

    if (type === 'share:meta') {
      const incomingEp = msg.episode as OfflineEpisodeRecord | undefined;
      if (!incomingEp || !incomingEp.id) {
        emit({ stage: 'error', errorMessage: 'Invalid episode metadata received.' });
        return;
      }
      episodeMeta = incomingEp;
      expectedAssets = Number(msg.totalAssets || incomingEp.segmentCount || 1);
      expectedBytes = Number(msg.totalBytes || incomingEp.totalBytes || 1);
      defaultSegMimeType = String(msg.defaultSegMimeType || 'video/mp2t');
      activeTransport = (msg.transport as ShareTransferTransport) || 'relay';
      lastSpeedSampleAt = Date.now();
      lastSpeedSampleBytes = 0;
      emit({
        stage: 'transferring',
        transport: activeTransport,
        percent: 0,
        transferredBytes: 0,
        totalBytes: expectedBytes,
      });
      return;
    }

    if (type === 'share:ack' && msg.event === 'sender_done') {
      senderDeclaredDone = true;
      maybeFinalizeEpisode();
      return;
    }

    if (type === 'share:peer_left') {
      if (!completed && !finalizing) {
        emit({
          stage: 'error',
          errorMessage: 'Sender stopped sharing before transfer finished.',
        });
      }
      return;
    }

    if (type === 'share:error') {
      emit({
        stage: 'error',
        errorMessage: String(msg.message || 'Transfer failed.'),
      });
      closeAll(false);
    }
  }

  const startHttpPolling = () => {
    if (closed || httpPollingActive || !code || !participantToken) return;
    httpPollingActive = true;
    let consecutiveFailures = 0;

    const pollOnce = async () => {
      if (closed || completed) {
        httpPollingActive = false;
        return;
      }
      let nextDelay = HTTP_IDLE_POLL_MS;
      try {
        const url =
          `/api/share/poll?code=${encodeURIComponent(code)}` +
          `&role=receiver&token=${encodeURIComponent(participantToken)}` +
          `&after=${lastPollSeq}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (res.status === 404 || res.status === 403) {
          if (!closed && !completed && !finalizing) {
            let errMsg = 'Share session expired or sender closed the QR screen.';
            try {
              const errBody = (await res.json()) as { error?: string };
              if (errBody && errBody.error) errMsg = String(errBody.error);
            } catch {
              // ignore
            }
            emit({ stage: 'error', errorMessage: errMsg });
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
          if (!closed && !completed && !finalizing) {
            emit({
              stage: 'error',
              errorMessage: 'Unable to reach sender over share relay.',
            });
            closeAll(false);
          }
          httpPollingActive = false;
          return;
        }
        nextDelay = 700;
      }

      if (!closed && !completed) {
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
      const res = await fetch('/api/share/join', {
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
          errorMessage: data.error || 'Share session expired or sender closed the QR screen.',
        });
        closeAll(false);
        return;
      }
      if (closed) return;
      participantToken = String(data.token);
      emit({ stage: 'negotiating', percent: 0 });
      startHttpPolling();
    } catch {
      if (!closed && !completed) {
        emit({
          stage: 'error',
          errorMessage: 'Unable to connect to sender.',
        });
      }
    }
  };

  const switchToHttpTransport = () => {
    if (closed || completed || finalizing) return;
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

  if (!code) {
    emit({ stage: 'error', errorMessage: 'Invalid QR code.' });
    return { close: () => closeAll(false) };
  }

  emit({ stage: 'connecting', percent: 0 });

  if (typeof WebSocket === 'undefined') {
    void initHttpSession();
    return { close: () => closeAll(true) };
  }

  try {
    ws = new WebSocket(buildShareWebSocketUrl());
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
    if (!closed && !completed && !finalizing) {
      switchToHttpTransport();
    }
  };

  ws.onclose = () => {
    if (!closed && !completed && !finalizing) {
      switchToHttpTransport();
    }
  };

  return {
    close: () => closeAll(true),
  };
}
