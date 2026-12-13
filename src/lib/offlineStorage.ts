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
  ensureProxiedMediaUrl,
  isMasterHlsPlaylist,
  parseIdbMediaUri,
  parseMasterHlsVariants,
  pickPreferredMasterVariant,
  rewriteMediaPlaylistForOffline,
  unwrapProxyTargetUrl,
} from '../utils/offlineManifestLogic';

import {
  clearAllOfflineCachesAndVault,
  clearDownloadQueueJobs,
  deletePagesByChapterKey,
  deleteSegmentsByEpisodeKey,
  getBgFetchJob,
  getDownloadQueueJob,
  getExistingEpisodeSegmentSummary,
  getExistingMangaPageSummary,
  getMangaPagesByChapterKey,
  getVideoSegmentRecord,
  isIndexedDBAvailable,
  listBgFetchJobs,
  listDownloadQueueJobs,
  measureInProgressOfflineBytes,
  openOfflineDb,
  putMangaPagesBatch,
  putVideoSegmentsBatch,
  readVaultCollection,
  removeBgFetchJob,
  removeDownloadQueueJob,
  removeVaultNovelBook,
  removeVaultRecordById,
  reqToPromise,
  saveBgFetchJob,
  saveEpisodeRecord,
  saveMangaChapterRecord,
  saveNovelChapterRecord,
  STORE_BG_FETCH_JOBS,
  STORE_DOWNLOAD_QUEUE,
  STORE_EPISODES,
  STORE_MANGA_CHAPTERS,
  STORE_MANGA_PAGES,
  STORE_NOVEL_CHAPTERS,
  STORE_VIDEO_SEGMENTS,
  txDone,
  upsertDownloadQueueJob,
  writeVaultCollection,
  type BackgroundFetchJobMeta,
  type BackgroundFetchRequestSlot,
  type OfflineEpisodeRecord,
  type OfflineMangaChapterRecord,
  type OfflineNovelChapterRecord,
  type OfflineSubtitleTrack,
  type PersistedDownloadJob,
  type StoredMangaPage,
  type StoredVideoSegment,
} from './offlineDbCore';
import {
  buildBgFetchId,
  computeResumedProgress,
  filterMissingIndices,
  reconcileCatalogWithVault,
} from '../utils/offlineDownloadResumeLogic';
import {
  computeEtaSeconds,
  computeNetworkFlowProfile,
  resolveNetworkAdaptiveQuality,
  runAdaptiveSegmentPool,
  updateSpeedEwma,
  waitUntilOnline,
} from '../utils/adaptiveNetworkDownloader';
import { fetchWithTimeout, raceTimeout, settleAll } from './portableFetch';

export {
  clearDownloadQueueJobs,
  getBgFetchJob,
  getDownloadQueueJob,
  getExistingEpisodeSegmentSummary,
  isIndexedDBAvailable,
  listBgFetchJobs,
  listDownloadQueueJobs,
  putVideoSegmentsBatch,
  removeBgFetchJob,
  removeDownloadQueueJob,
  upsertDownloadQueueJob,
  type BackgroundFetchJobMeta,
  type OfflineEpisodeRecord,
  type OfflineMangaChapterRecord,
  type OfflineNovelChapterRecord,
  type OfflineSubtitleTrack,
  type PersistedDownloadJob,
  type StoredVideoSegment,
};

export interface OfflineStorageSummary {
  episodeCount: number;
  mangaChapterCount: number;
  novelChapterCount: number;
  episodeBytes: number;
  mangaBytes: number;
  novelBytes: number;
  partialOfflineBytes: number;
  totalOfflineBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
  appCacheBytes: number | null;
  isStoragePersisted: boolean | null;
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      const granted = await raceTimeout(navigator.storage.persist(), 3000, 'persist timeout').catch(
        () => false
      );
      return Boolean(granted);
    }
  } catch {
    // Non-fatal
  }
  return false;
}

export async function cleanupPartialEpisodeSegments(episodeKey: string): Promise<void> {
  await deleteSegmentsByEpisodeKey(episodeKey).catch(() => {});
}

export async function cleanupPartialMangaPages(chapterKey: string): Promise<void> {
  await deletePagesByChapterKey(chapterKey).catch(() => {});
}

export async function getOfflineEpisode(
  animeSlug: string,
  episodeId: string,
  audioTrack?: 'sub' | 'dub'
): Promise<OfflineEpisodeRecord | null> {
  const keysToTry = audioTrack
    ? [
        buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack),
        buildOfflineEpisodeKey(animeSlug, episodeId, 'sub'),
        buildOfflineEpisodeKey(animeSlug, episodeId, 'dub'),
      ]
    : [
        buildOfflineEpisodeKey(animeSlug, episodeId, 'sub'),
        buildOfflineEpisodeKey(animeSlug, episodeId, 'dub'),
      ];

  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_EPISODES, 'readonly');
      const store = tx.objectStore(STORE_EPISODES);
      for (const k of keysToTry) {
        const rec = await reqToPromise(store.get(k));
        if (rec) return rec as OfflineEpisodeRecord;
      }
    } catch {
      // Fallback to Crash-Proof Vault below
    }
  }

  const vaultEpisodes = await readVaultCollection<OfflineEpisodeRecord>('episodes');
  for (const k of keysToTry) {
    const match = vaultEpisodes.find((e) => e.id === k);
    if (match) return match;
  }
  return null;
}

export async function listOfflineEpisodes(): Promise<OfflineEpisodeRecord[]> {
  let idbEpisodes: OfflineEpisodeRecord[] = [];
  let idbReadable = false;

  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_EPISODES, 'readonly');
      idbEpisodes = (await reqToPromise(
        tx.objectStore(STORE_EPISODES).getAll()
      )) as OfflineEpisodeRecord[];
      idbReadable = true;
    } catch {
      idbEpisodes = [];
    }
  }

  const vaultEpisodes = await readVaultCollection<OfflineEpisodeRecord>('episodes');
  const { merged, missingFromIdb, missingFromVault } = reconcileCatalogWithVault(
    idbEpisodes,
    vaultEpisodes
  );

  let dirtyVault = missingFromVault.length > 0;
  const verifiedList: OfflineEpisodeRecord[] = [];
  const healedForIdb: OfflineEpisodeRecord[] = [];

  for (const ep of merged) {
    if (!missingFromIdb.some((m) => m.id === ep.id)) {
      verifiedList.push(ep);
      continue;
    }
    const segSummary = await getExistingEpisodeSegmentSummary(ep.id).catch(() => null);
    if (segSummary && segSummary.totalBytes > 0) {
      verifiedList.push(ep);
      healedForIdb.push(ep);
    } else {
      dirtyVault = true;
    }
  }

  if (idbReadable && healedForIdb.length > 0) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_EPISODES, 'readwrite');
      const store = tx.objectStore(STORE_EPISODES);
      for (const ep of healedForIdb) {
        store.put(ep);
      }
      await txDone(tx);
    } catch {
      // Non-fatal: returned list is still complete
    }
  }

  if (dirtyVault) {
    void writeVaultCollection('episodes', verifiedList);
  }

  return verifiedList.sort((a, b) => b.downloadedAt - a.downloadedAt);
}

