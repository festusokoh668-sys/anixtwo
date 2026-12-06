import Hls from 'hls.js';
import type { StreamApiResponse } from '../components/VideoPlayer';
import type { Manga, MangaChapter, MangaPage } from '../types/manga';
import type { LightNovel } from '../types/novel';
import type { NovelChapterMeta } from '../lib/novels/types';
import {
  buildMangaPageStorageKey,
  buildOfflineChapterKey,
  buildOfflineEpisodeKey,
  buildOfflineNovelChapterKey,
  buildSegmentStorageKey,
  isMasterHlsPlaylist,
  parseIdbMediaUri,
  parseMasterHlsVariants,
  pickPreferredMasterVariant,
  rewriteMediaPlaylistForOffline,
} from '../utils/offlineManifestLogic';

const DB_NAME = 'twintails_offline_v1';
const DB_VERSION = 2;

const STORE_EPISODES = 'episodes';
const STORE_VIDEO_SEGMENTS = 'videoSegments';
const STORE_MANGA_CHAPTERS = 'mangaChapters';
const STORE_MANGA_PAGES = 'mangaPages';
const STORE_NOVEL_CHAPTERS = 'novelChapters';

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
  subtitles: OfflineSubtitleTrack[];
  totalBytes: number;
  downloadedAt: number;
  status: 'complete';
}

interface StoredVideoSegment {
  key: string;
  episodeKey: string;
  kind: 'seg' | 'key' | 'map' | 'direct';
  index: number;
  data: ArrayBuffer;
  mimeType: string;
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

interface StoredMangaPage {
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

export interface OfflineStorageSummary {
  episodeCount: number;
  mangaChapterCount: number;
  novelChapterCount: number;
  episodeBytes: number;
  mangaBytes: number;
  novelBytes: number;
  totalOfflineBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function isIndexedDBAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openOfflineDb(): Promise<IDBDatabase> {
  if (!isIndexedDBAvailable()) {
    return Promise.reject(new Error('Offline storage (IndexedDB) is unavailable in this browser.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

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
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open Sora offline database.'));
    };
  });

  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  });
}

async function requestPersistentStorage(): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      await navigator.storage.persist();
    }
  } catch {
    // Non-fatal
  }
}

async function putVideoSegmentsBatch(segments: StoredVideoSegment[]): Promise<void> {
  if (segments.length === 0) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readwrite');
  const store = tx.objectStore(STORE_VIDEO_SEGMENTS);
  for (const seg of segments) {
    store.put(seg);
  }
  await txDone(tx);
}

async function putMangaPagesBatch(pages: StoredMangaPage[]): Promise<void> {
  if (pages.length === 0) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_PAGES, 'readwrite');
  const store = tx.objectStore(STORE_MANGA_PAGES);
  for (const page of pages) {
    store.put(page);
  }
  await txDone(tx);
}

async function deleteSegmentsByEpisodeKey(episodeKey: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readwrite');
  const index = tx.objectStore(STORE_VIDEO_SEGMENTS).index('by_episodeKey');
  const keys = await reqToPromise(index.getAllKeys(IDBKeyRange.only(episodeKey)));
  const store = tx.objectStore(STORE_VIDEO_SEGMENTS);
  for (const key of keys) {
    store.delete(key);
  }
  await txDone(tx);
}

async function deletePagesByChapterKey(chapterKey: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_PAGES, 'readwrite');
  const index = tx.objectStore(STORE_MANGA_PAGES).index('by_chapterKey');
  const keys = await reqToPromise(index.getAllKeys(IDBKeyRange.only(chapterKey)));
  const store = tx.objectStore(STORE_MANGA_PAGES);
  for (const key of keys) {
    store.delete(key);
  }
  await txDone(tx);
}

