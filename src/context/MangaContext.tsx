import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MANGA_CATALOGUE } from '../data/mangaCatalog';
import { useAuth } from './AuthContext';
import { useLibrary } from './LibraryContext';
import { settleAll } from '../lib/portableFetch';
import {
  deleteMangaChapterById,
  deleteMangaReview,
  deleteMangaReviewById,
  fetchMangaCatalogOverridesCached,
  fetchMangaChaptersCached,
  fetchMangaPagesCached,
  invalidateMangaCatalogCache,
  invalidateMangaChaptersAndPagesCache,
  removeMangaLibraryEntry,
  saveMangaCatalogItem,
  saveMangaChapterWithPages,
  saveMangaReadingState,
  subscribeMangaCatalogOverrides,
  subscribeMangaChapters,
  subscribeMangaLibrary,
  subscribeMangaPages,
  subscribeReadingHistory,
  subscribeReadingProgress,
  upsertMangaLibraryEntry,
  upsertMangaReview,
} from '../lib/mangaFirestoreService';
import type {
  Manga,
  MangaChapter,
  MangaLibraryEntry,
  MangaLibraryStatus,
  MangaPage,
  MangaReadingHistoryEntry,
  MangaReadingProgress,
  ReaderSettings,
} from '../types/manga';
import {
  mapAniListMediaToManga,
  parseAniListRouteId,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import {
  mergeMangaCatalogWithOverrides,
  mergeMangaChaptersAndPages,
} from '../utils/mangaLogic';

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  mode: 'vertical',
  direction: 'rtl',
  fitMode: 'width',
  zoom: 1,
  theme: 'dark',
};

const READER_SETTINGS_STORAGE_KEY = 'anix_reader_settings_v1';
const GUEST_MANGA_LIB_KEY = 'anix_guest_manga_library_v1';
const GUEST_READING_PROG_KEY = 'anix_guest_reading_progress_v1';
const GUEST_READING_HIST_KEY = 'anix_guest_reading_history_v1';
const CACHED_ANILIST_MANGA_KEY = 'anix_cached_anilist_manga_v1';

interface MangaContextValue {
  mangaCatalog: Manga[];
  allKnownManga: Manga[];
  featuredManga: Manga[];
  getMangaBySlug: (slug: string) => Manga | undefined;
  getMangaById: (id: string) => Manga | undefined;
  cacheExternalManga: (items: Manga | Manga[]) => void;
  fetchOrGetMangaBySlug: (slug: string) => Promise<Manga | undefined>;
  loadLiveChapters: (manga: Manga) => Promise<MangaChapter[]>;
  isLoadingLiveChapters: (mangaId: string) => boolean;
  getChapterById: (manga: Manga, chapterId: string) => MangaChapter | undefined;
  mangaLibrary: MangaLibraryEntry[];
  readingProgress: MangaReadingProgress[];
  readingHistory: MangaReadingHistoryEntry[];
  readerSettings: ReaderSettings;
  updateReaderSettings: (settings: Partial<ReaderSettings>) => void;
  getLibraryEntry: (mangaId: string) => MangaLibraryEntry | undefined;
  getProgressForManga: (mangaId: string) => MangaReadingProgress | undefined;
  setLibraryStatus: (
    mangaId: string,
    status: MangaLibraryStatus,
    isFollowing?: boolean,
    isFavorite?: boolean
  ) => Promise<void>;
  toggleFollow: (mangaId: string) => Promise<void>;
  toggleFavoriteManga: (mangaId: string) => Promise<void>;
  removeFromLibrary: (mangaId: string) => Promise<void>;
  recordReadingProgress: (params: {
    mangaId: string;
    chapterId: string;
    chapterNumber: number;
    chapterTitle: string;
    currentPage: number;
    totalPages: number;
    chapterCompleted?: boolean;
    forceRemote?: boolean;
  }) => Promise<void>;
  markChapterRead: (mangaId: string, chapterId: string) => Promise<void>;
  saveAdminManga: (manga: Manga) => Promise<void>;
  deleteAdminManga: (manga: Manga) => Promise<void>;
  saveAdminChapter: (chapter: MangaChapter) => Promise<void>;
  deleteAdminChapter: (chapterId: string, pageIds?: string[]) => Promise<void>;
  submitMangaReview: (params: {
    mangaId: string;
    rating: number;
    title: string;
    body: string;
  }) => Promise<void>;
  deleteMangaReviewAction: (mangaId: string, userId: string) => Promise<void>;
  deleteMangaReviewByIdAction: (reviewId: string) => Promise<void>;
}

