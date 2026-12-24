import type {
  Manga,
  MangaBrowseFilters,
  MangaChapter,
  MangaCollectionTag,
  MangaPage,
  MangaReview,
  ReaderMode,
  ReadingDirection,
} from '../types/manga';
import { sanitizeRealImageUrl } from './animeImageLogic';

export const DEFAULT_MANGA_FILTERS: MangaBrowseFilters = {
  query: '',
  genre: 'All',
  status: 'all',
  demographic: 'all',
  sortBy: 'popular',
};

export function mergeMangaCatalogWithOverrides(
  baseCatalog: Manga[],
  overrides: Manga[]
): Manga[] {
  const overrideMap = new Map(overrides.map((item) => [item.id, item]));
  const merged: Manga[] = [];

  for (const base of baseCatalog) {
    const ov = overrideMap.get(base.id);
    if (ov) {
      if (ov.deleted) continue;
      merged.push({
        ...base,
        ...ov,
        coverImage: sanitizeRealImageUrl(ov.coverImage) || base.coverImage,
        bannerImage: sanitizeRealImageUrl(ov.bannerImage) || base.bannerImage,
        genres: ov.genres && ov.genres.length > 0 ? ov.genres : base.genres,
        collections: ov.collections && ov.collections.length > 0 ? ov.collections : base.collections,
        similarMangaIds:
          ov.similarMangaIds && ov.similarMangaIds.length > 0
            ? ov.similarMangaIds
            : base.similarMangaIds,
        chapters: base.chapters,
        fallbackCoverImage:
          sanitizeRealImageUrl(ov.fallbackCoverImage) || base.fallbackCoverImage,
        fallbackBannerImage:
          sanitizeRealImageUrl(ov.fallbackBannerImage) || base.fallbackBannerImage,
      });
      overrideMap.delete(base.id);
    } else {
      merged.push(base);
    }
  }

  for (const extra of overrideMap.values()) {
    if (!extra.deleted) {
      merged.push({
        ...extra,
        coverImage: sanitizeRealImageUrl(extra.coverImage),
        bannerImage: sanitizeRealImageUrl(extra.bannerImage),
        fallbackCoverImage: sanitizeRealImageUrl(extra.fallbackCoverImage) || undefined,
        fallbackBannerImage: sanitizeRealImageUrl(extra.fallbackBannerImage) || undefined,
      });
    }
  }

  return merged;
}

export function mergeMangaChaptersAndPages(
  mangaList: Manga[],
  adminChapters: MangaChapter[],
  adminPages: MangaPage[]
): Manga[] {
  const pagesByChapter = new Map<string, MangaPage[]>();
  for (const p of adminPages) {
    const existing = pagesByChapter.get(p.chapterId) || [];
    existing.push(p);
    pagesByChapter.set(p.chapterId, existing);
  }
  for (const list of pagesByChapter.values()) {
    list.sort((a, b) => a.pageNumber - b.pageNumber);
  }

  const chaptersByManga = new Map<string, MangaChapter[]>();
  for (const ch of adminChapters) {
    const list = chaptersByManga.get(ch.mangaId) || [];
    list.push(ch);
    chaptersByManga.set(ch.mangaId, list);
  }

  return mangaList.map((manga) => {
    const overrides = chaptersByManga.get(manga.id) || [];
    if (overrides.length === 0 && adminPages.length === 0) {
      return manga;
    }

    const chapterMap = new Map<string, MangaChapter>();
    for (const ch of manga.chapters) {
      const overridePages = pagesByChapter.get(ch.id);
      chapterMap.set(
        ch.id,
        overridePages && overridePages.length > 0
          ? { ...ch, pages: overridePages, pageCount: overridePages.length }
          : ch
      );
    }

    for (const adminCh of overrides) {
      const overridePages = pagesByChapter.get(adminCh.id);
      const base = chapterMap.get(adminCh.id);
      const resolvedPages =
        overridePages && overridePages.length > 0
          ? overridePages
          : adminCh.pages && adminCh.pages.length > 0
            ? adminCh.pages
            : base?.pages || [];

      chapterMap.set(adminCh.id, {
        ...(base || adminCh),
        ...adminCh,
        pages: resolvedPages,
        pageCount: resolvedPages.length || adminCh.pageCount || base?.pageCount || 0,
      });
    }

    const mergedChapters = Array.from(chapterMap.values())
      .filter((ch) => ch.isPublished !== false)
      .sort((a, b) => a.chapterNumber - b.chapterNumber);

    const latestCh = mergedChapters[mergedChapters.length - 1];
    return {
      ...manga,
      chapters: mergedChapters,
      latestChapterNumber: Math.max(manga.latestChapterNumber, latestCh?.chapterNumber ?? 0),
      latestChapterTitle:
        latestCh && latestCh.chapterNumber >= manga.latestChapterNumber
          ? latestCh.title
          : manga.latestChapterTitle,
    };
  });
}