export async function getOfflineEpisode(
  animeSlug: string,
  episodeId: string,
  audioTrack?: 'sub' | 'dub'
): Promise<OfflineEpisodeRecord | null> {
  if (!isIndexedDBAvailable()) return null;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_EPISODES, 'readonly');
  const store = tx.objectStore(STORE_EPISODES);

  if (audioTrack) {
    const exact = await reqToPromise(
      store.get(buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack))
    );
    if (exact) return exact as OfflineEpisodeRecord;
  }

  // Fallback: check alternate audio track if requested track isn't saved
  const sub = await reqToPromise(store.get(buildOfflineEpisodeKey(animeSlug, episodeId, 'sub')));
  if (sub) return sub as OfflineEpisodeRecord;
  const dub = await reqToPromise(store.get(buildOfflineEpisodeKey(animeSlug, episodeId, 'dub')));
  return (dub as OfflineEpisodeRecord) || null;
}

export async function listOfflineEpisodes(): Promise<OfflineEpisodeRecord[]> {
  if (!isIndexedDBAvailable()) return [];
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_EPISODES, 'readonly');
  const all = (await reqToPromise(tx.objectStore(STORE_EPISODES).getAll())) as OfflineEpisodeRecord[];
  return all.sort((a, b) => b.downloadedAt - a.downloadedAt);
}

export async function deleteOfflineEpisode(episodeKey: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  await deleteSegmentsByEpisodeKey(episodeKey);
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_EPISODES, 'readwrite');
  tx.objectStore(STORE_EPISODES).delete(episodeKey);
  await txDone(tx);
}

export async function getOfflineVideoSegment(
  episodeKey: string,
  kind: 'seg' | 'key' | 'map' | 'direct',
  index = 0
): Promise<StoredVideoSegment | null> {
  if (!isIndexedDBAvailable()) return null;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readonly');
  const key = buildSegmentStorageKey(episodeKey, kind, index);
  const record = await reqToPromise(tx.objectStore(STORE_VIDEO_SEGMENTS).get(key));
  return (record as StoredVideoSegment) || null;
}

export async function getOfflineMangaChapter(
  mangaSlug: string,
  chapterId: string
): Promise<OfflineMangaChapterRecord | null> {
  if (!isIndexedDBAvailable()) return null;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readonly');
  const key = buildOfflineChapterKey(mangaSlug, chapterId);
  const record = await reqToPromise(tx.objectStore(STORE_MANGA_CHAPTERS).get(key));
  return (record as OfflineMangaChapterRecord) || null;
}

export async function getOfflineMangaChapterPages(
  mangaSlug: string,
  chapterId: string
): Promise<{ chapter: OfflineMangaChapterRecord; pages: Array<{ pageNumber: number; blob: Blob }> } | null> {
  if (!isIndexedDBAvailable()) return null;
  const chapter = await getOfflineMangaChapter(mangaSlug, chapterId);
  if (!chapter) return null;

  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_PAGES, 'readonly');
  const index = tx.objectStore(STORE_MANGA_PAGES).index('by_chapterKey');
  const stored = (await reqToPromise(
    index.getAll(IDBKeyRange.only(chapter.id))
  )) as StoredMangaPage[];
  stored.sort((a, b) => a.pageNumber - b.pageNumber);

  if (stored.length === 0) return null;
  return {
    chapter,
    pages: stored.map((p) => ({ pageNumber: p.pageNumber, blob: p.blob })),
  };
}

export async function listOfflineMangaChapters(): Promise<OfflineMangaChapterRecord[]> {
  if (!isIndexedDBAvailable()) return [];
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readonly');
  const all = (await reqToPromise(
    tx.objectStore(STORE_MANGA_CHAPTERS).getAll()
  )) as OfflineMangaChapterRecord[];
  return all.sort((a, b) => b.downloadedAt - a.downloadedAt);
}

export async function deleteOfflineMangaChapter(chapterKey: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  await deletePagesByChapterKey(chapterKey);
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readwrite');
  tx.objectStore(STORE_MANGA_CHAPTERS).delete(chapterKey);
  await txDone(tx);
}

export async function getOfflineNovelChapter(
  novelSlug: string,
  chapterId: string
): Promise<OfflineNovelChapterRecord | null> {
  if (!isIndexedDBAvailable()) return null;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readonly');
  const key = buildOfflineNovelChapterKey(novelSlug, chapterId);
  const record = await reqToPromise(tx.objectStore(STORE_NOVEL_CHAPTERS).get(key));
  return (record as OfflineNovelChapterRecord) || null;
}

