import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  LightNovel,
  NovelLibraryEntry,
  NovelLibraryStatus,
  NovelReaderSettings,
  NovelReadingProgress,
} from '../types/novel';
import type {
  NovelChapterMeta,
  NovelSourceSummary,
  ResolvedNovelChaptersResponse,
  ScrapedNovelChapter,
} from '../lib/novels/types';
import { INITIAL_NOVEL_CATALOG, mergeNovelLists } from '../data/novelCatalog';
import { useAuth } from './AuthContext';
import { useLibrary } from './LibraryContext';

const LOCAL_LIBRARY_KEY = 'twintails_novel_library_v1';
const LOCAL_PROGRESS_KEY = 'twintails_novel_progress_v1';
const LOCAL_SETTINGS_KEY = 'twintails_novel_reader_settings_v1';

const DEFAULT_READER_SETTINGS: NovelReaderSettings = {
  fontSizePx: 18,
  lineHeight: 1.85,
  maxWidthCh: 68,
  fontFamily: 'serif',
  theme: 'dark',
};

const DEFAULT_NOVEL_SOURCES: NovelSourceSummary[] = [
  { id: 'allnovelfull', name: 'AllNovelFull', baseUrl: 'https://allnovelfull.net' },
  { id: 'wuxiaworldeu', name: 'WuxiaWorldEU', baseUrl: 'https://wuxiaworld.eu' },
  { id: 'readnovelfull', name: 'ReadNovelFull', baseUrl: 'https://readnovelfull.com' },
  { id: 'novelspl', name: 'Novels.pl', baseUrl: 'https://www.novels.pl' },
  { id: 'novelfire', name: 'NovelFire', baseUrl: 'https://novelfire.net' },
];

function safeReadLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota failures
  }
}

interface NovelContextValue {
  novelCatalog: LightNovel[];
  featuredNovels: LightNovel[];
  loadingCatalog: boolean;
  hasMoreCatalogNovels: boolean;
  loadingMoreCatalog: boolean;
  loadMoreCatalogNovels: () => Promise<void>;
  availableSources: NovelSourceSummary[];
  novelLibrary: Record<string, NovelLibraryEntry>;
  novelProgress: Record<string, NovelReadingProgress>;
  readerSettings: NovelReaderSettings;
  getNovelBySlug: (slug: string) => LightNovel | undefined;
  getNovelById: (id: string) => LightNovel | undefined;
  fetchOrGetNovelBySlug: (slug: string) => Promise<LightNovel | null>;
  searchRemoteNovels: (params: {
    q?: string;
    genre?: string;
    status?: string;
    sort?: string;
    page?: number;
  }) => Promise<{ novels: LightNovel[]; hasNextPage: boolean }>;
  fetchRelatedNovelsForMedia: (params: {
    anilistId?: number;
    title?: string;
    mediaType?: 'ANIME' | 'MANGA';
  }) => Promise<LightNovel[]>;
  fetchChaptersForNovel: (
    novel: Pick<LightNovel, 'title' | 'altTitles'>,
    sourceId?: string
  ) => Promise<ResolvedNovelChaptersResponse>;
  fetchChapterContent: (
    chapterUrl: string,
    sourceId?: string
  ) => Promise<ScrapedNovelChapter>;
  getNovelsForAnime: (animeSlug: string, explicitNovelSlug?: string) => LightNovel[];
  getNovelsForManga: (
    mangaSlug: string,
    linkedAnimeSlug?: string,
    explicitNovelSlug?: string
  ) => LightNovel[];
  getLibraryEntry: (novelId: string) => NovelLibraryEntry | undefined;
  setLibraryStatus: (novelId: string, status: NovelLibraryStatus) => void;
  toggleBookmark: (novelId: string) => void;
  toggleFavorite: (novelId: string) => void;
  removeFromLibrary: (novelId: string) => void;
  getReadingProgress: (novelId: string) => NovelReadingProgress | undefined;
  saveReadingProgress: (params: {
    novel: LightNovel;
    chapter: Pick<NovelChapterMeta, 'id' | 'number' | 'title'>;
    scrollPercentage: number;
    paragraphIndex: number;
    markCompleted?: boolean;
  }) => void;
  updateReaderSettings: (patch: Partial<NovelReaderSettings>) => void;
  resetReaderSettings: () => void;
}

const NovelContext = createContext<NovelContextValue | null>(null);