export async function deleteOfflineEpisode(episodeKey: string): Promise<void> {
  await removeVaultRecordById('episodes', episodeKey);
  await deleteSegmentsByEpisodeKey(episodeKey);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_EPISODES, 'readwrite');
    tx.objectStore(STORE_EPISODES).delete(episodeKey);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function getOfflineVideoSegment(
  episodeKey: string,
  kind: 'seg' | 'key' | 'map' | 'direct',
  index = 0
): Promise<StoredVideoSegment | null> {
  return getVideoSegmentRecord(episodeKey, kind, index);
}

export interface EpisodeTransferAssetDescriptor {
  kind: 'seg' | 'key' | 'map' | 'direct';
  index: number;
}

export async function listEpisodeAssetDescriptors(
  episodeKey: string
): Promise<{ descriptors: EpisodeTransferAssetDescriptor[]; totalBytes: number }> {
  const summary = await getExistingEpisodeSegmentSummary(episodeKey);
  const descriptors: EpisodeTransferAssetDescriptor[] = [];

  const keys = Array.from(summary.keyIndices).sort((a, b) => a - b);
  for (const idx of keys) descriptors.push({ kind: 'key', index: idx });

  const maps = Array.from(summary.mapIndices).sort((a, b) => a - b);
  for (const idx of maps) descriptors.push({ kind: 'map', index: idx });

  if (summary.hasDirect) {
    descriptors.push({ kind: 'direct', index: 0 });
  }

  const segs = Array.from(summary.segIndices).sort((a, b) => a - b);
  for (const idx of segs) descriptors.push({ kind: 'seg', index: idx });

  return { descriptors, totalBytes: summary.totalBytes };
}

export async function saveReceivedOfflineEpisode(
  episode: OfflineEpisodeRecord
): Promise<void> {
  await requestPersistentStorage();
  await saveEpisodeRecord({
    ...episode,
    downloadedAt: Date.now(),
    status: 'complete',
  });
}

export async function getOfflineMangaChapter(
  mangaSlug: string,
  chapterId: string
): Promise<OfflineMangaChapterRecord | null> {
  const key = buildOfflineChapterKey(mangaSlug, chapterId);
  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readonly');
      const record = await reqToPromise(tx.objectStore(STORE_MANGA_CHAPTERS).get(key));
      if (record) return record as OfflineMangaChapterRecord;
    } catch {
      // Fallback to Vault
    }
  }
  const vaultChapters = await readVaultCollection<OfflineMangaChapterRecord>('manga');
  return vaultChapters.find((c) => c.id === key) || null;
}

export async function getOfflineMangaChapterPages(
  mangaSlug: string,
  chapterId: string
): Promise<{ chapter: OfflineMangaChapterRecord; pages: Array<{ pageNumber: number; blob: Blob }> } | null> {
  const chapter = await getOfflineMangaChapter(mangaSlug, chapterId);
  if (!chapter) return null;

  const stored = await getMangaPagesByChapterKey(chapter.id);
  if (stored.length === 0) return null;
  return {
    chapter,
    pages: stored.map((p) => ({ pageNumber: p.pageNumber, blob: p.blob })),
  };
}

export async function listOfflineMangaChapters(): Promise<OfflineMangaChapterRecord[]> {
  let idbChapters: OfflineMangaChapterRecord[] = [];
  let idbReadable = false;

  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readonly');
      idbChapters = (await reqToPromise(
        tx.objectStore(STORE_MANGA_CHAPTERS).getAll()
      )) as OfflineMangaChapterRecord[];
      idbReadable = true;
    } catch {
      idbChapters = [];
    }
  }

  const vaultChapters = await readVaultCollection<OfflineMangaChapterRecord>('manga');
  const { merged, missingFromIdb, missingFromVault } = reconcileCatalogWithVault(
    idbChapters,
    vaultChapters
  );

  let dirtyVault = missingFromVault.length > 0;
  const verifiedList: OfflineMangaChapterRecord[] = [];
  const healedForIdb: OfflineMangaChapterRecord[] = [];

  for (const ch of merged) {
    if (!missingFromIdb.some((m) => m.id === ch.id)) {
      verifiedList.push(ch);
      continue;
    }
    const pageSummary = await getExistingMangaPageSummary(ch.id).catch(() => null);
    if (pageSummary && pageSummary.totalBytes > 0) {
      verifiedList.push(ch);
      healedForIdb.push(ch);
    } else {
      dirtyVault = true;
    }
  }

  if (idbReadable && healedForIdb.length > 0) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readwrite');
      const store = tx.objectStore(STORE_MANGA_CHAPTERS);
      for (const ch of healedForIdb) {
        store.put(ch);
      }
      await txDone(tx);
    } catch {
      // Non-fatal
    }
  }

  if (dirtyVault) {
    void writeVaultCollection('manga', verifiedList);
  }

  return verifiedList.sort((a, b) => b.downloadedAt - a.downloadedAt);
}

export async function deleteOfflineMangaChapter(chapterKey: string): Promise<void> {
  await removeVaultRecordById('manga', chapterKey);
  await deletePagesByChapterKey(chapterKey);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MANGA_CHAPTERS, 'readwrite');
    tx.objectStore(STORE_MANGA_CHAPTERS).delete(chapterKey);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function getOfflineNovelChapter(
  novelSlug: string,
  chapterId: string
): Promise<OfflineNovelChapterRecord | null> {
  const key = buildOfflineNovelChapterKey(novelSlug, chapterId);
  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readonly');
      const record = await reqToPromise(tx.objectStore(STORE_NOVEL_CHAPTERS).get(key));
      if (record) return record as OfflineNovelChapterRecord;
    } catch {
      // Fallback to Vault
    }
  }
  const vaultNovels = await readVaultCollection<OfflineNovelChapterRecord>('novels');
  return vaultNovels.find((n) => n.id === key) || null;
}

