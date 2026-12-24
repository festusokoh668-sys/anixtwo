import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LibraryProvider, useLibrary } from './context/LibraryContext';
import { MangaProvider } from './context/MangaContext';
import { NovelProvider } from './context/NovelContext';
import { OfflineProvider } from './context/OfflineContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Navbar } from './components/Navbar';
import { MobileBottomNav } from './components/MobileBottomNav';
import { SearchOverlay } from './components/SearchOverlay';
import { Footer } from './components/Footer';
import { ToastContainer } from './components/ToastContainer';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { OfflineIndicator, PWAInstallGateModal } from './components/PWAInstallUI';
import { BatchDownloadModal } from './components/BatchDownloadModal';
import { EntranceIntro } from './components/EntranceIntro';
import { SignInGateModal } from './components/SignInGateModal';
import { AmbientLogoBackdrop } from './components/AmbientLogoBackdrop';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { HomePage } from './pages/HomePage';
import { BrowsePage } from './pages/BrowsePage';
import { SearchPage } from './pages/SearchPage';
import { AnimeDetailPage } from './pages/AnimeDetailPage';
import { WatchPage } from './pages/WatchPage';
import { AuthPage } from './pages/AuthPages';
import { ProfilePage } from './pages/ProfilePage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { MangaHomePage } from './pages/MangaHomePage';
import { MangaDetailPage } from './pages/MangaDetailPage';
import { MangaReaderPage } from './pages/MangaReaderPage';
import { NovelHomePage } from './pages/NovelHomePage';
import { NovelDetailPage } from './pages/NovelDetailPage';
import { NovelReaderPage } from './pages/NovelReaderPage';
import { PrivacyPolicyPage } from './pages/PrivacyPolicyPage';
import { DownloadsPage } from './pages/DownloadsPage';
import {
  computeHorizontalWheelScroll,
  findHorizontalScrollContainer,
} from './utils/horizontalWheelScroll';
import {
  resolveDownloadsReturnPath,
  resolveSearchReturnPath,
  shouldHideNavChrome,
} from './utils/routeChromeLogic';
import {
  shouldShowEntranceIntro,
  SORA_INTRO_SESSION_KEY,
} from './utils/appSessionLifecycle';
import type { HelpModalTab } from './utils/keyboardShortcutsLogic';

const WATCH_ORIGIN_STORAGE_KEY = 'anix_watch_origin';

interface WatchOriginState {
  path: string;
  scrollY: number;
}

