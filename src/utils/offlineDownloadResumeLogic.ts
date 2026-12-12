export type DownloadQueuePhase =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'background'
  | 'paused'
  | 'saving'
  | 'failed';

export const BG_FETCH_EPISODE_PREFIX = 'sora-bg-ep-';
export const BG_FETCH_MANGA_PREFIX = 'sora-bg-mg-';

function shortDeterministicHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Produces a safe Background Fetch registration ID containing only ASCII alphanumerics,
 * dashes, and underscores, unique for the underlying episode/chapter key.
 */
export function buildBgFetchId(kind: 'episode' | 'manga', itemKey: string): string {
  const prefix = kind === 'episode' ? BG_FETCH_EPISODE_PREFIX : BG_FETCH_MANGA_PREFIX;
  const clean = itemKey
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  const hash = shortDeterministicHash(itemKey);
  return `${prefix}${clean || 'item'}_${hash}`;
}

export function isSoraBgFetchId(id: string): boolean {
  return id.startsWith(BG_FETCH_EPISODE_PREFIX) || id.startsWith(BG_FETCH_MANGA_PREFIX);
}

export interface ErrorClassificationContext {
  isHidden: boolean;
  isOnline: boolean;
  abortedByUser: boolean;
}

const TRANSIENT_ERROR_PATTERNS = [
  /failed to fetch/i,
  /load failed/i,
  /networkerror/i,
  /network\s*(error|request failed|connection|changed|io suspended)/i,
  /err_network/i,
  /err_internet_disconnected/i,
  /err_connection/i,
  /err_timed_out/i,
  /err_name_not_resolved/i,
  /net::err_/i,
  /the internet connection appears to be offline/i,
  /aborterror/i,
  /fetch.*aborted/i,
  /user aborted a request/i,
  /signal is aborted/i,
  /operation was aborted/i,
  /time(d)?\s*out/i,
  /returned (429|500|502|503|504)\b/i,
  /\((429|500|502|503|504)\)/i,
];

const RETRYABLE_STREAM_RESOLUTION_PATTERNS = [
  /temporarily unavailable/i,
  /currently unavailable/i,
  /no playable stream/i,
  /unable to load episode playlist/i,
  /unable to load episode stream variant/i,
  /unable to download episode/i,
  /no video segments found/i,
  /failed on /i,
];

/**
 * Distinguishes OS backgrounding / network suspension / transient drops from
 * explicit user cancellations or permanent source errors so Sora pauses & auto-resumes
 * instead of discarding partial download progress.
 */
export function isTransientBackgroundSuspensionError(
  error: unknown,
  context: ErrorClassificationContext
): boolean {
  if (context.abortedByUser) return false;
  if (!context.isOnline || context.isHidden) return true;

  const message =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
      ? error
      : '';

  return TRANSIENT_ERROR_PATTERNS.some((re) => re.test(message));
}

/**
 * Determines whether an episode download error is worth retrying automatically
 * in-place before marking the episode failed at the head of the queue.
 */
export function isRetryableEpisodeDownloadError(
  error: unknown,
  context: ErrorClassificationContext
): boolean {
  if (context.abortedByUser) return false;
  if (isTransientBackgroundSuspensionError(error, context)) return true;

  const message =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
      ? error
      : '';

  return RETRYABLE_STREAM_RESOLUTION_PATTERNS.some((re) => re.test(message));
}

/**
 * Returns missing 0-based segment/page indices in ascending order so interrupted
 * downloads resume without re-fetching segments already cached in IndexedDB.
 */
export function filterMissingIndices(
  totalCount: number,
  storedIndices: ReadonlySet<number>
): number[] {
  const safeTotal = Math.max(0, Math.floor(totalCount));
  const missing: number[] = [];
  for (let i = 0; i < safeTotal; i += 1) {
    if (!storedIndices.has(i)) {
      missing.push(i);
    }
  }
  return missing;
}

/**
 * Computes resumed progress % and estimated total bytes from already-persisted
 * segments so the progress bar resumes smoothly from partial IndexedDB data.
 */
export function computeResumedProgress(
  completedCount: number,
  totalCount: number,
  accumulatedBytes: number
): { progress: number; estimatedTotalBytes?: number } {
  if (totalCount <= 0) {
    return { progress: 3 };
  }
  const clampedDone = Math.max(0, Math.min(completedCount, totalCount));
  const progress = Math.min(97, Math.max(3, Math.round((clampedDone / totalCount) * 96)));
  const avgPerUnit = clampedDone > 0 && accumulatedBytes > 0 ? accumulatedBytes / clampedDone : 0;
  const estimatedTotalBytes = avgPerUnit > 0 ? Math.round(avgPerUnit * totalCount) : undefined;
  return { progress, estimatedTotalBytes };
}

