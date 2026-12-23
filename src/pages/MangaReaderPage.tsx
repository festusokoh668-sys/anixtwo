import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Home,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Settings,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useManga } from '../context/MangaContext';
import { useOffline } from '../context/OfflineContext';
import { READER_SHORTCUT_EVENT } from '../hooks/useKeyboardShortcuts';
import type { Manga, MangaChapter, MangaPage } from '../types/manga';
import {
  findAdjacentChapters,
  sortChapters,
} from '../utils/mangaLogic';
import {
  INITIAL_PREFETCH_BATCH,
  ROLLING_BATCH_SIZE,
  computeInitialLoadedCount,
  computeNextLoadedCount,
  fetchChapterPagesCached,
  getCachedChapterPages,
  hasCustomAdminPages,
  shouldPreloadNextChapter,
  warmPageImages,
} from '../utils/mangaReaderLoader';
import {
  buildOfflineChapterKey,
  isGuestChapterAllowedOnline,
} from '../utils/offlineManifestLogic';

interface MangaReaderPageProps {
  mangaSlug: string;
  chapterId: string;
  onNavigate: (to: string) => void;
}

interface StreamChapterEntry {
  chapter: MangaChapter;
  pages: MangaPage[];
  loadedCount: number;
  loading: boolean;
  error: string | null;
  providerUsed: string | null;
}

interface ReaderPageImageProps {
  page: MangaPage;
  priority?: boolean;
  isLightTheme: boolean;
  isFirstPage?: boolean;
  onFirstPageError?: () => void;
}

