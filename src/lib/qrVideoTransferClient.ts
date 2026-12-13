import {
  getOfflineVideoSegment,
  listEpisodeAssetDescriptors,
  putVideoSegmentsBatch,
  saveReceivedOfflineEpisode,
  type EpisodeTransferAssetDescriptor,
  type OfflineEpisodeRecord,
  type StoredVideoSegment,
} from './offlineStorage';
import { buildSegmentStorageKey } from '../utils/offlineManifestLogic';
import {
  buildShareWebSocketUrl,
  decodeShareBinaryFrame,
  encodeShareBinaryFrame,
  normalizeQrShareCode,
  QR_SHARE_CHUNK_BYTES,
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

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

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

function sendWsJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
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
 * Attempts direct WebRTC DataChannel P2P first and automatically falls back to
 * low-latency /ws/share binary relay if NAT/firewall prevents P2P within 3.5s.
 */
export function startQrEpisodeSender(
  episode: OfflineEpisodeRecord,
  onProgress: (state: ShareTransferProgress) => void
): QrShareController {
  let closed = false;
  let completed = false;
  let ws: WebSocket | null = null;
  let pc: RTCPeerConnection | null = null;
  let dc: RTCDataChannel | null = null;
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  let transferStarted = false;
  let shareCode = '';
  let totalTransferBytes = episode.totalBytes || 0;
  let activeTransport: ShareTransferTransport | null = null;
  let senderDoneSent = false;
  let lastSpeedSampleAt = Date.now();
  let lastSpeedSampleBytes = 0;
  let currentSpeed = 0;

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
    cleanupPeer();
    if (ws) {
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
  };

  const beginStreaming = async (transport: ShareTransferTransport) => {
    if (closed || transferStarted || !ws) return;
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
        sendWsJson(ws, {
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
        if (probe?.mimeType) {
          defaultSegMimeType = probe.mimeType;
        }
      }
      if (closed || !ws) return;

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
      sendWsJson(ws, metaMsg);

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

      for (let i = 0; i < descriptors.length; i += 1) {
        if (closed || !ws || ws.readyState !== WebSocket.OPEN) return;
        const desc = descriptors[i];
        const seg = await getOfflineVideoSegment(episode.id, desc.kind, desc.index);
        if (closed || !ws) return;
        if (!seg || seg.data.byteLength <= 0) {
          throw new Error(`Missing stored segment ${desc.kind}/${desc.index}`);
        }

        const totalAssetLen = seg.data.byteLength;
        const fullView = new Uint8Array(seg.data);

        for (let offset = 0; offset < totalAssetLen; offset += QR_SHARE_CHUNK_BYTES) {
          if (closed || !ws || ws.readyState !== WebSocket.OPEN) return;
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
          } else {
            await waitForWsDrain(ws, isCancelled);
            if (closed || !ws || ws.readyState !== WebSocket.OPEN) return;
            ws.send(frameBuffer);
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

      if (!closed && ws && ws.readyState === WebSocket.OPEN) {
        senderDoneSent = true;
        sendWsJson(ws, {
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
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendWsJson(ws, { type: 'share:error', message: msg });
      }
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
        if (event.candidate && ws && ws.readyState === WebSocket.OPEN) {
          sendWsJson(ws, {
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
          if (closed || !ws) return;
          sendWsJson(ws, {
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

  emit({ stage: 'connecting', percent: 0 });

  try {
    ws = new WebSocket(buildShareWebSocketUrl());
  } catch (err) {
    emit({
      stage: 'error',
      errorMessage: err instanceof Error ? err.message : 'Unable to connect to share relay.',
    });
    return { close: () => closeAll(false) };
  }

  ws.onopen = () => {
    if (closed || !ws) return;
    sendWsJson(ws, { type: 'share:create' });
  };

  ws.onmessage = (event) => {
    if (closed) return;
    if (typeof event.data !== 'string') return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(event.data) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type || '');
    if (type === 'share:created') {
      shareCode = String(msg.code || '');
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
        void pc.setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)).catch(() => {});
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
  };

  ws.onerror = () => {
    if (!closed && !completed) {
      emit({ stage: 'error', errorMessage: 'Connection error while sharing episode.' });
    }
  };

  ws.onclose = () => {
    if (!closed && !completed) {
      emit({ stage: 'error', errorMessage: 'Share connection closed unexpectedly.' });
    }
  };

  return {
    close: () => closeAll(true),
  };
}

/**
 * Joins an active QR share code as receiver, accepts chunks via WebRTC DataChannel
 * or automatic /ws/share binary relay, flushes segments progressively to disk
 * (low memory footprint for mobile devices), and saves the complete episode.
 */
export function startQrEpisodeReceiver(
  rawCode: string,
  onProgress: (state: ShareTransferProgress) => void
): QrShareController {
  const code = normalizeQrShareCode(rawCode);
  let closed = false;
  let completed = false;
  let ws: WebSocket | null = null;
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

  const closeAll = (leaveRoom = true) => {
    if (closed) return;
    closed = true;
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
        if (ws && ws.readyState === WebSocket.OPEN) {
          sendWsJson(ws, {
            type: 'share:complete',
            receivedBytes,
          });
        }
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
        if (ws && ws.readyState === WebSocket.OPEN) {
          sendWsJson(ws, { type: 'share:error', message });
        }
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

  if (!code) {
    emit({ stage: 'error', errorMessage: 'Invalid QR code.' });
    return { close: () => closeAll(false) };
  }

  emit({ stage: 'connecting', percent: 0 });

  try {
    ws = new WebSocket(buildShareWebSocketUrl());
    ws.binaryType = 'arraybuffer';
  } catch (err) {
    emit({
      stage: 'error',
      errorMessage: err instanceof Error ? err.message : 'Unable to connect to share relay.',
    });
    return { close: () => closeAll(false) };
  }

  ws.onopen = () => {
    if (closed || !ws) return;
    sendWsJson(ws, { type: 'share:join', code });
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

    const type = String(msg.type || '');
    if (type === 'share:joined') {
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
              if (iceEv.candidate && ws && ws.readyState === WebSocket.OPEN) {
                sendWsJson(ws, {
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
              if (!closed && ws && ws.readyState === WebSocket.OPEN) {
                sendWsJson(ws, {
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
    }
  };

  ws.onerror = () => {
    if (!closed && !completed) {
      emit({ stage: 'error', errorMessage: 'Unable to connect to sender.' });
    }
  };

  ws.onclose = () => {
    if (!closed && !completed && !finalizing) {
      emit({ stage: 'error', errorMessage: 'Share connection closed unexpectedly.' });
    }
  };

  return {
    close: () => closeAll(true),
  };
}