export async function listOfflineNovelChapters(): Promise<OfflineNovelChapterRecord[]> {
  let idbNovels: OfflineNovelChapterRecord[] = [];
  let idbReadable = false;

  if (isIndexedDBAvailable()) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readonly');
      idbNovels = (await reqToPromise(
        tx.objectStore(STORE_NOVEL_CHAPTERS).getAll()
      )) as OfflineNovelChapterRecord[];
      idbReadable = true;
    } catch {
      idbNovels = [];
    }
  }

  const vaultNovels = await readVaultCollection<OfflineNovelChapterRecord>('novels');
  const { merged, missingFromIdb, missingFromVault } = reconcileCatalogWithVault(
    idbNovels,
    vaultNovels
  );

  if (idbReadable && missingFromIdb.length > 0) {
    try {
      const db = await openOfflineDb();
      const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readwrite');
      const store = tx.objectStore(STORE_NOVEL_CHAPTERS);
      for (const n of missingFromIdb) {
        store.put(n);
      }
      await txDone(tx);
    } catch {
      // Non-fatal
    }
  }

  if (missingFromVault.length > 0) {
    void writeVaultCollection('novels', merged);
  }

  return merged;
}

export async function deleteOfflineNovelChapter(novelChapterKey: string): Promise<void> {
  await removeVaultRecordById('novels', novelChapterKey);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readwrite');
    tx.objectStore(STORE_NOVEL_CHAPTERS).delete(novelChapterKey);
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function deleteOfflineNovelBook(novelSlug: string): Promise<void> {
  await removeVaultNovelBook(novelSlug);
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_NOVEL_CHAPTERS, 'readwrite');
    const index = tx.objectStore(STORE_NOVEL_CHAPTERS).index('by_novel');
    const keys = await reqToPromise(index.getAllKeys(IDBKeyRange.only(novelSlug)));
    const store = tx.objectStore(STORE_NOVEL_CHAPTERS);
    for (const key of keys) {
      store.delete(key);
    }
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function clearAllOfflineMedia(): Promise<void> {
  await clearAllOfflineCachesAndVault();
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(
      [
        STORE_EPISODES,
        STORE_VIDEO_SEGMENTS,
        STORE_MANGA_CHAPTERS,
        STORE_MANGA_PAGES,
        STORE_NOVEL_CHAPTERS,
        STORE_DOWNLOAD_QUEUE,
        STORE_BG_FETCH_JOBS,
      ],
      'readwrite'
    );
    tx.objectStore(STORE_EPISODES).clear();
    tx.objectStore(STORE_VIDEO_SEGMENTS).clear();
    tx.objectStore(STORE_MANGA_CHAPTERS).clear();
    tx.objectStore(STORE_MANGA_PAGES).clear();
    tx.objectStore(STORE_NOVEL_CHAPTERS).clear();
    tx.objectStore(STORE_DOWNLOAD_QUEUE).clear();
    tx.objectStore(STORE_BG_FETCH_JOBS).clear();
    await txDone(tx);
  } catch {
    // Non-fatal
  }
}

export async function getOfflineStorageSummary(): Promise<OfflineStorageSummary> {
  const [episodes, chapters, novelChapters] = await Promise.all([
    listOfflineEpisodes().catch(() => [] as OfflineEpisodeRecord[]),
    listOfflineMangaChapters().catch(() => [] as OfflineMangaChapterRecord[]),
    listOfflineNovelChapters().catch(() => [] as OfflineNovelChapterRecord[]),
  ]);

  const completedEpIds = new Set(episodes.map((e) => e.id));
  const completedChIds = new Set(chapters.map((c) => c.id));
  const { partialEpisodeBytes, partialMangaBytes } = await measureInProgressOfflineBytes(
    completedEpIds,
    completedChIds
  ).catch(() => ({ partialEpisodeBytes: 0, partialMangaBytes: 0 }));

  const episodeBytes = episodes.reduce((acc, e) => acc + (e.totalBytes || 0), 0);
  const mangaBytes = chapters.reduce((acc, c) => acc + (c.totalBytes || 0), 0);
  const novelBytes = novelChapters.reduce((acc, n) => acc + (n.totalBytes || 0), 0);
  const partialOfflineBytes = partialEpisodeBytes + partialMangaBytes;
  const totalOfflineBytes = episodeBytes + mangaBytes + novelBytes + partialOfflineBytes;

  let browserUsageBytes: number | null = null;
  let browserQuotaBytes: number | null = null;
  let appCacheBytes: number | null = null;
  let isStoragePersisted: boolean | null = null;

  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = (await navigator.storage.estimate()) as StorageEstimate & {
        usageDetails?: { indexedDB?: number; caches?: number };
      };
      if (typeof est.quota === 'number' && Number.isFinite(est.quota)) {
        browserQuotaBytes = est.quota;
      }
      if (typeof est.usageDetails?.caches === 'number' && Number.isFinite(est.usageDetails.caches)) {
        appCacheBytes = est.usageDetails.caches;
      }
      const rawUsage =
        typeof est.usage === 'number' && Number.isFinite(est.usage) ? est.usage : null;
      const idbDetail =
        typeof est.usageDetails?.indexedDB === 'number' && Number.isFinite(est.usageDetails.indexedDB)
          ? est.usageDetails.indexedDB
          : 0;
      const measuredFloor = Math.max(
        totalOfflineBytes + (appCacheBytes ?? 0),
        idbDetail + (appCacheBytes ?? 0)
      );
      if (rawUsage !== null || measuredFloor > 0) {
        browserUsageBytes = Math.max(rawUsage ?? 0, measuredFloor);
      }
    }
    if (typeof navigator !== 'undefined' && navigator.storage?.persisted) {
      isStoragePersisted = await navigator.storage.persisted().catch(() => null);
    }
  } catch {
    if (totalOfflineBytes > 0) {
      browserUsageBytes = totalOfflineBytes;
    }
  }

  return {
    episodeCount: episodes.length,
    mangaChapterCount: chapters.length,
    novelChapterCount: novelChapters.length,
    episodeBytes,
    mangaBytes,
    novelBytes,
    partialOfflineBytes,
    totalOfflineBytes,
    browserUsageBytes,
    browserQuotaBytes,
    appCacheBytes,
    isStoragePersisted,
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
  speedBytesPerSec?: number;
  etaSeconds?: number;
  networkLabel?: string;
}