export async function listOfflineNovelChapters(): Promise<OfflineNovelChapterRecord[]> {
  if (!isIndexedDBAvailable()) return [];
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readonly');
  const all = (await reqToPromise(
    tx.objectStore(STORE_NOVEL_CHAPTERS).getAll()
  )) as OfflineNovelChapterRecord[];
  return all.sort((a, b) => b.downloadedAt - a.downloadedAt);
}

export async function deleteOfflineNovelChapter(novelChapterKey: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readwrite');
  tx.objectStore(STORE_NOVEL_CHAPTERS).delete(novelChapterKey);
  await txDone(tx);
}

export async function deleteOfflineNovelBook(novelSlug: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readwrite');
  const index = tx.objectStore(STORE_NOVEL_CHAPTERS).index('by_novel');
  const keys = await reqToPromise(index.getAllKeys(IDBKeyRange.only(novelSlug)));
  const store = tx.objectStore(STORE_NOVEL_CHAPTERS);
  for (const key of keys) {
    store.delete(key);
  }
  await txDone(tx);
}

export async function clearAllOfflineMedia(): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(
    [
      STORE_EPISODES,
      STORE_VIDEO_SEGMENTS,
      STORE_MANGA_CHAPTERS,
      STORE_MANGA_PAGES,
      STORE_NOVEL_CHAPTERS,
    ],
    'readwrite'
  );
  tx.objectStore(STORE_EPISODES).clear();
  tx.objectStore(STORE_VIDEO_SEGMENTS).clear();
  tx.objectStore(STORE_MANGA_CHAPTERS).clear();
  tx.objectStore(STORE_MANGA_PAGES).clear();
  tx.objectStore(STORE_NOVEL_CHAPTERS).clear();
  await txDone(tx);
}

export async function getOfflineStorageSummary(): Promise<OfflineStorageSummary> {
  const [episodes, chapters, novelChapters] = await Promise.all([
    listOfflineEpisodes(),
    listOfflineMangaChapters(),
    listOfflineNovelChapters(),
  ]);

  const episodeBytes = episodes.reduce((acc, e) => acc + (e.totalBytes || 0), 0);
  const mangaBytes = chapters.reduce((acc, c) => acc + (c.totalBytes || 0), 0);
  const novelBytes = novelChapters.reduce((acc, n) => acc + (n.totalBytes || 0), 0);

  let browserUsageBytes: number | null = null;
  let browserQuotaBytes: number | null = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') browserUsageBytes = est.usage;
      if (typeof est.quota === 'number') browserQuotaBytes = est.quota;
    }
  } catch {
    // Non-fatal
  }

  return {
    episodeCount: episodes.length,
    mangaChapterCount: chapters.length,
    novelChapterCount: novelChapters.length,
    episodeBytes,
    mangaBytes,
    novelBytes,
    totalOfflineBytes: episodeBytes + mangaBytes + novelBytes,
    browserUsageBytes,
    browserQuotaBytes,
  };
}

function buildProxiedMediaUrl(url: string, referer?: string): string {
  if (url.startsWith('/api/proxy')) return url;
  const base = `/api/proxy?url=${encodeURIComponent(url)}`;
  return referer ? `${base}&referer=${encodeURIComponent(referer)}` : base;
}

export interface OfflineDownloadProgressDetails {
  receivedBytes?: number;
  estimatedTotalBytes?: number;
  completedSegments?: number;
  totalSegments?: number;
}

export interface SaveOfflineEpisodeParams {
  animeId: string;
  animeSlug: string;
  animeTitle: string;
  anilistId?: number;
  posterImage: string;
  episodeId: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string;
  audioTrack?: 'sub' | 'dub';
  quality?: string;
  signal?: AbortSignal;
  onProgress?: (
    percent: number,
    phase: 'preparing' | 'downloading' | 'saving',
    details?: OfflineDownloadProgressDetails
  ) => void;
}

/**
 * Downloads an anime episode's HLS video segments (or direct MP4) + subtitles directly into
 * browser-local IndexedDB for full offline playback inside AniXTwo. Zero Firestore writes.
 */
