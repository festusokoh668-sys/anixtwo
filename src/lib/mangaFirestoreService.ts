import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from './firebase';
import { bumpLiveAppSync } from './firestoreService';
import type {
  Manga,
  MangaChapter,
  MangaLibraryEntry,
  MangaLibraryStatus,
  MangaPage,
  MangaReadingHistoryEntry,
  MangaReadingProgress,
  MangaReview,
} from '../types/manga';

function toMillis(ts: unknown): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'number') return ts;
  return Date.now();
}

function clampString(val: string, max: number): string {
  return val.trim().slice(0, max);
}

function isDocNotFoundError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: unknown }).code).toLowerCase()
      : '';
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return code === 'not-found' || msg.includes('no document to update');
}

const MANGA_CACHE_TTL_MS = 15 * 60 * 1000;
const MANGA_CATALOG_CACHE_KEY = 'twintails_v2_manga_catalog_cache';
const MANGA_CHAPTERS_CACHE_KEY = 'twintails_v2_manga_chapters_cache';
const MANGA_PAGES_CACHE_KEY = 'twintails_v2_manga_pages_cache';

const mangaMemoryCache = new Map<string, { data: unknown; expiresAt: number }>();

function readMangaCache<T>(key: string): T | null {
  const mem = mangaMemoryCache.get(key);
  if (mem && Date.now() < mem.expiresAt) {
    return mem.data as T;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
        if (
          typeof parsed.savedAt === 'number' &&
          Date.now() - parsed.savedAt < MANGA_CACHE_TTL_MS &&
          parsed.data !== undefined
        ) {
          mangaMemoryCache.set(key, {
            data: parsed.data,
            expiresAt: parsed.savedAt + MANGA_CACHE_TTL_MS,
          });
          return parsed.data;
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeMangaCache<T>(key: string, data: T): void {
  const now = Date.now();
  mangaMemoryCache.set(key, { data, expiresAt: now + MANGA_CACHE_TTL_MS });
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify({ savedAt: now, data }));
    }
  } catch {
    // ignore storage quota errors; in-memory cache remains active
  }
}

function clearMangaCache(key: string): void {
  mangaMemoryCache.delete(key);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

const knownMangaLibraryDocs = new Set<string>();
const knownReadingProgressDocs = new Set<string>();
const knownReadingHistoryDocs = new Set<string>();
const knownMangaReviewDocs = new Set<string>();

let inFlightMangaCatalog: Promise<Manga[]> | null = null;
let inFlightMangaChapters: Promise<MangaChapter[]> | null = null;
let inFlightMangaPages: Promise<MangaPage[]> | null = null;

// ------------------------------------------------------------------
// Manga Catalog Overrides & Admin Management
// ------------------------------------------------------------------

function mapMangaCatalogDocs(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>
): Manga[] {
  return docs.map((d) => {
    const data = d.data();
    return {
      id: String(data.id || d.id),
      slug: String(data.slug || d.id),
      anilistId: typeof data.anilistId === 'number' ? data.anilistId : undefined,
      linkedAnimeSlug:
        typeof data.linkedAnimeSlug === 'string' && data.linkedAnimeSlug
          ? data.linkedAnimeSlug
          : undefined,
      title: String(data.title || 'Untitled Manga'),
      alternativeTitle: String(data.alternativeTitle || ''),
      author: String(data.author || 'Unknown Author'),
      artist: String(data.artist || data.author || 'Unknown Artist'),
      synopsis: String(data.synopsis || ''),
      genres: Array.isArray(data.genres) ? data.genres.map(String) : ['Action'],
      releaseYear: Number(data.releaseYear) || 2024,
      publicationStatus: (data.publicationStatus as Manga['publicationStatus']) || 'Ongoing',
      demographic: (data.demographic as Manga['demographic']) || 'Shonen',
      totalChapters: Number(data.totalChapters) || 0,
      latestChapterNumber: Number(data.latestChapterNumber) || 1,
      latestChapterTitle: String(data.latestChapterTitle || 'Chapter 1'),
      communityRating: Number(data.communityRating) || 8.5,
      ratingCount: Number(data.ratingCount) || 100,
      popularityScore: Number(data.popularityScore) || 80,
      readCount: Number(data.readCount) || 0,
      coverImage: String(data.coverImage || ''),
      bannerImage: String(data.bannerImage || ''),
      collections: Array.isArray(data.collections)
        ? (data.collections as Manga['collections'])
        : [],
      chapters: [],
      similarMangaIds: Array.isArray(data.similarMangaIds)
        ? data.similarMangaIds.map(String)
        : [],
      isFeatured: Boolean(data.isFeatured),
      isTrending: Boolean(data.isTrending),
      isNewRelease: Boolean(data.isNewRelease),
      deleted: Boolean(data.deleted),
    };
  });
}

export function invalidateMangaCatalogCache(): void {
  clearMangaCache(MANGA_CATALOG_CACHE_KEY);
}

export async function fetchMangaCatalogOverridesCached(): Promise<Manga[]> {
  const cached = readMangaCache<Manga[]>(MANGA_CATALOG_CACHE_KEY);
  if (cached) return cached;
  if (inFlightMangaCatalog) return inFlightMangaCatalog;

  inFlightMangaCatalog = getDocs(collection(db, 'mangaCatalog'))
    .then((snap) => {
      const items = mapMangaCatalogDocs(snap.docs);
      writeMangaCache(MANGA_CATALOG_CACHE_KEY, items);
      return items;
    })
    .finally(() => {
      inFlightMangaCatalog = null;
    });
  return inFlightMangaCatalog;
}

export function subscribeMangaCatalogOverrides(
  onData: (items: Manga[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'mangaCatalog'),
    (snap) => {
      const items = mapMangaCatalogDocs(snap.docs);
      writeMangaCache(MANGA_CATALOG_CACHE_KEY, items);
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'mangaCatalog');
    }
  );
}