/**
 * Prevents Service Worker auto-update page reloads from interrupting active in-page
 * downloads when the user switches back to Sora.
 */
export function shouldDeferAutoReloadForDownloads(phases: readonly DownloadQueuePhase[]): boolean {
  return phases.some(
    (phase) => phase === 'preparing' || phase === 'downloading' || phase === 'saving'
  );
}

export interface DeviceStorageBreakdown {
  hasDeviceQuota: boolean;
  effectiveUsageBytes: number | null;
  availableBytes: number | null;
  usedPercent: number | null;
}

/**
 * Calculates remaining device browser quota and percentage used from Web Storage API
 * quota estimates, falling back safely to verified IndexedDB bytes when mobile browsers
 * lag or omit est.usage.
 */
export function calculateDeviceStorageBreakdown(
  quotaBytes: number | null,
  usageBytes: number | null,
  minVerifiedUsageBytes?: number
): DeviceStorageBreakdown {
  const hasMinVerified =
    typeof minVerifiedUsageBytes === 'number' &&
    Number.isFinite(minVerifiedUsageBytes) &&
    minVerifiedUsageBytes >= 0;

  if (
    quotaBytes === null ||
    !Number.isFinite(quotaBytes) ||
    quotaBytes <= 0 ||
    ((usageBytes === null || !Number.isFinite(usageBytes)) && !hasMinVerified)
  ) {
    return {
      hasDeviceQuota: false,
      effectiveUsageBytes: null,
      availableBytes: null,
      usedPercent: null,
    };
  }

  const rawBrowserUsage =
    usageBytes !== null && Number.isFinite(usageBytes) ? Math.max(0, usageBytes) : 0;
  const safeUsage = Math.max(rawBrowserUsage, hasMinVerified ? minVerifiedUsageBytes! : 0);
  const availableBytes = Math.max(0, quotaBytes - safeUsage);
  const usedPercent = Math.min(100, Math.max(0, Math.round((safeUsage / quotaBytes) * 100)));
  return {
    hasDeviceQuota: true,
    effectiveUsageBytes: safeUsage,
    availableBytes,
    usedPercent,
  };
}

/**
 * Determines if any visible window client currently owns foreground download progress
 * so the Service Worker knows when to take over downloads after the user leaves or closes Sora.
 */
export function shouldServiceWorkerTakeOverDownloads(
  clients: ReadonlyArray<{ visibilityState?: string }>
): boolean {
  if (!clients || clients.length === 0) return true;
  return clients.every((c) => c.visibilityState !== 'visible');
}

export interface SortableEpisodeQueueItem {
  id: string;
  animeSlug?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  createdAt?: number;
}

/**
 * Orders queued episode jobs strictly sequentially by anime batch FIFO order, then
 * ascending seasonNumber and ascending episodeNumber (1 -> 2 -> ... -> 10) so downloads
 * never jump ahead or execute out of order on resume or batch selection.
 */
export function sortEpisodeQueueItems<T extends SortableEpisodeQueueItem>(
  items: readonly T[]
): T[] {
  if (items.length <= 1) return [...items];

  const earliestByAnime = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const groupKey = item.animeSlug || `__single_${i}`;
    const ts =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
        ? item.createdAt
        : i;
    const existing = earliestByAnime.get(groupKey);
    if (existing === undefined || ts < existing) {
      earliestByAnime.set(groupKey, ts);
    }
  }

  return [...items].sort((a, b) => {
    const groupA = a.animeSlug || a.id;
    const groupB = b.animeSlug || b.id;
    if (groupA !== groupB) {
      const tsA = earliestByAnime.get(groupA) ?? Number.MAX_SAFE_INTEGER;
      const tsB = earliestByAnime.get(groupB) ?? Number.MAX_SAFE_INTEGER;
      if (tsA !== tsB) return tsA - tsB;
      return groupA.localeCompare(groupB);
    }
    const seasonDiff = (a.seasonNumber ?? 1) - (b.seasonNumber ?? 1);
    if (seasonDiff !== 0) return seasonDiff;
    const epDiff = (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0);
    if (epDiff !== 0) return epDiff;
    return (a.createdAt ?? 0) - (b.createdAt ?? 0);
  });
}

/**
 * Checks whether an earlier episode in the same anime series is still paused
 * so queued later episodes wait in strict 1 -> 2 -> ... -> 10 order instead of skipping ahead.
 */
export function hasEarlierPausedEpisode<
  TCand extends SortableEpisodeQueueItem & { phase: DownloadQueuePhase },
  TOther extends SortableEpisodeQueueItem & { phase: DownloadQueuePhase } = TCand