export async function downloadEpisodeForOffline(
  params: SaveOfflineEpisodeParams
): Promise<OfflineEpisodeRecord> {
  const {
    animeId,
    animeSlug,
    animeTitle,
    anilistId,
    posterImage,
    episodeId,
    seasonNumber,
    episodeNumber,
    episodeTitle,
    audioTrack = 'sub',
    quality = '720p',
    signal,
    onProgress,
  } = params;

  await requestPersistentStorage();
  const episodeKey = buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack);

  onProgress?.(1, 'preparing');

  // Resolve working stream silently (with /api/stream/resolve fallback)
  const search = new URLSearchParams({
    title: animeTitle,
    season: String(seasonNumber),
    episode: String(episodeNumber),
    audio: audioTrack,
  });
  if (anilistId) search.set('anilistId', String(anilistId));

  let streamData: StreamApiResponse | null = null;
  let streamOk = false;
  try {
    const streamRes = await fetch(`/api/stream?${search.toString()}`, { signal });
    const parsed = (await streamRes.json()) as StreamApiResponse;
    if (streamRes.ok && parsed.sources?.length) {
      streamData = parsed;
      streamOk = true;
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  if (!streamOk || !streamData?.sources?.length) {
    const resolveSearch = new URLSearchParams({
      slug: animeSlug,
      season: String(seasonNumber),
      episode: String(episodeNumber),
      audio: audioTrack,
    });
    if (anilistId) resolveSearch.set('anilistId', String(anilistId));
    const fallbackRes = await fetch(`/api/stream/resolve?${resolveSearch.toString()}`, { signal });
    const fallbackParsed = (await fallbackRes.json()) as StreamApiResponse;
    if (!fallbackRes.ok || !fallbackParsed.sources?.length) {
      throw new Error('This episode is temporarily unavailable for offline download.');
    }
    streamData = fallbackParsed;
  }

  const source = streamData.sources[0];
  const referer = streamData.headers?.Referer || '';

  // Clean up any partial segments from a previous aborted attempt
  await deleteSegmentsByEpisodeKey(episodeKey);

  try {
    // Download available subtitle tracks (best-effort)
    const subtitles: OfflineSubtitleTrack[] = [];
    if (streamData.subtitles?.length) {
      const subTargets = streamData.subtitles.slice(0, 4);
      const subResults = await Promise.allSettled(
        subTargets.map(async (sub) => {
          const r = await fetch(buildProxiedMediaUrl(sub.url, referer), { signal });
          if (!r.ok) return null;
          const vttText = await r.text();
          if (!vttText.trim()) return null;
          return { lang: sub.lang, vttText };
        })
      );
      for (const item of subResults) {
        if (item.status === 'fulfilled' && item.value) {
          subtitles.push(item.value);
        }
      }
    }

    const entryUrl = buildProxiedMediaUrl(source.url, referer);
    const isHls = source.isM3U8 || source.url.includes('.m3u8');

    if (!isHls) {
      onProgress?.(10, 'downloading');
      const mediaRes = await fetch(entryUrl, { signal });
      if (!mediaRes.ok) throw new Error('Unable to download episode video.');

      const contentLength = Number(mediaRes.headers.get('content-length') || 0);
      const mimeType = mediaRes.headers.get('content-type') || 'video/mp4';
      const reader = mediaRes.body?.getReader();

      let fullBuffer: ArrayBuffer;
      if (!reader) {
        fullBuffer = await mediaRes.arrayBuffer();
      } else {
        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (signal?.aborted) throw new Error('Download cancelled.');
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            if (contentLength > 0) {
              const pct = Math.min(95, Math.max(10, Math.round((received / contentLength) * 90)));
              onProgress?.(pct, 'downloading', {
                receivedBytes: received,
                estimatedTotalBytes: contentLength,
                completedSegments: 0,
                totalSegments: 1,
              });
            } else {
              onProgress?.(50, 'downloading', {
                receivedBytes: received,
                completedSegments: 0,
                totalSegments: 1,
              });
            }
          }
        }
        const merged = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        fullBuffer = merged.buffer;
      }

      onProgress?.(98, 'saving', {
        receivedBytes: fullBuffer.byteLength,
        estimatedTotalBytes: fullBuffer.byteLength,
        completedSegments: 1,
        totalSegments: 1,
      });
      await putVideoSegmentsBatch([
        {
          key: buildSegmentStorageKey(episodeKey, 'direct', 0),
          episodeKey,
          kind: 'direct',
          index: 0,
          data: fullBuffer,
          mimeType,
        },
      ]);

      const record: OfflineEpisodeRecord = {
        id: episodeKey,
        animeId,
        animeSlug,
        animeTitle,
        posterImage,
        episodeId,
        seasonNumber,
        episodeNumber,
        episodeTitle,
        audioTrack,
        quality: source.quality || quality,
        isHls: false,
        directMimeType: mimeType,
        segmentCount: 1,
        subtitles,
        totalBytes: fullBuffer.byteLength,
        downloadedAt: Date.now(),
        status: 'complete',
      };

      const db = await openOfflineDb();
      const tx = db.transaction(STORE_EPISODES, 'readwrite');
      tx.objectStore(STORE_EPISODES).put(record);
      await txDone(tx);
      onProgress?.(100, 'saving');
      return record;
    }

    // HLS stream: fetch master/media manifest and cache every video segment in IndexedDB
    const entryRes = await fetch(entryUrl, { signal });
    if (!entryRes.ok) throw new Error('Unable to load episode playlist for offline caching.');
    let mediaManifestText = await entryRes.text();
    let resolvedQuality = source.quality || quality;

    if (isMasterHlsPlaylist(mediaManifestText)) {
      const variants = parseMasterHlsVariants(mediaManifestText);
      const picked = pickPreferredMasterVariant(variants, quality);
      if (!picked) {
        throw new Error('No playable stream quality found for offline download.');
      }
      if (picked.height > 0) {
        resolvedQuality = `${picked.height}p`;
      }
      const variantRes = await fetch(picked.url, { signal });
      if (!variantRes.ok) throw new Error('Unable to load episode stream variant.');
      mediaManifestText = await variantRes.text();
    }

    const extracted = rewriteMediaPlaylistForOffline(mediaManifestText);
    if (extracted.segmentUrls.length === 0) {
      throw new Error('No video segments found in episode stream.');
    }

    let totalBytes = 0;

    // 1) Cache AES-128 keys (if encrypted)
    if (extracted.keyUrls.length > 0) {
      const keyRecords: StoredVideoSegment[] = [];
      for (let i = 0; i < extracted.keyUrls.length; i += 1) {
        const keyRes = await fetch(extracted.keyUrls[i], { signal });
        if (!keyRes.ok) throw new Error('Unable to download stream decryption key.');
        const buf = await keyRes.arrayBuffer();
        totalBytes += buf.byteLength;
        keyRecords.push({
          key: buildSegmentStorageKey(episodeKey, 'key', i),
          episodeKey,
          kind: 'key',
          index: i,
          data: buf,
          mimeType: 'application/octet-stream',
        });
      }
      await putVideoSegmentsBatch(keyRecords);
    }

    // 2) Cache #EXT-X-MAP init segments (if fMP4 HLS)
    if (extracted.mapUrls.length > 0) {
      const mapRecords: StoredVideoSegment[] = [];
      for (let i = 0; i < extracted.mapUrls.length; i += 1) {
        const mapRes = await fetch(extracted.mapUrls[i], { signal });
        if (!mapRes.ok) throw new Error('Unable to download stream initialization segment.');
        const buf = await mapRes.arrayBuffer();
        totalBytes += buf.byteLength;
        mapRecords.push({
          key: buildSegmentStorageKey(episodeKey, 'map', i),
          episodeKey,
          kind: 'map',
          index: i,
          data: buf,
          mimeType: mapRes.headers.get('content-type') || 'video/mp4',
        });
      }
      await putVideoSegmentsBatch(mapRecords);
    }

    // 3) Download & store video segments in rolling batches of 4
    const totalSegments = extracted.segmentUrls.length;
    const batchSize = 4;
    let completedSegments = 0;

    for (let i = 0; i < totalSegments; i += batchSize) {
      if (signal?.aborted) throw new Error('Download cancelled.');
      const slice = extracted.segmentUrls.slice(i, i + batchSize);

      const batchRecords = await Promise.all(
        slice.map(async (segUrl, offset) => {
          const segIndex = i + offset;
          let lastErr: unknown;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              const segRes = await fetch(segUrl, { signal });
              if (!segRes.ok) throw new Error(`Segment ${segIndex} returned ${segRes.status}`);
              const buf = await segRes.arrayBuffer();
              return {
                key: buildSegmentStorageKey(episodeKey, 'seg', segIndex),
                episodeKey,
                kind: 'seg' as const,
                index: segIndex,
                data: buf,
                mimeType: segRes.headers.get('content-type') || 'video/mp2t',
              };
            } catch (err) {
              if (signal?.aborted) throw err;
              lastErr = err;
            }
          }
          throw lastErr || new Error('Video segment download failed.');
        })
      );

      for (const rec of batchRecords) {
        totalBytes += rec.data.byteLength;
      }
      await putVideoSegmentsBatch(batchRecords);

      completedSegments += batchRecords.length;
      const pct = Math.min(97, Math.max(3, Math.round((completedSegments / totalSegments) * 96)));
      const avgPerSeg = completedSegments > 0 ? totalBytes / completedSegments : 0;
      const estimatedTotalBytes = avgPerSeg > 0 ? Math.round(avgPerSeg * totalSegments) : undefined;
      onProgress?.(pct, 'downloading', {
        receivedBytes: totalBytes,
        estimatedTotalBytes,
        completedSegments,
        totalSegments,
      });
    }

    onProgress?.(99, 'saving', {
      receivedBytes: totalBytes,
      estimatedTotalBytes: totalBytes,
      completedSegments: totalSegments,
      totalSegments,
    });
    const record: OfflineEpisodeRecord = {
      id: episodeKey,
      animeId,
      animeSlug,
      animeTitle,
      posterImage,
      episodeId,
      seasonNumber,
      episodeNumber,
      episodeTitle,
      audioTrack,
      quality: resolvedQuality,
      isHls: true,
      manifestText: extracted.offlineManifest,
      segmentCount: totalSegments,
      subtitles,
      totalBytes,
      downloadedAt: Date.now(),
      status: 'complete',
    };

    const db = await openOfflineDb();
    const tx = db.transaction(STORE_EPISODES, 'readwrite');
    tx.objectStore(STORE_EPISODES).put(record);
    await txDone(tx);

    onProgress?.(100, 'saving');
    return record;
  } catch (err) {
    // Clean up incomplete segments if download fails or is cancelled
    await deleteSegmentsByEpisodeKey(episodeKey).catch(() => {});
    throw err;
  }
}