export async function saveMangaCatalogItem(manga: Manga, updatedBy: string): Promise<void> {
  const safeId =
    manga.id.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 128) ||
    `manga-${Date.now()}`;
  const safeSlug =
    (manga.slug || safeId)
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 128) || safeId;
  const ref = doc(db, 'mangaCatalog', safeId);

  const payload: Record<string, unknown> = {
    id: safeId,
    slug: safeSlug,
    title: clampString(manga.title, 160) || 'Untitled Manga',
    alternativeTitle: clampString(manga.alternativeTitle || '', 160),
    author: clampString(manga.author || 'Staff', 120),
    artist: clampString(manga.artist || manga.author || 'Staff', 120),
    synopsis: clampString(manga.synopsis || '', 2000),
    genres: manga.genres.slice(0, 12),
    releaseYear: Math.max(1950, Math.min(2100, Math.round(manga.releaseYear || 2024))),
    publicationStatus: manga.publicationStatus || 'Ongoing',
    demographic: manga.demographic || 'Shonen',
    totalChapters: Math.max(0, Math.min(10000, Math.round(manga.totalChapters || 0))),
    latestChapterNumber: Math.max(0, Math.min(10000, Number(manga.latestChapterNumber) || 1)),
    latestChapterTitle: clampString(manga.latestChapterTitle || 'Chapter 1', 160),
    communityRating: Math.max(0, Math.min(10, Number(manga.communityRating) || 8.5)),
    ratingCount: Math.max(0, Math.round(manga.ratingCount || 100)),
    popularityScore: Math.max(0, Math.min(100, Number(manga.popularityScore) || 80)),
    readCount: Math.max(0, Math.round(manga.readCount || 0)),
    coverImage: (manga.coverImage || '').slice(0, 300000),
    bannerImage: (manga.bannerImage || '').slice(0, 300000),
    collections: manga.collections.slice(0, 16),
    similarMangaIds: manga.similarMangaIds.slice(0, 20),
    isFeatured: Boolean(manga.isFeatured),
    isTrending: Boolean(manga.isTrending),
    isNewRelease: Boolean(manga.isNewRelease),
    deleted: Boolean(manga.deleted),
    updatedBy,
    updatedAt: serverTimestamp(),
  };

  if (typeof manga.anilistId === 'number' && Number.isInteger(manga.anilistId)) {
    payload.anilistId = manga.anilistId;
  }
  if (typeof manga.linkedAnimeSlug === 'string' && manga.linkedAnimeSlug.trim()) {
    payload.linkedAnimeSlug = clampString(manga.linkedAnimeSlug, 128);
  }

  try {
    await setDoc(ref, payload);
    invalidateMangaCatalogCache();
    void bumpLiveAppSync({ bumpManga: true, updatedBy }).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `mangaCatalog/${safeId}`);
  }
}

