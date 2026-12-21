import type { DownloadQueuePhase } from '../utils/offlineDownloadResumeLogic';
import {
  buildMangaPageStorageKey,
  buildSegmentStorageKey,
} from '../utils/offlineManifestLogic';
import { settleAll } from './portableFetch';

export const OFFLINE_DB_NAME = 'twintails_offline_v1';
export const OFFLINE_DB_VERSION = 3;

export const STORE_EPISODES = 'episodes';
export const STORE_VIDEO_SEGMENTS = 'videoSegments';
export const STORE_MANGA_CHAPTERS = 'mangaChapters';
export const STORE_MANGA_PAGES = 'mangaPages';
export const STORE_NOVEL_CHAPTERS = 'novelChapters';
export const STORE_DOWNLOAD_QUEUE = 'downloadQueue';
export const STORE_BG_FETCH_JOBS = 'bgFetchJobs';

export const VIDEO_SEGMENTS_CACHE_NAME = 'sora-video-segments-v1';
export const VIDEO_BLOBS_CACHE_NAME = 'sora-video-blobs-v1';
export const MANGA_PAGES_CACHE_NAME = 'sora-manga-pages-v1';
export const OFFLINE_VAULT_CACHE_NAME = 'sora-offline-vault-v1';

const CACHE_SEG_ORIGIN = 'https://sora.local/__sora_seg/';
const CACHE_BLOB_ORIGIN = 'https://sora.local/__sora_blob/';
const CACHE_PAGE_ORIGIN = 'https://sora.local/__sora_page/';
const CACHE_VAULT_ORIGIN = 'https://sora.local/__sora_vault/';

const DEDUPE_MIN_BYTES = 8 * 1024;

export type VaultCollectionKey = 'episodes' | 'manga' | 'novels' | 'queue' | 'shared_segs';

export interface OfflineSubtitleTrack {
  lang: string;
  vttText: string;
}

export interface OfflineEpisodeRecord {
  id: string;
  animeId: string;
  animeSlug: string;
  animeTitle: string;
  posterImage: string;
  episodeId: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  audioTrack: 'sub' | 'dub';
  quality: string;
  isHls: boolean;
  manifestText?: string;
  directMimeType?: string;
  segmentCount: number;
  completedSegments?: number;
  entryUrl?: string;
  keyUrls?: string[];
  mapUrls?: string[];
  segmentUrls?: string[];
  subtitles: OfflineSubtitleTrack[];
  totalBytes: number;
  downloadedAt: number;
  status: 'partial' | 'complete';
}

export interface StoredVideoSegment {
  key: string;
  episodeKey: string;
  kind: 'seg' | 'key' | 'map' | 'direct';
  index: number;
  data: ArrayBuffer;
  mimeType: string;
  blobHash?: string;
}

export interface OfflineMangaChapterRecord {
  id: string;
  mangaId: string;
  mangaSlug: string;
  mangaTitle: string;
  coverImage: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  pageCount: number;
  totalBytes: number;
  downloadedAt: number;
  status: 'complete';
}

export interface StoredMangaPage {
  key: string;
  chapterKey: string;
  pageNumber: number;
  blob: Blob;
  mimeType: string;
}

export interface OfflineNovelChapterRecord {
  id: string;
  novelId: string;
  novelSlug: string;
  novelTitle: string;
  coverUrl: string;
  author: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  paragraphs: string[];
  contentText: string;
  wordCount: number;
  readingTimeMinutes: number;
  sourceId: string;
  sourceName: string;
  chapterUrl: string;
  totalBytes: number;
  downloadedAt: number;
  status: 'complete';
}

export interface PersistedDownloadJob {
  id: string;
  kind: 'episode' | 'manga' | 'novel' | 'novel_batch';
  phase: DownloadQueuePhase;
  progress: number;
  title: string;
  subtitle: string;
  animeSlug?: string;
  posterImage?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  audioTrack?: 'sub' | 'dub';
  quality?: string;
  receivedBytes?: number;
  estimatedTotalBytes?: number;
  completedSegments?: number;
  totalSegments?: number;
  errorMessage?: string;
  pausedByUser?: boolean;
  bgFetchId?: string;
  payload: unknown;
  createdAt: number;
  updatedAt: number;
}

export interface BackgroundFetchRequestSlot {
  url: string;
  slotType: 'direct' | 'key' | 'map' | 'seg' | 'subtitle' | 'manga_page';
  index: number;
  lang?: string;
  pageNumber?: number;
}