function readStoredWatchOrigin(): WatchOriginState | null {
  try {
    const raw = sessionStorage.getItem(WATCH_ORIGIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WatchOriginState>;
    if (typeof parsed.path === 'string' && parsed.path && !parsed.path.startsWith('/watch/')) {
      return {
        path: parsed.path,
        scrollY: typeof parsed.scrollY === 'number' ? parsed.scrollY : 0,
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeStoredWatchOrigin(origin: WatchOriginState | null) {
  try {
    if (!origin) {
      sessionStorage.removeItem(WATCH_ORIGIN_STORAGE_KEY);
    } else {
      sessionStorage.setItem(WATCH_ORIGIN_STORAGE_KEY, JSON.stringify(origin));
    }
  } catch {
    // ignore storage errors
  }
}

function AppShell() {
  const { canAccessAdminConsole, loading: authLoading } = useAuth();
  const { liveSyncState, announcementDismissed, dismissAnnouncement } = useLibrary();
  const [introActive, setIntroActive] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    let sessionSeen: string | null = null;
    try {
      sessionSeen = sessionStorage.getItem(SORA_INTRO_SESSION_KEY);
    } catch {
      sessionSeen = null;
    }
    return shouldShowEntranceIntro({
      search: window.location.search || '',
      sessionSeen,
    });
  });

  const handleIntroComplete = useCallback(() => {
    setIntroActive(false);
    try {
      sessionStorage.setItem(SORA_INTRO_SESSION_KEY, '1');
    } catch {
      // ignore storage errors
    }
  }, []);
  const [searchOverlayOpen, setSearchOverlayOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [shortcutsModalTab, setShortcutsModalTab] = useState<HelpModalTab>('about');
  const [locationState, setLocationState] = useState(() => ({
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
  }));
  const [watchOrigin, setWatchOrigin] = useState<WatchOriginState | null>(() => readStoredWatchOrigin());
  const searchReturnPathRef = useRef<string>(
    typeof window !== 'undefined' && !window.location.pathname.startsWith('/search')
      ? `${window.location.pathname || '/'}${window.location.search || ''}`
      : '/'
  );
  const downloadsReturnPathRef = useRef<string>(
    typeof window !== 'undefined' && !window.location.pathname.startsWith('/downloads')
      ? `${window.location.pathname || '/'}${window.location.search || ''}`
      : '/'
  );

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        pathname: window.location.pathname || '/',
        search: window.location.search || '',
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Global mouse-wheel to horizontal-scroll converter for all horizontal rails & playlists across the app
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey) return;
      const container = findHorizontalScrollContainer(e.target);
      if (!container) return;

      const deltaY =
        e.deltaMode === 1
          ? e.deltaY * 28
          : e.deltaMode === 2
            ? e.deltaY * container.clientWidth
            : e.deltaY;
      const deltaX =
        e.deltaMode === 1
          ? e.deltaX * 28
          : e.deltaMode === 2
            ? e.deltaX * container.clientWidth
            : e.deltaX;

      const conversion = computeHorizontalWheelScroll({
        deltaX,
        deltaY,
        scrollLeft: container.scrollLeft,
        scrollWidth: container.scrollWidth,
        clientWidth: container.clientWidth,
        shiftKey: e.shiftKey,
      });

      if (conversion.shouldIntercept) {
        e.preventDefault();
        container.scrollLeft = conversion.nextScrollLeft;
      }
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, []);

  const navigate = useCallback(
    (to: string, options?: { restoreScrollY?: number }) => {
      const url = new URL(to, window.location.origin);
      const currentFull = `${window.location.pathname || '/'}${window.location.search || ''}`;
      const targetFull = `${url.pathname}${url.search}`;

      if (!window.location.pathname.startsWith('/search') && url.pathname.startsWith('/search')) {
        searchReturnPathRef.current = currentFull;
      }
      if (!window.location.pathname.startsWith('/downloads') && url.pathname.startsWith('/downloads')) {
        downloadsReturnPathRef.current = currentFull;
      }

      // Remember the exact origin page & scroll position whenever starting playback from outside /watch/
      if (!window.location.pathname.startsWith('/watch/') && url.pathname.startsWith('/watch/')) {
        const origin: WatchOriginState = {
          path: currentFull,
          scrollY: window.scrollY || 0,
        };
        setWatchOrigin(origin);
        writeStoredWatchOrigin(origin);
      }

      if (targetFull !== currentFull) {
        window.history.pushState({}, '', targetFull);
      }
      setLocationState({
        pathname: url.pathname,
        search: url.search,
      });
      setSearchOverlayOpen(false);
      if (typeof options?.restoreScrollY === 'number') {
        const targetY = options.restoreScrollY;
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
          });
        });
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      }
    },
    []
  );

  const handleReturnFromWatch = useCallback(
    (fallbackPath: string) => {
      const stored = watchOrigin || readStoredWatchOrigin();
      const target = stored?.path && !stored.path.startsWith('/watch/') ? stored.path : fallbackPath;
      const scrollY = stored?.path === target ? stored.scrollY : 0;
      setWatchOrigin(null);
      writeStoredWatchOrigin(null);
      navigate(target, { restoreScrollY: scrollY });
    },
    [watchOrigin, navigate]
  );

  const handleReturnFromSearch = useCallback(() => {
    const target = resolveSearchReturnPath(searchReturnPathRef.current, '/');
    navigate(target);
  }, [navigate]);

  const handleReturnFromDownloads = useCallback(() => {
    const target = resolveDownloadsReturnPath(downloadsReturnPathRef.current, '/');
    navigate(target);
  }, [navigate]);

  const { pathname, search } = locationState;

  const handleToggleHelp = useCallback(
    (tab?: HelpModalTab) => {
      const requestedTab: HelpModalTab = tab || 'about';
      setShortcutsModalOpen((prevOpen) => {
        if (prevOpen && shortcutsModalTab === requestedTab) {
          return false;
        }
        setShortcutsModalTab(requestedTab);
        return true;
      });
    },
    [shortcutsModalTab]
  );

  useKeyboardShortcuts({
    pathname,
    onOpenSearch: () => {
      if (pathname !== '/search') navigate('/search');
    },
    onToggleHelp: handleToggleHelp,
    onCloseModals: () => {
      setSearchOverlayOpen(false);
      setShortcutsModalOpen(false);
    },
    onNavigate: navigate,
  });

  const hideNavChrome = shouldHideNavChrome(pathname);

  const renderRoute = () => {
    if (pathname === '/' || pathname === '') {
      return <HomePage onNavigate={navigate} />;
    }
    if (pathname === '/manga') {
      return <MangaHomePage onNavigate={navigate} />;
    }
    if (pathname === '/novels') {
      return <NovelHomePage onNavigate={navigate} />;
    }
    if (pathname === '/privacy') {
      return <PrivacyPolicyPage onNavigate={navigate} />;
    }
    if (pathname === '/discover' || pathname === '/anime') {
      return <BrowsePage mode="discover" initialSearch={search} onNavigate={navigate} />;
    }
    if (pathname === '/browse') {
      return <BrowsePage mode="browse" initialSearch={search} onNavigate={navigate} />;
    }
    if (pathname === '/movies') {
      return <NovelHomePage onNavigate={navigate} />;
    }
    if (pathname === '/series') {
      return <BrowsePage mode="series" initialSearch={search} onNavigate={navigate} />;
    }
    if (pathname === '/genres') {
      return <BrowsePage mode="genres" initialSearch={search} onNavigate={navigate} />;
    }
    if (pathname === '/search') {
      return (
        <SearchPage
          initialSearch={search}
          onNavigate={navigate}
          onBack={handleReturnFromSearch}
        />
      );
    }
    if (pathname === '/my-list') {
      return <ProfilePage onNavigate={navigate} initialSection="watchlist" initialSearch={search} />;
    }
    if (pathname === '/downloads') {
      return (
        <DownloadsPage
          onNavigate={navigate}
          initialSearch={search}
          onBack={handleReturnFromDownloads}
        />
      );
    }
    if (pathname === '/login') {
      return <AuthPage mode="login" onNavigate={navigate} />;
    }
    if (pathname === '/register') {
      return <AuthPage mode="register" onNavigate={navigate} />;
    }
    if (pathname === '/reset-password') {
      return <AuthPage mode="reset" onNavigate={navigate} />;
    }
    if (pathname === '/profile') {
      return <ProfilePage onNavigate={navigate} initialSearch={search} />;
    }
    if (pathname === '/admin') {
      if (authLoading) {
        return <main className="min-h-screen bg-transparent" />;
      }
      if (!canAccessAdminConsole) {
        return <HomePage onNavigate={navigate} />;
      }
      return <AdminDashboardPage onNavigate={navigate} />;
    }
    if (pathname.startsWith('/anime/')) {
      const slug = decodeURIComponent(pathname.replace('/anime/', '').split('/')[0] || '');
      return <AnimeDetailPage slug={slug} onNavigate={navigate} />;
    }
    if (pathname.startsWith('/manga/')) {
      const slug = decodeURIComponent(pathname.replace('/manga/', '').split('/')[0] || '');
      return <MangaDetailPage slug={slug} onNavigate={navigate} />;
    }
    if (pathname.startsWith('/novel/')) {
      const slug = decodeURIComponent(pathname.replace('/novel/', '').split('/')[0] || '');
      return <NovelDetailPage slug={slug} onNavigate={navigate} />;
    }
    if (pathname.startsWith('/read/')) {
      const parts = pathname.replace('/read/', '').split('/');
      const mangaSlug = decodeURIComponent(parts[0] || '');
      const chapterId = decodeURIComponent(parts[1] || '');
      return <MangaReaderPage mangaSlug={mangaSlug} chapterId={chapterId} onNavigate={navigate} />;
    }
    if (pathname.startsWith('/read-novel/')) {
      const parts = pathname.replace('/read-novel/', '').split('/');
      const novelSlug = decodeURIComponent(parts[0] || '');
      const chapterId = decodeURIComponent(parts[1] || '');
      return <NovelReaderPage novelSlug={novelSlug} chapterId={chapterId} onNavigate={navigate} />;
    }
    if (pathname.startsWith('/watch/')) {
      const parts = pathname.replace('/watch/', '').split('/');
      const slug = decodeURIComponent(parts[0] || '');
      const epId = decodeURIComponent(parts[1] || '');
      return (
        <WatchPage
          slug={slug}
          episodeId={epId}
          returnTo={watchOrigin?.path}
          onGoBack={handleReturnFromWatch}
          onNavigate={navigate}
        />
      );
    }

    return <HomePage onNavigate={navigate} />;
  };

  return (
    <div className="relative min-h-screen bg-[#07130F] text-[#F2FAF6] flex flex-col overflow-x-clip">
      <AmbientLogoBackdrop />
      {!hideNavChrome && (
        <Navbar
          currentPath={pathname}
          onNavigate={navigate}
          onOpenSearch={() => navigate('/search')}
          onOpenHelp={() => {
            setShortcutsModalTab('about');
            setShortcutsModalOpen(true);
          }}
        />
      )}
      <div className="relative z-10 flex-1">{renderRoute()}</div>
      {!hideNavChrome && <Footer onNavigate={navigate} onReplayIntro={() => setIntroActive(true)} />}
      {!hideNavChrome && <MobileBottomNav currentPath={pathname} onNavigate={navigate} />}
      <SearchOverlay
        open={searchOverlayOpen}
        onClose={() => setSearchOverlayOpen(false)}
        onNavigate={navigate}
      />
      <KeyboardShortcutsModal
        open={shortcutsModalOpen}
        activeTab={shortcutsModalTab}
        onTabChange={setShortcutsModalTab}
        onNavigate={navigate}
        onClose={() => setShortcutsModalOpen(false)}
      />
      <SignInGateModal onNavigate={navigate} />
      <PWAInstallGateModal />
      <BatchDownloadModal onNavigate={navigate} />
      <OfflineIndicator onNavigate={navigate} />
      {!announcementDismissed && !hideNavChrome && (
        <aside
          aria-label="Sora Two studio update"
          className="fixed bottom-20 lg:bottom-5 left-4 z-40 max-w-sm rounded-xl border border-emerald-400/[0.16] bg-[#0B1D17]/95 backdrop-blur-md px-4 py-3 shadow-2xl"
        >
          <div className="flex items-start gap-2.5">
            <Megaphone className="w-4 h-4 text-madder-400 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              {liveSyncState.announcementTitle && (
                <p className="text-xs font-bold text-white leading-snug">
                  {liveSyncState.announcementTitle}
                </p>
              )}
              {liveSyncState.announcementMessage && (
                <p className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                  {liveSyncState.announcementMessage}
                </p>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss update notice"
              onClick={dismissAnnouncement}
              className="p-0.5 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </aside>
      )}
      <ToastContainer />
      {introActive && <EntranceIntro onComplete={handleIntroComplete} />}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <LibraryProvider>
          <MangaProvider>
            <NovelProvider>
              <OfflineProvider>
                <AppShell />
              </OfflineProvider>
            </NovelProvider>
          </MangaProvider>
        </LibraryProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