// ------------------------------------------------------------------
// Manga Chapters & Pages
// ------------------------------------------------------------------

function mapMangaChapterDocs(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>
): MangaChapter[] {
  return docs.map((d) => {
    const data = d.data();
    return {
      id: String(data.id || d.id),
      mangaId: String(data.mangaId),
      chapterNumber: Number(data.chapterNumber) || 1,
      volume: typeof data.volume === 'number' ? data.volume : undefined,
      title: String(data.title || `Chapter ${data.chapterNumber || 1}`),
      releaseDate: String(data.releaseDate || ''),
      pageCount: Number(data.pageCount) || 0,
      sourceType: (data.sourceType as MangaChapter['sourceType']) || 'pages',
      externalUrl: typeof data.externalUrl === 'string' ? data.externalUrl : '',
      externalProvider: typeof data.externalProvider === 'string' ? data.externalProvider : '',
      licenseNote: String(data.licenseNote || ''),
      isPublished: data.isPublished !== false,
      pages: [],
    };
  });
}

function mapMangaPageDocs(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>
): MangaPage[] {
  return docs.map((d) => {
    const data = d.data();
    return {
      id: String(data.id || d.id),
      mangaId: String(data.mangaId),
      chapterId: String(data.chapterId),
      pageNumber: Number(data.pageNumber) || 1,
      imageUrl: String(data.imageUrl || ''),
      caption: typeof data.caption === 'string' ? data.caption : undefined,
    };
  });
}

export function invalidateMangaChaptersAndPagesCache(): void {
  clearMangaCache(MANGA_CHAPTERS_CACHE_KEY);
  clearMangaCache(MANGA_PAGES_CACHE_KEY);
}

export async function fetchMangaChaptersCached(): Promise<MangaChapter[]> {
  const cached = readMangaCache<MangaChapter[]>(MANGA_CHAPTERS_CACHE_KEY);
  if (cached) return cached;
  if (inFlightMangaChapters) return inFlightMangaChapters;

  inFlightMangaChapters = getDocs(collection(db, 'mangaChapters'))
    .then((snap) => {
      const items = mapMangaChapterDocs(snap.docs);
      writeMangaCache(MANGA_CHAPTERS_CACHE_KEY, items);
      return items;
    })
    .finally(() => {
      inFlightMangaChapters = null;
    });
  return inFlightMangaChapters;
}

export async function fetchMangaPagesCached(): Promise<MangaPage[]> {
  const cached = readMangaCache<MangaPage[]>(MANGA_PAGES_CACHE_KEY);
  if (cached) return cached;
  if (inFlightMangaPages) return inFlightMangaPages;

  inFlightMangaPages = getDocs(collection(db, 'mangaPages'))
    .then((snap) => {
      const items = mapMangaPageDocs(snap.docs);
      writeMangaCache(MANGA_PAGES_CACHE_KEY, items);
      return items;
    })
    .finally(() => {
      inFlightMangaPages = null;
    });
  return inFlightMangaPages;
}

export function subscribeMangaChapters(
  onData: (chapters: MangaChapter[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'mangaChapters'),
    (snap) => {
      const chapters = mapMangaChapterDocs(snap.docs);
      writeMangaCache(MANGA_CHAPTERS_CACHE_KEY, chapters);
      onData(chapters);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'mangaChapters');
    }
  );
}

export function subscribeMangaPages(
  onData: (pages: MangaPage[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'mangaPages'),
    (snap) => {
      const pages = mapMangaPageDocs(snap.docs);
      writeMangaCache(MANGA_PAGES_CACHE_KEY, pages);
      onData(pages);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'mangaPages');
    }
  );
}