>(candidate: TCand, allActiveItems: readonly TOther[]): boolean {
  if (!candidate.animeSlug) return false;
  const candSeason = candidate.seasonNumber ?? 1;
  const candEp = candidate.episodeNumber ?? 0;
  return allActiveItems.some((other) => {
    if (other.id === candidate.id) return false;
    if (other.animeSlug !== candidate.animeSlug) return false;
    const otherSeason = other.seasonNumber ?? 1;
    const otherEp = other.episodeNumber ?? 0;
    return otherSeason < candSeason || (otherSeason === candSeason && otherEp < candEp);
  });
}

/**
 * Determines whether the episode queue can immediately launch the next queued episode.
 * Ensures strict 1-at-a-time sequential execution while guaranteeing immediate handoff
 * once the preceding episode is removed from active state upon completion or cancellation.
 */
export function hasBlockingActiveEpisode(
  activeEpisodeItems: ReadonlyArray<{ phase: DownloadQueuePhase }>
): boolean {
  return activeEpisodeItems.some(
    (d) =>
      d.phase === 'preparing' ||
      d.phase === 'downloading' ||
      d.phase === 'saving' ||
      d.phase === 'background' ||
      d.phase === 'failed'
  );
}

/**
 * Used inside the Service Worker takeover pump (when no foreground window is visible):
 * only OS BackgroundFetch ('background') or explicit 'failed' head jobs prevent the
 * Service Worker from resuming the head episode in background.
 */
export function hasBlockingSwTakeoverEpisode(
  activeEpisodeItems: ReadonlyArray<{ phase: DownloadQueuePhase }>
): boolean {
  return activeEpisodeItems.some(
    (d) => d.phase === 'background' || d.phase === 'failed'
  );
}

export interface PersistedDownloadJobLike {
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

/**
 * Serializes active/queued download jobs synchronously for localStorage backup so
 * older Android browsers that kill tabs/apps before IndexedDB flushes can still
 * restore and auto-resume every download with its full payload.
 */
export function serializeQueueJobsMirror(jobs: readonly PersistedDownloadJobLike[]): string {
  const sanitized = jobs.map((job) => {
    if (
      job.kind === 'manga' &&
      job.payload &&
      typeof job.payload === 'object' &&
      'existingPages' in (job.payload as Record<string, unknown>)
    ) {
      const { existingPages: _drop, ...rest } = job.payload as Record<string, unknown>;
      return { ...job, payload: rest };
    }
    return job;
  });
  return JSON.stringify(sanitized);
}

/**
 * Safely parses stored queue mirror JSON from localStorage, filtering invalid items.
 */
export function parseQueueJobsMirror(raw: string | null): PersistedDownloadJobLike[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
      ? Object.values(parsed as Record<string, unknown>)
      : [];

    const valid: PersistedDownloadJobLike[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<PersistedDownloadJobLike>;
      if (typeof rec.id !== 'string' || !rec.id || !rec.kind || typeof rec.title !== 'string') {
        continue;
      }
      valid.push({
        id: rec.id,
        kind: rec.kind,
        phase: rec.phase || 'paused',
        progress: typeof rec.progress === 'number' ? rec.progress : 0,
        title: rec.title,
        subtitle: typeof rec.subtitle === 'string' ? rec.subtitle : '',
        animeSlug: rec.animeSlug,
        posterImage: rec.posterImage,
        seasonNumber: rec.seasonNumber,
        episodeNumber: rec.episodeNumber,
        audioTrack: rec.audioTrack,
        quality: rec.quality,
        receivedBytes: rec.receivedBytes,
        estimatedTotalBytes: rec.estimatedTotalBytes,
        completedSegments: rec.completedSegments,
        totalSegments: rec.totalSegments,
        errorMessage: rec.errorMessage,
        bgFetchId: rec.bgFetchId,
        payload: rec.payload ?? null,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
        updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now(),
      });
    }
    return valid;
  } catch {
    return [];
  }
}

/**
 * Reconciles IndexedDB download jobs with the synchronous localStorage mirror so
 * jobs flushed before an app kill never lose their payload or progress, while
 * fresher progress from IndexedDB / Service Worker wins cleanly.
 */
