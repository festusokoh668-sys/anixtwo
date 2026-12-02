import type { Manga, MangaChapter, MangaPage, ReaderMode } from '../types/manga';
import { getOfflineMangaChapterPages } from '../lib/offlineStorage';

export const INITIAL_PREFETCH_BATCH = 6;
export const ROLLING_BATCH_SIZE = 5;
export const PREFETCH_TRIGGER_AHEAD = 3;
export const NEXT_CHAPTER_PRELOAD_REMAINING = 5;

export interface CachedChapterPagesResult {
  pages: MangaPage[];
  providerUsed: string | null;
}

const MAX_CACHED_CHAPTERS = 40;
const chapterPagesCache = new Map<string, CachedChapterPagesResult>();
const inFlightChapterRequests = new Map<string, Promise<CachedChapterPagesResult>>();
const warmedImageUrls = new Set<string>();
const offlineBlobUrls = new Set<string>();

/**
 * Returns how many pages should be mounted/loaded immediately when a chapter opens.
 * Loads up to 6 pages right away so the reader starts fast without choking bandwidth.
 */
export function computeInitialLoadedCount(
  totalPages: number,
  initialBatch = INITIAL_PREFETCH_BATCH
): number {
  if (totalPages <= 0) return 0;
  return Math.min(totalPages, Math.max(1, initialBatch));
}

/**
 * Expands the loaded page window in rolling batches of 5–6 pages as the reader scrolls.
 * When the reader reaches within `triggerAhead` pages of the loaded frontier (or jumps past it),
 * advances the loaded window by `batchSize` pages so upcoming pages are already ready.
 */
export function computeNextLoadedCount(
  currentPage: number,
  totalPages: number,
  currentLoadedCount: number,
  batchSize = ROLLING_BATCH_SIZE,
  triggerAhead = PREFETCH_TRIGGER_AHEAD
): number {
  if (totalPages <= 0) return 0;
  const clampedCurrent = Math.max(1, Math.min(totalPages, currentPage));
  const baseline = Math.max(
    computeInitialLoadedCount(totalPages),
    Math.min(totalPages, currentLoadedCount)
  );

  if (baseline >= totalPages) return totalPages;

  if (clampedCurrent >= baseline - triggerAhead) {
    const expanded = Math.max(baseline + batchSize, clampedCurrent + batchSize);
    return Math.min(totalPages, expanded);
  }

  return baseline;
}

/**
 * Computes the 0-based page indices to prefetch ahead in Slide-by-Slide or Side-by-Side mode.
 * Warms 5 pages ahead in single mode and 6 pages ahead in double mode, plus 1 page behind.
 */
export function computeSlidePreloadIndices(
  currentPage: number,
  totalPages: number,
  mode: ReaderMode = 'single',
  aheadCount?: number
): number[] {
  if (totalPages <= 0) return [];
  const clampedPage = Math.max(1, Math.min(totalPages, currentPage));
  const currentIdx = clampedPage - 1;
  const ahead = aheadCount ?? (mode === 'double' ? 6 : 5);
  const startAhead = mode === 'double' ? currentIdx + 2 : currentIdx + 1;

  const indices: number[] = [];
  for (let i = startAhead; i < Math.min(totalPages, startAhead + ahead); i += 1) {
    indices.push(i);
  }
  if (currentIdx - 1 >= 0) {
    indices.push(currentIdx - 1);
  }
  return indices;
}

/**
 * Returns true when the reader is close enough to the end of a chapter to begin
 * preloading (or seamlessly appending) the next chapter.
 */
export function shouldPreloadNextChapter(
  currentPage: number,
  totalPages: number,
  remainingThreshold = NEXT_CHAPTER_PRELOAD_REMAINING
): boolean {
  if (totalPages <= 0) return false;
  return totalPages - currentPage <= remainingThreshold;
}

/**
 * Classifies a touch gesture into a horizontal slide direction or null if it's a vertical scroll/tap.
 * Returns the visualAction expected by `getPageStepNavigation`:
 * - Swiping finger left (deltaX < 0) -> 'right' (next page in LTR, prev page in RTL)
 * - Swiping finger right (deltaX > 0) -> 'left' (prev page in LTR, next page in RTL)
 */
export function detectHorizontalSwipe(
  deltaX: number,
  deltaY: number,
  minDistance = 45
): 'left' | 'right' | null {
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);
  if (absX < minDistance) return null;
  if (absX <= absY * 1.25) return null;
  return deltaX < 0 ? 'right' : 'left';
}

export function buildChapterCacheKey(
  mangaId: string,
  chapterId: string,
  excludeProviders: string[] = []
): string {
  const excl = excludeProviders.length > 0 ? `__excl:${excludeProviders.join(',')}` : '';
  return `${mangaId}::${chapterId}${excl}`;
}

export function getCachedChapterPages(
  mangaId: string,
  chapterId: string
): CachedChapterPagesResult | undefined {
  return chapterPagesCache.get(buildChapterCacheKey(mangaId, chapterId));
}