export async function saveMangaChapterWithPages(
  chapter: MangaChapter,
  updatedBy: string
): Promise<void> {
  const safeId =
    chapter.id.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 160) ||
    `${chapter.mangaId}__ch-${chapter.chapterNumber}`;
  const chRef = doc(db, 'mangaChapters', safeId);

  const payload: Record<string, unknown> = {
    id: safeId,
    mangaId: chapter.mangaId,
    chapterNumber: Math.max(0, Math.min(10000, Number(chapter.chapterNumber) || 1)),
    title: clampString(chapter.title || `Chapter ${chapter.chapterNumber}`, 160),
    releaseDate: clampString(chapter.releaseDate || new Date().toISOString().slice(0, 10), 32),
    pageCount: Math.max(0, Math.min(500, chapter.pages.length || chapter.pageCount || 0)),
    sourceType: chapter.sourceType || 'pages',
    licenseNote: clampString(chapter.licenseNote || 'Sora Manga Reader', 240),
    isPublished: chapter.isPublished !== false,
    updatedBy,
    updatedAt: serverTimestamp(),
  };

  if (typeof chapter.volume === 'number' && Number.isInteger(chapter.volume) && chapter.volume >= 0) {
    payload.volume = chapter.volume;
  }
  if (chapter.externalUrl) {
    payload.externalUrl = clampString(chapter.externalUrl, 500);
  }
  if (chapter.externalProvider) {
    payload.externalProvider = clampString(chapter.externalProvider, 100);
  }

  try {
    await setDoc(chRef, payload);

    for (let i = 0; i < chapter.pages.length; i += 1) {
      const p = chapter.pages[i];
      const pageNum = p.pageNumber || i + 1;
      const safePageId = `${safeId}__p-${pageNum}`.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 200);
      const pagePayload: Record<string, unknown> = {
        id: safePageId,
        mangaId: chapter.mangaId,
        chapterId: safeId,
        pageNumber: pageNum,
        imageUrl: p.imageUrl.slice(0, 300000),
        updatedBy,
        updatedAt: serverTimestamp(),
      };
      if (p.caption) {
        pagePayload.caption = clampString(p.caption, 200);
      }
      await setDoc(doc(db, 'mangaPages', safePageId), pagePayload);
    }
    invalidateMangaChaptersAndPagesCache();
    void bumpLiveAppSync({ bumpManga: true, updatedBy }).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `mangaChapters/${safeId}`);
  }
}

export async function deleteMangaChapterById(
  chapterId: string,
  pageIds: string[],
  updatedBy?: string
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'mangaChapters', chapterId));
    for (const pid of pageIds) {
      await deleteDoc(doc(db, 'mangaPages', pid)).catch(() => {});
    }
    invalidateMangaChaptersAndPagesCache();
    if (updatedBy) {
      void bumpLiveAppSync({ bumpManga: true, updatedBy }).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `mangaChapters/${chapterId}`);
  }
}

// ------------------------------------------------------------------
// Manga Library (Saved / Followed / Favorites)
// ------------------------------------------------------------------

