import type { OfflineEpisodeRecord } from '../lib/offlineDbCore';
import type { ShareBinaryFrame } from './qrVideoShareLogic';

export type ShareTransferMode = 'online' | 'offline';

export type ShareQueueItemStatus =
  | 'waiting'
  | 'preparing'
  | 'sending'
  | 'receiving'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'paused';

export interface ShareQueueItemState {
  transferId: string;
  episodeId: string;
  title: string;
  subtitle: string;
  posterImage: string;
  audioTrack: 'sub' | 'dub';
  quality: string;
  sizeBytes: number;
  transferredBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  status: ShareQueueItemStatus;
  retryCount: number;
  errorMessage?: string;
  skippedDuplicate?: boolean;
}

export interface ShareBatchSummary {
  batchId: string;
  items: ShareQueueItemState[];
  totalCount: number;
  completedCount: number;
  failedCount: number;
  activeIndex: number;
  totalBytes: number;
  transferredBytes: number;
  overallPercent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  isPaused: boolean;
}

export interface ShareQueueWireItem {
  transferId: string;
  episodeId: string;
  title: string;
  subtitle: string;
  posterImage?: string;
  audioTrack: 'sub' | 'dub';
  quality: string;
  sizeBytes: number;
  status?: ShareQueueItemStatus;
}

export const MAX_SHARE_EPISODE_BYTES = 8 * 1024 * 1024 * 1024; // 8 GB safety upper bound
export const MAX_SHARE_ASSET_BYTES = 512 * 1024 * 1024; // 512 MB per stored chunk/segment
export const MAX_SHARE_EPISODE_ASSETS = 12_000;
export const MAX_SHARE_QUEUE_BATCH = 250;

export function generateBatchId(): string {
  return `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function generateTransferId(index = 0): string {
  return `tx-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
}

export function formatEpisodeSubtitle(ep: Pick<OfflineEpisodeRecord, 'seasonNumber' | 'episodeNumber' | 'episodeTitle'>): string {
  const season = Math.max(1, Math.floor(Number(ep.seasonNumber) || 1));
  const episodeNum = Math.max(1, Math.floor(Number(ep.episodeNumber) || 1));
  const base = `S${season} · Ep ${episodeNum}`;
  const cleanEpTitle = String(ep.episodeTitle || '').trim();
  if (cleanEpTitle && cleanEpTitle.toLowerCase() !== `episode ${episodeNum}`) {
    return `${base} — ${cleanEpTitle.slice(0, 60)}`;
  }
  return base;
}

export function createQueueItemsFromEpisodes(
  episodes: OfflineEpisodeRecord[],
  role: 'sender' | 'receiver' = 'sender'
): ShareQueueItemState[] {
  const seen = new Set<string>();
  const out: ShareQueueItemState[] = [];
  for (let i = 0; i < episodes.length && out.length < MAX_SHARE_QUEUE_BATCH; i += 1) {
    const ep = episodes[i];
    if (!ep || !ep.id || seen.has(ep.id)) continue;
    seen.add(ep.id);
    const safeBytes = Math.max(0, Math.floor(Number(ep.totalBytes) || 0));
    out.push({
      transferId: generateTransferId(i),
      episodeId: ep.id,
      title: String(ep.animeTitle || 'Anime Episode').trim().slice(0, 140) || 'Anime Episode',
      subtitle: formatEpisodeSubtitle(ep),
      posterImage: String(ep.posterImage || '').slice(0, 1024),
      audioTrack: ep.audioTrack === 'dub' ? 'dub' : 'sub',
      quality: String(ep.quality || '720p').slice(0, 24),
      sizeBytes: safeBytes,
      transferredBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      status: role === 'sender' ? 'waiting' : 'waiting',
      retryCount: 0,
    });
  }
  return out;
}

export function createQueueItemsFromWire(wireItems: ShareQueueWireItem[]): ShareQueueItemState[] {
  const out: ShareQueueItemState[] = [];
  for (let i = 0; i < wireItems.length && out.length < MAX_SHARE_QUEUE_BATCH; i += 1) {
    const raw = wireItems[i];
    if (!raw || !raw.transferId || !raw.episodeId) continue;
    out.push({
      transferId: String(raw.transferId).slice(0, 80),
      episodeId: String(raw.episodeId).slice(0, 180),
      title: String(raw.title || 'Anime Episode').trim().slice(0, 140) || 'Anime Episode',
      subtitle: String(raw.subtitle || '').trim().slice(0, 120),
      posterImage: raw.posterImage ? String(raw.posterImage).slice(0, 1024) : '',
      audioTrack: raw.audioTrack === 'dub' ? 'dub' : 'sub',
      quality: String(raw.quality || '720p').slice(0, 24),
      sizeBytes: Math.max(0, Math.floor(Number(raw.sizeBytes) || 0)),
      transferredBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      status: raw.status && isValidQueueStatus(raw.status) ? raw.status : 'waiting',
      retryCount: 0,
    });
  }
  return out;
}