export interface SaveOfflineMangaChapterParams {
  manga: Manga;
  chapter: MangaChapter;
  existingPages?: MangaPage[];
  signal?: AbortSignal;
  onProgress?: (percent: number, phase: 'preparing' | 'downloading' | 'saving') => void;
}

/**
 * Downloads all manga pages for a chapter into browser-local IndexedDB for instant offline reading.
 * Zero Firestore reads or writes.
 */
export async function downloadMangaChapterForOffline(
  params: SaveOfflineMangaChapterParams
): Promise<OfflineMangaChapterRecord> {
  const { manga, chapter, existingPages, signal, onProgress } = params;

  await requestPersistentStorage();
  const chapterKey = buildOfflineChapterKey(manga.slug, chapter.id);
  onProgress?.(2, 'preparing');

  let pagesToFetch: Array<{ pageNumber: number; imageUrl: string }> = [];

  if (existingPages && existingPages.length > 0) {
    pagesToFetch = existingPages.map((p) => ({
      pageNumber: p.pageNumber,
      imageUrl: p.imageUrl,
    }));
  } else if (
    chapter.pages?.length > 0 &&
    chapter.pages.every((p) => p.imageUrl && !p.imageUrl.includes('/api/manga-sample-page'))
  ) {
    pagesToFetch = chapter.pages.map((p) => ({
      pageNumber: p.pageNumber,
      imageUrl: p.imageUrl,
    }));
  } else {
    const query = new URLSearchParams({
      chapterId: chapter.id,
      title: manga.title,
      chapterNumber: String(chapter.chapterNumber),
    });
    if (manga.alternativeTitle) query.set('altTitle', manga.alternativeTitle);

    const res = await fetch(`/api/manga/pages?${query.toString()}`, { signal });
    const json = (await res.json()) as {
      pages?: Array<{ pageNumber: number; imageUrl: string }>;
      error?: string;
    };
    if (!res.ok || !json.pages || json.pages.length === 0) {
      throw new Error(json.error || 'Unable to load chapter pages for offline download.');
    }
    pagesToFetch = json.pages;
  }

  await deletePagesByChapterKey(chapterKey);

  try {
    let totalBytes = 0;
    const total = pagesToFetch.length;
    const batchSize = 4;
    let doneCount = 0;

    for (let i = 0; i < total; i += batchSize) {
      if (signal?.aborted) throw new Error('Download cancelled.');
      const slice = pagesToFetch.slice(i, i + batchSize);

      const batchRecords = await Promise.all(
        slice.map(async (pg) => {
          const fetchUrl =
            pg.imageUrl.startsWith('/') || pg.imageUrl.startsWith('blob:')
              ? pg.imageUrl
              : `/api/proxy?kind=image&url=${encodeURIComponent(pg.imageUrl)}`;

          let lastErr: unknown;
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              const r = await fetch(fetchUrl, { signal });
              if (!r.ok) throw new Error(`Page ${pg.pageNumber} failed (${r.status})`);
              const blob = await r.blob();
              return {
                key: buildMangaPageStorageKey(chapterKey, pg.pageNumber),
                chapterKey,
                pageNumber: pg.pageNumber,
                blob,
                mimeType: blob.type || 'image/jpeg',
              };
            } catch (err) {
              if (signal?.aborted) throw err;
              lastErr = err;
            }
          }
          throw lastErr || new Error(`Could not save page ${pg.pageNumber}.`);
        })
      );

      for (const rec of batchRecords) {
        totalBytes += rec.blob.size;
      }
      await putMangaPagesBatch(batchRecords);

      doneCount += batchRecords.length;
      const pct = Math.min(97, Math.max(5, Math.round((doneCount / total) * 95)));
      onProgress?.(pct, 'downloading');
    }

    onProgress?.(99, 'saving');
    const record: OfflineMangaChapterRecord = {
      id: chapterKey,
      mangaId: manga.id,
      mangaSlug: manga.slug,
      mangaTitle: manga.title,
      coverImage: manga.coverImage,
      chapterId: chapter.id,
      chapterNumber: chapter.chapterNumber,
      chapterTitle: chapter.title,
      pageCount: total,
      totalBytes,
      downloadedAt: Date.now(),
      status: 'complete',
    };

    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readwrite');
    tx.objectStore(STORE_MANGA_CHAPTERS).put(record);
    await txDone(tx);

    onProgress?.(100, 'saving');
    return record;
  } catch (err) {
    await deletePagesByChapterKey(chapterKey).catch(() => {});
    throw err;
  }
}