export interface SaveOfflineEpisodeParams {
  animeId: string;
  animeSlug: string;
  animeTitle: string;
  anilistId?: number;
  posterImage: string;
  episodeId: string;
  seasonNumber: number;
  streamSeasonNumber?: number;
  episodeNumber: number;
  episodeTitle: string;
  durationSeconds?: number;
  estimatedTotalBytes?: number;
  audioTrack?: 'sub' | 'dub';
  quality?: string;
  initialSpeedBytesPerSec?: number;
  getSegmentConcurrencyCap?: () => number | undefined;
  signal?: AbortSignal;
  onProgress?: (
    percent: number,
    phase: 'preparing' | 'downloading' | 'saving',
    details?: OfflineDownloadProgressDetails
  ) => void;
}

interface ResolvedEpisodeStreamPlan {
  isHls: boolean;
  entryUrl: string;
  resolvedQuality: string;
  subtitles: Array<{ lang: string; url: string }>;
  manifestText?: string;
  keyUrls: string[];
  mapUrls: string[];
  segmentUrls: string[];
}

async function resolveEpisodeStreamPlan(
  params: Pick<
    SaveOfflineEpisodeParams,
    | 'animeTitle'
    | 'animeSlug'
    | 'anilistId'
    | 'seasonNumber'
    | 'streamSeasonNumber'
    | 'episodeNumber'
    | 'audioTrack'
    | 'quality'
    | 'signal'
  >
): Promise<ResolvedEpisodeStreamPlan> {
  const {
    animeTitle,
    animeSlug,
    anilistId,
    seasonNumber,
    streamSeasonNumber,
    episodeNumber,
    audioTrack = 'sub',
    quality = '720p',
    signal,
  } = params;
  const apiSeason = streamSeasonNumber ?? seasonNumber;

  const fetchStreamFromApi = async (excludeProviders: string[]): Promise<StreamApiResponse | null> => {
    const search = new URLSearchParams({
      title: animeTitle,
      season: String(apiSeason),
      episode: String(episodeNumber),
      audio: audioTrack,
    });
    if (anilistId) search.set('anilistId', String(anilistId));
    if (excludeProviders.length > 0) search.set('exclude', excludeProviders.join(','));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const streamRes = await fetchWithTimeout(`/api/stream?${search.toString()}`, {
          signal,
          timeoutMs: 32_000,
        });
        const parsed = (await streamRes.json()) as StreamApiResponse;
        if (streamRes.ok && parsed.sources?.length) {
          return parsed;
        }
        if (streamRes.status === 400) {
          break;
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }
    return null;
  };

  const buildHlsPlanFromText = async (
    initialManifestText: string,
    initialBaseUrl: string,
    referer: string,
    sourceQuality: string,
    entryUrl: string,
    subtitles: Array<{ lang: string; url: string }>
  ): Promise<ResolvedEpisodeStreamPlan> => {
    const effectiveQuality = resolveNetworkAdaptiveQuality(quality);
    let mediaManifestText = initialManifestText;
    let mediaBaseUrl = unwrapProxyTargetUrl(initialBaseUrl);
    let resolvedQuality = sourceQuality || effectiveQuality;

    if (isMasterHlsPlaylist(mediaManifestText)) {
      const variants = parseMasterHlsVariants(mediaManifestText, mediaBaseUrl);
      const picked = pickPreferredMasterVariant(variants, effectiveQuality);
      if (!picked) {
        throw new Error('No playable stream quality found for offline download.');
      }
      if (picked.height > 0) {
        resolvedQuality = `${picked.height}p`;
      }
      mediaBaseUrl = unwrapProxyTargetUrl(picked.url);
      const variantProxyUrl = ensureProxiedMediaUrl(picked.url, referer);
      const variantRes = await fetchWithTimeout(variantProxyUrl, { signal, timeoutMs: 16_000 });
      if (!variantRes.ok) throw new Error('Unable to load episode stream variant.');
      mediaManifestText = await variantRes.text();
    }

    const extracted = rewriteMediaPlaylistForOffline(mediaManifestText, mediaBaseUrl);
    if (extracted.segmentUrls.length === 0) {
      throw new Error('No video segments found in episode stream.');
    }

    return {
      isHls: true,
      entryUrl,
      resolvedQuality,
      subtitles,
      manifestText: extracted.offlineManifest,
      keyUrls: extracted.keyUrls.map((u) => ensureProxiedMediaUrl(u, referer)),
      mapUrls: extracted.mapUrls.map((u) => ensureProxiedMediaUrl(u, referer)),
      segmentUrls: extracted.segmentUrls.map((u) => ensureProxiedMediaUrl(u, referer)),
    };
  };

  const buildPlanForSingleSource = async (
    source: { url: string; quality?: string; isM3U8?: boolean },
    referer: string,
    subtitles: Array<{ lang: string; url: string }>
  ): Promise<ResolvedEpisodeStreamPlan> => {
    const effectiveQuality = resolveNetworkAdaptiveQuality(quality);
    const entryUrl = buildProxiedMediaUrl(source.url, referer);
    const isHls = Boolean(source.isM3U8 || source.url.includes('.m3u8'));

    if (!isHls) {
      return {
        isHls: false,
        entryUrl,
        resolvedQuality: source.quality || effectiveQuality,
        subtitles,
        keyUrls: [],
        mapUrls: [],
        segmentUrls: [],
      };
    }

    const entryRes = await fetchWithTimeout(entryUrl, { signal, timeoutMs: 16_000 });
    if (!entryRes.ok) throw new Error('Unable to load episode playlist for offline caching.');
    const entryManifestText = await entryRes.text();
    return buildHlsPlanFromText(
      entryManifestText,
      source.url,
      referer,
      source.quality || effectiveQuality,
      entryUrl,
      subtitles
    );
  };

  const buildPlanFromStreamData = async (
    streamData: StreamApiResponse
  ): Promise<ResolvedEpisodeStreamPlan> => {
    const sources = streamData.sources || [];
    const referer = streamData.headers?.Referer || '';
    const subtitles = (streamData.subtitles || []).slice(0, 4).map((sub) => ({
      lang: sub.lang,
      url: buildProxiedMediaUrl(sub.url, referer),
    }));

    let lastSourceErr: unknown = null;
    for (const source of sources) {
      try {
        return await buildPlanForSingleSource(source, referer, subtitles);
      } catch (err) {
        if (signal?.aborted) throw err;
        lastSourceErr = err;
      }
    }
    throw lastSourceErr instanceof Error
      ? lastSourceErr
      : new Error('Unable to load episode playlist for offline caching.');
  };

  const excludedProviders: string[] = [];
  let lastPlaylistError: unknown = null;

  for (let providerTry = 0; providerTry < 6; providerTry += 1) {
    const streamData = await fetchStreamFromApi(excludedProviders);
    if (!streamData?.sources?.length) {
      break;
    }
    try {
      return await buildPlanFromStreamData(streamData);
    } catch (err) {
      if (signal?.aborted) throw err;
      lastPlaylistError = err;
      const usedProvider = (streamData as StreamApiResponse & { providerUsed?: string }).providerUsed;
      if (usedProvider && !excludedProviders.includes(usedProvider)) {
        excludedProviders.push(usedProvider);
      } else {
        break;
      }
    }
  }

  const resolveSearch = new URLSearchParams({
    slug: animeSlug,
    season: String(apiSeason),
    episode: String(episodeNumber),
    audio: audioTrack,
  });
  if (anilistId) resolveSearch.set('anilistId', String(anilistId));
  const fallbackRes = await fetchWithTimeout(`/api/stream/resolve?${resolveSearch.toString()}`, {
    signal,
    timeoutMs: 14_000,
  });
  const fallbackParsed = (await fallbackRes.json()) as StreamApiResponse;
  if (fallbackRes.ok && fallbackParsed.sources?.length) {
    return buildPlanFromStreamData(fallbackParsed);
  }

  if (lastPlaylistError instanceof Error) {
    throw lastPlaylistError;
  }
  throw new Error('This episode is temporarily unavailable for offline download.');
}