export interface BackgroundFetchJobMeta {
  bgFetchId: string;
  queueJobId: string;
  kind: 'episode' | 'manga';
  targetKey: string;
  isHls?: boolean;
  manifestText?: string;
  directMimeType?: string;
  resolvedQuality?: string;
  episodeBase?: {
    animeId: string;
    animeSlug: string;
    animeTitle: string;
    posterImage: string;
    episodeId: string;
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle: string;
    audioTrack: 'sub' | 'dub';
  };
  mangaBase?: {
    mangaId: string;
    mangaSlug: string;
    mangaTitle: string;
    coverImage: string;
    chapterId: string;
    chapterNumber: number;
    chapterTitle: string;
    pageCount: number;
  };
  slots: BackgroundFetchRequestSlot[];
  createdAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function isIndexedDBAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function isCacheStorageAvailable(): boolean {
  try {
    return typeof caches !== 'undefined' && typeof caches.open === 'function';
  } catch {
    return false;
  }
}

function buildEpisodeCachePrefix(episodeKey: string): string {
  return `${CACHE_SEG_ORIGIN}${encodeURIComponent(episodeKey)}/`;
}

function buildSegmentCacheUrl(
  episodeKey: string,
  kind: 'seg' | 'key' | 'map' | 'direct',
  index: number
): string {
  return `${buildEpisodeCachePrefix(episodeKey)}${kind}/${index}`;
}

function buildBlobCacheUrl(hash: string): string {
  return `${CACHE_BLOB_ORIGIN}${encodeURIComponent(hash)}`;
}

async function computeVideoPayloadHash(data: ArrayBuffer): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      const digest = await crypto.subtle.digest('SHA-256', data);
      const bytes = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < bytes.length; i += 1) {
        hex += bytes[i].toString(16).padStart(2, '0');
      }
      return `sha256_${hex}_${data.byteLength}`;
    }
  } catch {
    // Fallback for non-secure contexts
  }
  const view = new Uint8Array(data);
  let h1 = 2166136261;
  let h2 = 0x9e3779b9;
  const step = Math.max(1, Math.floor(view.length / 4096));
  for (let i = 0; i < view.length; i += step) {
    h1 ^= view[i];
    h1 = Math.imul(h1, 16777619);
    h2 ^= view[view.length - 1 - i];
    h2 = Math.imul(h2, 2246822507);
  }
  return `fnv_${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${data.byteLength}`;
}

function parseSegmentCacheUrl(
  url: string
): { episodeKey: string; kind: 'seg' | 'key' | 'map' | 'direct'; index: number } | null {
  if (!url.startsWith(CACHE_SEG_ORIGIN)) return null;
  const rest = url.slice(CACHE_SEG_ORIGIN.length);
  const parts = rest.split('/');
  if (parts.length !== 3) return null;
  const [encodedKey, kind, idxStr] = parts;
  if (kind !== 'seg' && kind !== 'key' && kind !== 'map' && kind !== 'direct') return null;
  const index = Number(idxStr);
  if (!Number.isFinite(index) || index < 0) return null;
  try {
    return {
      episodeKey: decodeURIComponent(encodedKey),
      kind,
      index,
    };
  } catch {
    return null;
  }
}

function buildChapterCachePrefix(chapterKey: string): string {
  return `${CACHE_PAGE_ORIGIN}${encodeURIComponent(chapterKey)}/`;
}

function buildMangaPageCacheUrl(chapterKey: string, pageNumber: number): string {
  return `${buildChapterCachePrefix(chapterKey)}${pageNumber}`;
}

function parseMangaPageCacheUrl(
  url: string
): { chapterKey: string; pageNumber: number } | null {
  if (!url.startsWith(CACHE_PAGE_ORIGIN)) return null;
  const rest = url.slice(CACHE_PAGE_ORIGIN.length);
  const parts = rest.split('/');
  if (parts.length !== 2) return null;
  const [encodedKey, pageStr] = parts;
  const pageNumber = Number(pageStr);
  if (!Number.isFinite(pageNumber) || pageNumber < 0) return null;
  try {
    return {
      chapterKey: decodeURIComponent(encodedKey),
      pageNumber,
    };
  } catch {
    return null;
  }
}

function buildVaultUrl(key: VaultCollectionKey): string {
  return `${CACHE_VAULT_ORIGIN}${key}.json`;
}

const vaultChains = new Map<VaultCollectionKey, Promise<unknown>>();

function enqueueVaultOp<T>(key: VaultCollectionKey, task: () => Promise<T>): Promise<T> {
  const prev = vaultChains.get(key) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  vaultChains.set(key, next);
  return next;
}

export async function readVaultCollection<T>(key: VaultCollectionKey): Promise<T[]> {
  if (!isCacheStorageAvailable()) return [];
  try {
    const cache = await caches.open(OFFLINE_VAULT_CACHE_NAME);
    const res = await cache.match(buildVaultUrl(key));
    if (!res) return [];
    const parsed = (await res.json()) as unknown;
    if (Array.isArray(parsed)) return parsed as T[];
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)) {
      return (parsed as { items: T[] }).items;
    }
    return [];
  } catch {
    return [];
  }
}

