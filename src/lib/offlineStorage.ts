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
import { normalizeSubtitleToWebVtt } from '../utils/subtitleLogic';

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
  getPartialDirectEpisodeBlob,
  getVideoSegmentRecord,
  isIndexedDBAvailable,
  linkSharedVideoSegmentBlob,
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
  readResponseBytesStreaming,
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
  getPartialDirectEpisodeBlob,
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
    ? [buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack)]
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

  const directChunks = Array.from(summary.directIndices).sort((a, b) => a - b);
  if (directChunks.length > 0) {
    for (const idx of directChunks) descriptors.push({ kind: 'direct', index: idx });
  } else if (summary.hasDirect) {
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
  const [allEpisodes, chapters, novelChapters] = await Promise.all([
    listOfflineEpisodes().catch(() => [] as OfflineEpisodeRecord[]),
    listOfflineMangaChapters().catch(() => [] as OfflineMangaChapterRecord[]),
    listOfflineNovelChapters().catch(() => [] as OfflineNovelChapterRecord[]),
  ]);

  const episodes = allEpisodes.filter((e) => e.status !== 'partial');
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
  smoothProgress?: number;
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
  pinnedPlan?: ResolvedEpisodeStreamPlan;
  onPlanResolved?: (plan: ResolvedEpisodeStreamPlan) => void;
  signal?: AbortSignal;
  onProgress?: (
    percent: number,
    phase: 'preparing' | 'downloading' | 'saving',
    details?: OfflineDownloadProgressDetails
  ) => void;
}