export function getMangaByCollection(
  catalogue: Manga[],
  collection: MangaCollectionTag
): Manga[] {
  return catalogue
    .filter((m) => m.collections.includes(collection) || (collection === 'trending' && m.isTrending))
    .sort((a, b) => b.popularityScore - a.popularityScore || b.readCount - a.readCount);
}

export function filterAndSortManga(
  catalogue: Manga[],
  filters: MangaBrowseFilters
): Manga[] {
  const q = filters.query.trim().toLowerCase();

  const filtered = catalogue.filter((item) => {
    if (q) {
      const hitsTitle = item.title.toLowerCase().includes(q);
      const hitsAlt = item.alternativeTitle.toLowerCase().includes(q);
      const hitsAuthor = item.author.toLowerCase().includes(q);
      const hitsGenre = item.genres.some((g) => g.toLowerCase().includes(q));
      if (!hitsTitle && !hitsAlt && !hitsAuthor && !hitsGenre) return false;
    }

    if (filters.genre && filters.genre !== 'All') {
      if (!item.genres.some((g) => g.toLowerCase() === filters.genre.toLowerCase())) {
        return false;
      }
    }

    if (filters.status !== 'all' && item.publicationStatus !== filters.status) {
      return false;
    }

    if (filters.demographic !== 'all' && item.demographic !== filters.demographic) {
      return false;
    }

    return true;
  });

  const sorted = [...filtered];
  switch (filters.sortBy) {
    case 'alphabetical':
      sorted.sort((a, b) => a.title.localeCompare(b.title));
      break;
    case 'rating':
      sorted.sort((a, b) => b.communityRating - a.communityRating || b.ratingCount - a.ratingCount);
      break;
    case 'most_read':
      sorted.sort((a, b) => b.readCount - a.readCount || b.popularityScore - a.popularityScore);
      break;
    case 'latest':
      sorted.sort(
        (a, b) =>
          (b.isNewRelease ? 1 : 0) - (a.isNewRelease ? 1 : 0) ||
          b.releaseYear - a.releaseYear ||
          b.latestChapterNumber - a.latestChapterNumber
      );
      break;
    case 'popular':
    default:
      sorted.sort((a, b) => b.popularityScore - a.popularityScore || b.readCount - a.readCount);
      break;
  }

  return sorted;
}

export function sortChapters(
  chapters: MangaChapter[],
  order: 'desc' | 'asc' = 'desc'
): MangaChapter[] {
  return [...chapters].sort((a, b) =>
    order === 'desc' ? b.chapterNumber - a.chapterNumber : a.chapterNumber - b.chapterNumber
  );
}

export function findAdjacentChapters(
  chapters: MangaChapter[],
  currentChapterId: string
): { previous: MangaChapter | null; current: MangaChapter | null; next: MangaChapter | null } {
  const ordered = sortChapters(chapters, 'asc');
  const idx = ordered.findIndex((ch) => ch.id === currentChapterId);
  if (idx === -1) return { previous: null, current: null, next: null };

  return {
    previous: idx > 0 ? ordered[idx - 1] : null,
    current: ordered[idx],
    next: idx < ordered.length - 1 ? ordered[idx + 1] : null,
  };
}