export async function writeVaultCollection<T>(key: VaultCollectionKey, items: readonly T[]): Promise<void> {
  if (!isCacheStorageAvailable()) return;
  await enqueueVaultOp(key, async () => {
    try {
      const cache = await caches.open(OFFLINE_VAULT_CACHE_NAME);
      const body = JSON.stringify({ updatedAt: Date.now(), items });
      await cache.put(
        buildVaultUrl(key),
        new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    } catch {
      // Non-fatal fallback
    }
  });
}

async function upsertVaultRecord<T extends { id: string }>(
  key: VaultCollectionKey,
  record: T
): Promise<void> {
  if (!isCacheStorageAvailable()) return;
  await enqueueVaultOp(key, async () => {
    try {
      const cache = await caches.open(OFFLINE_VAULT_CACHE_NAME);
      const url = buildVaultUrl(key);
      let current: T[] = [];
      const existingRes = await cache.match(url);
      if (existingRes) {
        const parsed = (await existingRes.json().catch(() => null)) as
          | T[]
          | { items?: T[] }
          | null;
        if (Array.isArray(parsed)) current = parsed;
        else if (parsed && Array.isArray(parsed.items)) current = parsed.items;
      }
      const next = current.filter((item) => item?.id !== record.id);
      next.push(record);
      await cache.put(
        url,
        new Response(JSON.stringify({ updatedAt: Date.now(), items: next }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    } catch {
      // Non-fatal fallback
    }
  });
}

export async function removeVaultRecordById(
  key: VaultCollectionKey,
  id: string
): Promise<void> {
  if (!isCacheStorageAvailable()) return;
  await enqueueVaultOp(key, async () => {
    try {
      const cache = await caches.open(OFFLINE_VAULT_CACHE_NAME);
      const url = buildVaultUrl(key);
      const existingRes = await cache.match(url);
      if (!existingRes) return;
      const parsed = (await existingRes.json().catch(() => null)) as
        | Array<{ id: string }>
        | { items?: Array<{ id: string }> }
        | null;
      const current = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.items)
        ? parsed.items
        : [];
      const next = current.filter((item) => item?.id !== id);
      await cache.put(
        url,
        new Response(JSON.stringify({ updatedAt: Date.now(), items: next }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    } catch {
      // Non-fatal fallback
    }
  });
}

export async function removeVaultNovelBook(novelSlug: string): Promise<void> {
  if (!isCacheStorageAvailable()) return;
  await enqueueVaultOp('novels', async () => {
    try {
      const cache = await caches.open(OFFLINE_VAULT_CACHE_NAME);
      const url = buildVaultUrl('novels');
      const existingRes = await cache.match(url);
      if (!existingRes) return;
      const parsed = (await existingRes.json().catch(() => null)) as
        | OfflineNovelChapterRecord[]
        | { items?: OfflineNovelChapterRecord[] }
        | null;
      const current = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.items)
        ? parsed.items
        : [];
      const next = current.filter((item) => item?.novelSlug !== novelSlug);
      await cache.put(
        url,
        new Response(JSON.stringify({ updatedAt: Date.now(), items: next }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    } catch {
      // Non-fatal fallback
    }
  });
}

export async function clearAllOfflineCachesAndVault(): Promise<void> {
  if (!isCacheStorageAvailable()) return;
  await settleAll([
    caches.delete(VIDEO_SEGMENTS_CACHE_NAME),
    caches.delete(VIDEO_BLOBS_CACHE_NAME),
    caches.delete(MANGA_PAGES_CACHE_NAME),
    caches.delete(OFFLINE_VAULT_CACHE_NAME),
  ]).catch(() => {});
}

function openOfflineDbOnce(): Promise<IDBDatabase> {
  if (!isIndexedDBAvailable()) {
    return Promise.reject(new Error('Offline storage (IndexedDB) is unavailable in this browser.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      dbPromise = null;
      reject(new Error('Timed out opening offline storage database.'));
    }, 15_000);

    const clearTimer = () => clearTimeout(openTimer);

    req.onblocked = () => {
      // Allow transient Page/ServiceWorker locks to settle within openTimer
    };

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_EPISODES)) {
        const epStore = db.createObjectStore(STORE_EPISODES, { keyPath: 'id' });
        epStore.createIndex('by_anime', 'animeSlug', { unique: false });
        epStore.createIndex('by_downloadedAt', 'downloadedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_VIDEO_SEGMENTS)) {
        const segStore = db.createObjectStore(STORE_VIDEO_SEGMENTS, { keyPath: 'key' });
        segStore.createIndex('by_episodeKey', 'episodeKey', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MANGA_CHAPTERS)) {
        const chStore = db.createObjectStore(STORE_MANGA_CHAPTERS, { keyPath: 'id' });
        chStore.createIndex('by_manga', 'mangaSlug', { unique: false });
        chStore.createIndex('by_downloadedAt', 'downloadedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MANGA_PAGES)) {
        const pageStore = db.createObjectStore(STORE_MANGA_PAGES, { keyPath: 'key' });
        pageStore.createIndex('by_chapterKey', 'chapterKey', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_NOVEL_CHAPTERS)) {
        const novelStore = db.createObjectStore(STORE_NOVEL_CHAPTERS, { keyPath: 'id' });
        novelStore.createIndex('by_novel', 'novelSlug', { unique: false });
        novelStore.createIndex('by_downloadedAt', 'downloadedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_DOWNLOAD_QUEUE)) {
        const queueStore = db.createObjectStore(STORE_DOWNLOAD_QUEUE, { keyPath: 'id' });
        queueStore.createIndex('by_createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_BG_FETCH_JOBS)) {
        db.createObjectStore(STORE_BG_FETCH_JOBS, { keyPath: 'bgFetchId' });
      }
    };

    req.onsuccess = () => {
      if (settled) {
        try {
          req.result.close();
        } catch {
          // ignore
        }
        return;
      }
      settled = true;
      clearTimer();
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimer();
      dbPromise = null;
      reject(req.error || new Error('Failed to open Sora offline database.'));
    };
  });

  return dbPromise;
}

export async function openOfflineDb(): Promise<IDBDatabase> {
  try {
    return await openOfflineDbOnce();
  } catch (err) {
    dbPromise = null;
    await new Promise((r) => setTimeout(r, 250));
    try {
      return await openOfflineDbOnce();
    } catch {
      throw err;
    }
  }
}

export function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  });
}

/**
 * Persists video segments atomically into SimpleCache (`CacheStorage`) with SHA-256
 * content-addressed blob deduplication (`sora-video-blobs-v1`) so repeated video parts
 * such as shared intros/outros across episodes are stored once on disk and only linked.
 */
export async function putVideoSegmentsBatch(segments: StoredVideoSegment[]): Promise<void> {
  if (segments.length === 0) return;

  if (isCacheStorageAvailable()) {
    const [segCache, blobCache] = await Promise.all([
      caches.open(VIDEO_SEGMENTS_CACHE_NAME),
      caches.open(VIDEO_BLOBS_CACHE_NAME),
    ]);
    const maxChunk = 8;
    for (let start = 0; start < segments.length; start += maxChunk) {
      const chunk = segments.slice(start, start + maxChunk);
      await Promise.all(
        chunk.map(async (seg) => {
          const byteLen = seg.data.byteLength;
          const mimeType = seg.mimeType || 'application/octet-stream';
          if (byteLen >= DEDUPE_MIN_BYTES) {
            const hash = seg.blobHash || (await computeVideoPayloadHash(seg.data));
            seg.blobHash = hash;
            const blobUrl = buildBlobCacheUrl(hash);
            const existingBlob = await blobCache.match(blobUrl);
            if (!existingBlob) {
              await blobCache.put(
                blobUrl,
                new Response(seg.data, {
                  status: 200,
                  headers: {
                    'Content-Type': mimeType,
                    'X-Sora-Byte-Length': String(byteLen),
                  },
                })
              );
            }
            await segCache.put(
              buildSegmentCacheUrl(seg.episodeKey, seg.kind, seg.index),
              new Response(null, {
                status: 200,
                headers: {
                  'Content-Type': mimeType,
                  'X-Sora-Byte-Length': String(byteLen),
                  'X-Sora-Blob-Hash': hash,
                },
              })
            );
            return;
          }

          await segCache.put(
            buildSegmentCacheUrl(seg.episodeKey, seg.kind, seg.index),
            new Response(seg.data, {
              status: 200,
              headers: {
                'Content-Type': mimeType,
                'X-Sora-Byte-Length': String(byteLen),
              },
            })
          );
        })
      );
    }
    return;
  }

  const db = await openOfflineDb();
  const maxChunk = 6;
  for (let start = 0; start < segments.length; start += maxChunk) {
    const chunk = segments.slice(start, start + maxChunk);
    const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readwrite');
    const store = tx.objectStore(STORE_VIDEO_SEGMENTS);
    for (const seg of chunk) {
      store.put(seg);
    }
    await txDone(tx);
  }
}

export async function linkSharedVideoSegmentBlob(params: {
  episodeKey: string;
  kind: 'seg' | 'key' | 'map' | 'direct';
  index: number;
  blobHash: string;
  byteLength: number;
  mimeType: string;
}): Promise<boolean> {
  if (!isCacheStorageAvailable() || !params.blobHash) return false;
  try {
    const [segCache, blobCache] = await Promise.all([
      caches.open(VIDEO_SEGMENTS_CACHE_NAME),
      caches.open(VIDEO_BLOBS_CACHE_NAME),
    ]);
    const existingBlob = await blobCache.match(buildBlobCacheUrl(params.blobHash));
    if (!existingBlob) return false;
    await segCache.put(
      buildSegmentCacheUrl(params.episodeKey, params.kind, params.index),
      new Response(null, {
        status: 200,
        headers: {
          'Content-Type': params.mimeType || 'application/octet-stream',
          'X-Sora-Byte-Length': String(params.byteLength),
          'X-Sora-Blob-Hash': params.blobHash,
        },
      })
    );
    return true;
  } catch {
    return false;
  }
}

export async function getVideoSegmentRecord(
  episodeKey: string,
  kind: 'seg' | 'key' | 'map' | 'direct',
  index = 0
): Promise<StoredVideoSegment | null> {
  if (isCacheStorageAvailable()) {
    try {
      const cache = await caches.open(VIDEO_SEGMENTS_CACHE_NAME);
      const cachedRes = await cache.match(buildSegmentCacheUrl(episodeKey, kind, index));
      if (cachedRes) {
        const mimeType = cachedRes.headers.get('content-type') || 'application/octet-stream';
        const blobHash = cachedRes.headers.get('X-Sora-Blob-Hash') || undefined;
        let data: ArrayBuffer | null = null;
        if (blobHash) {
          const blobCache = await caches.open(VIDEO_BLOBS_CACHE_NAME);
          const blobRes = await blobCache.match(buildBlobCacheUrl(blobHash));
          if (blobRes) {
            data = await blobRes.arrayBuffer();
          }
        } else {
          data = await cachedRes.arrayBuffer();
        }
        if (data && data.byteLength > 0) {
          return {
            key: buildSegmentStorageKey(episodeKey, kind, index),
            episodeKey,
            kind,
            index,
            data,
            mimeType,
            blobHash,
          };
        }
      }
    } catch {
      // Fall through to IndexedDB legacy lookup
    }
  }

  if (!isIndexedDBAvailable()) return null;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readonly');
  const key = buildSegmentStorageKey(episodeKey, kind, index);
  const record = await reqToPromise(tx.objectStore(STORE_VIDEO_SEGMENTS).get(key));
  return (record as StoredVideoSegment) || null;
}

export async function getPartialDirectEpisodeBlob(
  episodeKey: string,
  mimeType = 'video/mp4'
): Promise<Blob | null> {
  const summary = await getExistingEpisodeSegmentSummary(episodeKey);
  const sortedIndices = Array.from(summary.directIndices).sort((a, b) => a - b);
  if (sortedIndices.length === 0) return null;

  const contiguous: ArrayBuffer[] = [];
  let expected = 0;
  for (const idx of sortedIndices) {
    if (idx !== expected) break;
    const rec = await getVideoSegmentRecord(episodeKey, 'direct', idx);
    if (!rec || rec.data.byteLength <= 0) break;
    contiguous.push(rec.data);
    expected += 1;
  }
  if (contiguous.length === 0) return null;
  return new Blob(contiguous, { type: mimeType || 'video/mp4' });
}

export async function getExistingEpisodeSegmentSummary(episodeKey: string): Promise<{
  segIndices: Set<number>;
  keyIndices: Set<number>;
  mapIndices: Set<number>;
  directIndices: Set<number>;
  hasDirect: boolean;
  directBytes: number;
  totalBytes: number;
}> {
  const segIndices = new Set<number>();
  const keyIndices = new Set<number>();
  const mapIndices = new Set<number>();
  const directIndices = new Set<number>();
  const seenKeys = new Set<string>();
  let hasDirect = false;
  let directBytes = 0;
  let totalBytes = 0;

  if (isCacheStorageAvailable()) {
    try {
      const cache = await caches.open(VIDEO_SEGMENTS_CACHE_NAME);
      const prefix = buildEpisodeCachePrefix(episodeKey);
      const keys = await cache.keys();
      const matching = keys.filter((req) => req.url.startsWith(prefix));

      const batchSize = 12;
      for (let i = 0; i < matching.length; i += batchSize) {
        const slice = matching.slice(i, i + batchSize);
        await Promise.all(
          slice.map(async (req) => {
            const parsed = parseSegmentCacheUrl(req.url);
            if (!parsed) return;
            const res = await cache.match(req);
            if (!res) return;
            const headerLen = Number(
              res.headers.get('X-Sora-Byte-Length') || res.headers.get('content-length') || 0
            );
            const len =
              Number.isFinite(headerLen) && headerLen > 0
                ? headerLen
                : (await res.arrayBuffer()).byteLength;
            if (len <= 0) return;

            const dedupeKey = `${parsed.kind}:${parsed.index}`;
            if (seenKeys.has(dedupeKey)) return;
            seenKeys.add(dedupeKey);
            totalBytes += len;
            if (parsed.kind === 'seg') segIndices.add(parsed.index);
            else if (parsed.kind === 'key') keyIndices.add(parsed.index);
            else if (parsed.kind === 'map') mapIndices.add(parsed.index);
            else if (parsed.kind === 'direct') {
              hasDirect = true;
              directIndices.add(parsed.index);
              directBytes += len;
            }
          })
        );
      }
    } catch {
      // Continue cleanly to IndexedDB legacy scan
    }
  }

  if (!isIndexedDBAvailable()) {
    return { segIndices, keyIndices, mapIndices, directIndices, hasDirect, directBytes, totalBytes };
  }

  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readonly');
      const index = tx.objectStore(STORE_VIDEO_SEGMENTS).index('by_episodeKey');
      const req = index.openCursor(IDBKeyRange.only(episodeKey));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        const item = cursor.value as StoredVideoSegment | undefined;
        const len = item?.data?.byteLength || 0;
        if (item && len > 0) {
          const dedupeKey = `${item.kind}:${item.index}`;
          if (!seenKeys.has(dedupeKey)) {
            seenKeys.add(dedupeKey);
            totalBytes += len;
            if (item.kind === 'seg') segIndices.add(item.index);
            else if (item.kind === 'key') keyIndices.add(item.index);
            else if (item.kind === 'map') mapIndices.add(item.index);
            else if (item.kind === 'direct') {
              hasDirect = true;
              directIndices.add(item.index);
              directBytes += len;
            }
          }
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error || new Error('Failed to scan offline video segments.'));
    });
  } catch {
    // Return CacheStorage summary even if IDB is temporarily locked
  }

  return { segIndices, keyIndices, mapIndices, directIndices, hasDirect, directBytes, totalBytes };
}

export async function deleteSegmentsByEpisodeKey(episodeKey: string): Promise<void> {
  if (isCacheStorageAvailable()) {
    try {
      const segCache = await caches.open(VIDEO_SEGMENTS_CACHE_NAME);
      const prefix = buildEpisodeCachePrefix(episodeKey);
      const keys = await segCache.keys();
      const toDelete = keys.filter((req) => req.url.startsWith(prefix));
      const candidateHashes = new Set<string>();

      for (let i = 0; i < toDelete.length; i += 12) {
        const slice = toDelete.slice(i, i + 12);
        await Promise.all(
          slice.map(async (req) => {
            const res = await segCache.match(req);
            const h = res?.headers.get('X-Sora-Blob-Hash');
            if (h) candidateHashes.add(h);
            await segCache.delete(req);
          })
        );
      }

      if (candidateHashes.size > 0) {
        const remainingKeys = keys.filter((req) => !req.url.startsWith(prefix));
        const stillUsed = new Set<string>();
        for (let i = 0; i < remainingKeys.length && stillUsed.size < candidateHashes.size; i += 16) {
          const slice = remainingKeys.slice(i, i + 16);
          await Promise.all(
            slice.map(async (req) => {
              const res = await segCache.match(req);
              const h = res?.headers.get('X-Sora-Blob-Hash');
              if (h && candidateHashes.has(h)) stillUsed.add(h);
            })
          );
        }
        const blobCache = await caches.open(VIDEO_BLOBS_CACHE_NAME);
        for (const h of candidateHashes) {
          if (!stillUsed.has(h)) {
            await blobCache.delete(buildBlobCacheUrl(h));
          }
        }
      }
    } catch {
      // Continue to IDB cleanup
    }
  }

  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readwrite');
    const index = tx.objectStore(STORE_VIDEO_SEGMENTS).index('by_episodeKey');
    const keys = await reqToPromise(index.getAllKeys(IDBKeyRange.only(episodeKey)));
    const store = tx.objectStore(STORE_VIDEO_SEGMENTS);
    for (const key of keys) {
      store.delete(key);
    }
    await txDone(tx);
  } catch {
    // Ignore IDB cleanup error when primary CacheStorage entries are removed
  }
}

export async function putMangaPagesBatch(pages: StoredMangaPage[]): Promise<void> {
  if (pages.length === 0) return;

  if (isCacheStorageAvailable()) {
    const cache = await caches.open(MANGA_PAGES_CACHE_NAME);
    await Promise.all(
      pages.map((page) =>
        cache.put(
          buildMangaPageCacheUrl(page.chapterKey, page.pageNumber),
          new Response(page.blob, {
            status: 200,
            headers: {
              'Content-Type': page.mimeType || page.blob.type || 'image/jpeg',
              'X-Sora-Byte-Length': String(page.blob.size),
            },
          })
        )
      )
    );
    return;
  }

  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_PAGES, 'readwrite');
  const store = tx.objectStore(STORE_MANGA_PAGES);
  for (const page of pages) {
    store.put(page);
  }
  await txDone(tx);
}