export function mergeRestoredDownloadJobs<T extends PersistedDownloadJobLike>(
  idbJobs: readonly T[],
  mirrorJobs: readonly T[]
): T[] {
  const byId = new Map<string, T>();

  for (const job of mirrorJobs) {
    byId.set(job.id, job);
  }

  for (const idbJob of idbJobs) {
    const existing = byId.get(idbJob.id);
    if (!existing) {
      byId.set(idbJob.id, idbJob);
      continue;
    }

    const preferIdbMeta = (idbJob.updatedAt || 0) >= (existing.updatedAt || 0);
    const primary = preferIdbMeta ? idbJob : existing;
    const secondary = preferIdbMeta ? existing : idbJob;

    byId.set(idbJob.id, {
      ...primary,
      payload: idbJob.payload ?? existing.payload ?? null,
      progress: Math.max(primary.progress || 0, secondary.progress || 0),
      receivedBytes:
        Math.max(primary.receivedBytes || 0, secondary.receivedBytes || 0) ||
        primary.receivedBytes ||
        secondary.receivedBytes,
      completedSegments:
        Math.max(primary.completedSegments || 0, secondary.completedSegments || 0) ||
        primary.completedSegments ||
        secondary.completedSegments,
      totalSegments: primary.totalSegments || secondary.totalSegments,
      estimatedTotalBytes: primary.estimatedTotalBytes || secondary.estimatedTotalBytes,
      createdAt: Math.min(primary.createdAt || Date.now(), secondary.createdAt || Date.now()),
    });
  }

  return sortEpisodeQueueItems(Array.from(byId.values()));
}

export interface OfflineStorageCategorySegment {
  key: 'episodes' | 'manga' | 'novels';
  label: string;
  count: number;
  bytes: number;
  sharePercent: number;
}

export interface OfflineStorageUsageBreakdown {
  totalOfflineBytes: number;
  partialOfflineBytes: number;
  episodeCount: number;
  mangaChapterCount: number;
  novelChapterCount: number;
  totalItemsCount: number;
  hasCachedMedia: boolean;
  availableDeviceBytes: number | null;
  deviceQuotaBytes: number | null;
  deviceUsageBytes: number | null;
  offlineShareOfQuotaPercent: number | null;
  segments: OfflineStorageCategorySegment[];
}

export interface OfflineStorageSummaryInput {
  episodeCount: number;
  mangaChapterCount: number;
  novelChapterCount: number;
  episodeBytes: number;
  mangaBytes: number;
  novelBytes: number;
  partialOfflineBytes?: number;
  totalOfflineBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
  appCacheBytes?: number | null;
  isStoragePersisted?: boolean | null;
}

/**
 * Computes structured Storage Usage breakdown for the Profile settings view
 * including category proportions, in-progress partial downloads, item counts,
 * and accurate device quota share.
 */
export function buildOfflineStorageUsageBreakdown(
  summary: OfflineStorageSummaryInput
): OfflineStorageUsageBreakdown {
  const episodeBytes = Math.max(0, summary.episodeBytes || 0);
  const mangaBytes = Math.max(0, summary.mangaBytes || 0);
  const novelBytes = Math.max(0, summary.novelBytes || 0);
  const partialOfflineBytes = Math.max(0, summary.partialOfflineBytes || 0);
  const totalOfflineBytes = Math.max(
    summary.totalOfflineBytes || 0,
    episodeBytes + mangaBytes + novelBytes + partialOfflineBytes
  );

  const episodeCount = Math.max(0, summary.episodeCount || 0);
  const mangaChapterCount = Math.max(0, summary.mangaChapterCount || 0);
  const novelChapterCount = Math.max(0, summary.novelChapterCount || 0);
  const totalItemsCount = episodeCount + mangaChapterCount + novelChapterCount;

  const device = calculateDeviceStorageBreakdown(
    summary.browserQuotaBytes,
    summary.browserUsageBytes,
    totalOfflineBytes
  );

  const offlineShareOfQuotaPercent =
    device.hasDeviceQuota && summary.browserQuotaBytes && summary.browserQuotaBytes > 0
      ? Math.min(100, Math.round((totalOfflineBytes / summary.browserQuotaBytes) * 1000) / 10)
      : null;

  const share = (bytes: number): number => {
    if (totalOfflineBytes <= 0 || bytes <= 0) return 0;
    return Math.min(100, Math.max(1, Math.round((bytes / totalOfflineBytes) * 100)));
  };

  return {
    totalOfflineBytes,
    partialOfflineBytes,
    episodeCount,
    mangaChapterCount,
    novelChapterCount,
    totalItemsCount,
    hasCachedMedia: totalOfflineBytes > 0 || totalItemsCount > 0,
    availableDeviceBytes: device.availableBytes,
    deviceQuotaBytes: device.hasDeviceQuota ? summary.browserQuotaBytes : null,
    deviceUsageBytes: device.effectiveUsageBytes,
    offlineShareOfQuotaPercent,
    segments: [
      {
        key: 'episodes',
        label: 'Episodes',
        count: episodeCount,
        bytes: episodeBytes,
        sharePercent: share(episodeBytes),
      },
      {
        key: 'manga',
        label: 'Manga Chapters',
        count: mangaChapterCount,
        bytes: mangaBytes,
        sharePercent: share(mangaBytes),
      },
      {
        key: 'novels',
        label: 'Novel Chapters',
        count: novelChapterCount,
        bytes: novelBytes,
        sharePercent: share(novelBytes),
      },
    ],
  };
}

