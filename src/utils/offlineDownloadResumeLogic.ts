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
  /the internet connection appears to be offline/i,
  /fetch.*aborted/i,
  /time(d)?\s*out/i,
  /returned (429|500|502|503|504)\b/i,
  /\((429|500|502|503|504)\)/i,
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
  availableBytes: number | null;
  usedPercent: number | null;
}

/**
 * Calculates remaining device storage and percentage used from Web Storage API quota estimates.
 */
export function calculateDeviceStorageBreakdown(
  quotaBytes: number | null,
  usageBytes: number | null
): DeviceStorageBreakdown {
  if (
    quotaBytes === null ||
    usageBytes === null ||
    !Number.isFinite(quotaBytes) ||
    !Number.isFinite(usageBytes) ||
    quotaBytes <= 0
  ) {
    return { hasDeviceQuota: false, availableBytes: null, usedPercent: null };
  }
  const safeUsage = Math.max(0, usageBytes);
  const availableBytes = Math.max(0, quotaBytes - safeUsage);
  const usedPercent = Math.min(100, Math.max(0, Math.round((safeUsage / quotaBytes) * 100)));
  return {
    hasDeviceQuota: true,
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