interface BackgroundFetchManagerLike {
  fetch: (
    id: string,
    requests: string[],
    options?: {
      title?: string;
      icons?: Array<{ src: string; sizes?: string; type?: string }>;
      downloadTotal?: number;
    }
  ) => Promise<BackgroundFetchRegistrationLike>;
  get: (id: string) => Promise<BackgroundFetchRegistrationLike | undefined>;
  getIds: () => Promise<string[]>;
}

export interface BackgroundFetchRegistrationLike extends EventTarget {
  id: string;
  downloaded: number;
  downloadTotal: number;
  result: '' | 'success' | 'failure';
  failureReason: string;
  abort: () => Promise<boolean>;
}

async function getBackgroundFetchManager(): Promise<BackgroundFetchManagerLike | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  if (!('BackgroundFetchManager' in window)) return null;
  // Cross-origin embedded iframes cannot usually elevate OS BackgroundFetch notifications
  if (window.top !== window.self) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    const manager = (reg as ServiceWorkerRegistration & { backgroundFetch?: BackgroundFetchManagerLike })
      .backgroundFetch;
    return manager || null;
  } catch {
    return null;
  }
}

export async function getActiveBackgroundFetchRegistration(
  bgFetchId: string
): Promise<BackgroundFetchRegistrationLike | null> {
  const manager = await getBackgroundFetchManager();
  if (!manager) return null;
  try {
    return (await manager.get(bgFetchId)) || null;
  } catch {
    return null;
  }
}

export async function cancelBackgroundFetchById(bgFetchId?: string): Promise<void> {
  if (!bgFetchId) return;
  const reg = await getActiveBackgroundFetchRegistration(bgFetchId);
  if (reg) {
    await reg.abort().catch(() => {});
  }
  await removeBgFetchJob(bgFetchId).catch(() => {});
}

/**
 * Nudges the Service Worker (plus Background Sync API where available) so pending
 * or interrupted downloads keep running in the background even if the user leaves
 * or clears the Sora app window.
 */