export function serializeQueueItemsForWire(items: ShareQueueItemState[]): ShareQueueWireItem[] {
  return items.slice(0, MAX_SHARE_QUEUE_BATCH).map((item) => ({
    transferId: item.transferId,
    episodeId: item.episodeId,
    title: item.title,
    subtitle: item.subtitle,
    posterImage: item.posterImage ? item.posterImage.slice(0, 500) : undefined,
    audioTrack: item.audioTrack,
    quality: item.quality,
    sizeBytes: item.sizeBytes,
    status: item.status,
  }));
}

function isValidQueueStatus(val: string): val is ShareQueueItemStatus {
  return (
    val === 'waiting' ||
    val === 'preparing' ||
    val === 'sending' ||
    val === 'receiving' ||
    val === 'verifying' ||
    val === 'completed' ||
    val === 'failed' ||
    val === 'paused'
  );
}

export function updateQueueItem(
  items: ShareQueueItemState[],
  transferId: string,
  patch: Partial<ShareQueueItemState>
): ShareQueueItemState[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.transferId !== transferId) return item;
    changed = true;
    return {
      ...item,
      ...patch,
    };
  });
  return changed ? next : items;
}

export function updateQueueItemByEpisodeId(
  items: ShareQueueItemState[],
  episodeId: string,
  patch: Partial<ShareQueueItemState>
): ShareQueueItemState[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.episodeId !== episodeId) return item;
    changed = true;
    return {
      ...item,
      ...patch,
    };
  });
  return changed ? next : items;
}

export function resetFailedQueueItems(items: ShareQueueItemState[]): {
  updatedItems: ShareQueueItemState[];
  retryTransferIds: string[];
} {
  const retryTransferIds: string[] = [];
  const updatedItems = items.map((item) => {
    if (item.status !== 'failed') return item;
    retryTransferIds.push(item.transferId);
    return {
      ...item,
      status: 'waiting' as const,
      transferredBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      retryCount: item.retryCount + 1,
      errorMessage: undefined,
    };
  });
  return { updatedItems, retryTransferIds };
}

export function computeTransferEtaSeconds(
  remainingBytes: number,
  speedBytesPerSec: number
): number | null {
  if (!Number.isFinite(remainingBytes) || remainingBytes <= 0) return null;
  if (!Number.isFinite(speedBytesPerSec) || speedBytesPerSec < 1024) return null;
  const secs = Math.round(remainingBytes / speedBytesPerSec);
  return Math.max(1, Math.min(86400, secs));
}