export interface ResolvedEpisodeStreamPlan {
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
export async function triggerServiceWorkerDownloadPump(options?: {
  closing?: boolean;
  hidden?: boolean;
  jobs?: PersistedDownloadJob[];
}): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const message = {
    type: 'SW_PUMP_DOWNLOADS',
    closing: Boolean(options?.closing),
    hidden: Boolean(options?.hidden),
    jobs: options?.jobs,
  };
  let postedToController = false;
  try {
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage(message);
      postedToController = true;
    }
  } catch {
    // Non-fatal
  }
  try {
    const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    };
    if (!postedToController) {
      reg.active?.postMessage(message);
    }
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
    // Omit downloadTotal so Chromium never aborts with download-total-exceeded when
    // actual HLS segment size exceeds the initial estimate.
    await manager.fetch(bgFetchId, urls, {
      title: `${params.animeTitle} · Ep ${params.episodeNumber}`,
      icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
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

const EPHEMERAL_SEG_PARAMS = new Set([
  'token',
  'sig',
  'signature',
  'exp',
  'expires',
  'hdnts',
  'policy',
  'key-pair-id',
  'hmac',
  'auth',
  'st',
  'e',
]);

interface SharedSegmentIndexEntry {
  id: string; // canonical normalized URL
  blobHash: string;
  byteLength: number;
  mimeType: string;
  updatedAt: number;
}

let sharedSegMemoryCache: Map<string, SharedSegmentIndexEntry> | null = null;

function buildCanonicalSegmentSignature(proxyOrRawUrl: string): string {
  const raw = unwrapProxyTargetUrl(proxyOrRawUrl);
  try {
    const parsed = new URL(raw, 'https://sora.local');
    const kept: string[] = [];
    parsed.searchParams.forEach((value, key) => {
      if (!EPHEMERAL_SEG_PARAMS.has(key.toLowerCase())) {
        kept.push(`${key}=${value}`);
      }
    });
    kept.sort();
    const qs = kept.length > 0 ? `?${kept.join('&')}` : '';
    return `${parsed.origin}${parsed.pathname}${qs}`;
  } catch {
    return raw;
  }
}

async function loadSharedSegmentIndex(): Promise<Map<string, SharedSegmentIndexEntry>> {
  if (sharedSegMemoryCache) return sharedSegMemoryCache;
  const entries = await readVaultCollection<SharedSegmentIndexEntry>('shared_segs').catch(() => []);
  const map = new Map<string, SharedSegmentIndexEntry>();
  for (const item of entries) {
    if (item?.id && item.blobHash) {
      map.set(item.id, item);
    }
  }
  sharedSegMemoryCache = map;
  return map;
}

async function flushSharedSegmentIndex(newEntries: SharedSegmentIndexEntry[]): Promise<void> {
  if (newEntries.length === 0) return;
  const map = await loadSharedSegmentIndex();
  for (const entry of newEntries) {
    map.set(entry.id, entry);
  }
  // Keep latest 1200 entries sorted by recency to stay lightweight on mobile
  const values = Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 1200);
  sharedSegMemoryCache = new Map(values.map((v) => [v.id, v]));
  await writeVaultCollection('shared_segs', values).catch(() => {});
}

const DIRECT_CHUNK_BYTES = 1024 * 1024; // 1 MB incremental persistent chunks for Pause/Resume & Partial Watch

/**
 * Downloads an anime episode's HLS video segments (or chunked direct MP4) + subtitles
 * directly into browser-local storage for full offline & partial-live playback inside Sora.
 * Resumes seamlessly from already-cached segments or direct byte offset when paused/restarted.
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
    pinnedPlan,
    onPlanResolved,
    signal,
    onProgress,
  } = params;

  await requestPersistentStorage();
  const episodeKey = buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack);

  // Inspect existing partial state BEFORE emitting progress so Pause -> Resume never flashes 0%
  const [preExistingRecord, preExistingSummary] = await Promise.all([
    getOfflineEpisode(animeSlug, episodeId, audioTrack).catch(() => null),
    getExistingEpisodeSegmentSummary(episodeKey).catch(() => null),
  ]);

  const initialBaselineBytes = params.estimatedTotalBytes;
  if (
    preExistingRecord &&
    preExistingRecord.isHls &&
    preExistingRecord.segmentCount > 0 &&
    preExistingSummary &&
    preExistingSummary.segIndices.size > 0
  ) {
    const resumed = computeResumedProgress(
      preExistingSummary.segIndices.size,
      preExistingRecord.segmentCount,
      preExistingSummary.totalBytes,
      initialBaselineBytes
    );
    onProgress?.(resumed.progress, 'preparing', {
      receivedBytes: preExistingSummary.totalBytes,
      estimatedTotalBytes: resumed.estimatedTotalBytes || initialBaselineBytes,
      completedSegments: preExistingSummary.segIndices.size,
      totalSegments: preExistingRecord.segmentCount,
    });
  } else if (preExistingSummary && preExistingSummary.directBytes > 0) {
    const knownTotal =
      preExistingRecord?.totalBytes && preExistingRecord.totalBytes > preExistingSummary.directBytes
        ? preExistingRecord.totalBytes
        : initialBaselineBytes;
    const pct =
      knownTotal && knownTotal > 0
        ? Math.min(97, Math.max(1, Math.round((preExistingSummary.directBytes / knownTotal) * 97)))
        : 1;
    onProgress?.(pct, 'preparing', {
      receivedBytes: preExistingSummary.directBytes,
      estimatedTotalBytes: knownTotal,
    });
  } else {
    onProgress?.(0, 'preparing', {
      ...(initialBaselineBytes ? { estimatedTotalBytes: initialBaselineBytes } : {}),
    });
  }

  const resolveFreshPlan = async (): Promise<ResolvedEpisodeStreamPlan> => {
    const fresh = await resolveEpisodeStreamPlan({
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
    onPlanResolved?.(fresh);
    return fresh;
  };

  let usedPinnedOrPartialPlan = false;
  let plan: ResolvedEpisodeStreamPlan;
  if (
    pinnedPlan &&
    (pinnedPlan.isHls ? pinnedPlan.segmentUrls.length > 0 : Boolean(pinnedPlan.entryUrl))
  ) {
    plan = pinnedPlan;
    usedPinnedOrPartialPlan = true;
  } else if (
    preExistingRecord &&
    preExistingRecord.status === 'partial' &&
    preExistingRecord.audioTrack === audioTrack &&
    (preExistingRecord.quality === quality || !quality) &&
    (preExistingRecord.isHls
      ? Boolean(preExistingRecord.manifestText && preExistingRecord.segmentUrls?.length)
      : Boolean(preExistingRecord.entryUrl))
  ) {
    plan = {
      isHls: preExistingRecord.isHls,
      entryUrl: preExistingRecord.entryUrl || '',
      resolvedQuality: preExistingRecord.quality || quality,
      subtitles: [],
      manifestText: preExistingRecord.manifestText,
      keyUrls: preExistingRecord.keyUrls || [],
      mapUrls: preExistingRecord.mapUrls || [],
      segmentUrls: preExistingRecord.segmentUrls || [],
    };
    usedPinnedOrPartialPlan = true;
    onPlanResolved?.(plan);
  } else {
    plan = await resolveFreshPlan();
  }

  // Start subtitle downloads in background (10s timeout each) so they reliably complete without blocking video start
  const startSubtitlesPromise = (subs: Array<{ lang: string; url: string }>): Promise<OfflineSubtitleTrack[]> =>
    subs.length > 0
      ? settleAll(
          subs.map(async (sub) => {
            const r = await fetchWithTimeout(sub.url, { signal, timeoutMs: 10_000 });
            if (!r.ok) return null;
            const rawText = await r.text();
            const vttText = normalizeSubtitleToWebVtt(rawText);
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
      : Promise.resolve(preExistingRecord?.subtitles || []);

  let subtitlesPromise = startSubtitlesPromise(plan.subtitles);
  let activePlan = plan;

  if (!activePlan.isHls) {
    await waitUntilOnline(signal);
    const existingDirectSummary = await getExistingEpisodeSegmentSummary(episodeKey);
    const sortedChunks = Array.from(existingDirectSummary.directIndices).sort((a, b) => a - b);
    let nextChunkIndex = 0;
    let existingDirectBytes = 0;
    for (const idx of sortedChunks) {
      if (idx !== nextChunkIndex) break;
      const chunkRec = await getVideoSegmentRecord(episodeKey, 'direct', idx);
      if (!chunkRec || chunkRec.data.byteLength <= 0) break;
      existingDirectBytes += chunkRec.data.byteLength;
      nextChunkIndex += 1;
    }

    const fetchDirectWithPlan = async (targetPlan: ResolvedEpisodeStreamPlan) => {
      const headers: Record<string, string> = {};
      if (existingDirectBytes > 0) {
        headers.Range = `bytes=${existingDirectBytes}-`;
      }
      return fetchWithTimeout(targetPlan.entryUrl, {
        signal,
        timeoutMs: 25_000,
        headers,
      });
    };

    let mediaRes = await fetchDirectWithPlan(activePlan);
    if (
      usedPinnedOrPartialPlan &&
      (mediaRes.status === 401 || mediaRes.status === 403 || mediaRes.status === 404 || mediaRes.status === 410)
    ) {
      activePlan = await resolveFreshPlan();
      subtitlesPromise = startSubtitlesPromise(activePlan.subtitles);
      mediaRes = await fetchDirectWithPlan(activePlan);
    }

    if (mediaRes.status === 416 && existingDirectBytes > 0) {
      // Upstream confirms all bytes already cached locally
      const completeDirectRecord: OfflineEpisodeRecord = {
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
        entryUrl: activePlan.entryUrl,
        directMimeType: preExistingRecord?.directMimeType || 'video/mp4',
        segmentCount: Math.max(1, nextChunkIndex),
        completedSegments: Math.max(1, nextChunkIndex),
        subtitles: await subtitlesPromise.catch(() => []),
        totalBytes: existingDirectBytes,
        downloadedAt: Date.now(),
        status: 'complete',
      };
      await saveEpisodeRecord(completeDirectRecord);
      onProgress?.(100, 'saving', {
        receivedBytes: existingDirectBytes,
        estimatedTotalBytes: existingDirectBytes,
      });
      return completeDirectRecord;
    }

    if (!mediaRes.ok && mediaRes.status !== 206) {
      throw new Error('Unable to download episode video.');
    }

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
      onPlanResolved?.(activePlan);
    }

    if (!activePlan.isHls) {
      let totalFileBytes = 0;
      const contentRange = mediaRes.headers.get('content-range') || '';
      const rangeMatch = contentRange.match(/\/(\d+)\s*$/);
      if (rangeMatch) {
        totalFileBytes = Number(rangeMatch[1]) || 0;
      }
      const contentLength = Number(mediaRes.headers.get('content-length') || 0);
      if (totalFileBytes <= 0 && contentLength > 0) {
        totalFileBytes = mediaRes.status === 206 ? existingDirectBytes + contentLength : contentLength;
      }

      const stableDisplayTotal =
        totalFileBytes > 0
          ? totalFileBytes
          : initialBaselineBytes && initialBaselineBytes > existingDirectBytes
          ? initialBaselineBytes
          : undefined;

      const initialProfile = computeNetworkFlowProfile();
      const startPct =
        stableDisplayTotal && existingDirectBytes > 0
          ? Math.min(97, Math.max(1, Math.round((existingDirectBytes / stableDisplayTotal) * 97)))
          : 0;
      onProgress?.(startPct, 'downloading', {
        receivedBytes: existingDirectBytes,
        estimatedTotalBytes: stableDisplayTotal,
        networkLabel: initialProfile.label,
      });

      const persistDirectPartialRecord = async (totalStored: number, chunksCount: number) => {
        if (chunksCount <= 0 || totalStored <= 0) return;
        const partialRec: OfflineEpisodeRecord = {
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
          entryUrl: activePlan.entryUrl,
          directMimeType: mimeType,
          segmentCount: chunksCount,
          completedSegments: chunksCount,
          subtitles: [],
          totalBytes: totalStored,
          downloadedAt: Date.now(),
          status: 'partial',
        };
        await saveEpisodeRecord(partialRec).catch(() => {});
      };

      const reader = mediaRes.body?.getReader();
      let speedEwma = params.initialSpeedBytesPerSec || 0;
      let totalReceived = existingDirectBytes;

      if (!reader) {
        const fetchStartedAt = Date.now();
        const fullBuffer = await mediaRes.arrayBuffer();
        speedEwma = updateSpeedEwma(0, fullBuffer.byteLength, Date.now() - fetchStartedAt);
        const startOffset =
          mediaRes.status === 200 && existingDirectBytes > 0 ? Math.min(existingDirectBytes, fullBuffer.byteLength) : 0;
        const tailSlice = startOffset > 0 ? fullBuffer.slice(startOffset) : fullBuffer;
        for (let off = 0; off < tailSlice.byteLength; off += DIRECT_CHUNK_BYTES) {
          const sliceBuf = tailSlice.slice(off, Math.min(off + DIRECT_CHUNK_BYTES, tailSlice.byteLength));
          if (sliceBuf.byteLength > 0) {
            await putVideoSegmentsBatch([
              {
                key: buildSegmentStorageKey(episodeKey, 'direct', nextChunkIndex),
                episodeKey,
                kind: 'direct',
                index: nextChunkIndex,
                data: sliceBuf,
                mimeType,
              },
            ]);
            nextChunkIndex += 1;
            totalReceived += sliceBuf.byteLength;
          }
        }
      } else {
        const needSkipBytes = mediaRes.status === 200 ? existingDirectBytes : 0;
        let skippedSoFar = 0;
        let chunkBuf: Uint8Array[] = [];
        let chunkBufBytes = 0;
        let chunkWindowBytes = 0;
        let chunkWindowStart = Date.now();
        let lastEmitAt = 0;
        let lastPartialRecordAt = 0;
        let directFlushChain: Promise<void> = Promise.resolve();
        let directFlushError: unknown = null;
        const directSamples: Array<{ at: number; bytes: number }> = [];
        const directStartedAt = Date.now();
        let lastDirectByteAt = directStartedAt;

        const enqueueDirectFlush = () => {
          if (chunkBufBytes <= 0) return;
          const combined = new Uint8Array(chunkBufBytes);
          let off = 0;
          for (const part of chunkBuf) {
            combined.set(part, off);
            off += part.byteLength;
          }
          chunkBuf = [];
          chunkBufBytes = 0;
          const idx = nextChunkIndex;
          nextChunkIndex += 1;
          const snapshotTotal = totalReceived;
          const snapshotChunks = nextChunkIndex;
          directFlushChain = directFlushChain.then(async () => {
            if (directFlushError !== null) return;
            try {
              await putVideoSegmentsBatch([
                {
                  key: buildSegmentStorageKey(episodeKey, 'direct', idx),
                  episodeKey,
                  kind: 'direct',
                  index: idx,
                  data: combined.buffer,
                  mimeType,
                },
              ]);
              const now = Date.now();
              if (idx === 0 || now - lastPartialRecordAt >= 4000) {
                lastPartialRecordAt = now;
                await persistDirectPartialRecord(snapshotTotal, snapshotChunks);
              }
            } catch (err) {
              directFlushError = err;
            }
          });
        };

        try {
          while (true) {
            await waitUntilOnline(signal);
            const { done, value } = await reader.read();
            if (done) break;
            if (signal?.aborted) throw new Error('Download cancelled.');
            if (directFlushError !== null) throw directFlushError;
            if (!value || value.byteLength === 0) continue;

            let sliceToWrite = value;
            if (skippedSoFar < needSkipBytes) {
              const remainingToSkip = needSkipBytes - skippedSoFar;
              if (value.byteLength <= remainingToSkip) {
                skippedSoFar += value.byteLength;
                continue;
              }
              sliceToWrite = value.subarray(remainingToSkip);
              skippedSoFar = needSkipBytes;
            }

            chunkBuf.push(sliceToWrite);
            chunkBufBytes += sliceToWrite.byteLength;
            totalReceived += sliceToWrite.byteLength;
            chunkWindowBytes += sliceToWrite.byteLength;

            if (chunkBufBytes >= DIRECT_CHUNK_BYTES) {
              enqueueDirectFlush();
            }

            const now = Date.now();
            lastDirectByteAt = now;
            directSamples.push({ at: now, bytes: sliceToWrite.byteLength });
            const cutoff = now - 2800;
            while (directSamples.length > 0 && directSamples[0].at < cutoff) {
              directSamples.shift();
            }
            let winBytes = 0;
            for (let si = 0; si < directSamples.length; si += 1) {
              winBytes += directSamples[si].bytes;
            }
            const spanSec =
              now - directStartedAt < 2800
                ? Math.max(0.05, (now - directStartedAt) / 1000)
                : Math.max(0.25, (now - directSamples[0].at) / 1000);
            const liveSampleSpeed = winBytes / spanSec;
            speedEwma =
              speedEwma > 0
                ? speedEwma * 0.55 + liveSampleSpeed * 0.45
                : liveSampleSpeed;

            if (now - chunkWindowStart >= 220) {
              chunkWindowBytes = 0;
              chunkWindowStart = now;
            }
            if (now - lastEmitAt >= 90) {
              lastEmitAt = now;
              const liveSpeed =
                now - lastDirectByteAt > 1200 ? speedEwma * 0.6 : speedEwma;
              const flowProfile = computeNetworkFlowProfile({ observedBytesPerSec: liveSpeed });
              if (stableDisplayTotal && stableDisplayTotal > 0) {
                const denom = Math.max(stableDisplayTotal, totalReceived);
                const exactPct = Math.min(97, Math.max(0.5, (totalReceived / denom) * 97));
                const pct = Math.min(97, Math.max(1, Math.round(exactPct)));
                onProgress?.(pct, 'downloading', {
                  receivedBytes: totalReceived,
                  estimatedTotalBytes: denom,
                  completedSegments: nextChunkIndex,
                  totalSegments: Math.max(nextChunkIndex + 1, Math.ceil(denom / DIRECT_CHUNK_BYTES)),
                  speedBytesPerSec: liveSpeed,
                  etaSeconds: computeEtaSeconds(Math.max(0, denom - totalReceived), liveSpeed),
                  networkLabel: flowProfile.label,
                  smoothProgress: exactPct,
                });
              } else {
                const approxTotal = 85 * 1024 * 1024;
                const exactPct = Math.min(92, Math.max(0.5, (totalReceived / approxTotal) * 92));
                const pct = Math.min(92, Math.max(1, Math.round(exactPct)));
                onProgress?.(pct, 'downloading', {
                  receivedBytes: totalReceived,
                  completedSegments: nextChunkIndex,
                  totalSegments: nextChunkIndex + 1,
                  speedBytesPerSec: liveSpeed,
                  networkLabel: flowProfile.label,
                  smoothProgress: exactPct,
                });
              }
            }
          }
          enqueueDirectFlush();
          await directFlushChain;
          if (directFlushError !== null) throw directFlushError;
        } catch (err) {
          // Persist any already-downloaded tail chunk before throwing on Pause/Suspend
          enqueueDirectFlush();
          await directFlushChain.catch(() => {});
          await persistDirectPartialRecord(totalReceived, nextChunkIndex);
          throw err;
        }
      }

      onProgress?.(98, 'saving', {
        receivedBytes: totalReceived,
        estimatedTotalBytes: totalReceived,
        completedSegments: Math.max(1, nextChunkIndex),
        totalSegments: Math.max(1, nextChunkIndex),
        speedBytesPerSec: speedEwma || undefined,
        etaSeconds: 1,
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
        quality: activePlan.resolvedQuality,
        isHls: false,
        entryUrl: activePlan.entryUrl,
        directMimeType: mimeType,
        segmentCount: Math.max(1, nextChunkIndex),
        completedSegments: Math.max(1, nextChunkIndex),
        subtitles: await subtitlesPromise.catch(() => []),
        totalBytes: totalReceived,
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
      let keyRes = await fetchWithTimeout(activePlan.keyUrls[i], { signal, timeoutMs: 10_000 });
      if (
        usedPinnedOrPartialPlan &&
        (keyRes.status === 401 || keyRes.status === 403 || keyRes.status === 404 || keyRes.status === 410)
      ) {
        activePlan = await resolveFreshPlan();
        subtitlesPromise = startSubtitlesPromise(activePlan.subtitles);
        usedPinnedOrPartialPlan = false;
        keyRes = await fetchWithTimeout(activePlan.keyUrls[i], { signal, timeoutMs: 10_000 });
      }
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
      let mapRes = await fetchWithTimeout(activePlan.mapUrls[i], { signal, timeoutMs: 10_000 });
      if (
        usedPinnedOrPartialPlan &&
        (mapRes.status === 401 || mapRes.status === 403 || mapRes.status === 404 || mapRes.status === 410)
      ) {
        activePlan = await resolveFreshPlan();
        subtitlesPromise = startSubtitlesPromise(activePlan.subtitles);
        usedPinnedOrPartialPlan = false;
        mapRes = await fetchWithTimeout(activePlan.mapUrls[i], { signal, timeoutMs: 10_000 });
      }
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

  // Persist initial 'partial' record so incomplete episode can be watched immediately & resumed reliably
  const persistHlsPartialRecord = async (doneCount: number, storedBytes: number) => {
    const partialRecord: OfflineEpisodeRecord = {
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
      entryUrl: activePlan.entryUrl,
      keyUrls: activePlan.keyUrls,
      mapUrls: activePlan.mapUrls,
      segmentUrls: activePlan.segmentUrls,
      segmentCount: totalSegments,
      completedSegments: doneCount,
      subtitles: preExistingRecord?.subtitles || [],
      totalBytes: storedBytes,
      downloadedAt: Date.now(),
      status: 'partial',
    };
    await saveEpisodeRecord(partialRecord).catch(() => {});
  };

  // 3) Download & store missing video segments via dynamic network-adaptive worker pool + shared intro deduplication
  const sharedSegMap = await loadSharedSegmentIndex();
  let missingSegIndices = filterMissingIndices(totalSegments, existingSummary.segIndices);
  let completedSegments = totalSegments - missingSegIndices.length;

  await persistHlsPartialRecord(completedSegments, totalBytes);

  const initialResumed = computeResumedProgress(
    completedSegments,
    totalSegments,
    totalBytes,
    initialBaselineBytes
  );
  onProgress?.(initialResumed.progress, 'downloading', {
    receivedBytes: totalBytes,
    estimatedTotalBytes: initialResumed.estimatedTotalBytes || initialBaselineBytes,
    completedSegments,
    totalSegments,
    networkLabel: computeNetworkFlowProfile().label,
  });

  const runHlsSegmentPass = async (
    indicesToFetch: number[],
    startExistingBytes: number,
    startCompletedCount: number
  ) => {
    let lastEmitAt = 0;
    let lastPartialSaveAt = Date.now();
    const pendingSharedEntries: SharedSegmentIndexEntry[] = [];

    return runAdaptiveSegmentPool<{ record: StoredVideoSegment; alreadyStored: boolean }>({
      indices: indicesToFetch,
      initialSpeedBytesPerSec: params.initialSpeedBytesPerSec,
      getDynamicConcurrencyCap: params.getSegmentConcurrencyCap,
      signal,
      fetchItem: async (segIndex, segSignal, onChunkBytes) => {
        const segUrl = activePlan.segmentUrls[segIndex];
        const sig = buildCanonicalSegmentSignature(segUrl);
        const existingShared = sharedSegMap.get(sig);
        if (existingShared && existingShared.blobHash && existingShared.byteLength > 0) {
          const linked = await linkSharedVideoSegmentBlob({
            episodeKey,
            kind: 'seg',
            index: segIndex,
            blobHash: existingShared.blobHash,
            byteLength: existingShared.byteLength,
            mimeType: existingShared.mimeType,
          });
          if (linked) {
            return {
              item: {
                record: {
                  key: buildSegmentStorageKey(episodeKey, 'seg', segIndex),
                  episodeKey,
                  kind: 'seg' as const,
                  index: segIndex,
                  data: new ArrayBuffer(0),
                  mimeType: existingShared.mimeType,
                  blobHash: existingShared.blobHash,
                },
                alreadyStored: true,
              },
              byteLength: existingShared.byteLength,
            };
          }
        }

        const profileNow = computeNetworkFlowProfile({
          observedBytesPerSec: params.initialSpeedBytesPerSec,
        });
        const segTimeoutMs =
          profileNow.tier === 'constrained' || profileNow.tier === 'moderate' ? 28_000 : 18_000;
        const segRes = await fetchWithTimeout(segUrl, {
          signal: segSignal,
          timeoutMs: segTimeoutMs,
        });
        if (!segRes.ok) {
          const err = new Error(`Segment ${segIndex} returned ${segRes.status}`) as Error & {
            statusCode?: number;
          };
          err.statusCode = segRes.status;
          throw err;
        }
        const buf = await readResponseBytesStreaming(segRes, onChunkBytes, segSignal);
        const mimeType = segRes.headers.get('content-type') || 'video/mp2t';
        return {
          item: {
            record: {
              key: buildSegmentStorageKey(episodeKey, 'seg', segIndex),
              episodeKey,
              kind: 'seg' as const,
              index: segIndex,
              data: buf,
              mimeType,
            },
            alreadyStored: false,
          },
          byteLength: buf.byteLength,
        };
      },
      onFlushBatch: async (batchItems) => {
        const recordsToWrite = batchItems.filter((b) => !b.alreadyStored).map((b) => b.record);
        if (recordsToWrite.length > 0) {
          await putVideoSegmentsBatch(recordsToWrite);
          for (const rec of recordsToWrite) {
            if (rec.blobHash && rec.data.byteLength > 0) {
              const rawUrl = activePlan.segmentUrls[rec.index];
              if (rawUrl) {
                pendingSharedEntries.push({
                  id: buildCanonicalSegmentSignature(rawUrl),
                  blobHash: rec.blobHash,
                  byteLength: rec.data.byteLength,
                  mimeType: rec.mimeType,
                  updatedAt: Date.now(),
                });
              }
            }
          }
          if (pendingSharedEntries.length >= 10) {
            void flushSharedSegmentIndex(pendingSharedEntries.splice(0, pendingSharedEntries.length));
          }
        }
      },
      onProgress: (poolProg) => {
        const currentBytes = startExistingBytes + poolProg.totalBytesAdded + poolProg.inFlightBytes;
        const completedBytesOnly = startExistingBytes + poolProg.totalBytesAdded;
        const currentCompleted = startCompletedCount + poolProg.completedMissing;
        totalBytes = completedBytesOnly;
        completedSegments = currentCompleted;

        const now = Date.now();
        if (now - lastPartialSaveAt >= 4500) {
          lastPartialSaveAt = now;
          void persistHlsPartialRecord(currentCompleted, completedBytesOnly);
        }
        if (poolProg.completedMissing < poolProg.totalMissing && now - lastEmitAt < 90) {
          return;
        }
        lastEmitAt = now;

        const smoothCompleted = startCompletedCount + poolProg.fractionalCompleted;
        const computed = computeResumedProgress(
          currentCompleted,
          totalSegments,
          currentBytes,
          initialBaselineBytes
        );
        const smoothProgress =
          totalSegments > 0
            ? Math.min(97, Math.max(computed.progress, (smoothCompleted / totalSegments) * 97))
            : computed.progress;
        const estTotal = computed.estimatedTotalBytes || initialBaselineBytes;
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
          smoothProgress,
        });
      },
    }).finally(() => {
      if (pendingSharedEntries.length > 0) {
        void flushSharedSegmentIndex(pendingSharedEntries.splice(0, pendingSharedEntries.length));
      }
    });
  };

  try {
    await runHlsSegmentPass(missingSegIndices, totalBytes, completedSegments);
  } catch (err) {
    const statusCode = (err as { statusCode?: number } | null)?.statusCode;
    if (
      usedPinnedOrPartialPlan &&
      !signal?.aborted &&
      (statusCode === 401 || statusCode === 403 || statusCode === 404 || statusCode === 410)
    ) {
      // Pinned CDN token expired while paused; re-resolve stream URLs once and continue remaining segments
      const refreshedSummary = await getExistingEpisodeSegmentSummary(episodeKey);
      totalBytes = refreshedSummary.totalBytes;
      activePlan = await resolveFreshPlan();
      subtitlesPromise = startSubtitlesPromise(activePlan.subtitles);
      usedPinnedOrPartialPlan = false;
      missingSegIndices = filterMissingIndices(activePlan.segmentUrls.length, refreshedSummary.segIndices);
      completedSegments = activePlan.segmentUrls.length - missingSegIndices.length;
      await persistHlsPartialRecord(completedSegments, totalBytes);
      await runHlsSegmentPass(missingSegIndices, totalBytes, completedSegments);
    } else {
      const latestSummary = await getExistingEpisodeSegmentSummary(episodeKey).catch(() => null);
      if (latestSummary) {
        totalBytes = Math.max(totalBytes, latestSummary.totalBytes);
        completedSegments = Math.max(completedSegments, latestSummary.segIndices.size);
      }
      await persistHlsPartialRecord(completedSegments, totalBytes);
      throw err;
    }
  }

  const finalSummary = await getExistingEpisodeSegmentSummary(episodeKey).catch(() => null);
  if (finalSummary && finalSummary.totalBytes > 0) {
    totalBytes = Math.max(totalBytes, finalSummary.totalBytes);
  }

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
    entryUrl: activePlan.entryUrl,
    segmentCount: totalSegments,
    completedSegments: totalSegments,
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
        .then(async (seg) => {
          if (seg) {
            finishWithData(seg.data, seg.data.byteLength);
            return;
          }
          if (episode.status === 'partial' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
            const liveUrl =
              parsed.kind === 'seg'
                ? episode.segmentUrls?.[parsed.index]
                : parsed.kind === 'key'
                ? episode.keyUrls?.[parsed.index]
                : parsed.kind === 'map'
                ? episode.mapUrls?.[parsed.index]
                : undefined;
            if (liveUrl) {
              try {
                const res = await fetchWithTimeout(liveUrl, { timeoutMs: 12_000 });
                if (res.ok) {
                  const buf = await res.arrayBuffer();
                  const mimeType = res.headers.get('content-type') || 'video/mp2t';
                  void putVideoSegmentsBatch([
                    {
                      key: buildSegmentStorageKey(episode.id, parsed.kind as 'seg' | 'key' | 'map', parsed.index),
                      episodeKey: episode.id,
                      kind: parsed.kind as 'seg' | 'key' | 'map',
                      index: parsed.index,
                      data: buf,
                      mimeType,
                    },
                  ]).catch(() => {});
                  finishWithData(buf, buf.byteLength);
                  return;
                }
              } catch {
                // Fall through to clean message below
              }
            }
          }
          fail(`Offline segment ${parsed.kind}/${parsed.index} is not downloaded yet.`);
        })
        .catch(() => {
          fail('Failed to read offline video segment from local storage.');
        });
    }
  };
}