export async function triggerServiceWorkerDownloadPump(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage({ type: 'SW_PUMP_DOWNLOADS' });
  } catch {
    // Non-fatal
  }
  try {
    const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    };
    reg.active?.postMessage({ type: 'SW_PUMP_DOWNLOADS' });
    if (reg.sync) {
      await reg.sync.register('sora-resume-downloads').catch(() => {});
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Hands an episode download directly to the OS/browser Background Fetch manager so it
 * continues downloading even when the user switches apps, locks the screen, or leaves Sora.
 * Returns the bgFetchId if handed off, or null if unsupported/declined so in-app resume runs.
 */
export async function tryStartEpisodeBackgroundFetch(
  params: Omit<SaveOfflineEpisodeParams, 'onProgress'> & { queueJobId: string }
): Promise<{
  bgFetchId: string;
  totalSegments: number;
  quality: string;
  estimatedTotalBytes?: number;
} | null> {
  const manager = await getBackgroundFetchManager();
  if (!manager) return null;

  await requestPersistentStorage();
  const audioTrack = params.audioTrack || 'sub';
  const episodeKey = buildOfflineEpisodeKey(params.animeSlug, params.episodeId, audioTrack);
  const bgFetchId = buildBgFetchId('episode', episodeKey);

  // If already registered in the browser, reuse it
  const existingReg = await manager.get(bgFetchId).catch(() => undefined);
  if (existingReg && existingReg.result === '') {
    const existingMeta = await getBgFetchJob(bgFetchId).catch(() => null);
    if (existingMeta) {
      const segCount = existingMeta.slots.filter((s) => s.slotType === 'seg' || s.slotType === 'direct').length;
      return {
        bgFetchId,
        totalSegments: Math.max(1, segCount),
        quality: existingMeta.resolvedQuality || params.quality || '720p',
        estimatedTotalBytes: existingReg.downloadTotal || params.estimatedTotalBytes,
      };
    }
  }

  const plan = await resolveEpisodeStreamPlan(params);
  const existingSummary = await getExistingEpisodeSegmentSummary(episodeKey);

  const slots: BackgroundFetchRequestSlot[] = [];
  plan.subtitles.forEach((sub, idx) => {
    slots.push({ url: sub.url, slotType: 'subtitle', index: idx, lang: sub.lang });
  });

  if (!plan.isHls) {
    slots.push({ url: plan.entryUrl, slotType: 'direct', index: 0 });
  } else {
    plan.keyUrls.forEach((url, idx) => {
      if (!existingSummary.keyIndices.has(idx)) {
        slots.push({ url, slotType: 'key', index: idx });
      }
    });
    plan.mapUrls.forEach((url, idx) => {
      if (!existingSummary.mapIndices.has(idx)) {
        slots.push({ url, slotType: 'map', index: idx });
      }
    });
    plan.segmentUrls.forEach((url, idx) => {
      if (!existingSummary.segIndices.has(idx)) {
        slots.push({ url, slotType: 'seg', index: idx });
      }
    });
  }

  // If all segments are already cached locally in IndexedDB, let local saver finalize immediately
  if (slots.filter((s) => s.slotType !== 'subtitle').length === 0) {
    return null;
  }

  const meta: BackgroundFetchJobMeta = {
    bgFetchId,
    queueJobId: params.queueJobId,
    kind: 'episode',
    targetKey: episodeKey,
    isHls: plan.isHls,
    manifestText: plan.manifestText,
    resolvedQuality: plan.resolvedQuality,
    episodeBase: {
      animeId: params.animeId,
      animeSlug: params.animeSlug,
      animeTitle: params.animeTitle,
      posterImage: params.posterImage,
      episodeId: params.episodeId,
      seasonNumber: params.seasonNumber,
      episodeNumber: params.episodeNumber,
      episodeTitle: params.episodeTitle,
      audioTrack,
    },
    slots,
    createdAt: Date.now(),
  };

  await saveBgFetchJob(meta);

  const urls = slots.map((s) => s.url);
  const downloadTotal =
    params.estimatedTotalBytes && params.estimatedTotalBytes > 0
      ? Math.round(params.estimatedTotalBytes)
      : undefined;

  try {
    await manager.fetch(bgFetchId, urls, {
      title: `${params.animeTitle} · Ep ${params.episodeNumber}`,
      icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      ...(downloadTotal ? { downloadTotal } : {}),
    });
    return {
      bgFetchId,
      totalSegments: plan.isHls ? plan.segmentUrls.length : 1,
      quality: plan.resolvedQuality,
      estimatedTotalBytes: downloadTotal,
    };
  } catch {
    // Retry without icons if an environment blocks manifest/icon fetch during BackgroundFetch start
    try {
      await manager.fetch(bgFetchId, urls, {
        title: `${params.animeTitle} · Ep ${params.episodeNumber}`,
        ...(downloadTotal ? { downloadTotal } : {}),
      });
      return {
        bgFetchId,
        totalSegments: plan.isHls ? plan.segmentUrls.length : 1,
        quality: plan.resolvedQuality,
        estimatedTotalBytes: downloadTotal,
      };
    } catch {
      await removeBgFetchJob(bgFetchId).catch(() => {});
      return null;
    }
  }
}

/**
 * Downloads an anime episode's HLS video segments (or direct MP4) + subtitles directly into
 * browser-local IndexedDB for full offline playback inside Sora. Resumes automatically from
 * already-cached segments in IndexedDB when interrupted.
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
    streamSeasonNumber,
    episodeNumber,
    episodeTitle,
    audioTrack = 'sub',
    quality = '720p',
    signal,
    onProgress,
  } = params;

  await requestPersistentStorage();
  const episodeKey = buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack);

  onProgress?.(0, 'preparing');

  const plan = await resolveEpisodeStreamPlan({
    animeTitle,
    animeSlug,
    anilistId,
    seasonNumber,
    streamSeasonNumber,
    episodeNumber,
    audioTrack,
    quality,
    signal,
  });

  // Start subtitle downloads in background (capped at 2.5s timeout each) so they never block video start
  const subtitlesPromise: Promise<OfflineSubtitleTrack[]> =
    plan.subtitles.length > 0
      ? settleAll(
          plan.subtitles.map(async (sub) => {
            const r = await fetchWithTimeout(sub.url, { signal, timeoutMs: 2500 });
            if (!r.ok) return null;
            const vttText = await r.text();
            if (!vttText.trim()) return null;
            return { lang: sub.lang, vttText };
          })
        ).then((subResults) =>
          subResults
            .filter(
              (item): item is { status: 'fulfilled'; value: OfflineSubtitleTrack } =>
                item.status === 'fulfilled' && Boolean(item.value)
            )
            .map((item) => item.value)
        )
      : Promise.resolve([]);

  let activePlan = plan;

  if (!activePlan.isHls) {
    await waitUntilOnline(signal);
    const initialProfile = computeNetworkFlowProfile();
    onProgress?.(0, 'downloading', { networkLabel: initialProfile.label });
    const mediaRes = await fetchWithTimeout(activePlan.entryUrl, { signal, timeoutMs: 25_000 });
    if (!mediaRes.ok) throw new Error('Unable to download episode video.');

    const contentLength = Number(mediaRes.headers.get('content-length') || 0);
    const mimeType = mediaRes.headers.get('content-type') || 'video/mp4';

    // Handle disguised HLS playlists served without .m3u8 extension or isM3U8 flag
    if (mimeType.toLowerCase().includes('mpegurl')) {
      const playlistText = await mediaRes.text();
      let mediaText = playlistText;
      let baseUrl = unwrapProxyTargetUrl(activePlan.entryUrl);
      let resolvedQual = activePlan.resolvedQuality;
      if (isMasterHlsPlaylist(mediaText)) {
        const variants = parseMasterHlsVariants(mediaText, baseUrl);
        const picked = pickPreferredMasterVariant(variants, resolvedQual);
        if (!picked) throw new Error('No playable stream quality found for offline download.');
        if (picked.height > 0) resolvedQual = `${picked.height}p`;
        baseUrl = unwrapProxyTargetUrl(picked.url);
        const varRes = await fetchWithTimeout(ensureProxiedMediaUrl(picked.url), {
          signal,
          timeoutMs: 16_000,
        });
        if (!varRes.ok) throw new Error('Unable to load episode stream variant.');
        mediaText = await varRes.text();
      }
      const extracted = rewriteMediaPlaylistForOffline(mediaText, baseUrl);
      if (extracted.segmentUrls.length === 0) {
        throw new Error('No video segments found in episode stream.');
      }
      activePlan = {
        ...activePlan,
        isHls: true,
        resolvedQuality: resolvedQual,
        manifestText: extracted.offlineManifest,
        keyUrls: extracted.keyUrls.map((u) => ensureProxiedMediaUrl(u)),
        mapUrls: extracted.mapUrls.map((u) => ensureProxiedMediaUrl(u)),
        segmentUrls: extracted.segmentUrls.map((u) => ensureProxiedMediaUrl(u)),
      };
    }

    if (!activePlan.isHls) {
      const reader = mediaRes.body?.getReader();

    let fullBuffer: ArrayBuffer;
    let speedEwma = 0;
    if (!reader) {
      const fetchStartedAt = Date.now();
      fullBuffer = await mediaRes.arrayBuffer();
      speedEwma = updateSpeedEwma(0, fullBuffer.byteLength, Date.now() - fetchStartedAt);
    } else {
      const chunks: Uint8Array[] = [];
      let received = 0;
      let chunkWindowBytes = 0;
      let chunkWindowStart = Date.now();
      let lastEmitAt = 0;
      while (true) {
        await waitUntilOnline(signal);
        const { done, value } = await reader.read();
        if (done) break;
        if (signal?.aborted) throw new Error('Download cancelled.');
        if (value) {
          chunks.push(value);
          received += value.byteLength;
          chunkWindowBytes += value.byteLength;
          const now = Date.now();
          if (now - chunkWindowStart >= 220) {
            speedEwma = updateSpeedEwma(speedEwma, chunkWindowBytes, now - chunkWindowStart);
            chunkWindowBytes = 0;
            chunkWindowStart = now;
          }
          if (now - lastEmitAt >= 160) {
            lastEmitAt = now;
            const liveSpeed =
              speedEwma > 0
                ? speedEwma
                : updateSpeedEwma(0, chunkWindowBytes, now - chunkWindowStart);
            const flowProfile = computeNetworkFlowProfile({ observedBytesPerSec: liveSpeed });
            if (contentLength > 0) {
              const pct = Math.min(97, Math.max(0, Math.round((received / contentLength) * 97)));
              onProgress?.(pct, 'downloading', {
                receivedBytes: received,
                estimatedTotalBytes: contentLength,
                completedSegments: 0,
                totalSegments: 1,
                speedBytesPerSec: liveSpeed,
                etaSeconds: computeEtaSeconds(contentLength - received, liveSpeed),
                networkLabel: flowProfile.label,
              });
            } else {
              const approxTotal = params.estimatedTotalBytes || 85 * 1024 * 1024;
              const pct = Math.min(92, Math.max(0, Math.round((received / approxTotal) * 92)));
              onProgress?.(pct, 'downloading', {
                receivedBytes: received,
                completedSegments: 0,
                totalSegments: 1,
                speedBytesPerSec: liveSpeed,
                networkLabel: flowProfile.label,
              });
            }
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
      speedBytesPerSec: speedEwma || undefined,
      etaSeconds: 1,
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
      quality: activePlan.resolvedQuality,
      isHls: false,
      directMimeType: mimeType,
      segmentCount: 1,
      subtitles: await subtitlesPromise.catch(() => []),
      totalBytes: fullBuffer.byteLength,
      downloadedAt: Date.now(),
      status: 'complete',
    };

    await saveEpisodeRecord(record);
    onProgress?.(100, 'saving');
    return record;
    }
  }

  // HLS stream: inspect existing cached segments first so progress starts accurately at 0% (or resumed %)
  const totalSegments = activePlan.segmentUrls.length;
  const existingSummary = await getExistingEpisodeSegmentSummary(episodeKey);
  let totalBytes = existingSummary.totalBytes;

  // 1) Cache missing AES-128 keys (if encrypted)
  const missingKeyIndices = filterMissingIndices(activePlan.keyUrls.length, existingSummary.keyIndices);
  if (missingKeyIndices.length > 0) {
    const keyRecords: StoredVideoSegment[] = [];
    for (const i of missingKeyIndices) {
      const keyRes = await fetchWithTimeout(activePlan.keyUrls[i], { signal, timeoutMs: 10_000 });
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

  // 2) Cache missing #EXT-X-MAP init segments (if fMP4 HLS)
  const missingMapIndices = filterMissingIndices(activePlan.mapUrls.length, existingSummary.mapIndices);
  if (missingMapIndices.length > 0) {
    const mapRecords: StoredVideoSegment[] = [];
    for (const i of missingMapIndices) {
      const mapRes = await fetchWithTimeout(activePlan.mapUrls[i], { signal, timeoutMs: 10_000 });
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

  // 3) Download & store missing video segments via dynamic network-adaptive worker pool
  const missingSegIndices = filterMissingIndices(totalSegments, existingSummary.segIndices);
  let completedSegments = totalSegments - missingSegIndices.length;

  const initialResumed = computeResumedProgress(completedSegments, totalSegments, totalBytes);
  onProgress?.(initialResumed.progress, 'downloading', {
    receivedBytes: totalBytes,
    estimatedTotalBytes: initialResumed.estimatedTotalBytes || params.estimatedTotalBytes,
    completedSegments,
    totalSegments,
    networkLabel: computeNetworkFlowProfile().label,
  });

  const initialCompleted = completedSegments;
  const initialExistingBytes = totalBytes;
  let lastEmitAt = 0;

  const poolResult = await runAdaptiveSegmentPool<StoredVideoSegment>({
    indices: missingSegIndices,
    initialSpeedBytesPerSec: params.initialSpeedBytesPerSec,
    getDynamicConcurrencyCap: params.getSegmentConcurrencyCap,
    signal,
    fetchItem: async (segIndex, segSignal) => {
      const segUrl = activePlan.segmentUrls[segIndex];
      const segRes = await fetchWithTimeout(segUrl, { signal: segSignal, timeoutMs: 15_000 });
      if (!segRes.ok) throw new Error(`Segment ${segIndex} returned ${segRes.status}`);
      const buf = await segRes.arrayBuffer();
      return {
        item: {
          key: buildSegmentStorageKey(episodeKey, 'seg', segIndex),
          episodeKey,
          kind: 'seg' as const,
          index: segIndex,
          data: buf,
          mimeType: segRes.headers.get('content-type') || 'video/mp2t',
        },
        byteLength: buf.byteLength,
      };
    },
    onFlushBatch: async (batchRecords) => {
      await putVideoSegmentsBatch(batchRecords);
    },
    onProgress: (poolProg) => {
      const currentBytes = initialExistingBytes + poolProg.totalBytesAdded;
      const currentCompleted = initialCompleted + poolProg.completedMissing;
      totalBytes = currentBytes;
      completedSegments = currentCompleted;

      const now = Date.now();
      if (poolProg.completedMissing < poolProg.totalMissing && now - lastEmitAt < 140) {
        return;
      }
      lastEmitAt = now;

      const computed = computeResumedProgress(currentCompleted, totalSegments, currentBytes);
      const estTotal = computed.estimatedTotalBytes || params.estimatedTotalBytes;
      const remainingBytes =
        estTotal && estTotal > currentBytes ? estTotal - currentBytes : undefined;

      onProgress?.(computed.progress, 'downloading', {
        receivedBytes: currentBytes,
        estimatedTotalBytes: estTotal,
        completedSegments: currentCompleted,
        totalSegments,
        speedBytesPerSec: poolProg.speedBytesPerSec,
        etaSeconds: computeEtaSeconds(remainingBytes, poolProg.speedBytesPerSec),
        networkLabel: poolProg.profile.label,
      });
    },
  });

  totalBytes = initialExistingBytes + poolResult.totalBytesAdded;

  onProgress?.(99, 'saving', {
    receivedBytes: totalBytes,
    estimatedTotalBytes: totalBytes,
    completedSegments: totalSegments,
    totalSegments,
  });

  const subtitles = await subtitlesPromise.catch(() => []);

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
    quality: activePlan.resolvedQuality,
    isHls: true,
    manifestText: activePlan.manifestText,
    segmentCount: totalSegments,
    subtitles,
    totalBytes,
    downloadedAt: Date.now(),
    status: 'complete',
  };

  await saveEpisodeRecord(record);
  onProgress?.(100, 'saving');
  return record;
}

export interface SaveOfflineMangaChapterParams {
  manga: Manga;
  chapter: MangaChapter;
  existingPages?: MangaPage[];
  signal?: AbortSignal;
  onProgress?: (percent: number, phase: 'preparing' | 'downloading' | 'saving') => void;
}

/**
 * Hands a manga chapter download off to OS Background Fetch when supported.
 */
export async function tryStartMangaBackgroundFetch(
  params: Omit<SaveOfflineMangaChapterParams, 'onProgress'> & { queueJobId: string }
): Promise<{ bgFetchId: string; totalPages: number } | null> {
  const manager = await getBackgroundFetchManager();
  if (!manager) return null;

  await requestPersistentStorage();
  const chapterKey = buildOfflineChapterKey(params.manga.slug, params.chapter.id);
  const bgFetchId = buildBgFetchId('manga', chapterKey);

  const existingReg = await manager.get(bgFetchId).catch(() => undefined);
  if (existingReg && existingReg.result === '') {
    const meta = await getBgFetchJob(bgFetchId).catch(() => null);
    if (meta) {
      return { bgFetchId, totalPages: meta.slots.length };
    }
  }

  let pagesToFetch: Array<{ pageNumber: number; imageUrl: string }> = [];
  if (params.existingPages && params.existingPages.length > 0) {
    pagesToFetch = params.existingPages.map((p) => ({
      pageNumber: p.pageNumber,
      imageUrl: p.imageUrl,
    }));
  } else if (
    params.chapter.pages?.length > 0 &&
    params.chapter.pages.every((p) => p.imageUrl && !p.imageUrl.includes('/api/manga-sample-page'))
  ) {
    pagesToFetch = params.chapter.pages.map((p) => ({
      pageNumber: p.pageNumber,
      imageUrl: p.imageUrl,
    }));
  } else {
    const query = new URLSearchParams({
      chapterId: params.chapter.id,
      title: params.manga.title,
      chapterNumber: String(params.chapter.chapterNumber),
    });
    if (params.manga.alternativeTitle) query.set('altTitle', params.manga.alternativeTitle);

    const res = await fetch(`/api/manga/pages?${query.toString()}`, { signal: params.signal });
    const json = (await res.json()) as {
      pages?: Array<{ pageNumber: number; imageUrl: string }>;
      error?: string;
    };
    if (!res.ok || !json.pages || json.pages.length === 0) {
      return null;
    }
    pagesToFetch = json.pages;
  }

  const existingSummary = await getExistingMangaPageSummary(chapterKey);
  const slots: BackgroundFetchRequestSlot[] = pagesToFetch
    .filter((pg) => !existingSummary.pageNumbers.has(pg.pageNumber))
    .map((pg, idx) => ({
      url:
        pg.imageUrl.startsWith('/') || pg.imageUrl.startsWith('blob:')
          ? pg.imageUrl
          : `/api/proxy?kind=image&url=${encodeURIComponent(pg.imageUrl)}`,
      slotType: 'manga_page' as const,
      index: idx,
      pageNumber: pg.pageNumber,
    }));

  if (slots.length === 0) return null;

  const meta: BackgroundFetchJobMeta = {
    bgFetchId,
    queueJobId: params.queueJobId,
    kind: 'manga',
    targetKey: chapterKey,
    mangaBase: {
      mangaId: params.manga.id,
      mangaSlug: params.manga.slug,
      mangaTitle: params.manga.title,
      coverImage: params.manga.coverImage,
      chapterId: params.chapter.id,
      chapterNumber: params.chapter.chapterNumber,
      chapterTitle: params.chapter.title,
      pageCount: pagesToFetch.length,
    },
    slots,
    createdAt: Date.now(),
  };

  await saveBgFetchJob(meta);

  try {
    await manager.fetch(
      bgFetchId,
      slots.map((s) => s.url),
      {
        title: `${params.manga.title} · Ch. ${params.chapter.chapterNumber}`,
        icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      }
    );
    return { bgFetchId, totalPages: pagesToFetch.length };
  } catch {
    await removeBgFetchJob(bgFetchId).catch(() => {});
    return null;
  }
}

/**
 * Downloads all manga pages for a chapter into browser-local IndexedDB for instant offline reading,
 * skipping any pages already cached during an interrupted session.
 */
export async function downloadMangaChapterForOffline(
  params: SaveOfflineMangaChapterParams
): Promise<OfflineMangaChapterRecord> {
  const { manga, chapter, existingPages, signal, onProgress } = params;

  await requestPersistentStorage();
  const chapterKey = buildOfflineChapterKey(manga.slug, chapter.id);
  onProgress?.(0, 'preparing');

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

  const existingSummary = await getExistingMangaPageSummary(chapterKey);
  let totalBytes = existingSummary.totalBytes;
  const total = pagesToFetch.length;
  const missingPages = pagesToFetch.filter((pg) => !existingSummary.pageNumbers.has(pg.pageNumber));
  let doneCount = total - missingPages.length;

  onProgress?.(
    doneCount > 0 ? Math.min(97, Math.max(1, Math.round((doneCount / total) * 97))) : 0,
    'downloading'
  );

  const batchSize = 4;
  for (let i = 0; i < missingPages.length; i += batchSize) {
    if (signal?.aborted) throw new Error('Download cancelled.');
    const slice = missingPages.slice(i, i + batchSize);

    const batchRecords = await Promise.all(
      slice.map(async (pg) => {
        const fetchUrl =
          pg.imageUrl.startsWith('/') || pg.imageUrl.startsWith('blob:')
            ? pg.imageUrl
            : `/api/proxy?kind=image&url=${encodeURIComponent(pg.imageUrl)}`;

        let lastErr: unknown;
        for (let attempt = 0; attempt < 3; attempt += 1) {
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
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
            }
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
    const pct = Math.min(97, Math.max(1, Math.round((doneCount / total) * 97)));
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

  await saveMangaChapterRecord(record);
  onProgress?.(100, 'saving');
  return record;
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

  await saveNovelChapterRecord(record);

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