export function clearChapterPagesCache(): void {
  for (const url of offlineBlobUrls) {
    URL.revokeObjectURL(url);
  }
  offlineBlobUrls.clear();
  chapterPagesCache.clear();
  inFlightChapterRequests.clear();
  warmedImageUrls.clear();
}

function setCachedChapterPages(key: string, value: CachedChapterPagesResult): void {
  if (chapterPagesCache.size >= MAX_CACHED_CHAPTERS) {
    const oldestKey = chapterPagesCache.keys().next().value;
    if (oldestKey) chapterPagesCache.delete(oldestKey);
  }
  chapterPagesCache.set(key, value);
}

export function hasCustomAdminPages(chapter: MangaChapter | undefined): boolean {
  if (!chapter?.pages?.length) return false;
  return chapter.pages.every(
    (p) => Boolean(p.imageUrl) && !p.imageUrl.includes('/api/manga-sample-page')
  );
}

/**
 * Fetches chapter pages with client-side caching & in-flight deduplication so preloaded
 * chapters open instantaneously when the reader scrolls into or navigates to them.
 * Checks browser-local IndexedDB offline storage first for zero-network offline reading.
 */
export async function fetchChapterPagesCached(params: {
  manga: Manga;
  chapterId: string;
  chapterNumber?: number;
  chapter?: MangaChapter;
  excludeProviders?: string[];
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<CachedChapterPagesResult> {
  const {
    manga,
    chapterId,
    chapterNumber,
    chapter,
    excludeProviders = [],
    forceRefresh = false,
    signal,
  } = params;

  if (hasCustomAdminPages(chapter) && chapter) {
    return {
      pages: chapter.pages,
      providerUsed: 'admin',
    };
  }

  const cacheKey = buildChapterCacheKey(manga.id, chapterId, excludeProviders);
  if (!forceRefresh) {
    const cached = chapterPagesCache.get(cacheKey);
    if (cached && cached.pages.length > 0) {
      return cached;
    }
    const pending = inFlightChapterRequests.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  // Check IndexedDB offline storage first (instant & works 100% offline with zero Firestore calls)
  if (excludeProviders.length === 0 && !forceRefresh) {
    try {
      const offline = await getOfflineMangaChapterPages(manga.slug, chapterId);
      if (offline && offline.pages.length > 0) {
        const mappedOffline: MangaPage[] = offline.pages.map((p) => {
          const blobUrl = URL.createObjectURL(p.blob);
          offlineBlobUrls.add(blobUrl);
          return {
            id: `${chapterId}-offline-p-${p.pageNumber}`,
            mangaId: manga.id,
            chapterId,
            pageNumber: p.pageNumber,
            imageUrl: blobUrl,
          };
        });
        const result: CachedChapterPagesResult = {
          pages: mappedOffline,
          providerUsed: 'offline',
        };
        setCachedChapterPages(cacheKey, result);
        return result;
      }
    } catch {
      // Fall through to online fetch
    }
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('You are offline and this chapter has not been saved to this device yet.');
  }

  const searchParams = new URLSearchParams({
    chapterId,
    title: manga.title,
  });
  if (manga.alternativeTitle) {
    searchParams.set('altTitle', manga.alternativeTitle);
  }
  if (chapterNumber !== undefined && Number.isFinite(chapterNumber)) {
    searchParams.set('chapterNumber', String(chapterNumber));
  }
  if (excludeProviders.length > 0) {
    searchParams.set('exclude', excludeProviders.join(','));
  }

  const task = (async (): Promise<CachedChapterPagesResult> => {
    const res = await fetch(`/api/manga/pages?${searchParams.toString()}`, { signal });
    const json = (await res.json()) as {
      providerUsed?: string;
      pages?: Array<{ pageNumber: number; imageUrl: string }>;
      error?: string;
    };
    if (!res.ok || !json.pages || json.pages.length === 0) {
      throw new Error(json.error || 'Unable to load chapter pages right now.');
    }

    const mapped: MangaPage[] = json.pages.map((p) => ({
      id: `${chapterId}-p-${p.pageNumber}`,
      mangaId: manga.id,
      chapterId,
      pageNumber: p.pageNumber,
      imageUrl: p.imageUrl,
    }));

    const result: CachedChapterPagesResult = {
      pages: mapped,
      providerUsed: json.providerUsed || null,
    };
    setCachedChapterPages(cacheKey, result);
    return result;
  })();

  if (!forceRefresh) {
    inFlightChapterRequests.set(cacheKey, task);
  }

  try {
    return await task;
  } finally {
    if (inFlightChapterRequests.get(cacheKey) === task) {
      inFlightChapterRequests.delete(cacheKey);
    }
  }
}

/**
 * Warms a small batch of page images in the browser cache without firing duplicate requests.
 */
export function warmPageImages(pages: MangaPage[], startIndex = 0, count = INITIAL_PREFETCH_BATCH): void {
  if (typeof Image === 'undefined' || pages.length === 0) return;
  const end = Math.min(pages.length, startIndex + count);
  for (let i = Math.max(0, startIndex); i < end; i += 1) {
    const url = pages[i]?.imageUrl;
    if (!url || warmedImageUrls.has(url)) continue;
    warmedImageUrls.add(url);
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.src = url;
  }
}