export async function getMangaPagesByChapterKey(chapterKey: string): Promise<StoredMangaPage[]> {
  const byPageNumber = new Map<number, StoredMangaPage>();

  if (isCacheStorageAvailable()) {
    try {
      const cache = await caches.open(MANGA_PAGES_CACHE_NAME);
      const prefix = buildChapterCachePrefix(chapterKey);
      const keys = await cache.keys();
      const matching = keys.filter((req) => req.url.startsWith(prefix));
      await Promise.all(
        matching.map(async (req) => {
          const parsed = parseMangaPageCacheUrl(req.url);
          if (!parsed) return;
          const res = await cache.match(req);
          if (!res) return;
          const blob = await res.blob();
          if (!blob || blob.size <= 0) return;
          byPageNumber.set(parsed.pageNumber, {
            key: buildMangaPageStorageKey(chapterKey, parsed.pageNumber),
            chapterKey,
            pageNumber: parsed.pageNumber,
            blob,
            mimeType: res.headers.get('content-type') || blob.type || 'image/jpeg',
          });
        })
      );
    } catch {
      // Fall through to legacy IDB lookup
    }
  }

  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_MANGA_PAGES, 'readonly');
      const index = tx.objectStore(STORE_MANGA_PAGES).index('by_chapterKey');
      const stored = (await reqToPromise(
        index.getAll(IDBKeyRange.only(chapterKey))
      )) as StoredMangaPage[];
      for (const p of stored) {
        if (p?.blob && p.blob.size > 0 && !byPageNumber.has(p.pageNumber)) {
          byPageNumber.set(p.pageNumber, p);
        }
      }
    } catch {
      // Return cached pages if IDB fails
    }
  }

  return Array.from(byPageNumber.values()).sort((a, b) => a.pageNumber - b.pageNumber);
}