export interface SaveOfflineNovelChapterParams {
  novel: LightNovel;
  chapter: NovelChapterMeta;
  sourceId?: string;
  signal?: AbortSignal;
}

/**
 * Fetches a real scraped novel chapter from /api/novels/read and saves it into
 * browser-local IndexedDB for 100% offline reading inside AniXTwo. Zero mock data.
 */
export async function downloadNovelChapterForOffline(
  params: SaveOfflineNovelChapterParams
): Promise<OfflineNovelChapterRecord> {
  const { novel, chapter, sourceId, signal } = params;
  await requestPersistentStorage();

  const resolvedSource = chapter.sourceId || sourceId || '';
  const qs = new URLSearchParams({ url: chapter.url });
  if (resolvedSource) qs.set('source', resolvedSource);

  const res = await fetch(`/api/novels/read?${qs.toString()}`, { signal });
  const rawText = await res.text();
  let data: {
    title?: string;
    paragraphs?: string[];
    contentText?: string;
    wordCount?: number;
    readingTimeMinutes?: number;
    sourceId?: string;
    sourceUsed?: string;
    sourceName?: string;
    chapterUrl?: string;
    error?: string;
  };
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`Chapter ${chapter.number} returned an invalid response (HTTP ${res.status}).`);
  }

  if (!res.ok || !Array.isArray(data.paragraphs) || data.paragraphs.length === 0) {
    throw new Error(data.error || `Chapter ${chapter.number} is unavailable from external sources.`);
  }

  const contentText = data.contentText || data.paragraphs.join('\n\n');
  const totalBytes = new Blob([contentText]).size;
  const record: OfflineNovelChapterRecord = {
    id: buildOfflineNovelChapterKey(novel.slug, chapter.id),
    novelId: novel.id,
    novelSlug: novel.slug,
    novelTitle: novel.title,
    coverUrl: novel.coverUrl || '',
    author: novel.author || '',
    chapterId: chapter.id,
    chapterNumber: chapter.number,
    chapterTitle: data.title || chapter.title,
    paragraphs: data.paragraphs,
    contentText,
    wordCount: data.wordCount || contentText.split(/\s+/).filter(Boolean).length,
    readingTimeMinutes: data.readingTimeMinutes || Math.max(1, Math.round((data.wordCount || 400) / 220)),
    sourceId: data.sourceId || data.sourceUsed || resolvedSource,
    sourceName: data.sourceName || resolvedSource || 'External Source',
    chapterUrl: data.chapterUrl || chapter.url,
    totalBytes,
    downloadedAt: Date.now(),
    status: 'complete',
  };

  const db = await openOfflineDb();
  const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readwrite');
  tx.objectStore(STORE_NOVEL_CHAPTERS).put(record);
  await txDone(tx);

  return record;
}