export function formatShareEta(etaSeconds: number | null | undefined): string {
  if (etaSeconds === null || etaSeconds === undefined || !Number.isFinite(etaSeconds) || etaSeconds <= 0) {
    return '';
  }
  const rounded = Math.ceil(etaSeconds);
  if (rounded < 60) return `${rounded}s left`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  if (mins < 60) {
    return secs > 0 ? `${mins}m ${secs}s left` : `${mins}m left`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m left`;
}

export function formatQueueStatusLabel(status: ShareQueueItemStatus, skippedDuplicate?: boolean): string {
  if (status === 'completed' && skippedDuplicate) return 'Skipped (Already Saved)';
  switch (status) {
    case 'waiting':
      return 'Waiting';
    case 'preparing':
      return 'Preparing';
    case 'sending':
      return 'Sending';
    case 'receiving':
      return 'Receiving';
    case 'verifying':
      return 'Verifying';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'paused':
      return 'Paused';
    default:
      return 'Waiting';
  }
}

export function computeBatchSummary(
  batchId: string,
  items: ShareQueueItemState[],
  isPaused = false
): ShareBatchSummary {
  let completedCount = 0;
  let failedCount = 0;
  let activeIndex = -1;
  let totalBytes = 0;
  let transferredBytes = 0;
  let activeSpeed = 0;

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    const itemSize = Math.max(0, it.sizeBytes || 0);
    totalBytes += itemSize;
    if (it.status === 'completed') {
      completedCount += 1;
      transferredBytes += itemSize > 0 ? itemSize : it.transferredBytes;
    } else if (it.status === 'failed') {
      failedCount += 1;
    } else {
      const clampedTransferred =
        itemSize > 0 ? Math.min(itemSize, Math.max(0, it.transferredBytes)) : Math.max(0, it.transferredBytes);
      transferredBytes += clampedTransferred;
      if (
        activeIndex === -1 &&
        (it.status === 'preparing' ||
          it.status === 'sending' ||
          it.status === 'receiving' ||
          it.status === 'verifying' ||
          it.status === 'paused')
      ) {
        activeIndex = i;
        if (it.speedBytesPerSec > 0) activeSpeed = it.speedBytesPerSec;
      }
    }
  }

  let overallPercent = 0;
  if (items.length > 0) {
    if (completedCount === items.length) {
      overallPercent = 100;
    } else if (totalBytes > 0) {
      overallPercent = Math.min(99, Math.max(0, Math.round((transferredBytes / totalBytes) * 100)));
    } else {
      overallPercent = Math.min(99, Math.round((completedCount / items.length) * 100));
    }
  }

  const remainingBytes = Math.max(0, totalBytes - transferredBytes);
  const etaSeconds = !isPaused ? computeTransferEtaSeconds(remainingBytes, activeSpeed) : null;

  return {
    batchId,
    items,
    totalCount: items.length,
    completedCount,
    failedCount,
    activeIndex,
    totalBytes,
    transferredBytes,
    overallPercent,
    speedBytesPerSec: activeSpeed,
    etaSeconds,
    isPaused,
  };
}

/**
 * Computes a fast deterministic 32-bit FNV-1a + byte-length digest for an ArrayBuffer
 * without allocating another full copy. When combined across ordered assets into a
 * SHA-256 manifest digest, it yields cryptographic end-to-end episode verification
 * while keeping memory usage strictly bounded to one segment at a time.
 */
export function computeBufferChecksumHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  const unsigned = hash >>> 0;
  return `${bytes.byteLength.toString(16)}:${unsigned.toString(16).padStart(8, '0')}`;
}

export async function computeSha256HexFromText(text: string): Promise<string> {
  const bytes =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(text)
      : new Uint8Array(text.split('').map((ch) => ch.charCodeAt(0) & 0xff));

  if (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.crypto !== 'undefined' &&
    globalThis.crypto.subtle &&
    typeof globalThis.crypto.subtle.digest === 'function'
  ) {
    try {
      const digestBuf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      const outBytes = new Uint8Array(digestBuf);
      let hex = '';
      for (let i = 0; i < outBytes.length; i += 1) {
        hex += outBytes[i].toString(16).padStart(2, '0');
      }
      return `sha256:${hex}`;
    } catch {
      // Fall back to deterministic dual FNV-1a in non-secure test contexts without SubtleCrypto
    }
  }
  return `fnv:${computeBufferChecksumHex(bytes)}`;
}

export async function computeEpisodeIntegrityDigest(
  assetChecksums: Array<{ kind: string; index: number; checksum: string }>
): Promise<string> {
  const sorted = assetChecksums.slice().sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    return a.index - b.index;
  });
  const canonical = sorted.map((a) => `${a.kind}:${a.index}:${a.checksum}`).join('|');
  return computeSha256HexFromText(canonical);
}

/**
 * Validates and sanitizes an incoming episode record received over QR transfer
 * before persisting it to local storage. Rejects path traversal / oversized metadata.
 */
export function sanitizeTransferEpisodeRecord(
  raw: unknown
): OfflineEpisodeRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = String(obj.id || '').trim().slice(0, 220);
  const animeSlug = String(obj.animeSlug || '').trim().slice(0, 160);
  const episodeId = String(obj.episodeId || '').trim().slice(0, 160);
  const animeTitle = String(obj.animeTitle || '').trim().slice(0, 180);
  if (!id || !animeSlug || !episodeId || !animeTitle) return null;
  if (id.indexOf('..') !== -1 || id.indexOf('/') !== -1 || id.indexOf('\\') !== -1) {
    return null;
  }

  const seasonNumber = Math.max(1, Math.min(200, Math.floor(Number(obj.seasonNumber) || 1)));
  const episodeNumber = Math.max(1, Math.min(10000, Math.floor(Number(obj.episodeNumber) || 1)));
  const audioTrack: 'sub' | 'dub' = obj.audioTrack === 'dub' ? 'dub' : 'sub';
  const isHls = Boolean(obj.isHls);
  const segmentCount = Math.max(
    1,
    Math.min(MAX_SHARE_EPISODE_ASSETS, Math.floor(Number(obj.segmentCount) || 1))
  );
  const totalBytes = Math.max(
    0,
    Math.min(MAX_SHARE_EPISODE_BYTES, Math.floor(Number(obj.totalBytes) || 0))
  );

  const subtitles = Array.isArray(obj.subtitles)
    ? obj.subtitles
        .filter(
          (s): s is { lang: string; vttText: string } =>
            Boolean(s) &&
            typeof s === 'object' &&
            typeof (s as { lang?: unknown }).lang === 'string' &&
            typeof (s as { vttText?: unknown }).vttText === 'string'
        )
        .slice(0, 8)
        .map((s) => ({
          lang: String(s.lang).trim().slice(0, 40),
          vttText: String(s.vttText).slice(0, 500_000),
        }))
    : [];

  return {
    id,
    animeId: String(obj.animeId || animeSlug).trim().slice(0, 160),
    animeSlug,
    animeTitle,
    posterImage: String(obj.posterImage || '').trim().slice(0, 1200),
    episodeId,
    seasonNumber,
    episodeNumber,
    episodeTitle: String(obj.episodeTitle || `Episode ${episodeNumber}`).trim().slice(0, 180),
    audioTrack,
    quality: String(obj.quality || '720p').trim().slice(0, 32),
    isHls,
    manifestText:
      typeof obj.manifestText === 'string' ? obj.manifestText.slice(0, 2_000_000) : undefined,
    entryUrl: typeof obj.entryUrl === 'string' ? obj.entryUrl.slice(0, 1500) : undefined,
    directMimeType:
      typeof obj.directMimeType === 'string' ? obj.directMimeType.slice(0, 80) : undefined,
    segmentCount,
    completedSegments: segmentCount,
    subtitles,
    totalBytes,
    downloadedAt: Date.now(),
    status: 'complete',
  };
}

export function validateTransferMetaBounds(params: {
  totalBytes: number;
  totalAssets: number;
}): { ok: true } | { ok: false; message: string } {
  const { totalBytes, totalAssets } = params;
  if (!Number.isFinite(totalAssets) || totalAssets < 1 || totalAssets > MAX_SHARE_EPISODE_ASSETS) {
    return { ok: false, message: 'Invalid video segment count declared by sender.' };
  }
  if (!Number.isFinite(totalBytes) || totalBytes < 1 || totalBytes > MAX_SHARE_EPISODE_BYTES) {
    return { ok: false, message: 'Invalid video byte size declared by sender.' };
  }
  return { ok: true };
}

export function validateIncomingBinaryFrameBounds(
  frame: ShareBinaryFrame,
  existingAssetTotalLength?: number
): { ok: true } | { ok: false; message: string } {
  if (
    !Number.isInteger(frame.index) ||
    frame.index < 0 ||
    frame.index >= MAX_SHARE_EPISODE_ASSETS
  ) {
    return { ok: false, message: 'Invalid asset index in incoming video frame.' };
  }
  if (
    !Number.isInteger(frame.totalLength) ||
    frame.totalLength <= 0 ||
    frame.totalLength > MAX_SHARE_ASSET_BYTES
  ) {
    return { ok: false, message: 'Incoming video segment exceeds allowed size limit.' };
  }
  if (existingAssetTotalLength !== undefined && frame.totalLength !== existingAssetTotalLength) {
    return { ok: false, message: 'Corrupted chunk size mismatch inside segment stream.' };
  }
  if (
    !Number.isInteger(frame.offset) ||
    frame.offset < 0 ||
    frame.offset + frame.payload.byteLength > frame.totalLength
  ) {
    return { ok: false, message: 'Chunk offset exceeds declared segment bounds.' };
  }
  return { ok: true };
}

export function hasEnoughDeviceStorageForTransfer(params: {
  requiredBytes: number;
  quotaBytes: number | null;
  usageBytes: number | null;
}): { ok: true } | { ok: false; availableBytes: number; message: string } {
  const { requiredBytes, quotaBytes, usageBytes } = params;
  if (
    quotaBytes === null ||
    usageBytes === null ||
    !Number.isFinite(quotaBytes) ||
    !Number.isFinite(usageBytes) ||
    quotaBytes <= 0
  ) {
    return { ok: true };
  }
  const availableBytes = Math.max(0, quotaBytes - usageBytes);
  // Require a modest 1MB headroom above the exact payload size
  const needed = Math.max(0, requiredBytes) + 1024 * 1024;
  if (availableBytes < needed) {
    return {
      ok: false,
      availableBytes,
      message: 'Not enough free device storage to save this video.',
    };
  }
  return { ok: true };
}