export async function getExistingMangaPageSummary(chapterKey: string): Promise<{
  pageNumbers: Set<number>;
  totalBytes: number;
}> {
  const pageNumbers = new Set<number>();
  let totalBytes = 0;

  if (isCacheStorageAvailable()) {
    try {
      const cache = await caches.open(MANGA_PAGES_CACHE_NAME);
      const prefix = buildChapterCachePrefix(chapterKey);
      const keys = await cache.keys();
      const matching = keys.filter((req) => req.url.startsWith(prefix));
      const batchSize = 12;
      for (let i = 0; i < matching.length; i += batchSize) {
        const slice = matching.slice(i, i + batchSize);
        await Promise.all(
          slice.map(async (req) => {
            const parsed = parseMangaPageCacheUrl(req.url);
            if (!parsed) return;
            const res = await cache.match(req);
            if (!res) return;
            const headerLen = Number(
              res.headers.get('X-Sora-Byte-Length') || res.headers.get('content-length') || 0
            );
            const len =
              Number.isFinite(headerLen) && headerLen > 0
                ? headerLen
                : (await res.blob()).size;
            if (len > 0 && !pageNumbers.has(parsed.pageNumber)) {
              pageNumbers.add(parsed.pageNumber);
              totalBytes += len;
            }
          })
        );
      }
    } catch {
      // Fall through to legacy IDB scan
    }
  }

  if (!isIndexedDBAvailable()) {
    return { pageNumbers, totalBytes };
  }

  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MANGA_PAGES, 'readonly');
      const index = tx.objectStore(STORE_MANGA_PAGES).index('by_chapterKey');
      const req = index.openCursor(IDBKeyRange.only(chapterKey));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        const page = cursor.value as StoredMangaPage | undefined;
        if (page?.blob && page.blob.size > 0 && !pageNumbers.has(page.pageNumber)) {
          pageNumbers.add(page.pageNumber);
          totalBytes += page.blob.size;
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error || new Error('Failed to scan offline manga pages.'));
    });
  } catch {
    // Return CacheStorage summary even if IDB fails
  }

  return { pageNumbers, totalBytes };
}