export function getPageStepNavigation(params: {
  currentPage: number; // 1-indexed
  totalPages: number;
  mode: ReaderMode;
  direction: ReadingDirection;
  visualAction: 'left' | 'right' | 'forward' | 'backward';
}): { nextPage: number; boundary: 'none' | 'prev_chapter' | 'next_chapter' } {
  const { currentPage, totalPages, mode, direction, visualAction } = params;
  if (totalPages <= 0) return { nextPage: 1, boundary: 'none' };

  const step = mode === 'double' ? 2 : 1;

  let semanticDirection: 'forward' | 'backward';
  if (visualAction === 'forward' || visualAction === 'backward') {
    semanticDirection = visualAction;
  } else if (direction === 'rtl') {
    // Japanese RTL: Left arrow advances forward to the next page; Right arrow goes back
    semanticDirection = visualAction === 'left' ? 'forward' : 'backward';
  } else {
    // LTR: Right arrow advances forward; Left arrow goes back
    semanticDirection = visualAction === 'right' ? 'forward' : 'backward';
  }

  if (semanticDirection === 'forward') {
    const candidate = currentPage + step;
    if (candidate > totalPages) {
      return { nextPage: totalPages, boundary: 'next_chapter' };
    }
    return { nextPage: candidate, boundary: 'none' };
  }

  const candidate = currentPage - step;
  if (candidate < 1) {
    if (currentPage > 1) {
      return { nextPage: 1, boundary: 'none' };
    }
    return { nextPage: 1, boundary: 'prev_chapter' };
  }
  return { nextPage: candidate, boundary: 'none' };
}

export function getVisibleSpreadPages(
  pages: MangaPage[],
  currentPage: number,
  mode: ReaderMode
): MangaPage[] {
  if (pages.length === 0) return [];
  if (mode === 'vertical') return pages;
  const idx = Math.max(0, Math.min(pages.length - 1, currentPage - 1));
  if (mode === 'single') return [pages[idx]];
  const slice = [pages[idx]];
  if (idx + 1 < pages.length) {
    slice.push(pages[idx + 1]);
  }
  return slice;
}

export function computeUnreadChapterCount(
  manga: Manga,
  completedChapterIds: string[]
): number {
  const doneSet = new Set(completedChapterIds);
  const availableChapters = manga.chapters.filter((ch) => ch.isPublished !== false);
  return availableChapters.filter((ch) => !doneSet.has(ch.id)).length;
}

export function getMangaSearchSuggestions(
  catalogue: Manga[],
  query: string,
  limit = 6
): Manga[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return catalogue
    .filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.alternativeTitle.toLowerCase().includes(q) ||
        m.author.toLowerCase().includes(q) ||
        m.genres.some((g) => g.toLowerCase().includes(q))
    )
    .sort((a, b) => {
      const aStarts = a.title.toLowerCase().startsWith(q) ? 1 : 0;
      const bStarts = b.title.toLowerCase().startsWith(q) ? 1 : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;
      return b.popularityScore - a.popularityScore;
    })
    .slice(0, limit);
}

export function computeMangaRatingStats(
  baseRating: number,
  baseCount: number,
  reviews: MangaReview[]
): { averageRating: number; totalCount: number } {
  if (reviews.length === 0) {
    return {
      averageRating: Number(baseRating.toFixed(1)),
      totalCount: baseCount,
    };
  }
  const userSum = reviews.reduce((acc, r) => acc + r.rating, 0);
  const totalCount = baseCount + reviews.length;
  const totalSum = baseRating * baseCount + userSum;
  return {
    averageRating: Number((totalSum / totalCount).toFixed(1)),
    totalCount,
  };
}

export function formatReadCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}K`;
  return String(count);
}