const MangaContext = createContext<MangaContextValue | null>(null);

export function MangaProvider({ children }: { children: React.ReactNode }) {
  const { firebaseUser, isAdmin, profile: userProfile } = useAuth();
  const { notify, liveSyncState } = useLibrary();
  const lastMangaRevRef = useRef<number | null>(null);

  const [mangaOverrides, setMangaOverrides] = useState<Manga[]>([]);
  const [adminChapters, setAdminChapters] = useState<MangaChapter[]>([]);
  const [adminPages, setAdminPages] = useState<MangaPage[]>([]);
  const [liveChaptersByManga, setLiveChaptersByManga] = useState<Record<string, MangaChapter[]>>({});
  const liveChaptersByMangaRef = useRef<Record<string, MangaChapter[]>>(liveChaptersByManga);
  liveChaptersByMangaRef.current = liveChaptersByManga;
  const [loadingLiveChaptersMap, setLoadingLiveChaptersMap] = useState<Record<string, boolean>>({});
  const liveFetchInFlightRef = useRef<Record<string, Promise<MangaChapter[]>>>({});
  const lastRemoteReadingSyncRef = useRef<Record<string, number>>({});
  const [cachedExternalManga, setCachedExternalManga] = useState<Record<string, Manga>>(() => {
    try {
      const raw = localStorage.getItem(CACHED_ANILIST_MANGA_KEY);
      if (raw) return JSON.parse(raw) as Record<string, Manga>;
    } catch {
      // ignore
    }
    return {};
  });

  const [mangaLibrary, setMangaLibrary] = useState<MangaLibraryEntry[]>(() => {
    try {
      const raw = localStorage.getItem(GUEST_MANGA_LIB_KEY);
      if (raw) return JSON.parse(raw) as MangaLibraryEntry[];
    } catch {
      // ignore
    }
    return [];
  });

  const [readingProgress, setReadingProgress] = useState<MangaReadingProgress[]>(() => {
    try {
      const raw = localStorage.getItem(GUEST_READING_PROG_KEY);
      if (raw) return JSON.parse(raw) as MangaReadingProgress[];
    } catch {
      // ignore
    }
    return [];
  });

  const [readingHistory, setReadingHistory] = useState<MangaReadingHistoryEntry[]>(() => {
    try {
      const raw = localStorage.getItem(GUEST_READING_HIST_KEY);
      if (raw) return JSON.parse(raw) as MangaReadingHistoryEntry[];
    } catch {
      // ignore
    }
    return [];
  });

  const [readerSettings, setReaderSettings] = useState<ReaderSettings>(() => {
    try {
      const raw = localStorage.getItem(READER_SETTINGS_STORAGE_KEY);
      if (raw) return { ...DEFAULT_READER_SETTINGS, ...JSON.parse(raw) };
    } catch {
      // ignore
    }
    return DEFAULT_READER_SETTINGS;
  });

  const updateReaderSettings = useCallback((updates: Partial<ReaderSettings>) => {
    setReaderSettings((prev) => {
      const hasChange = (Object.keys(updates) as Array<keyof ReaderSettings>).some(
        (key) => updates[key] !== undefined && updates[key] !== prev[key]
      );
      if (!hasChange) return prev;
      const next = { ...prev, ...updates };
      try {
        localStorage.setItem(READER_SETTINGS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Load admin-managed manga catalog, chapters, and pages:
  // Admins subscribe live; regular viewers & guests use 15-min cached reads.
  useEffect(() => {
    if (isAdmin) {
      const unsubCatalog = subscribeMangaCatalogOverrides(
        (items) => setMangaOverrides(items),
        () => {
          // Non-fatal fallback to bundled manga catalog
        }
      );
      const unsubChapters = subscribeMangaChapters(
        (items) => setAdminChapters(items),
        () => {
          // Non-fatal fallback to bundled chapters
        }
      );
      const unsubPages = subscribeMangaPages(
        (items) => setAdminPages(items),
        () => {
          // Non-fatal fallback to bundled pages
        }
      );
      return () => {
        unsubCatalog();
        unsubChapters();
        unsubPages();
      };
    }

    let cancelled = false;
    void settleAll([
      fetchMangaCatalogOverridesCached(),
      fetchMangaChaptersCached(),
      fetchMangaPagesCached(),
    ]).then(([catRes, chRes, pageRes]) => {
      if (cancelled) return;
      if (catRes.status === 'fulfilled') setMangaOverrides(catRes.value);
      if (chRes.status === 'fulfilled') setAdminChapters(chRes.value);
      if (pageRes.status === 'fulfilled') setAdminPages(pageRes.value);
    });

    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  // Immediately invalidate & refresh manga when AI Studio Admin bumps mangaRevision via siteSettings/appSync
  useEffect(() => {
    const rev = liveSyncState.mangaRevision;
    if (isAdmin) {
      lastMangaRevRef.current = rev;
      return;
    }
    const prev = lastMangaRevRef.current;
    lastMangaRevRef.current = rev;
    if (rev <= 0) return;
    if (prev !== null && prev === rev) return;

    let cancelled = false;
    invalidateMangaCatalogCache();
    invalidateMangaChaptersAndPagesCache();
    void settleAll([
      fetchMangaCatalogOverridesCached(),
      fetchMangaChaptersCached(),
      fetchMangaPagesCached(),
    ]).then(([catRes, chRes, pageRes]) => {
      if (cancelled) return;
      if (catRes.status === 'fulfilled') setMangaOverrides(catRes.value);
      if (chRes.status === 'fulfilled') setAdminChapters(chRes.value);
      if (pageRes.status === 'fulfilled') setAdminPages(pageRes.value);
    });

    return () => {
      cancelled = true;
    };
  }, [isAdmin, liveSyncState.mangaRevision]);

  // Subscribe to user Firestore mangaLibrary (or restore guest state when signed out)
  useEffect(() => {
    if (!firebaseUser?.uid) {
      try {
        const raw = localStorage.getItem(GUEST_MANGA_LIB_KEY);
        setMangaLibrary(raw ? (JSON.parse(raw) as MangaLibraryEntry[]) : []);
      } catch {
        setMangaLibrary([]);
      }
      return;
    }
    const unsub = subscribeMangaLibrary(
      firebaseUser.uid,
      (entries) => setMangaLibrary(entries),
      () => {
        // Ignore transient offline/permission errors
      }
    );
    return () => unsub();
  }, [firebaseUser?.uid]);

  // Subscribe to user Firestore readingProgress (or restore guest state when signed out)
  useEffect(() => {
    if (!firebaseUser?.uid) {
      try {
        const raw = localStorage.getItem(GUEST_READING_PROG_KEY);
        setReadingProgress(raw ? (JSON.parse(raw) as MangaReadingProgress[]) : []);
      } catch {
        setReadingProgress([]);
      }
      return;
    }
    const unsub = subscribeReadingProgress(
      firebaseUser.uid,
      (entries) => setReadingProgress(entries),
      () => {
        // Ignore transient offline/permission errors
      }
    );
    return () => unsub();
  }, [firebaseUser?.uid]);

  // Subscribe to user Firestore readingHistory (or restore guest state when signed out)
  useEffect(() => {
    if (!firebaseUser?.uid) {
      try {
        const raw = localStorage.getItem(GUEST_READING_HIST_KEY);
        setReadingHistory(raw ? (JSON.parse(raw) as MangaReadingHistoryEntry[]) : []);
      } catch {
        setReadingHistory([]);
      }
      return;
    }
    const unsub = subscribeReadingHistory(
      firebaseUser.uid,
      (entries) => setReadingHistory(entries),
      () => {
        // Ignore transient offline/permission errors
      }
    );
    return () => unsub();
  }, [firebaseUser?.uid]);

  // Persist guest data to localStorage when not signed in
  useEffect(() => {
    if (!firebaseUser?.uid) {
      try {
        localStorage.setItem(GUEST_MANGA_LIB_KEY, JSON.stringify(mangaLibrary));
      } catch {
        // ignore
      }
    }
  }, [mangaLibrary, firebaseUser?.uid]);

  useEffect(() => {
    if (!firebaseUser?.uid) {
      try {
        localStorage.setItem(GUEST_READING_PROG_KEY, JSON.stringify(readingProgress));
      } catch {
        // ignore
      }
    }
  }, [readingProgress, firebaseUser?.uid]);

  useEffect(() => {
    if (!firebaseUser?.uid) {
      try {
        localStorage.setItem(GUEST_READING_HIST_KEY, JSON.stringify(readingHistory));
      } catch {
        // ignore
      }
    }
  }, [readingHistory, firebaseUser?.uid]);

  // Merged Manga Catalog (with silently loaded live chapters taking priority over placeholder sample spreads)
  const mangaCatalog = useMemo(() => {
    const mergedOverrides = mergeMangaCatalogWithOverrides(MANGA_CATALOGUE, mangaOverrides);
    const withAdmin = mergeMangaChaptersAndPages(mergedOverrides, adminChapters, adminPages);
    return withAdmin.map((m) => {
      const live = liveChaptersByManga[m.id];
      if (!live || live.length === 0) return m;
      const latest = live[live.length - 1];
      return {
        ...m,
        chapters: live,
        totalChapters: Math.max(m.totalChapters, live.length),
        latestChapterNumber: latest ? latest.chapterNumber : m.latestChapterNumber,
        latestChapterTitle: latest ? latest.title : m.latestChapterTitle,
      };
    });
  }, [mangaOverrides, adminChapters, adminPages, liveChaptersByManga]);

  const allKnownManga = useMemo(() => {
    const existingIds = new Set(mangaCatalog.map((m) => m.id));
    const extras = Object.values(cachedExternalManga)
      .filter((m) => !existingIds.has(m.id))
      .map((m) => {
        const live = liveChaptersByManga[m.id];
        if (!live || live.length === 0) return m;
        const latest = live[live.length - 1];
        return {
          ...m,
          chapters: live,
          totalChapters: Math.max(m.totalChapters, live.length),
          latestChapterNumber: latest ? latest.chapterNumber : m.latestChapterNumber,
          latestChapterTitle: latest ? latest.title : m.latestChapterTitle,
        };
      });
    return [...mangaCatalog, ...extras];
  }, [mangaCatalog, cachedExternalManga, liveChaptersByManga]);

  const cacheExternalManga = useCallback((items: Manga | Manga[]) => {
    const list = Array.isArray(items) ? items : [items];
    if (list.length === 0) return;
    setCachedExternalManga((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of list) {
        if (!item?.id) continue;
        if (!next[item.id] || next[item.id].title !== item.title) {
          next[item.id] = item;
          changed = true;
        }
      }
      if (!changed) return prev;
      const entries = Object.entries(next);
      const trimmed =
        entries.length > 100 ? Object.fromEntries(entries.slice(entries.length - 100)) : next;
      try {
        localStorage.setItem(CACHED_ANILIST_MANGA_KEY, JSON.stringify(trimmed));
      } catch {
        // ignore
      }
      return trimmed;
    });
  }, []);

  const featuredManga = useMemo(() => {
    return mangaCatalog
      .filter((m) => m.isFeatured || m.collections.includes('trending'))
      .slice(0, 6);
  }, [mangaCatalog]);

  const getMangaBySlug = useCallback(
    (slug: string) => {
      const anilistId = parseAniListRouteId(slug);
      return allKnownManga.find(
        (m) =>
          m.slug === slug ||
          m.id === slug ||
          (anilistId !== null && m.anilistId === anilistId)
      );
    },
    [allKnownManga]
  );

  const getMangaById = useCallback(
    (id: string) => {
      return allKnownManga.find((m) => m.id === id);
    },
    [allKnownManga]
  );

  const fetchOrGetMangaBySlug = useCallback(
    async (slug: string): Promise<Manga | undefined> => {
      const existing = getMangaBySlug(slug);
      if (existing) return existing;

      const anilistId = parseAniListRouteId(slug);
      if (!anilistId) return undefined;

      try {
        const res = await fetch(`/api/anilist/media?id=${anilistId}&type=MANGA`);
        if (!res.ok) return undefined;
        const data = (await res.json()) as { media?: AniListMediaResult | null };
        if (!data.media) return undefined;
        const mapped = mapAniListMediaToManga(data.media);
        cacheExternalManga(mapped);
        return mapped;
      } catch {
        return undefined;
      }
    },
    [getMangaBySlug, cacheExternalManga]
  );

  const loadLiveChapters = useCallback(async (manga: Manga): Promise<MangaChapter[]> => {
    const existingLive = liveChaptersByMangaRef.current[manga.id];
    if (existingLive && existingLive.length > 0) {
      return existingLive;
    }

    const inFlight = liveFetchInFlightRef.current[manga.id];
    if (inFlight) return inFlight;

    const task = (async () => {
      setLoadingLiveChaptersMap((prev) => ({ ...prev, [manga.id]: true }));
      try {
        const params = new URLSearchParams({ title: manga.title });
        if (manga.alternativeTitle) params.set('altTitle', manga.alternativeTitle);
        const res = await fetch(`/api/manga/chapters?${params.toString()}`);
        if (!res.ok) return manga.chapters;
        const json = (await res.json()) as {
          chapters?: Array<{
            id: string;
            chapterNumber: number;
            volume?: number;
            title: string;
            releaseDate: string;
          }>;
        };
        if (!json.chapters || json.chapters.length === 0) return manga.chapters;

        const mapped: MangaChapter[] = json.chapters.map((ch) => ({
          id: ch.id,
          mangaId: manga.id,
          chapterNumber: ch.chapterNumber,
          volume: ch.volume,
          title: ch.title,
          releaseDate: ch.releaseDate,
          pageCount: 0,
          sourceType: 'pages',
          licenseNote: '',
          isPublished: true,
          pages: [],
        }));

        setLiveChaptersByManga((prev) => ({ ...prev, [manga.id]: mapped }));
        return mapped;
      } catch {
        return manga.chapters;
      } finally {
        setLoadingLiveChaptersMap((prev) => ({ ...prev, [manga.id]: false }));
        delete liveFetchInFlightRef.current[manga.id];
      }
    })();

    liveFetchInFlightRef.current[manga.id] = task;
    return task;
  }, []);

  const isLoadingLiveChapters = useCallback(
    (mangaId: string) => Boolean(loadingLiveChaptersMap[mangaId]),
    [loadingLiveChaptersMap]
  );

  const getChapterById = useCallback(
    (manga: Manga, chapterId: string) => {
      return manga.chapters.find((ch) => ch.id === chapterId);
    },
    []
  );

  const getLibraryEntry = useCallback(
    (mangaId: string) => {
      return mangaLibrary.find((e) => e.mangaId === mangaId);
    },
    [mangaLibrary]
  );

  const getProgressForManga = useCallback(
    (mangaId: string) => {
      return readingProgress.find((p) => p.mangaId === mangaId);
    },
    [readingProgress]
  );

  const setLibraryStatus = useCallback(
    async (
      mangaId: string,
      status: MangaLibraryStatus,
      isFollowing?: boolean,
      isFavorite?: boolean
    ) => {
      const existing = mangaLibrary.find((e) => e.mangaId === mangaId);
      const nextFollowing = isFollowing ?? existing?.isFollowing ?? true;
      const nextFavorite = isFavorite ?? existing?.isFavorite ?? false;

      if (firebaseUser?.uid) {
        await upsertMangaLibraryEntry(
          firebaseUser.uid,
          mangaId,
          status,
          nextFollowing,
          nextFavorite
        );
      } else {
        setMangaLibrary((prev) => {
          const filtered = prev.filter((e) => e.mangaId !== mangaId);
          return [
            ...filtered,
            {
              userId: 'guest',
              mangaId,
              status,
              isFollowing: nextFollowing,
              isFavorite: nextFavorite,
              addedAt: existing?.addedAt || Date.now(),
              updatedAt: Date.now(),
            },
          ];
        });
      }
      notify('success', 'Manga reading status updated.');
    },
    [firebaseUser?.uid, mangaLibrary, notify]
  );

  const toggleFollow = useCallback(
    async (mangaId: string) => {
      const existing = mangaLibrary.find((e) => e.mangaId === mangaId);
      const next = !existing?.isFollowing;
      await setLibraryStatus(
        mangaId,
        existing?.status || 'reading',
        next,
        existing?.isFavorite ?? false
      );
    },
    [mangaLibrary, setLibraryStatus]
  );

  const toggleFavoriteManga = useCallback(
    async (mangaId: string) => {
      const existing = mangaLibrary.find((e) => e.mangaId === mangaId);
      const next = !existing?.isFavorite;
      await setLibraryStatus(
        mangaId,
        existing?.status || 'reading',
        existing?.isFollowing ?? true,
        next
      );
    },
    [mangaLibrary, setLibraryStatus]
  );

  const removeFromLibrary = useCallback(
    async (mangaId: string) => {
      if (firebaseUser?.uid) {
        await removeMangaLibraryEntry(firebaseUser.uid, mangaId);
      } else {
        setMangaLibrary((prev) => prev.filter((e) => e.mangaId !== mangaId));
      }
      notify('info', 'Removed manga from your library.');
    },
    [firebaseUser?.uid, notify]
  );

  const readingProgressRef = useRef<MangaReadingProgress[]>(readingProgress);
  useEffect(() => {
    readingProgressRef.current = readingProgress;
  }, [readingProgress]);

  const recordReadingProgress = useCallback(
    async (params: {
      mangaId: string;
      chapterId: string;
      chapterNumber: number;
      chapterTitle: string;
      currentPage: number;
      totalPages: number;
      chapterCompleted?: boolean;
      forceRemote?: boolean;
    }) => {
      const existing = readingProgressRef.current.find((p) => p.mangaId === params.mangaId);
      const completedSet = new Set(existing?.completedChapterIds || []);
      const isCompleted = Boolean(params.chapterCompleted || params.currentPage >= params.totalPages);
      if (isCompleted) {
        completedSet.add(params.chapterId);
      }
      const completedList = Array.from(completedSet);
      const now = Date.now();
      const actorId = firebaseUser?.uid || 'guest';

      setReadingProgress((prev) => {
        const rest = prev.filter((p) => p.mangaId !== params.mangaId);
        return [
          ...rest,
          {
            userId: actorId,
            mangaId: params.mangaId,
            chapterId: params.chapterId,
            chapterNumber: params.chapterNumber,
            chapterTitle: params.chapterTitle,
            currentPage: params.currentPage,
            totalPages: params.totalPages,
            completedChapterIds: completedList,
            lastReadAt: now,
          },
        ];
      });

      setReadingHistory((prev) => {
        const rest = prev.filter((h) => h.chapterId !== params.chapterId);
        return [
          {
            userId: actorId,
            mangaId: params.mangaId,
            chapterId: params.chapterId,
            chapterNumber: params.chapterNumber,
            chapterTitle: params.chapterTitle,
            lastPage: params.currentPage,
            totalPages: params.totalPages,
            completed: isCompleted,
            lastReadAt: now,
          },
          ...rest,
        ].slice(0, firebaseUser?.uid ? 250 : 50);
      });

      if (!firebaseUser?.uid) return;

      const syncKey = `${firebaseUser.uid}__${params.mangaId}__${params.chapterId}`;
      const lastSync = lastRemoteReadingSyncRef.current[syncKey] || 0;
      const shouldSyncRemote = Boolean(params.forceRemote) || isCompleted || now - lastSync >= 15_000;
      if (!shouldSyncRemote) return;
      lastRemoteReadingSyncRef.current[syncKey] = now;

      await saveMangaReadingState({
        userId: firebaseUser.uid,
        mangaId: params.mangaId,
        chapterId: params.chapterId,
        chapterNumber: params.chapterNumber,
        chapterTitle: params.chapterTitle,
        currentPage: params.currentPage,
        totalPages: params.totalPages,
        completedChapterIds: completedList,
        chapterCompleted: isCompleted,
      });
    },
    [firebaseUser?.uid]
  );

  const markChapterRead = useCallback(
    async (mangaId: string, chapterId: string) => {
      const manga = allKnownManga.find((m) => m.id === mangaId || m.slug === mangaId);
      const ch = manga?.chapters.find((c) => c.id === chapterId);
      if (!manga || !ch) return;

      await recordReadingProgress({
        mangaId: manga.id,
        chapterId: ch.id,
        chapterNumber: ch.chapterNumber,
        chapterTitle: ch.title,
        currentPage: ch.pageCount || 1,
        totalPages: ch.pageCount || 1,
        chapterCompleted: true,
      });
      notify('success', `Marked ${ch.title} as completed.`);
    },
    [allKnownManga, notify, recordReadingProgress]
  );

  const saveAdminManga = useCallback(
    async (manga: Manga) => {
      if (!firebaseUser?.uid) {
        notify('error', 'Admin sign-in is required to save manga catalog entries.');
        return;
      }
      await saveMangaCatalogItem(manga, firebaseUser.uid);
      notify('success', `Saved manga "${manga.title}" to catalog.`);
    },
    [firebaseUser?.uid, notify]
  );

  const deleteAdminManga = useCallback(
    async (manga: Manga) => {
      if (!firebaseUser?.uid) {
        notify('error', 'Admin sign-in is required to remove manga catalog entries.');
        return;
      }
      await saveMangaCatalogItem({ ...manga, deleted: true }, firebaseUser.uid);
      notify('info', `Removed "${manga.title}" from catalog.`);
    },
    [firebaseUser?.uid, notify]
  );

  const saveAdminChapter = useCallback(
    async (chapter: MangaChapter) => {
      if (!firebaseUser?.uid) {
        notify('error', 'Admin sign-in is required to save manga chapters.');
        return;
      }
      await saveMangaChapterWithPages(chapter, firebaseUser.uid);
      notify('success', `Saved chapter "${chapter.title}".`);
    },
    [firebaseUser?.uid, notify]
  );

  const deleteAdminChapter = useCallback(
    async (chapterId: string, pageIds: string[] = []) => {
      if (!firebaseUser?.uid) {
        notify('error', 'Admin sign-in is required to delete manga chapters.');
        return;
      }
      await deleteMangaChapterById(chapterId, pageIds, firebaseUser.uid);
      notify('info', `Chapter removed.`);
    },
    [firebaseUser?.uid, notify]
  );

  const submitMangaReview = useCallback(
    async (params: { mangaId: string; rating: number; title: string; body: string }) => {
      if (!firebaseUser?.uid) {
        notify('error', 'Sign in to submit a manga review.');
        return;
      }
      await upsertMangaReview({
        mangaId: params.mangaId,
        userId: firebaseUser.uid,
        authorName: userProfile?.displayName || firebaseUser.displayName || 'Reader',
        authorPhoto: userProfile?.photoURL || firebaseUser.photoURL || '',
        rating: params.rating,
        title: params.title,
        body: params.body,
      });
      notify('success', 'Your manga review has been published.');
    },
    [firebaseUser, notify, userProfile]
  );

  const deleteMangaReviewAction = useCallback(
    async (mangaId: string, userId: string) => {
      await deleteMangaReview(mangaId, userId);
      notify('info', 'Manga review removed.');
    },
    [notify]
  );

  const deleteMangaReviewByIdAction = useCallback(
    async (reviewId: string) => {
      await deleteMangaReviewById(reviewId);
      notify('info', 'Manga review deleted.');
    },
    [notify]
  );

  const value = useMemo<MangaContextValue>(
    () => ({
      mangaCatalog,
      allKnownManga,
      featuredManga,
      getMangaBySlug,
      getMangaById,
      cacheExternalManga,
      fetchOrGetMangaBySlug,
      loadLiveChapters,
      isLoadingLiveChapters,
      getChapterById,
      mangaLibrary,
      readingProgress,
      readingHistory,
      readerSettings,
      updateReaderSettings,
      getLibraryEntry,
      getProgressForManga,
      setLibraryStatus,
      toggleFollow,
      toggleFavoriteManga,
      removeFromLibrary,
      recordReadingProgress,
      markChapterRead,
      saveAdminManga,
      deleteAdminManga,
      saveAdminChapter,
      deleteAdminChapter,
      submitMangaReview,
      deleteMangaReviewAction,
      deleteMangaReviewByIdAction,
    }),
    [
      mangaCatalog,
      allKnownManga,
      featuredManga,
      getMangaBySlug,
      getMangaById,
      cacheExternalManga,
      fetchOrGetMangaBySlug,
      loadLiveChapters,
      isLoadingLiveChapters,
      getChapterById,
      mangaLibrary,
      readingProgress,
      readingHistory,
      readerSettings,
      updateReaderSettings,
      getLibraryEntry,
      getProgressForManga,
      setLibraryStatus,
      toggleFollow,
      toggleFavoriteManga,
      removeFromLibrary,
      recordReadingProgress,
      markChapterRead,
      saveAdminManga,
      deleteAdminManga,
      saveAdminChapter,
      deleteAdminChapter,
      submitMangaReview,
      deleteMangaReviewAction,
      deleteMangaReviewByIdAction,
    ]
  );

  return <MangaContext.Provider value={value}>{children}</MangaContext.Provider>;
}

export function useManga(): MangaContextValue {
  const ctx = useContext(MangaContext);
  if (!ctx) {
    throw new Error('useManga must be used within a MangaProvider');
  }
  return ctx;
}