export async function deletePagesByChapterKey(chapterKey: string): Promise<void> {
  if (isCacheStorageAvailable()) {
    try {
      const cache = await caches.open(MANGA_PAGES_CACHE_NAME);
      const prefix = buildChapterCachePrefix(chapterKey);
      const keys = await cache.keys();
      const toDelete = keys.filter((req) => req.url.startsWith(prefix));
      await Promise.all(toDelete.map((req) => cache.delete(req)));
    } catch {
      // Continue to IDB cleanup
    }
  }

  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MANGA_PAGES, 'readwrite');
    const index = tx.objectStore(STORE_MANGA_PAGES).index('by_chapterKey');
    const keys = await reqToPromise(index.getAllKeys(IDBKeyRange.only(chapterKey)));
    const store = tx.objectStore(STORE_MANGA_PAGES);
    for (const key of keys) {
      store.delete(key);
    }
    await txDone(tx);
  } catch {
    // Ignore IDB cleanup error
  }
}

export async function saveEpisodeRecord(record: OfflineEpisodeRecord): Promise<void> {
  // Always commit to the crash-proof Vault first so an OS kill during IDB flush never loses it
  await upsertVaultRecord('episodes', record);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_EPISODES, 'readwrite');
    tx.objectStore(STORE_EPISODES).put(record);
    await txDone(tx);
  } catch {
    // Episode is safely preserved in CacheStorage Vault & segments cache; listOfflineEpisodes will heal IDB
  }
}

