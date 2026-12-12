import type { DownloadQueuePhase } from '../utils/offlineDownloadResumeLogic';

export const OFFLINE_DB_NAME = 'twintails_offline_v1';
export const OFFLINE_DB_VERSION = 3;

export const STORE_EPISODES = 'episodes';
export const STORE_VIDEO_SEGMENTS = 'videoSegments';
export const STORE_MANGA_CHAPTERS = 'mangaChapters';
export const STORE_MANGA_PAGES = 'mangaPages';
export const STORE_NOVEL_CHAPTERS = 'novelChapters';
export const STORE_DOWNLOAD_QUEUE = 'downloadQueue';
export const STORE_BG_FETCH_JOBS = 'bgFetchJobs';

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

export interface StoredVideoSegment {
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

export function openOfflineDb(): Promise<IDBDatabase> {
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
    }, 6000);

    const clearTimer = () => clearTimeout(openTimer);

    req.onblocked = () => {
      // Allow transient Page/ServiceWorker locks to settle within the 6000ms openTimer
      // instead of failing immediately mid-handoff on older Android browsers.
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
        db.close();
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

export async function putVideoSegmentsBatch(segments: StoredVideoSegment[]): Promise<void> {
  if (segments.length === 0) return;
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

export async function getExistingEpisodeSegmentSummary(episodeKey: string): Promise<{
  segIndices: Set<number>;
  keyIndices: Set<number>;
  mapIndices: Set<number>;
  totalBytes: number;
}> {
  const segIndices = new Set<number>();
  const keyIndices = new Set<number>();
  const mapIndices = new Set<number>();
  let totalBytes = 0;

  if (!isIndexedDBAvailable()) {
    return { segIndices, keyIndices, mapIndices, totalBytes };
  }

  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_VIDEO_SEGMENTS, 'readonly');
    const index = tx.objectStore(STORE_VIDEO_SEGMENTS).index('by_episodeKey');
    const req = index.openCursor(IDBKeyRange.only(episodeKey));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve({ segIndices, keyIndices, mapIndices, totalBytes });
        return;
      }
      const item = cursor.value as StoredVideoSegment | undefined;
      const len = item?.data?.byteLength || 0;
      if (item && len > 0) {
        totalBytes += len;
        if (item.kind === 'seg') segIndices.add(item.index);
        else if (item.kind === 'key') keyIndices.add(item.index);
        else if (item.kind === 'map') mapIndices.add(item.index);
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error('Failed to scan offline video segments.'));
  });
}

export async function deleteSegmentsByEpisodeKey(episodeKey: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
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

export async function putMangaPagesBatch(pages: StoredMangaPage[]): Promise<void> {
  if (pages.length === 0) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_PAGES, 'readwrite');
  const store = tx.objectStore(STORE_MANGA_PAGES);
  for (const page of pages) {
    store.put(page);
  }
  await txDone(tx);
}

export async function getExistingMangaPageSummary(chapterKey: string): Promise<{
  pageNumbers: Set<number>;
  totalBytes: number;
}> {
  const pageNumbers = new Set<number>();
  let totalBytes = 0;

  if (!isIndexedDBAvailable()) {
    return { pageNumbers, totalBytes };
  }

  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MANGA_PAGES, 'readonly');
    const index = tx.objectStore(STORE_MANGA_PAGES).index('by_chapterKey');
    const req = index.openCursor(IDBKeyRange.only(chapterKey));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve({ pageNumbers, totalBytes });
        return;
      }
      const page = cursor.value as StoredMangaPage | undefined;
      if (page?.blob && page.blob.size > 0) {
        pageNumbers.add(page.pageNumber);
        totalBytes += page.blob.size;
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error('Failed to scan offline manga pages.'));
  });
}

export async function deletePagesByChapterKey(chapterKey: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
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

export async function saveEpisodeRecord(record: OfflineEpisodeRecord): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_EPISODES, 'readwrite');
  tx.objectStore(STORE_EPISODES).put(record);
  await txDone(tx);
}

export async function saveMangaChapterRecord(record: OfflineMangaChapterRecord): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readwrite');
  tx.objectStore(STORE_MANGA_CHAPTERS).put(record);
  await txDone(tx);
}

export async function upsertDownloadQueueJob(job: PersistedDownloadJob): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readwrite');
  tx.objectStore(STORE_DOWNLOAD_QUEUE).put(job);
  await txDone(tx);
}

export async function getDownloadQueueJob(id: string): Promise<PersistedDownloadJob | null> {
  if (!isIndexedDBAvailable()) return null;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readonly');
  const rec = await reqToPromise(tx.objectStore(STORE_DOWNLOAD_QUEUE).get(id));
  return (rec as PersistedDownloadJob) || null;
}

export async function listDownloadQueueJobs(): Promise<PersistedDownloadJob[]> {
  if (!isIndexedDBAvailable()) return [];
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readonly');
  const all = (await reqToPromise(
    tx.objectStore(STORE_DOWNLOAD_QUEUE).getAll()
  )) as PersistedDownloadJob[];
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function removeDownloadQueueJob(id: string): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readwrite');
  tx.objectStore(STORE_DOWNLOAD_QUEUE).delete(id);
  await txDone(tx);
}

export async function clearDownloadQueueJobs(): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_DOWNLOAD_QUEUE, 'readwrite');
  tx.objectStore(STORE_DOWNLOAD_QUEUE).clear();
  await txDone(tx);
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

/**
 * Measures bytes of in-progress or paused partial segments & manga pages currently
 * stored on disk in IndexedDB without double-counting completed records or loading
 * completed ArrayBuffers into RAM.
 */
export async function measureInProgressOfflineBytes(
  completedEpisodeIds: ReadonlySet<string>,
  completedChapterIds: ReadonlySet<string>
): Promise<{ partialEpisodeBytes: number; partialMangaBytes: number }> {
  if (!isIndexedDBAvailable()) {
    return { partialEpisodeBytes: 0, partialMangaBytes: 0 };
  }
  const db = await openOfflineDb();
  const [segmentEpisodeKeys, pageChapterKeys] = await Promise.all([
    listDistinctIndexKeys(db, STORE_VIDEO_SEGMENTS, 'by_episodeKey'),
    listDistinctIndexKeys(db, STORE_MANGA_PAGES, 'by_chapterKey'),
  ]);

  let partialEpisodeBytes = 0;
  for (const epKey of segmentEpisodeKeys) {
    if (completedEpisodeIds.has(epKey)) continue;
    const summary = await getExistingEpisodeSegmentSummary(epKey).catch(() => null);
    if (summary && summary.totalBytes > 0) {
      partialEpisodeBytes += summary.totalBytes;
    }
  }

  let partialMangaBytes = 0;
  for (const chKey of pageChapterKeys) {
    if (completedChapterIds.has(chKey)) continue;
    const summary = await getExistingMangaPageSummary(chKey).catch(() => null);
    if (summary && summary.totalBytes > 0) {
      partialMangaBytes += summary.totalBytes;
    }
  }

  return { partialEpisodeBytes, partialMangaBytes };
}