export function NovelProvider({ children }: { children: React.ReactNode }) {
  const { firebaseUser } = useAuth();
  const { notify } = useLibrary();

  const [novelCatalog, setNovelCatalog] = useState<LightNovel[]>(INITIAL_NOVEL_CATALOG);
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(false);
  const [hasMoreCatalogNovels, setHasMoreCatalogNovels] = useState<boolean>(true);
  const [loadingMoreCatalog, setLoadingMoreCatalog] = useState<boolean>(false);
  const catalogPageRef = useRef<number>(1);
  const loadingMoreRef = useRef<boolean>(false);
  const [availableSources, setAvailableSources] = useState<NovelSourceSummary[]>(
    DEFAULT_NOVEL_SOURCES
  );

  const catalogRef = useRef<LightNovel[]>(novelCatalog);
  catalogRef.current = novelCatalog;

  const chaptersCacheRef = useRef<Map<string, ResolvedNovelChaptersResponse>>(new Map());
  const contentCacheRef = useRef<Map<string, ScrapedNovelChapter>>(new Map());

  const storageSuffix = firebaseUser?.uid ? `_${firebaseUser.uid}` : '_guest';

  const [novelLibrary, setNovelLibrary] = useState<Record<string, NovelLibraryEntry>>(() =>
    safeReadLocal<Record<string, NovelLibraryEntry>>(`${LOCAL_LIBRARY_KEY}_guest`, {})
  );
  const [novelProgress, setNovelProgress] = useState<Record<string, NovelReadingProgress>>(() =>
    safeReadLocal<Record<string, NovelReadingProgress>>(`${LOCAL_PROGRESS_KEY}_guest`, {})
  );
  const [readerSettings, setReaderSettings] = useState<NovelReaderSettings>(() =>
    safeReadLocal<NovelReaderSettings>(LOCAL_SETTINGS_KEY, DEFAULT_READER_SETTINGS)
  );

  useEffect(() => {
    setNovelLibrary(
      safeReadLocal<Record<string, NovelLibraryEntry>>(`${LOCAL_LIBRARY_KEY}${storageSuffix}`, {})
    );
    setNovelProgress(
      safeReadLocal<Record<string, NovelReadingProgress>>(
        `${LOCAL_PROGRESS_KEY}${storageSuffix}`,
        {}
      )
    );
  }, [storageSuffix]);

  // Hydrate initial Novels catalog live from AniList GraphQL via /api/novels
  useEffect(() => {
    let cancelled = false;
    setLoadingCatalog(true);
    fetch('/api/novels?sort=popularity&page=1&perPage=28')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            novels?: LightNovel[];
            hasNextPage?: boolean;
            sources?: NovelSourceSummary[];
          } | null
        ) => {
          if (cancelled || !data) return;
          if (Array.isArray(data.sources) && data.sources.length > 0) {
            setAvailableSources(data.sources);
          }
          if (Array.isArray(data.novels) && data.novels.length > 0) {
            setNovelCatalog((prev) => mergeNovelLists(prev, data.novels!));
          }
          catalogPageRef.current = 1;
          setHasMoreCatalogNovels(Boolean(data.hasNextPage));
        }
      )
      .catch(() => {
        // Keep initial AniList seeds if offline
      })
      .finally(() => {
        if (!cancelled) setLoadingCatalog(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const loadMoreCatalogNovels = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreCatalogNovels) return;
    loadingMoreRef.current = true;
    setLoadingMoreCatalog(true);
    const nextPage = catalogPageRef.current + 1;
    try {
      const res = await fetch(`/api/novels?sort=popularity&page=${nextPage}&perPage=28`);
      if (!res.ok) {
        setHasMoreCatalogNovels(false);
        return;
      }
      const data = (await res.json()) as {
        novels?: LightNovel[];
        hasNextPage?: boolean;
        sources?: NovelSourceSummary[];
      };
      if (Array.isArray(data.sources) && data.sources.length > 0) {
        setAvailableSources(data.sources);
      }
      const incoming = Array.isArray(data.novels) ? data.novels : [];
      if (incoming.length > 0) {
        setNovelCatalog((prev) => mergeNovelLists(prev, incoming));
      }
      catalogPageRef.current = nextPage;
      setHasMoreCatalogNovels(Boolean(data.hasNextPage) && incoming.length > 0);
    } catch {
      // keep current catalog; user can retry
    } finally {
      loadingMoreRef.current = false;
      setLoadingMoreCatalog(false);
    }
  }, [hasMoreCatalogNovels]);

  const persistLibrary = useCallback(
    (next: Record<string, NovelLibraryEntry>) => {
      setNovelLibrary(next);
      safeWriteLocal(`${LOCAL_LIBRARY_KEY}${storageSuffix}`, next);
    },
    [storageSuffix]
  );

  const persistProgress = useCallback(
    (next: Record<string, NovelReadingProgress>) => {
      setNovelProgress(next);
      safeWriteLocal(`${LOCAL_PROGRESS_KEY}${storageSuffix}`, next);
    },
    [storageSuffix]
  );

  const featuredNovels = useMemo(
    () => novelCatalog.filter((n) => n.isFeatured || n.isTrending),
    [novelCatalog]
  );

  const getNovelBySlug = useCallback(
    (slug: string) =>
      novelCatalog.find(
        (n) =>
          n.slug === slug ||
          n.id === slug ||
          (n.anilistId && slug === `anilist-novel-${n.anilistId}`)
      ),
    [novelCatalog]
  );

  const getNovelById = useCallback(
    (id: string) => novelCatalog.find((n) => n.id === id || n.slug === id),
    [novelCatalog]
  );

  const fetchOrGetNovelBySlug = useCallback(async (slug: string): Promise<LightNovel | null> => {
    const clean = slug.trim();
    if (!clean) return null;

    const existing = catalogRef.current.find(
      (n) =>
        n.slug === clean ||
        n.id === clean ||
        (n.anilistId && clean === `anilist-novel-${n.anilistId}`)
    );
    if (existing) return existing;

    const idMatch = clean.match(/(?:anilist-novel-|novel-)(\d+)$/i) || clean.match(/^(\d+)$/);
    if (idMatch?.[1]) {
      try {
        const res = await fetch(`/api/novels?id=${encodeURIComponent(idMatch[1])}`);
        if (res.ok) {
          const data = (await res.json()) as {
            novel?: LightNovel;
            sources?: NovelSourceSummary[];
          };
          if (Array.isArray(data.sources) && data.sources.length > 0) {
            setAvailableSources(data.sources);
          }
          if (data.novel) {
            setNovelCatalog((prev) => mergeNovelLists(prev, [data.novel!]));
            return data.novel;
          }
        }
      } catch {
        // fall through
      }
    }

    // Fallback: search AniList by slug words
    const searchTitle = clean.replace(/-novel$/i, '').replace(/[-_]+/g, ' ').trim();
    if (searchTitle) {
      try {
        const res = await fetch(`/api/novels?q=${encodeURIComponent(searchTitle)}&perPage=5`);
        if (res.ok) {
          const data = (await res.json()) as { novels?: LightNovel[] };
          const hit = data.novels?.[0];
          if (hit) {
            setNovelCatalog((prev) => mergeNovelLists(prev, data.novels!));
            return hit;
          }
        }
      } catch {
        // ignore
      }
    }

    return null;
  }, []);

  const searchRemoteNovels = useCallback(
    async (params: {
      q?: string;
      genre?: string;
      status?: string;
      sort?: string;
      page?: number;
    }): Promise<{ novels: LightNovel[]; hasNextPage: boolean }> => {
      const qs = new URLSearchParams();
      if (params.q?.trim()) qs.set('q', params.q.trim());
      if (params.genre && params.genre !== 'All') qs.set('genre', params.genre);
      if (params.status && params.status !== 'All' && params.status !== 'all') {
        qs.set('status', params.status);
      }
      if (params.sort) qs.set('sort', params.sort);
      qs.set('page', String(params.page || 1));
      qs.set('perPage', '24');

      const res = await fetch(`/api/novels?${qs.toString()}`);
      if (!res.ok) {
        return { novels: [], hasNextPage: false };
      }
      const data = (await res.json()) as {
        novels?: LightNovel[];
        hasNextPage?: boolean;
        sources?: NovelSourceSummary[];
      };
      if (Array.isArray(data.sources) && data.sources.length > 0) {
        setAvailableSources(data.sources);
      }
      const novels = Array.isArray(data.novels) ? data.novels : [];
      if (novels.length > 0) {
        setNovelCatalog((prev) => mergeNovelLists(prev, novels));
      }
      return { novels, hasNextPage: Boolean(data.hasNextPage) };
    },
    []
  );

  const fetchRelatedNovelsForMedia = useCallback(
    async (params: {
      anilistId?: number;
      title?: string;
      mediaType?: 'ANIME' | 'MANGA';
    }): Promise<LightNovel[]> => {
      const qs = new URLSearchParams();
      if (params.anilistId && params.anilistId > 0) {
        qs.set('relatedToAnilistId', String(params.anilistId));
      }
      if (params.title?.trim()) {
        qs.set('relatedTitle', params.title.trim());
      }
      if (params.mediaType) {
        qs.set('mediaType', params.mediaType);
      }
      if (!qs.has('relatedToAnilistId') && !qs.has('relatedTitle')) {
        return [];
      }

      try {
        const res = await fetch(`/api/novels?${qs.toString()}`);
        if (!res.ok) return [];
        const data = (await res.json()) as { novels?: LightNovel[] };
        const novels = Array.isArray(data.novels) ? data.novels : [];
        if (novels.length > 0) {
          setNovelCatalog((prev) => mergeNovelLists(prev, novels));
        }
        return novels;
      } catch {
        return [];
      }
    },
    []
  );

  const fetchChaptersForNovel = useCallback(
    async (
      novel: Pick<LightNovel, 'title' | 'altTitles'>,
      sourceId?: string
    ): Promise<ResolvedNovelChaptersResponse> => {
      const cleanSource = sourceId?.trim().toLowerCase() || '';
      const cacheKey = `${cleanSource || 'auto'}::${novel.title.trim().toLowerCase()}`;
      const cached = chaptersCacheRef.current.get(cacheKey);
      if (cached && cached.chapters.length > 0) {
        return cached;
      }

      const qs = new URLSearchParams();
      qs.set('title', novel.title);
      if (novel.altTitles && novel.altTitles.length > 0) {
        qs.set('altTitles', novel.altTitles.slice(0, 5).join('||'));
      }
      if (cleanSource) {
        qs.set('source', cleanSource);
      }

      const res = await fetch(`/api/novels/chapters?${qs.toString()}`);
      const rawText = await res.text();
      let data: ResolvedNovelChaptersResponse & { error?: string };
      try {
        data = JSON.parse(rawText) as ResolvedNovelChaptersResponse & { error?: string };
      } catch {
        throw new Error(
          res.ok
            ? 'Invalid chapter list.'
            : `Chapters unavailable (${res.status}).`
        );
      }
      if (!res.ok && (!Array.isArray(data.chapters) || data.chapters.length === 0)) {
        throw new Error(data.error || `Failed to load chapters (${res.status}).`);
      }
      if (Array.isArray(data.availableSources) && data.availableSources.length > 0) {
        setAvailableSources(data.availableSources);
      }
      if (data.chapters && data.chapters.length > 0) {
        chaptersCacheRef.current.set(cacheKey, data);
        if (data.sourceUsed) {
          chaptersCacheRef.current.set(
            `${data.sourceUsed}::${novel.title.trim().toLowerCase()}`,
            data
          );
        }
      }
      return data;
    },
    []
  );

  const fetchChapterContent = useCallback(
    async (chapterUrl: string, sourceId?: string): Promise<ScrapedNovelChapter> => {
      const cacheKey = `${sourceId || 'auto'}::${chapterUrl}`;
      const cached = contentCacheRef.current.get(cacheKey);
      if (cached) return cached;

      const qs = new URLSearchParams();
      qs.set('url', chapterUrl);
      if (sourceId) qs.set('source', sourceId);

      const res = await fetch(`/api/novels/read?${qs.toString()}`);
      const rawText = await res.text();
      let data: Partial<ScrapedNovelChapter> & { error?: string };
      try {
        data = JSON.parse(rawText) as Partial<ScrapedNovelChapter> & { error?: string };
      } catch {
        throw new Error(
          res.ok
            ? 'Invalid chapter response.'
            : `Chapter unavailable (${res.status}).`
        );
      }
      if (!res.ok || !Array.isArray(data.paragraphs) || data.paragraphs.length === 0) {
        throw new Error(data.error || 'Chapter unavailable.');
      }

      const chapter: ScrapedNovelChapter = {
        title: data.title || 'Chapter',
        paragraphs: data.paragraphs,
        contentText: data.contentText || data.paragraphs.join('\n\n'),
        wordCount: data.wordCount || 0,
        readingTimeMinutes: data.readingTimeMinutes || 1,
        sourceId: data.sourceId || (data as { sourceUsed?: string }).sourceUsed || sourceId || '',
        sourceName: data.sourceName || sourceId || 'External Source',
        chapterUrl: data.chapterUrl || chapterUrl,
      };
      contentCacheRef.current.set(cacheKey, chapter);
      return chapter;
    },
    []
  );

  const getNovelsForAnime = useCallback(
    (animeSlug: string, explicitNovelSlug?: string) => {
      return novelCatalog.filter(
        (novel) =>
          novel.linkedAnimeSlug === animeSlug ||
          (explicitNovelSlug && novel.slug === explicitNovelSlug)
      );
    },
    [novelCatalog]
  );

  const getNovelsForManga = useCallback(
    (mangaSlug: string, linkedAnimeSlug?: string, explicitNovelSlug?: string) => {
      return novelCatalog.filter(
        (novel) =>
          novel.linkedMangaSlug === mangaSlug ||
          (explicitNovelSlug && novel.slug === explicitNovelSlug) ||
          (linkedAnimeSlug && novel.linkedAnimeSlug === linkedAnimeSlug)
      );
    },
    [novelCatalog]
  );

  const getLibraryEntry = useCallback(
    (novelId: string) => novelLibrary[novelId],
    [novelLibrary]
  );

  const setLibraryStatus = useCallback(
    (novelId: string, status: NovelLibraryStatus) => {
      const existing = novelLibrary[novelId];
      const next: Record<string, NovelLibraryEntry> = {
        ...novelLibrary,
        [novelId]: {
          novelId,
          status,
          isBookmarked: existing?.isBookmarked ?? true,
          isFavorite: existing?.isFavorite ?? false,
          updatedAt: Date.now(),
        },
      };
      persistLibrary(next);
      notify('success', 'Saved.');
    },
    [novelLibrary, persistLibrary, notify]
  );

  const toggleBookmark = useCallback(
    (novelId: string) => {
      const existing = novelLibrary[novelId];
      const nextBookmarked = !(existing?.isBookmarked ?? false);
      const next: Record<string, NovelLibraryEntry> = {
        ...novelLibrary,
        [novelId]: {
          novelId,
          status: existing?.status ?? 'plan_to_read',
          isBookmarked: nextBookmarked,
          isFavorite: existing?.isFavorite ?? false,
          updatedAt: Date.now(),
        },
      };
      persistLibrary(next);
      notify('info', nextBookmarked ? 'Bookmarked.' : 'Removed.');
    },
    [novelLibrary, persistLibrary, notify]
  );

  const toggleFavorite = useCallback(
    (novelId: string) => {
      const existing = novelLibrary[novelId];
      const nextFavorite = !(existing?.isFavorite ?? false);
      const next: Record<string, NovelLibraryEntry> = {
        ...novelLibrary,
        [novelId]: {
          novelId,
          status: existing?.status ?? 'reading',
          isBookmarked: existing?.isBookmarked ?? true,
          isFavorite: nextFavorite,
          updatedAt: Date.now(),
        },
      };
      persistLibrary(next);
      notify('info', nextFavorite ? 'Favourited.' : 'Unfavourited.');
    },
    [novelLibrary, persistLibrary, notify]
  );

  const removeFromLibrary = useCallback(
    (novelId: string) => {
      const next = { ...novelLibrary };
      delete next[novelId];
      persistLibrary(next);
      notify('info', 'Removed.');
    },
    [novelLibrary, persistLibrary, notify]
  );

  const getReadingProgress = useCallback(
    (novelId: string) => novelProgress[novelId],
    [novelProgress]
  );

  const novelLibraryRef = useRef<Record<string, NovelLibraryEntry>>(novelLibrary);
  novelLibraryRef.current = novelLibrary;
  const novelProgressRef = useRef<Record<string, NovelReadingProgress>>(novelProgress);
  novelProgressRef.current = novelProgress;

  const saveReadingProgress = useCallback(
    ({
      novel,
      chapter,
      scrollPercentage,
      paragraphIndex,
      markCompleted,
    }: {
      novel: LightNovel;
      chapter: Pick<NovelChapterMeta, 'id' | 'number' | 'title'>;
      scrollPercentage: number;
      paragraphIndex: number;
      markCompleted?: boolean;
    }) => {
      const currentProgressMap = novelProgressRef.current;
      const currentLibraryMap = novelLibraryRef.current;
      const existing = currentProgressMap[novel.id];
      const completedSet = new Set(existing?.completedChapterIds || []);
      if (markCompleted || scrollPercentage >= 92) {
        completedSet.add(chapter.id);
      }

      const next: Record<string, NovelReadingProgress> = {
        ...currentProgressMap,
        [novel.id]: {
          novelId: novel.id,
          novelSlug: novel.slug,
          chapterId: chapter.id,
          chapterNumber: chapter.number,
          chapterTitle: chapter.title,
          scrollPercentage: Math.max(0, Math.min(100, Math.round(scrollPercentage))),
          paragraphIndex: Math.max(0, paragraphIndex),
          completedChapterIds: Array.from(completedSet),
          lastReadAt: Date.now(),
        },
      };
      novelProgressRef.current = next;
      persistProgress(next);

      if (!currentLibraryMap[novel.id]) {
        const nextLib: Record<string, NovelLibraryEntry> = {
          ...currentLibraryMap,
          [novel.id]: {
            novelId: novel.id,
            status: 'reading',
            isBookmarked: true,
            isFavorite: false,
            updatedAt: Date.now(),
          },
        };
        novelLibraryRef.current = nextLib;
        persistLibrary(nextLib);
      }
    },
    [persistProgress, persistLibrary]
  );

  const updateReaderSettings = useCallback((patch: Partial<NovelReaderSettings>) => {
    setReaderSettings((prev) => {
      const next: NovelReaderSettings = {
        ...prev,
        ...patch,
        fontSizePx: Math.max(14, Math.min(28, patch.fontSizePx ?? prev.fontSizePx)),
        lineHeight: Math.max(1.4, Math.min(2.3, patch.lineHeight ?? prev.lineHeight)),
        maxWidthCh: Math.max(52, Math.min(90, patch.maxWidthCh ?? prev.maxWidthCh)),
      };
      safeWriteLocal(LOCAL_SETTINGS_KEY, next);
      return next;
    });
  }, []);

  const resetReaderSettings = useCallback(() => {
    setReaderSettings(DEFAULT_READER_SETTINGS);
    safeWriteLocal(LOCAL_SETTINGS_KEY, DEFAULT_READER_SETTINGS);
  }, []);

  const value = useMemo<NovelContextValue>(
    () => ({
      novelCatalog,
      featuredNovels,
      loadingCatalog,
      hasMoreCatalogNovels,
      loadingMoreCatalog,
      loadMoreCatalogNovels,
      availableSources,
      novelLibrary,
      novelProgress,
      readerSettings,
      getNovelBySlug,
      getNovelById,
      fetchOrGetNovelBySlug,
      searchRemoteNovels,
      fetchRelatedNovelsForMedia,
      fetchChaptersForNovel,
      fetchChapterContent,
      getNovelsForAnime,
      getNovelsForManga,
      getLibraryEntry,
      setLibraryStatus,
      toggleBookmark,
      toggleFavorite,
      removeFromLibrary,
      getReadingProgress,
      saveReadingProgress,
      updateReaderSettings,
      resetReaderSettings,
    }),
    [
      novelCatalog,
      featuredNovels,
      loadingCatalog,
      hasMoreCatalogNovels,
      loadingMoreCatalog,
      loadMoreCatalogNovels,
      availableSources,
      novelLibrary,
      novelProgress,
      readerSettings,
      getNovelBySlug,
      getNovelById,
      fetchOrGetNovelBySlug,
      searchRemoteNovels,
      fetchRelatedNovelsForMedia,
      fetchChaptersForNovel,
      fetchChapterContent,
      getNovelsForAnime,
      getNovelsForManga,
      getLibraryEntry,
      setLibraryStatus,
      toggleBookmark,
      toggleFavorite,
      removeFromLibrary,
      getReadingProgress,
      saveReadingProgress,
      updateReaderSettings,
      resetReaderSettings,
    ]
  );

  return <NovelContext.Provider value={value}>{children}</NovelContext.Provider>;
}

export function useNovel() {
  const ctx = useContext(NovelContext);
  if (!ctx) {
    throw new Error('useNovel must be used within NovelProvider');
  }
  return ctx;
}