export async function saveMangaChapterRecord(record: OfflineMangaChapterRecord): Promise<void> {
  await upsertVaultRecord('manga', record);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readwrite');
    tx.objectStore(STORE_MANGA_CHAPTERS).put(record);
    await txDone(tx);
  } catch {
    // Manga chapter is preserved in CacheStorage Vault; listOfflineMangaChapters will heal IDB
  }
}

export async function saveNovelChapterRecord(record: OfflineNovelChapterRecord): Promise<void> {
  await upsertVaultRecord('novels', record);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readwrite');
    tx.objectStore(STORE_NOVEL_CHAPTERS).put(record);
    await txDone(tx);
  } catch {
    // Novel chapter is preserved in CacheStorage Vault; listOfflineNovelChapters will heal IDB
  }
}

export async function upsertDownloadQueueJob(job: PersistedDownloadJob): Promise<void> {
  await upsertVaultRecord('queue', job);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readwrite');
    tx.objectStore(STORE_DOWNLOAD_QUEUE).put(job);
    await txDone(tx);
  } catch {
    // Queue vault preserves job seamlessly
  }
}

export async function getDownloadQueueJob(id: string): Promise<PersistedDownloadJob | null> {
  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readonly');
      const rec = await reqToPromise(tx.objectStore(STORE_DOWNLOAD_QUEUE).get(id));
      if (rec) return rec as PersistedDownloadJob;
    } catch {
      // Fallback to queue vault below
    }
  }
  const vaultJobs = await readVaultCollection<PersistedDownloadJob>('queue');
  return vaultJobs.find((j) => j.id === id) || null;
}

export async function listDownloadQueueJobs(): Promise<PersistedDownloadJob[]> {
  let idbJobs: PersistedDownloadJob[] = [];
  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readonly');
      idbJobs = (await reqToPromise(
        tx.objectStore(STORE_DOWNLOAD_QUEUE).getAll()
      )) as PersistedDownloadJob[];
    } catch {
      idbJobs = [];
    }
  }

  const vaultJobs = await readVaultCollection<PersistedDownloadJob>('queue');
  if (idbJobs.length === 0 && vaultJobs.length === 0) return [];

  const byId = new Map<string, PersistedDownloadJob>();
  for (const j of vaultJobs) {
    if (j?.id) byId.set(j.id, j);
  }
  for (const j of idbJobs) {
    if (!j?.id) continue;
    const prev = byId.get(j.id);
    if (!prev || (j.updatedAt || 0) >= (prev.updatedAt || 0)) {
      byId.set(j.id, {
        ...j,
        payload: j.payload ?? prev?.payload ?? null,
      });
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt);
}