const ReaderPageImage = React.memo(function ReaderPageImage({
  page,
  priority = false,
  isLightTheme,
  isFirstPage = false,
  onFirstPageError,
}: ReaderPageImageProps) {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [retryToken, setRetryToken] = useState(0);
  const autoRetriedRef = useRef(false);

  useEffect(() => {
    setStatus('loading');
    setRetryToken(0);
    autoRetriedRef.current = false;
  }, [page.imageUrl]);

  const imgSrc = useMemo(() => {
    if (retryToken === 0) return page.imageUrl;
    const sep = page.imageUrl.includes('?') ? '&' : '?';
    return `${page.imageUrl}${sep}_r=${retryToken}`;
  }, [page.imageUrl, retryToken]);

  const handleError = () => {
    if (!autoRetriedRef.current) {
      autoRetriedRef.current = true;
      window.setTimeout(() => {
        setRetryToken((n) => n + 1);
      }, 600);
      return;
    }
    setStatus('error');
    if (isFirstPage) {
      onFirstPageError?.();
    }
  };

  const placeholderBg = isLightTheme ? 'bg-slate-200/70 text-slate-600' : 'bg-[#0F261E] text-slate-400';

  return (
    <div
      className={`relative w-full flex items-center justify-center ${
        status === 'loaded'
          ? 'bg-transparent'
          : `min-h-[62dvh] sm:min-h-[75dvh] ${placeholderBg}`
      }`}
    >
      {status === 'loading' && (
        <div className="flex flex-col items-center justify-center gap-2 pointer-events-none absolute inset-0">
          <Loader2 className="w-6 h-6 text-madder-500 animate-spin" />
          <span className="text-[11px] font-mono opacity-75">Page {page.pageNumber}</span>
        </div>
      )}

      {status === 'error' ? (
        <div
          className={`flex flex-col items-center justify-center gap-3 py-16 px-6 text-center w-full ${placeholderBg}`}
        >
          <p className="text-xs font-mono">Failed to load</p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setStatus('loading');
              setRetryToken((n) => n + 1);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      ) : (
        <img
          src={imgSrc}
          alt={page.caption || `Page ${page.pageNumber}`}
          referrerPolicy="no-referrer"
          loading="eager"
          decoding="async"
          fetchPriority={priority ? 'high' : 'auto'}
          onLoad={() => setStatus('loaded')}
          onError={handleError}
          className={`w-full h-auto block transition-opacity duration-150 ${
            status === 'loaded' ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
});

export function MangaReaderPage({ mangaSlug, chapterId, onNavigate }: MangaReaderPageProps) {
  const {
    getMangaBySlug,
    fetchOrGetMangaBySlug,
    loadLiveChapters,
    getChapterById,
    readerSettings,
    updateReaderSettings,
    recordReadingProgress,
    getProgressForManga,
  } = useManga();

  const { firebaseUser, loading: authLoading, openSignInGate } = useAuth();
  const {
    isOnline,
    isInstalled,
    requirePWAForOffline,
    offlineChapters,
    getSavedChapter,
    getActiveDownload,
    saveChapterOffline,
    cancelOfflineDownload,
  } = useOffline();

  const catalogManga = getMangaBySlug(mangaSlug);

  // Synthesize offline fallback Manga from locally cached IndexedDB chapters so AniList titles work completely offline
  const offlineFallbackManga = useMemo<Manga | undefined>(() => {
    if (catalogManga) return undefined;
    const saved = offlineChapters
      .filter((c) => c.mangaSlug === mangaSlug)
      .sort((a, b) => a.chapterNumber - b.chapterNumber);
    if (saved.length === 0) return undefined;
    const first = saved[0];
    const latest = saved[saved.length - 1];
    return {
      id: first.mangaId,
      slug: first.mangaSlug,
      title: first.mangaTitle,
      alternativeTitle: '',
      author: 'Saved Offline',
      artist: 'Saved Offline',
      synopsis: 'Saved locally on this device for offline reading.',
      coverImage: first.coverImage || '',
      bannerImage: first.coverImage || '',
      genres: [],
      demographic: 'Shonen',
      publicationStatus: 'Ongoing',
      releaseYear: new Date(first.downloadedAt).getFullYear(),
      totalChapters: saved.length,
      latestChapterNumber: latest.chapterNumber,
      latestChapterTitle: latest.chapterTitle,
      communityRating: 0,
      ratingCount: 0,
      popularityScore: 0,
      readCount: 0,
      collections: [],
      similarMangaIds: [],
      chapters: saved.map((c) => ({
        id: c.chapterId,
        mangaId: c.mangaId,
        chapterNumber: c.chapterNumber,
        title: c.chapterTitle,
        releaseDate: '',
        pageCount: c.pageCount,
        sourceType: 'pages',
        licenseNote: '',
        isPublished: true,
        pages: [],
      })),
    };
  }, [catalogManga, offlineChapters, mangaSlug]);

  const manga = catalogManga || offlineFallbackManga;

  const parsedFallbackChapterNum = useMemo(() => {
    const m = chapterId.match(/(?:^|[-_])ch[-_]?(\d+(?:\.\d+)?)$/i);
    return m ? Number(m[1]) : undefined;
  }, [chapterId]);

  const matchedRouteChapter = useMemo(() => {
    if (!manga) return undefined;
    const exact = getChapterById(manga, chapterId);
    if (exact) return exact;
    if (parsedFallbackChapterNum !== undefined && Number.isFinite(parsedFallbackChapterNum)) {
      return manga.chapters.find(
        (c) => Math.abs(c.chapterNumber - parsedFallbackChapterNum) < 0.001
      );
    }
    return undefined;
  }, [manga, chapterId, getChapterById, parsedFallbackChapterNum]);

  const [loadingExternal, setLoadingExternal] = useState(false);
  const [streamChapters, setStreamChapters] = useState<StreamChapterEntry[]>([]);
  const [activeChapterId, setActiveChapterId] = useState<string>(chapterId);
  const [currentPage, setCurrentPage] = useState(1);
  const [failedProviders, setFailedProviders] = useState<string[]>([]);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [guestLockedChapter, setGuestLockedChapter] = useState<MangaChapter | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const scrollSentinelRef = useRef<HTMLDivElement>(null);
  const pageNodeMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pageRefCallbacksRef = useRef<Map<string, (el: HTMLDivElement | null) => void>>(new Map());
  const pageObserverRef = useRef<IntersectionObserver | null>(null);
  const appendingChapterIdsRef = useRef<Set<string>>(new Set());
  const offlineGatePromptedRef = useRef<boolean>(false);
  const promptedNextChapterGateRef = useRef<string | null>(null);
  const sentinelIntersectingRef = useRef<boolean>(false);
  const lastSentinelTriggerAtRef = useRef<number>(0);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsDrawerRef = useRef<HTMLDivElement>(null);
  const justClosedSettingsRef = useRef<boolean>(false);

  const mangaRef = useRef<Manga | undefined>(manga);
  mangaRef.current = manga;
  const streamChaptersRef = useRef<StreamChapterEntry[]>(streamChapters);
  streamChaptersRef.current = streamChapters;
  const getProgressForMangaRef = useRef(getProgressForManga);
  getProgressForMangaRef.current = getProgressForManga;

  // Enforce vertical scroll mode if a previous session saved another mode
  useEffect(() => {
    if (readerSettings.mode !== 'vertical') {
      updateReaderSettings({ mode: 'vertical' });
    }
  }, [readerSettings.mode, updateReaderSettings]);

  // Enforce PWA install gate when opening a chapter for offline reading without the installed app
  useEffect(() => {
    const wantsOffline =
      !isOnline || new URLSearchParams(window.location.search).get('offline') === '1';
    if (wantsOffline && !isInstalled && !offlineGatePromptedRef.current) {
      offlineGatePromptedRef.current = true;
      requirePWAForOffline('Install Sora Two to read offline.');
    }
  }, [isOnline, isInstalled, requirePWAForOffline]);

  // Load manga metadata if accessed directly via URL (skip when offline)
  useEffect(() => {
    if (catalogManga || !isOnline) {
      setLoadingExternal(false);
      return;
    }
    let cancelled = false;
    setLoadingExternal(true);
    void fetchOrGetMangaBySlug(mangaSlug).finally(() => {
      if (!cancelled) setLoadingExternal(false);
    });
    return () => {
      cancelled = true;
    };
  }, [mangaSlug, catalogManga, isOnline, fetchOrGetMangaBySlug]);

  // Silently hydrate full chapter list when online so Prev/Next, chapter dropdown, and continuous scroll are always populated
  useEffect(() => {
    if (!manga || !isOnline) return;
    void loadLiveChapters(manga);
  }, [manga?.id, manga?.title, isOnline, loadLiveChapters]);

  // Build synthetic fallback chapter metadata while live chapters hydrate or on deep-link reload
  const routeChapter: MangaChapter | undefined = useMemo(() => {
    if (matchedRouteChapter) return matchedRouteChapter;
    if (!manga) return undefined;
    if (chapterId.startsWith('live-') || parsedFallbackChapterNum !== undefined) {
      const chNum = parsedFallbackChapterNum ?? 1;
      return {
        id: chapterId,
        mangaId: manga.id,
        chapterNumber: chNum,
        title: `Chapter ${chNum}`,
        releaseDate: '',
        pageCount: 0,
        sourceType: 'pages',
        licenseNote: '',
        isPublished: true,
        pages: [],
      };
    }
    return undefined;
  }, [matchedRouteChapter, manga, chapterId, parsedFallbackChapterNum]);

  const sortedChapters = useMemo(() => {
    return manga ? sortChapters(manga.chapters, 'asc') : [];
  }, [manga]);

  const isChapterAllowedForGuest = useCallback(
    (ch: Pick<MangaChapter, 'id' | 'chapterNumber'>): boolean => {
      return isGuestChapterAllowedOnline({
        isAuthenticated: Boolean(firebaseUser),
        isOnline,
        isSavedOffline: Boolean(getSavedChapter(mangaSlug, ch.id)),
        chapterNumber: ch.chapterNumber,
      });
    },
    [firebaseUser, isOnline, getSavedChapter, mangaSlug]
  );

  // Reset provider failover state when navigating explicitly to a new route chapter
  useEffect(() => {
    setFailedProviders([]);
    setActiveChapterId(chapterId);
    setGuestLockedChapter(null);
    promptedNextChapterGateRef.current = null;
    appendingChapterIdsRef.current.clear();
  }, [mangaSlug, chapterId]);

  // Load the route chapter (using instant cache hit if preloaded!)
  useEffect(() => {
    if (!manga || !routeChapter) return;
    if (authLoading) return;

    const targetChapterId = matchedRouteChapter?.id || routeChapter.id;
    const targetChapterNumber = matchedRouteChapter?.chapterNumber ?? parsedFallbackChapterNum;

    if (!isChapterAllowedForGuest({ id: targetChapterId, chapterNumber: targetChapterNumber ?? routeChapter.chapterNumber })) {
      setGuestLockedChapter(routeChapter);
      setStreamChapters([]);
      setActiveChapterId(targetChapterId);
      openSignInGate('manga_ch1', { returnTo: `/read/${manga.slug}/${targetChapterId}` });
      return;
    }

    setGuestLockedChapter(null);

    const cached =
      failedProviders.length === 0 && reloadNonce === 0
        ? getCachedChapterPages(manga.id, targetChapterId)
        : undefined;

    if (hasCustomAdminPages(matchedRouteChapter) && matchedRouteChapter) {
      const adminPages = matchedRouteChapter.pages;
      const initialLoaded = computeInitialLoadedCount(adminPages.length, INITIAL_PREFETCH_BATCH);
      setStreamChapters([
        {
          chapter: matchedRouteChapter,
          pages: adminPages,
          loadedCount: initialLoaded,
          loading: false,
          error: null,
          providerUsed: 'admin',
        },
      ]);
      setActiveChapterId(matchedRouteChapter.id);
      warmPageImages(adminPages, 0, INITIAL_PREFETCH_BATCH);
      return;
    }

    if (cached && cached.pages.length > 0) {
      const initialLoaded = computeInitialLoadedCount(cached.pages.length, INITIAL_PREFETCH_BATCH);
      setStreamChapters([
        {
          chapter: { ...routeChapter, id: targetChapterId, pageCount: cached.pages.length },
          pages: cached.pages,
          loadedCount: initialLoaded,
          loading: false,
          error: null,
          providerUsed: cached.providerUsed,
        },
      ]);
      setActiveChapterId(targetChapterId);
      warmPageImages(cached.pages, 0, INITIAL_PREFETCH_BATCH);
      return;
    }

    const controller = new AbortController();
    setStreamChapters([
      {
        chapter: { ...routeChapter, id: targetChapterId },
        pages: [],
        loadedCount: 0,
        loading: true,
        error: null,
        providerUsed: null,
      },
    ]);
    setActiveChapterId(targetChapterId);

    fetchChapterPagesCached({
      manga,
      chapterId: targetChapterId,
      chapterNumber: targetChapterNumber,
      chapter: matchedRouteChapter,
      excludeProviders: failedProviders,
      forceRefresh: reloadNonce > 0 || failedProviders.length > 0,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        const initialLoaded = computeInitialLoadedCount(res.pages.length, INITIAL_PREFETCH_BATCH);
        setStreamChapters([
          {
            chapter: { ...routeChapter, id: targetChapterId, pageCount: res.pages.length },
            pages: res.pages,
            loadedCount: initialLoaded,
            loading: false,
            error: null,
            providerUsed: res.providerUsed,
          },
        ]);
        warmPageImages(res.pages, 0, INITIAL_PREFETCH_BATCH);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setStreamChapters([
          {
            chapter: { ...routeChapter, id: targetChapterId },
            pages: [],
            loadedCount: 0,
            loading: false,
            error: 'Could not load chapter.',
            providerUsed: null,
          },
        ]);
      });

    return () => {
      controller.abort();
    };
  }, [
    manga?.id,
    manga?.title,
    manga?.alternativeTitle,
    chapterId,
    matchedRouteChapter?.id,
    matchedRouteChapter?.chapterNumber,
    parsedFallbackChapterNum,
    failedProviders,
    reloadNonce,
    authLoading,
    firebaseUser,
    isChapterAllowedForGuest,
    openSignInGate,
  ]);

  // Keep chapter metadata titles synced once live chapters hydrate
  useEffect(() => {
    if (!manga || manga.chapters.length === 0) return;
    setStreamChapters((prev) => {
      let changed = false;
      const next = prev.map((entry) => {
        const fresh = manga.chapters.find((c) => c.id === entry.chapter.id);
        if (!fresh) return entry;
        if (fresh.title === entry.chapter.title && fresh.chapterNumber === entry.chapter.chapterNumber) {
          return entry;
        }
        changed = true;
        return {
          ...entry,
          chapter: {
            ...fresh,
            pageCount: entry.pages.length || fresh.pageCount,
          },
        };
      });
      return changed ? next : prev;
    });
  }, [manga?.chapters]);

  // Scroll to top when route chapter explicitly changes
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [mangaSlug, chapterId]);

  // Active chapter entry (tracks whichever chapter the reader is currently viewing, including appended chapters in Scroll mode)
  const activeEntry = useMemo(() => {
    if (streamChapters.length === 0) return undefined;
    return streamChapters.find((e) => e.chapter.id === activeChapterId) || streamChapters[0];
  }, [streamChapters, activeChapterId]);

  const activeChapter = activeEntry?.chapter || routeChapter;
  const activePages = activeEntry?.pages || [];
  const totalPages = activePages.length;
  const loadingPages = activeEntry ? activeEntry.loading : true;
  const pagesError = activeEntry?.error || null;

  const { previous: prevChapter, next: nextChapter } = useMemo(() => {
    if (!manga || !activeChapter) return { previous: null, next: null };
    return findAdjacentChapters(manga.chapters, activeChapter.id);
  }, [manga, activeChapter?.id]);

  // Expand a specific chapter's rolling loaded page window (loads 5–6 pages ahead smoothly)
  const expandChapterWindow = useCallback((targetChapterId: string, pageNumber: number) => {
    setStreamChapters((prev) => {
      let changed = false;
      const next = prev.map((entry) => {
        if (entry.chapter.id !== targetChapterId || entry.pages.length === 0) return entry;
        const nextCount = computeNextLoadedCount(
          pageNumber,
          entry.pages.length,
          entry.loadedCount,
          ROLLING_BATCH_SIZE
        );
        if (nextCount <= entry.loadedCount) return entry;
        changed = true;
        warmPageImages(entry.pages, entry.loadedCount, nextCount - entry.loadedCount);
        return { ...entry, loadedCount: nextCount };
      });
      return changed ? next : prev;
    });
  }, []);

  const expandChapterWindowRef = useRef(expandChapterWindow);
  expandChapterWindowRef.current = expandChapterWindow;

  // Append the next chapter seamlessly in Vertical Scroll mode
  const appendNextChapterToStream = useCallback(
    (afterChapterId: string, showGateOnBlock = false) => {
      const currentManga = mangaRef.current;
      if (!currentManga) return;
      const { next } = findAdjacentChapters(currentManga.chapters, afterChapterId);
      if (!next || next.sourceType !== 'pages') return;

      if (
        !isGuestChapterAllowedOnline({
          isAuthenticated: Boolean(firebaseUser),
          isOnline,
          isSavedOffline: Boolean(getSavedChapter(currentManga.slug, next.id)),
          chapterNumber: next.chapterNumber,
        })
      ) {
        if (showGateOnBlock && promptedNextChapterGateRef.current !== next.id) {
          promptedNextChapterGateRef.current = next.id;
          openSignInGate('manga_ch1', { returnTo: `/read/${currentManga.slug}/${next.id}` });
        }
        return;
      }

      if (appendingChapterIdsRef.current.has(next.id)) return;

      // Avoid duplicates if already in stream
      appendingChapterIdsRef.current.add(next.id);

    const cached = getCachedChapterPages(currentManga.id, next.id);
    if (cached && cached.pages.length > 0) {
      const initialLoaded = computeInitialLoadedCount(cached.pages.length, INITIAL_PREFETCH_BATCH);
      warmPageImages(cached.pages, 0, INITIAL_PREFETCH_BATCH);
      setStreamChapters((prev) => {
        if (prev.some((e) => e.chapter.id === next.id)) return prev;
        return [
          ...prev,
          {
            chapter: { ...next, pageCount: cached.pages.length },
            pages: cached.pages,
            loadedCount: initialLoaded,
            loading: false,
            error: null,
            providerUsed: cached.providerUsed,
          },
        ];
      });
      return;
    }

    setStreamChapters((prev) => {
      if (prev.some((e) => e.chapter.id === next.id)) return prev;
      return [
        ...prev,
        {
          chapter: next,
          pages: [],
          loadedCount: 0,
          loading: true,
          error: null,
          providerUsed: null,
        },
      ];
    });

    fetchChapterPagesCached({
      manga: currentManga,
      chapterId: next.id,
      chapterNumber: next.chapterNumber,
      chapter: next,
    })
      .then((res) => {
        const initialLoaded = computeInitialLoadedCount(res.pages.length, INITIAL_PREFETCH_BATCH);
        warmPageImages(res.pages, 0, INITIAL_PREFETCH_BATCH);
        setStreamChapters((prev) =>
          prev.map((e) =>
            e.chapter.id === next.id
              ? {
                  ...e,
                  chapter: { ...e.chapter, pageCount: res.pages.length },
                  pages: res.pages,
                  loadedCount: initialLoaded,
                  loading: false,
                  error: null,
                  providerUsed: res.providerUsed,
                }
              : e
          )
        );
      })
      .catch(() => {
        appendingChapterIdsRef.current.delete(next.id);
        setStreamChapters((prev) =>
          prev.map((e) =>
            e.chapter.id === next.id
              ? {
                  ...e,
                  loading: false,
                  error: 'Failed to load next chapter.',
                }
              : e
          )
        );
      });
  }, [firebaseUser, isOnline, getSavedChapter, openSignInGate]);

  const appendNextChapterRef = useRef(appendNextChapterToStream);
  appendNextChapterRef.current = appendNextChapterToStream;

  // Silent failover if the first page of the primary chapter errors out
  const triggerSilentPageFailover = useCallback(
    (entryProvider: string | null) => {
      if (entryProvider && !failedProviders.includes(entryProvider)) {
        setFailedProviders((prev) => [...prev, entryProvider]);
      }
    },
    [failedProviders]
  );

  // Vertical Scroll Mode: Signature of loaded chapters/page counts
  const streamSignature = useMemo(
    () => streamChapters.map((e) => `${e.chapter.id}:${e.loadedCount}:${e.loading ? 1 : 0}`).join('|'),
    [streamChapters]
  );

  // Preload and append the NEXT chapter silently when within 5 pages of the end
  useEffect(() => {
    if (!manga?.id || !activeChapter?.id || totalPages === 0) return;
    if (!shouldPreloadNextChapter(currentPage, totalPages)) return;

    const currentStream = streamChaptersRef.current;
    const lastEntry = currentStream[currentStream.length - 1];
    if (
      lastEntry &&
      !lastEntry.loading &&
      lastEntry.pages.length > 0 &&
      lastEntry.chapter.id === activeChapter.id
    ) {
      appendNextChapterRef.current(lastEntry.chapter.id, false);
    }
  }, [manga?.id, activeChapter?.id, currentPage, totalPages, streamSignature]);

  const showReaderStage =
    !guestLockedChapter &&
    !(
      (loadingPages && streamChapters.length <= 1) ||
      ((pagesError || totalPages === 0) && streamChapters.length <= 1)
    );

  // Stable ref callback generator so React does not re-observe page nodes on unrelated re-renders
  const getPageRefCallback = useCallback((pageKey: string) => {
    let cb = pageRefCallbacksRef.current.get(pageKey);
    if (!cb) {
      cb = (el: HTMLDivElement | null) => {
        const prevEl = pageNodeMapRef.current.get(pageKey);
        if (el) {
          if (prevEl !== el) {
            if (prevEl) pageObserverRef.current?.unobserve(prevEl);
            pageNodeMapRef.current.set(pageKey, el);
            pageObserverRef.current?.observe(el);
          }
        } else {
          if (prevEl) pageObserverRef.current?.unobserve(prevEl);
          pageNodeMapRef.current.delete(pageKey);
          pageRefCallbacksRef.current.delete(pageKey);
        }
      };
      pageRefCallbacksRef.current.set(pageKey, cb);
    }
    return cb;
  }, []);

  // Vertical Scroll Mode: Persistent IntersectionObserver tracking currently visible page & chapter
  useEffect(() => {
    if (!showReaderStage || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        let best: { chapterId: string; pageNumber: number; ratio: number } | null = null;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          const chId = el.dataset.chapterId;
          const pgNum = Number(el.dataset.pageNumber);
          if (!chId || !Number.isFinite(pgNum)) continue;
          if (!best || entry.intersectionRatio > best.ratio) {
            best = { chapterId: chId, pageNumber: pgNum, ratio: entry.intersectionRatio };
          }
        }
        if (best) {
          const matched = best;
          setActiveChapterId((prev) => (prev === matched.chapterId ? prev : matched.chapterId));
          setCurrentPage((prev) => (prev === matched.pageNumber ? prev : matched.pageNumber));
          expandChapterWindowRef.current(matched.chapterId, matched.pageNumber);
        }
      },
      {
        rootMargin: '-30% 0px -45% 0px',
        threshold: [0, 0.15, 0.4],
      }
    );

    pageObserverRef.current = observer;
    for (const node of pageNodeMapRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      if (pageObserverRef.current === observer) {
        pageObserverRef.current = null;
      }
      observer.disconnect();
    };
  }, [manga?.id, chapterId, showReaderStage]);

  const triggerSentinelExpansion = useCallback(() => {
    const now = Date.now();
    if (now - lastSentinelTriggerAtRef.current < 100) return;

    const currentStream = streamChaptersRef.current;
    const last = currentStream[currentStream.length - 1];
    if (!last || last.loading || last.pages.length === 0) return;

    if (last.loadedCount < last.pages.length) {
      lastSentinelTriggerAtRef.current = now;
      setStreamChapters((prev) => {
        if (prev.length === 0) return prev;
        const idx = prev.length - 1;
        const item = prev[idx];
        if (item.loading || item.loadedCount >= item.pages.length) return prev;
        const nextLoaded = Math.min(item.pages.length, item.loadedCount + ROLLING_BATCH_SIZE);
        if (nextLoaded === item.loadedCount) return prev;
        warmPageImages(item.pages, item.loadedCount, nextLoaded - item.loadedCount);
        return prev.map((entry, i) => (i === idx ? { ...entry, loadedCount: nextLoaded } : entry));
      });
    } else {
      lastSentinelTriggerAtRef.current = now;
      appendNextChapterRef.current(last.chapter.id, true);
    }
  }, []);

  // Vertical Scroll Mode: Bottom sentinel observer for fast-scrolling batch expansion & next-chapter auto-append
  useEffect(() => {
    if (!showReaderStage) {
      sentinelIntersectingRef.current = false;
      return;
    }
    const sentinel = scrollSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const isIntersecting = entries.some((e) => e.isIntersecting);
        sentinelIntersectingRef.current = isIntersecting;
        if (isIntersecting) {
          triggerSentinelExpansion();
        }
      },
      {
        rootMargin: '1100px 0px',
        threshold: 0,
      }
    );

    observer.observe(sentinel);
    return () => {
      sentinelIntersectingRef.current = false;
      observer.disconnect();
    };
  }, [manga?.id, chapterId, showReaderStage, triggerSentinelExpansion]);

  // If sentinel remains intersecting after a batch expansion (e.g. short chapter), step smoothly without looping
  useEffect(() => {
    if (!showReaderStage || !sentinelIntersectingRef.current) return;
    const timer = window.setTimeout(() => {
      if (sentinelIntersectingRef.current) {
        triggerSentinelExpansion();
      }
    }, 140);
    return () => window.clearTimeout(timer);
  }, [streamSignature, showReaderStage, triggerSentinelExpansion]);

  // Silently sync browser URL as the user scrolls continuously into a new chapter (no scroll reset!)
  useEffect(() => {
    if (!activeChapter) return;
    const expectedPath = `/read/${mangaSlug}/${activeChapter.id}`;
    if (window.location.pathname !== expectedPath) {
      window.history.replaceState(null, '', expectedPath);
    }
  }, [mangaSlug, activeChapter?.id]);

  // Restore saved reading page when opening the route chapter
  const lastRestoredChapterRef = useRef<string | null>(null);
  useEffect(() => {
    if (!manga?.id || !routeChapter || totalPages === 0) return;
    const targetId = matchedRouteChapter?.id || routeChapter.id;
    const chapterKey = `${manga.id}__${targetId}`;
    if (lastRestoredChapterRef.current === chapterKey) return;
    lastRestoredChapterRef.current = chapterKey;

    const prog = getProgressForMangaRef.current(manga.id);
    if (
      prog &&
      prog.chapterId === targetId &&
      prog.currentPage <= totalPages &&
      prog.currentPage >= 1
    ) {
      setCurrentPage(prog.currentPage);
      expandChapterWindowRef.current(targetId, prog.currentPage);
    } else {
      setCurrentPage(1);
    }
  }, [manga?.id, routeChapter?.id, matchedRouteChapter?.id, totalPages]);

  // Record reading progress as chapter/page changes (debounced for rapid page flips; immediate on chapter completion)
  const lastRecordedPageRef = useRef<string>('');
  const pendingProgressRef = useRef<Parameters<typeof recordReadingProgress>[0] | null>(null);
  const progressTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!manga?.id || !activeChapter?.id || totalPages === 0 || !isOnline) return;
    const recordKey = `${manga.id}__${activeChapter.id}__${currentPage}`;
    if (lastRecordedPageRef.current === recordKey) return;
    lastRecordedPageRef.current = recordKey;

    const isCompleted = currentPage >= totalPages;
    const payload = {
      mangaId: manga.id,
      chapterId: activeChapter.id,
      chapterNumber: activeChapter.chapterNumber,
      chapterTitle: activeChapter.title,
      currentPage,
      totalPages,
      chapterCompleted: isCompleted,
      forceRemote: isCompleted,
    };

    if (progressTimerRef.current !== null) {
      window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }

    if (isCompleted) {
      pendingProgressRef.current = null;
      void recordReadingProgress(payload);
      return;
    }

    pendingProgressRef.current = payload;
    progressTimerRef.current = window.setTimeout(() => {
      const pending = pendingProgressRef.current;
      pendingProgressRef.current = null;
      progressTimerRef.current = null;
      if (pending) {
        void recordReadingProgress(pending);
      }
    }, 3500);
  }, [
    currentPage,
    manga?.id,
    activeChapter?.id,
    activeChapter?.chapterNumber,
    activeChapter?.title,
    totalPages,
    isOnline,
    recordReadingProgress,
  ]);

  useEffect(() => {
    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      const pending = pendingProgressRef.current;
      pendingProgressRef.current = null;
      if (pending) {
        void recordReadingProgress({ ...pending, forceRemote: true });
      }
    };
  }, [recordReadingProgress]);

  // Navigate to a specific chapter, even if it matches the original route chapterId after continuous scrolling
  const jumpToChapter = useCallback(
    (targetChapterId: string) => {
      const targetChapter = mangaRef.current?.chapters.find((c) => c.id === targetChapterId);
      if (targetChapter && !isChapterAllowedForGuest(targetChapter)) {
        openSignInGate('manga_ch1', { returnTo: `/read/${mangaSlug}/${targetChapterId}` });
        return;
      }
      if (targetChapterId === chapterId) {
        setActiveChapterId(targetChapterId);
        setCurrentPage(1);
        window.history.replaceState(null, '', `/read/${mangaSlug}/${targetChapterId}`);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      onNavigate(`/read/${mangaSlug}/${targetChapterId}`);
    },
    [chapterId, mangaSlug, onNavigate, isChapterAllowedForGuest, openSignInGate]
  );

  // Sync fullscreen state when user exits with Esc or browser controls
  useEffect(() => {
    const syncFs = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
    };
  }, []);

  // Fullscreen toggle (safely guarded for iOS Safari / restricted browsers)
  const toggleFullscreen = useCallback(() => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const root = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    const active = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
    if (!active) {
      try {
        const req = root.requestFullscreen?.() ?? root.webkitRequestFullscreen?.();
        void Promise.resolve(req).catch(() => {});
        setIsFullscreen(true);
      } catch {
        setIsFullscreen(false);
      }
    } else {
      try {
        const exit = doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.();
        void Promise.resolve(exit).catch(() => {});
      } catch {
        // ignore
      }
      setIsFullscreen(false);
    }
  }, []);

  // Listen to custom reader shortcuts event
  useEffect(() => {
    const handleReaderEvent = (e: CustomEvent<{ command: string }>) => {
      const cmd = e.detail?.command;
      if (cmd === 'next_or_scroll') {
        window.scrollBy({ top: window.innerHeight * 0.85, behavior: 'smooth' });
      } else if (cmd === 'toggle_fullscreen') {
        toggleFullscreen();
      }
    };

    window.addEventListener(READER_SHORTCUT_EVENT as any, handleReaderEvent);
    return () => window.removeEventListener(READER_SHORTCUT_EVENT as any, handleReaderEvent);
  }, [toggleFullscreen]);

  // Dismiss reader settings drawer on outside tap/click or Escape key
  useEffect(() => {
    if (!showSettingsMenu) return;
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (settingsDrawerRef.current?.contains(target)) return;
      if (settingsButtonRef.current?.contains(target)) return;
      justClosedSettingsRef.current = true;
      window.setTimeout(() => {
        justClosedSettingsRef.current = false;
      }, 200);
      setShowSettingsMenu(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSettingsMenu(false);
    };
    document.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('keydown', handleKey);
    };
  }, [showSettingsMenu]);

  // Tap/click handler on main reading stage toggles bars (unless dismissing settings menu)
  const handleStageClick = useCallback(() => {
    if (justClosedSettingsRef.current) {
      justClosedSettingsRef.current = false;
      return;
    }
    if (showSettingsMenu) {
      setShowSettingsMenu(false);
      return;
    }
    setControlsVisible((prev) => !prev);
  }, [showSettingsMenu]);

  const zoomValue = Math.min(2, Math.max(0.5, Number(readerSettings.zoom) || 1));
  const adjustZoom = useCallback(
    (delta: number) => {
      const next = Math.min(2, Math.max(0.5, Math.round((zoomValue + delta) * 100) / 100));
      updateReaderSettings({ zoom: next });
    },
    [zoomValue, updateReaderSettings]
  );

  if (!manga && loadingExternal) {
    return (
      <div className="min-h-screen bg-transparent flex flex-col items-center justify-center p-6 text-center space-y-3">
        <Loader2 className="w-9 h-9 text-madder-400 animate-spin" />
        <p className="text-sm font-mono text-slate-300">Loading...</p>
      </div>
    );
  }

  if (!manga || !activeChapter) {
    return (
      <div className="min-h-screen bg-transparent flex flex-col items-center justify-center p-6 text-center space-y-4">
        <BookOpen className="w-16 h-16 text-slate-600" />
        <h1 className="text-xl font-bold text-white">Not Found</h1>
        <button
          type="button"
          onClick={() => onNavigate(manga ? `/manga/${manga.slug}` : '/manga')}
          className="p-0 bg-transparent border-0 text-madder-400 hover:text-madder-300 text-xs font-semibold cursor-pointer"
        >
          Back to Manga
        </button>
      </div>
    );
  }

  const isLightTheme = readerSettings.theme === 'light';
  const themeClass = isLightTheme ? 'bg-[#F8FAFC] text-slate-900' : 'bg-[#071510] text-slate-100';

  const activeChapterKey = buildOfflineChapterKey(manga.slug, activeChapter.id);
  const savedActiveChapter = getSavedChapter(manga.slug, activeChapter.id);
  const activeChapterDownload = getActiveDownload(activeChapterKey);

  // Next chapter after the final chapter currently in the continuous scroll stream
  const lastStreamEntry = streamChapters[streamChapters.length - 1];
  const upcomingStreamChapter =
    lastStreamEntry && manga
      ? findAdjacentChapters(manga.chapters, lastStreamEntry.chapter.id).next
      : null;

  return (
    <div
      ref={containerRef}
      className={`min-h-dvh flex flex-col select-none ${themeClass} relative overflow-x-hidden`}
    >
      {/* Top Overlay Bar */}
      <header
        className={`fixed top-0 inset-x-0 z-40 transition-transform duration-200 backdrop-blur-md border-b ${
          isLightTheme
            ? 'bg-white/92 border-slate-200 text-slate-900'
            : 'bg-[#0B1C16]/92 border-white/[0.08] text-white'
        } ${controlsVisible ? 'translate-y-0' : '-translate-y-full'}`}
      >
        <div className="max-w-7xl mx-auto px-3 sm:px-4 h-12 sm:h-14 flex items-center justify-between gap-2 sm:gap-3">
          {/* Left: Back, Home & Active Chapter Info */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => onNavigate(`/manga/${manga.slug}`)}
              className={`p-1 bg-transparent border-0 transition-colors cursor-pointer shrink-0 ${
                isLightTheme ? 'text-slate-600 hover:text-slate-900' : 'text-slate-300 hover:text-white'
              }`}
              aria-label="Back to Manga Overview"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/')}
              className={`hidden sm:inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isLightTheme
                  ? 'text-slate-600 hover:text-madder-600'
                  : 'text-slate-300 hover:text-madder-300'
              }`}
              aria-label="Go to Home"
              title="Home"
            >
              <Home className="w-4 h-4" />
              <span>Home</span>
            </button>

            <div className="min-w-0">
              <h1 className="text-xs sm:text-sm font-semibold truncate max-w-[140px] sm:max-w-[240px] md:max-w-xs">
                {manga.title}
              </h1>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                Ch. {activeChapter.chapterNumber}
                {activeChapter.title && activeChapter.title !== `Chapter ${activeChapter.chapterNumber}`
                  ? ` — ${activeChapter.title}`
                  : ''}
              </p>
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* Chapter Selector Dropdown */}
            <select
              aria-label="Select chapter"
              value={activeChapter.id}
              onChange={(e) => jumpToChapter(e.target.value)}
              className={`p-0 bg-transparent border-0 text-xs font-mono focus:outline-none max-w-[105px] sm:max-w-[180px] cursor-pointer ${
                isLightTheme ? 'text-slate-800' : 'text-slate-200'
              }`}
            >
              {sortedChapters.length > 0 ? (
                sortedChapters.map((ch) => (
                  <option key={ch.id} value={ch.id} className="bg-[#0F261E] text-white">
                    Ch. {ch.chapterNumber}: {ch.title}
                  </option>
                ))
              ) : (
                <option value={activeChapter.id} className="bg-[#0F261E] text-white">
                  Ch. {activeChapter.chapterNumber}
                </option>
              )}
            </select>

            {/* Zoom Controls (Desktop) */}
            <div className="hidden xl:flex items-center gap-1">
              <button
                type="button"
                onClick={() => adjustZoom(-0.15)}
                disabled={zoomValue <= 0.5}
                className="p-1 bg-transparent border-0 disabled:opacity-35 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Zoom out"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono tabular-nums px-1 min-w-[38px] text-center">
                {Math.round(zoomValue * 100)}%
              </span>
              <button
                type="button"
                onClick={() => adjustZoom(0.15)}
                disabled={zoomValue >= 2}
                className="p-1 bg-transparent border-0 disabled:opacity-35 text-slate-400 hover:text-white cursor-pointer"
                aria-label="Zoom in"
                title="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              {zoomValue !== 1 && (
                <button
                  type="button"
                  onClick={() => updateReaderSettings({ zoom: 1 })}
                  className="p-1 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Reset zoom"
                  title="Reset Zoom"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Save Chapter Offline Button */}
            <button
              type="button"
              onClick={() => {
                if (activeChapterDownload) {
                  cancelOfflineDownload(activeChapterKey);
                  return;
                }
                if (savedActiveChapter) {
                  onNavigate('/downloads');
                  return;
                }
                void saveChapterOffline({
                  manga,
                  chapter: activeChapter,
                  existingPages: activePages.length > 0 ? activePages : undefined,
                });
              }}
              className={`inline-flex items-center gap-1 p-1.5 bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                activeChapterDownload
                  ? 'text-madder-400'
                  : savedActiveChapter
                    ? 'text-emerald-400 hover:text-emerald-300'
                    : isLightTheme
                      ? 'text-slate-600 hover:text-slate-900'
                      : 'text-slate-300 hover:text-white'
              }`}
              aria-label={
                activeChapterDownload
                  ? `Cancel saving Chapter ${activeChapter.chapterNumber}`
                  : savedActiveChapter
                    ? `Chapter ${activeChapter.chapterNumber} saved offline`
                    : `Save Chapter ${activeChapter.chapterNumber} offline`
              }
              title={
                activeChapterDownload
                  ? `Saving offline (${activeChapterDownload.progress}%) — click to cancel`
                  : savedActiveChapter
                    ? 'Saved offline — open Downloads'
                    : 'Save chapter for offline reading'
              }
            >
              {activeChapterDownload ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span className="font-mono text-[11px] tabular-nums">
                    {activeChapterDownload.progress}%
                  </span>
                </>
              ) : savedActiveChapter ? (
                <>
                  <Check className="w-4 h-4" />
                  <span className="hidden md:inline text-[11px]">Saved</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span className="hidden md:inline text-[11px]">Save</span>
                </>
              )}
            </button>

            {/* Settings Button */}
            <button
              ref={settingsButtonRef}
              type="button"
              onClick={() => setShowSettingsMenu((prev) => !prev)}
              className={`p-1.5 bg-transparent border-0 transition-colors cursor-pointer ${
                showSettingsMenu
                  ? 'text-madder-400'
                  : isLightTheme
                    ? 'text-slate-600 hover:text-slate-900'
                    : 'text-slate-300 hover:text-white'
              }`}
              aria-label="Toggle reader settings"
            >
              <Settings className="w-4 h-4" />
            </button>

            {/* Fullscreen Button */}
            <button
              type="button"
              onClick={toggleFullscreen}
              className={`hidden sm:inline-flex p-1.5 bg-transparent border-0 cursor-pointer ${
                isLightTheme ? 'text-slate-600 hover:text-slate-900' : 'text-slate-300 hover:text-white'
              }`}
              aria-label="Toggle Fullscreen"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Settings Dropdown Drawer */}
        {showSettingsMenu && (
          <div
            ref={settingsDrawerRef}
            className="border-t border-white/[0.08] p-4 bg-[#071510]/95 text-slate-200"
          >
            <div className="max-w-4xl mx-auto flex items-center justify-between mb-3 pb-2 border-b border-white/[0.06]">
              <span className="text-xs font-semibold text-white">Reader Settings</span>
              <button
                type="button"
                onClick={() => setShowSettingsMenu(false)}
                aria-label="Close reader settings"
                className="inline-flex items-center gap-1 p-1 bg-transparent border-0 text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Close</span>
              </button>
            </div>
            <div className="max-w-4xl mx-auto grid grid-cols-2 sm:grid-cols-2 gap-4 text-xs">
              {/* Theme */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Theme
                </label>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ theme: 'dark' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.theme === 'dark'
                        ? 'text-madder-400 underline underline-offset-4 font-semibold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Dark
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ theme: 'light' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.theme === 'light'
                        ? 'text-madder-400 underline underline-offset-4 font-semibold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Light
                  </button>
                </div>
              </div>

              {/* Zoom */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Page Zoom
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => adjustZoom(-0.15)}
                    disabled={zoomValue <= 0.5}
                    className="p-0.5 bg-transparent border-0 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer"
                    aria-label="Decrease zoom"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono font-semibold text-white">
                    {Math.round(zoomValue * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustZoom(0.15)}
                    disabled={zoomValue >= 2}
                    className="p-0.5 bg-transparent border-0 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer"
                    aria-label="Increase zoom"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ zoom: 1 })}
                    className="p-0.5 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                    aria-label="Reset page zoom"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Main Reading Stage */}
      <main
        onClick={handleStageClick}
        className="flex-1 flex flex-col items-center cursor-pointer justify-start px-0 sm:px-6 pt-14 sm:pt-16 pb-24"
      >
        {guestLockedChapter ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="text-center p-10 max-w-md my-12 space-y-4 rounded-2xl bg-[#0B1C16] border border-white/[0.08]"
          >
            <div className="w-12 h-12 rounded-full bg-madder-600/15 border border-madder-500/30 flex items-center justify-center mx-auto">
              <Lock className="w-5 h-5 text-madder-400" />
            </div>
            <h2 className="text-lg font-bold text-white">
              Chapter {guestLockedChapter.chapterNumber}
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Sign in to continue reading.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() =>
                  openSignInGate('manga_ch1', {
                    returnTo: `/read/${manga.slug}/${guestLockedChapter.id}`,
                  })
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate(`/manga/${manga.slug}`)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F261E]/75 hover:bg-white/10 border border-white/[0.08] text-xs font-medium text-slate-200 transition-colors cursor-pointer"
              >
                <span>Back</span>
              </button>
            </div>
          </div>
        ) : loadingPages && streamChapters.length <= 1 ? (
          <div className="flex flex-col items-center justify-center py-28 space-y-3">
            <Loader2 className="w-9 h-9 text-madder-500 animate-spin" />
            <p className="text-xs font-mono text-slate-400">Loading...</p>
          </div>
        ) : (pagesError || totalPages === 0) && streamChapters.length <= 1 ? (
          <div className="text-center p-10 max-w-md space-y-4">
            <BookOpen className="w-12 h-12 text-slate-500 mx-auto" />
            <h2 className="text-lg font-bold">Unavailable</h2>
            <p className="text-xs text-slate-400">
              {pagesError || 'Could not load pages.'}
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setFailedProviders([]);
                setReloadNonce((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        ) : (
          /* Continuous Vertical Scroll Mode — Progressive 6-page rolling loader + seamless next chapter */
          <div
            className="flex flex-col items-center w-full transition-all duration-150"
            style={{ maxWidth: `${Math.round(860 * zoomValue)}px` }}
          >
            {streamChapters.map((entry, chapterIdx) => {
              const mountedPages = entry.pages.slice(0, entry.loadedCount);
              const remainingPages = Math.max(0, entry.pages.length - entry.loadedCount);

              return (
                <section
                  key={entry.chapter.id}
                  aria-label={`Chapter ${entry.chapter.chapterNumber}`}
                  className="w-full flex flex-col items-center"
                >
                  {/* Seamless Chapter Divider Banner for Continuously Appended Chapters */}
                  {chapterIdx > 0 && (
                    <div
                      className={`w-full my-6 sm:my-10 px-4 py-6 border-y text-center space-y-1.5 ${
                        isLightTheme
                          ? 'border-slate-200 bg-slate-100/80'
                          : 'border-white/[0.08] bg-[#0B1C16]/90'
                      }`}
                    >
                      <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-madder-400">
                        Next Chapter
                      </p>
                      <h2 className="text-base sm:text-lg font-bold tracking-tight">
                        Chapter {entry.chapter.chapterNumber}
                        {entry.chapter.title &&
                        entry.chapter.title !== `Chapter ${entry.chapter.chapterNumber}`
                          ? ` — ${entry.chapter.title}`
                          : ''}
                      </h2>
                      {entry.pages.length > 0 && (
                        <p className="text-[11px] font-mono text-slate-400">
                          {entry.pages.length} Pages
                        </p>
                      )}
                    </div>
                  )}

                  {entry.loading ? (
                    <div className="w-full py-16 flex flex-col items-center justify-center gap-2.5">
                      <Loader2 className="w-7 h-7 text-madder-500 animate-spin" />
                      <p className="text-xs font-mono text-slate-400">
                        Loading Chapter {entry.chapter.chapterNumber}...
                      </p>
                    </div>
                  ) : entry.error ? (
                    <div className="w-full py-12 px-4 text-center space-y-3">
                      <p className="text-xs text-slate-400">{entry.error}</p>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          jumpToChapter(entry.chapter.id);
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white cursor-pointer"
                      >
                        <span>Chapter {entry.chapter.chapterNumber}</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="w-full flex flex-col items-center gap-1">
                      {mountedPages.map((p, pageIdx) => {
                        const pageKey = `${entry.chapter.id}::${p.pageNumber}`;
                        return (
                          <div
                            key={p.id}
                            data-chapter-id={entry.chapter.id}
                            data-page-number={p.pageNumber}
                            ref={getPageRefCallback(pageKey)}
                            className="relative w-full overflow-hidden"
                          >
                            <ReaderPageImage
                              page={p}
                              priority={chapterIdx === 0 && pageIdx < 3}
                              isLightTheme={isLightTheme}
                              isFirstPage={chapterIdx === 0 && pageIdx === 0}
                              onFirstPageError={() => triggerSilentPageFailover(entry.providerUsed)}
                            />
                          </div>
                        );
                      })}

                      {remainingPages > 0 && (
                        <div className="w-full py-6 flex items-center justify-center gap-2 text-xs font-mono text-slate-400">
                          <Loader2 className="w-4 h-4 text-madder-500 animate-spin" />
                          <span>
                            Loading ({entry.loadedCount}/{entry.pages.length})...
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              );
            })}

            {/* Rolling Loader & Continuous Next-Chapter Sentinel */}
            <div ref={scrollSentinelRef} className="w-full min-h-16 py-4 flex items-center justify-center">
              {upcomingStreamChapter && lastStreamEntry && !lastStreamEntry.loading ? (
                !isChapterAllowedForGuest(upcomingStreamChapter) ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openSignInGate('manga_ch1', {
                        returnTo: `/read/${manga.slug}/${upcomingStreamChapter.id}`,
                      });
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-madder-600 hover:bg-madder-500 border-0 text-xs font-semibold text-white shadow-lg shadow-madder-950/50 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Sign In for Ch. {upcomingStreamChapter.chapterNumber}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      appendNextChapterToStream(lastStreamEntry.chapter.id, true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-transparent border-0 text-xs font-mono text-slate-400 hover:text-madder-400 cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5 text-madder-400" />
                    <span>Next: Ch. {upcomingStreamChapter.chapterNumber}</span>
                  </button>
                )
              ) : !upcomingStreamChapter && lastStreamEntry && !lastStreamEntry.loading ? (
                <div className="py-6 text-center space-y-2">
                  <p className="text-xs font-mono text-slate-400">
                    Latest chapter.
                  </p>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onNavigate(`/manga/${manga.slug}`);
                    }}
                    className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                  >
                    Back to {manga.title}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </main>

      {/* Bottom Overlay Bar */}
      <footer
        className={`fixed bottom-0 inset-x-0 z-40 transition-transform duration-200 backdrop-blur-md border-t ${
          isLightTheme
            ? 'bg-white/92 border-slate-200 text-slate-900'
            : 'bg-[#0B1C16]/92 border-white/[0.08] text-white'
        } ${controlsVisible ? 'translate-y-0' : 'translate-y-full'}`}
      >
        <div className="max-w-4xl mx-auto px-3 sm:px-4 h-12 sm:h-14 flex items-center justify-between gap-3 sm:gap-4">
          {/* Prev Chapter */}
          <button
            type="button"
            disabled={!prevChapter}
            onClick={() => prevChapter && jumpToChapter(prevChapter.id)}
            className={`inline-flex items-center gap-1 p-0 bg-transparent border-0 disabled:opacity-30 disabled:pointer-events-none text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              isLightTheme ? 'text-slate-700 hover:text-slate-900' : 'text-slate-300 hover:text-white'
            }`}
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Prev</span>
          </button>

          {/* Active Chapter & Page Progress */}
          <div className="flex items-center gap-2 text-xs font-mono text-slate-400 truncate">
            <span className="font-semibold text-madder-400">
              Ch. {activeChapter.chapterNumber}
            </span>
            {totalPages > 0 && (
              <>
                <span>·</span>
                <span className="tabular-nums">
                  Page {Math.min(currentPage, totalPages)} / {totalPages}
                </span>
              </>
            )}
          </div>

          {/* Next Chapter */}
          <button
            type="button"
            disabled={!nextChapter}
            onClick={() => nextChapter && jumpToChapter(nextChapter.id)}
            className={`inline-flex items-center gap-1 p-0 bg-transparent border-0 disabled:opacity-30 disabled:pointer-events-none text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
              isLightTheme ? 'text-slate-700 hover:text-slate-900' : 'text-slate-300 hover:text-white'
            }`}
          >
            <span>Next</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </footer>
    </div>
  );
}