/**
 * Custom hls.js loader that reads HLS manifests, decryption keys, init maps, and video segments
 * directly from IndexedDB for zero-network offline playback inside AniXTwo.
 */
export function createIndexedDBHlsLoaderClass(episode: OfflineEpisodeRecord) {
  const BaseLoader = Hls.DefaultConfig.loader;

  return class IndexedDBHlsLoader extends BaseLoader {
    private aborted = false;

    override abort(): void {
      this.aborted = true;
      super.abort();
    }

    override destroy(): void {
      this.aborted = true;
      super.destroy();
    }

    override load(context: any, config: any, callbacks: any): void {
      const parsed = parseIdbMediaUri(String(context?.url || ''));
      if (!parsed) {
        super.load(context, config, callbacks);
        return;
      }

      this.aborted = false;
      const startTime = performance.now();

      const stats = {
        aborted: false,
        loaded: 0,
        retry: 0,
        total: 0,
        chunkCount: 1,
        bwEstimate: 10_000_000,
        loading: { start: startTime, first: startTime, end: startTime },
        parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 },
      };

      const finishWithData = (data: string | ArrayBuffer, byteLength: number) => {
        if (this.aborted) return;
        const now = performance.now();
        stats.loaded = byteLength;
        stats.total = byteLength;
        stats.loading.first = now;
        stats.loading.end = now;
        callbacks.onSuccess(
          { url: context.url, data },
          stats,
          context,
          null
        );
      };

      const fail = (message: string) => {
        if (this.aborted) return;
        callbacks.onError({ code: 404, text: message }, context, null, stats);
      };

      if (parsed.kind === 'manifest') {
        const text = episode.manifestText || '';
        if (!text) {
          fail('Offline episode manifest is missing.');
          return;
        }
        queueMicrotask(() => finishWithData(text, text.length));
        return;
      }

      getOfflineVideoSegment(episode.id, parsed.kind, parsed.index)
        .then((seg) => {
          if (!seg) {
            fail(`Offline segment ${parsed.kind}/${parsed.index} not found.`);
            return;
          }
          finishWithData(seg.data, seg.data.byteLength);
        })
        .catch(() => {
          fail('Failed to read offline video segment from IndexedDB.');
        });
    }
  };
}