export async function removeDownloadQueueJob(id: string): Promise<void> {
  await removeVaultRecordById('queue', id);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readwrite');
    tx.objectStore(STORE_DOWNLOAD_QUEUE).delete(id);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function clearDownloadQueueJobs(): Promise<void> {
  await writeVaultCollection('queue', []);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readwrite');
    tx.objectStore(STORE_DOWNLOAD_QUEUE).clear();
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function saveBgFetchJob(meta: BackgroundFetchJobMeta): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_BG_FETCH_JOBS, 'readwrite');
  tx.objectStore(STORE_BG_FETCH_JOBS).put(meta);
  await txDone(tx);
}

export async function getBgFetchJob(bgFetchId: string): Promise<BackgroundFetchJobMeta | null> {
  if (!isIndexedDBAvailable()) return null;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_BG_FETCH_JOBS, 'readonly');
  const rec = await reqToPromise(tx.objectStore(STORE_BG_FETCH_JOBS).get(bgFetchId));
  return (rec as BackgroundFetchJobMeta) || null;
}

export async function listBgFetchJobs(): Promise<BackgroundFetchJobMeta[]> {
  if (!isIndexedDBAvailable()) return [];
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_BG_FETCH_JOBS, 'readonly');
  return (await reqToPromise(
    tx.objectStore(STORE_BG_FETCH_JOBS).getAll()
  )) as BackgroundFetchJobMeta[];
}

export async function removeBgFetchJob(bgFetchId: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_BG_FETCH_JOBS, 'readwrite');
  tx.objectStore(STORE_BG_FETCH_JOBS).delete(bgFetchId);
  await txDone(tx);
}

async function listDistinctIndexKeys(
  db: IDBDatabase,
  storeName: string,
  indexName: string
): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      const keys: string[] = [];
      const tx = db.transaction(storeName, 'readonly');
      const index = tx.objectStore(storeName).index(indexName);
      const req = index.openKeyCursor(null, 'nextunique');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve(keys);
          return;
        }
        if (typeof cursor.key === 'string' && cursor.key) {
          keys.push(cursor.key);
        }
        cursor.continue();
      };
      req.onerror = () => resolve(keys);
    } catch {
      resolve([]);
    }
  });
}

async function listDistinctCacheEpisodeKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!isCacheStorageAvailable()) return keys;
  try {
    const cache = await caches.open(VIDEO_SEGMENTS_CACHE_NAME);
    const reqs = await cache.keys();
    for (const req of reqs) {
      const parsed = parseSegmentCacheUrl(req.url);
      if (parsed?.episodeKey) keys.add(parsed.episodeKey);
    }
  } catch {
    // ignore
  }
  return keys;
}

async function listDistinctCacheChapterKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!isCacheStorageAvailable()) return keys;
  try {
    const cache = await caches.open(MANGA_PAGES_CACHE_NAME);
    const reqs = await cache.keys();
    for (const req of reqs) {
      const parsed = parseMangaPageCacheUrl(req.url);
      if (parsed?.chapterKey) keys.add(parsed.chapterKey);
    }
  } catch {
    // ignore
  }
  return keys;
}

/**
 * Measures bytes of in-progress or paused partial segments & manga pages currently
 * stored on disk in CacheStorage + IndexedDB without double-counting completed records
 * or loading completed ArrayBuffers into RAM.
 */
export async function measureInProgressOfflineBytes(
  completedEpisodeIds: ReadonlySet<string>,
  completedChapterIds: ReadonlySet<string>
): Promise<{ partialEpisodeBytes: number; partialMangaBytes: number }> {
  const allEpKeys = await listDistinctCacheEpisodeKeys();
  const allChKeys = await listDistinctCacheChapterKeys();

  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const [idbEpKeys, idbChKeys] = await Promise.all([
        listDistinctIndexKeys(db, STORE_VIDEO_SEGMENTS, 'by_episodeKey'),
        listDistinctIndexKeys(db, STORE_MANGA_PAGES, 'by_chapterKey'),
      ]);
      for (const k of idbEpKeys) allEpKeys.add(k);
      for (const k of idbChKeys) allChKeys.add(k);
    } catch {
      // Continue with CacheStorage keys
    }
  }

  let partialEpisodeBytes = 0;
  for (const epKey of allEpKeys) {
    if (completedEpisodeIds.has(epKey)) continue;
    const summary = await getExistingEpisodeSegmentSummary(epKey).catch(() => null);
    if (summary && summary.totalBytes > 0) {
      partialEpisodeBytes += summary.totalBytes;
    }
  }

  let partialMangaBytes = 0;
  for (const chKey of allChKeys) {
    if (completedChapterIds.has(chKey)) continue;
    const summary = await getExistingMangaPageSummary(chKey).catch(() => null);
    if (summary && summary.totalBytes > 0) {
      partialMangaBytes += summary.totalBytes;
    }
  }

  return { partialEpisodeBytes, partialMangaBytes };
}