export function subscribeMangaLibrary(
  uid: string,
  onData: (entries: MangaLibraryEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(
    collection(db, 'users', uid, 'mangaLibrary'),
    where('userId', '==', uid),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: MangaLibraryEntry[] = snap.docs.map((d) => {
        knownMangaLibraryDocs.add(`${uid}__${d.id}`);
        const data = d.data();
        return {
          userId: String(data.userId),
          mangaId: String(data.mangaId),
          status: (data.status as MangaLibraryStatus) || 'reading',
          isFollowing: Boolean(data.isFollowing),
          isFavorite: Boolean(data.isFavorite),
          addedAt: toMillis(data.addedAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `users/${uid}/mangaLibrary`);
    }
  );
}

export async function upsertMangaLibraryEntry(
  uid: string,
  mangaId: string,
  status: MangaLibraryStatus,
  isFollowing: boolean,
  isFavorite: boolean
): Promise<void> {
  const ref = doc(db, 'users', uid, 'mangaLibrary', mangaId);
  const key = `${uid}__${mangaId}`;
  const patch = {
    status,
    isFollowing,
    isFavorite,
    updatedAt: serverTimestamp(),
  };

  try {
    if (knownMangaLibraryDocs.has(key)) {
      try {
        await updateDoc(ref, patch);
        return;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownMangaLibraryDocs.delete(key);
      }
    }

    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, patch);
    } else {
      await setDoc(ref, {
        userId: uid,
        mangaId,
        ...patch,
        addedAt: serverTimestamp(),
      });
    }
    knownMangaLibraryDocs.add(key);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/mangaLibrary/${mangaId}`);
  }
}

export async function removeMangaLibraryEntry(uid: string, mangaId: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'mangaLibrary', mangaId);
  try {
    await deleteDoc(ref);
    knownMangaLibraryDocs.delete(`${uid}__${mangaId}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}/mangaLibrary/${mangaId}`);
  }
}

// ------------------------------------------------------------------
// Reading Progress & Reading History
// ------------------------------------------------------------------

export function subscribeReadingProgress(
  uid: string,
  onData: (entries: MangaReadingProgress[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(
    collection(db, 'users', uid, 'readingProgress'),
    where('userId', '==', uid),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: MangaReadingProgress[] = snap.docs.map((d) => {
        knownReadingProgressDocs.add(`${uid}__${d.id}`);
        const data = d.data();
        return {
          userId: String(data.userId),
          mangaId: String(data.mangaId),
          chapterId: String(data.chapterId),
          chapterNumber: Number(data.chapterNumber) || 1,
          chapterTitle: String(data.chapterTitle || 'Chapter'),
          currentPage: Number(data.currentPage) || 1,
          totalPages: Number(data.totalPages) || 1,
          completedChapterIds: Array.isArray(data.completedChapterIds)
            ? data.completedChapterIds.map(String)
            : [],
          lastReadAt: toMillis(data.lastReadAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `users/${uid}/readingProgress`);
    }
  );
}

export function subscribeReadingHistory(
  uid: string,
  onData: (entries: MangaReadingHistoryEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(
    collection(db, 'users', uid, 'readingHistory'),
    where('userId', '==', uid),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: MangaReadingHistoryEntry[] = snap.docs.map((d) => {
        knownReadingHistoryDocs.add(`${uid}__${d.id}`);
        const data = d.data();
        return {
          userId: String(data.userId),
          mangaId: String(data.mangaId),
          chapterId: String(data.chapterId),
          chapterNumber: Number(data.chapterNumber) || 1,
          chapterTitle: String(data.chapterTitle || 'Chapter'),
          lastPage: Number(data.lastPage) || 1,
          totalPages: Number(data.totalPages) || 1,
          completed: Boolean(data.completed),
          lastReadAt: toMillis(data.lastReadAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `users/${uid}/readingHistory`);
    }
  );
}

export async function saveMangaReadingState(params: {
  userId: string;
  mangaId: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  currentPage: number;
  totalPages: number;
  completedChapterIds: string[];
  chapterCompleted: boolean;
}): Promise<void> {
  const safeTotal = Math.max(0, Math.min(1000, Math.round(params.totalPages)));
  const safePage = Math.max(1, Math.min(1000, Math.round(params.currentPage)));
  const safeChNum = Math.max(0, Math.min(10000, Number(params.chapterNumber) || 1));
  const safeTitle = clampString(params.chapterTitle || 'Chapter', 160);
  const safeCompletedIds = Array.from(new Set(params.completedChapterIds)).slice(0, 500);

  const progressRef = doc(db, 'users', params.userId, 'readingProgress', params.mangaId);
  const progressKey = `${params.userId}__${params.mangaId}`;
  const chapterKey = params.chapterId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 180);
  const historyRef = doc(db, 'users', params.userId, 'readingHistory', chapterKey);
  const historyKey = `${params.userId}__${chapterKey}`;

  const progressPatch = {
    chapterId: params.chapterId,
    chapterNumber: safeChNum,
    chapterTitle: safeTitle,
    currentPage: safePage,
    totalPages: safeTotal,
    completedChapterIds: safeCompletedIds,
    lastReadAt: serverTimestamp(),
  };

  const historyPatch = {
    chapterNumber: safeChNum,
    chapterTitle: safeTitle,
    lastPage: safePage,
    totalPages: safeTotal,
    completed: Boolean(params.chapterCompleted),
    lastReadAt: serverTimestamp(),
  };

  try {
    let progUpdated = false;
    if (knownReadingProgressDocs.has(progressKey)) {
      try {
        await updateDoc(progressRef, progressPatch);
        progUpdated = true;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownReadingProgressDocs.delete(progressKey);
      }
    }
    if (!progUpdated) {
      const progSnap = await getDoc(progressRef);
      if (progSnap.exists()) {
        await updateDoc(progressRef, progressPatch);
      } else {
        await setDoc(progressRef, {
          userId: params.userId,
          mangaId: params.mangaId,
          ...progressPatch,
        });
      }
      knownReadingProgressDocs.add(progressKey);
    }

    let histUpdated = false;
    if (knownReadingHistoryDocs.has(historyKey)) {
      try {
        await updateDoc(historyRef, historyPatch);
        histUpdated = true;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownReadingHistoryDocs.delete(historyKey);
      }
    }
    if (!histUpdated) {
      const histSnap = await getDoc(historyRef);
      if (histSnap.exists()) {
        await updateDoc(historyRef, historyPatch);
      } else {
        await setDoc(historyRef, {
          userId: params.userId,
          mangaId: params.mangaId,
          chapterId: params.chapterId,
          ...historyPatch,
        });
      }
      knownReadingHistoryDocs.add(historyKey);
    }
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `users/${params.userId}/readingProgress/${params.mangaId}`
    );
  }
}

// ------------------------------------------------------------------
// Manga Community Ratings & Reviews
// ------------------------------------------------------------------

export function subscribeMangaReviews(
  mangaId: string,
  onData: (reviews: MangaReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'mangaReviews'), where('mangaId', '==', mangaId));
  return onSnapshot(
    q,
    (snap) => {
      const items: MangaReview[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          mangaId: String(data.mangaId),
          userId: String(data.userId),
          authorName: String(data.authorName),
          authorPhoto: String(data.authorPhoto || ''),
          rating: Number(data.rating),
          title: String(data.title),
          body: String(data.body),
          createdAt: toMillis(data.createdAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'mangaReviews');
    }
  );
}

export function subscribeAllMangaReviews(
  onData: (reviews: MangaReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'mangaReviews'),
    (snap) => {
      const items: MangaReview[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            mangaId: String(data.mangaId),
            userId: String(data.userId),
            authorName: String(data.authorName),
            authorPhoto: String(data.authorPhoto || ''),
            rating: Number(data.rating),
            title: String(data.title),
            body: String(data.body),
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'mangaReviews');
    }
  );
}

export async function upsertMangaReview(params: {
  mangaId: string;
  userId: string;
  authorName: string;
  authorPhoto: string;
  rating: number;
  title: string;
  body: string;
}): Promise<void> {
  const reviewId = `${params.mangaId}__${params.userId}`;
  const ref = doc(db, 'mangaReviews', reviewId);
  const safeRating = Math.max(1, Math.min(10, Math.round(params.rating)));
  const safeTitle = clampString(params.title, 120);
  const safeBody = clampString(params.body, 2000);
  const safeAuthor = clampString(params.authorName || 'Member', 60);
  const safePhoto = (params.authorPhoto || '').slice(0, 60000);

  const patch = {
    rating: safeRating,
    title: safeTitle,
    body: safeBody,
    authorName: safeAuthor,
    authorPhoto: safePhoto,
    updatedAt: serverTimestamp(),
  };

  try {
    if (knownMangaReviewDocs.has(reviewId)) {
      try {
        await updateDoc(ref, patch);
        return;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownMangaReviewDocs.delete(reviewId);
      }
    }

    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, patch);
    } else {
      await setDoc(ref, {
        mangaId: params.mangaId,
        userId: params.userId,
        ...patch,
        createdAt: serverTimestamp(),
      });
    }
    knownMangaReviewDocs.add(reviewId);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `mangaReviews/${reviewId}`);
  }
}

export async function deleteMangaReview(mangaId: string, userId: string): Promise<void> {
  const reviewId = `${mangaId}__${userId}`;
  try {
    await deleteDoc(doc(db, 'mangaReviews', reviewId));
    knownMangaReviewDocs.delete(reviewId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `mangaReviews/${reviewId}`);
  }
}

export async function deleteMangaReviewById(reviewId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'mangaReviews', reviewId));
    knownMangaReviewDocs.delete(reviewId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `mangaReviews/${reviewId}`);
  }
}
