import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Globe,
  List,
  Loader2,
  Lock,
  Minus,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Type,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNovel } from '../context/NovelContext';
import { useOffline } from '../context/OfflineContext';
import { getOfflineNovelChapter } from '../lib/offlineStorage';
import {
  buildOfflineNovelChapterKey,
  isGuestChapterAllowedOnline,
} from '../utils/offlineManifestLogic';
import type {
  LightNovel,
  NovelFontFamily,
  NovelReaderTheme,
} from '../types/novel';
import type {
  NovelChapterMeta,
  NovelSourceSummary,
  ScrapedNovelChapter,
} from '../lib/novels/types';

interface NovelReaderProps {
  novel: LightNovel;
  chapters: NovelChapterMeta[];
  currentChapter: NovelChapterMeta | null;
  activeSourceId: string;
  availableSources: NovelSourceSummary[];
  loadingChapters: boolean;
  onSelectChapter: (chapter: NovelChapterMeta) => void;
  onSwitchSource: (sourceId: string) => void;
  onBackToDetail: () => void;
}

const THEME_STYLES: Record<
  NovelReaderTheme,
  {
    pageBg: string;
    surfaceBg: string;
    border: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    proseColor: string;
  }
> = {
  dark: {
    pageBg: 'bg-[#071510]',
    surfaceBg: 'bg-[#0B1C16]/95',
    border: 'border-white/[0.08]',
    textPrimary: 'text-white',
    textSecondary: 'text-slate-300',
    textMuted: 'text-slate-400',
    proseColor: 'text-slate-200',
  },
  sepia: {
    pageBg: 'bg-[#F4ECD8]',
    surfaceBg: 'bg-[#EAE0C8]/95',
    border: 'border-[#D5C7A7]',
    textPrimary: 'text-[#2C241B]',
    textSecondary: 'text-[#4B3F31]',
    textMuted: 'text-[#6F5E49]',
    proseColor: 'text-[#2B2218]',
  },
  light: {
    pageBg: 'bg-[#FAFAFB]',
    surfaceBg: 'bg-white/95',
    border: 'border-slate-200',
    textPrimary: 'text-slate-900',
    textSecondary: 'text-slate-700',
    textMuted: 'text-slate-500',
    proseColor: 'text-slate-800',
  },
};

const FONT_CLASS_MAP: Record<NovelFontFamily, string> = {
  serif: 'font-serif',
  sans: 'font-sans',
  mono: 'font-mono',
};

export function NovelReader({
  novel,
  chapters,
  currentChapter,
  activeSourceId,
  availableSources,
  loadingChapters,
  onSelectChapter,
  onSwitchSource,
  onBackToDetail,
}: NovelReaderProps) {
  const { firebaseUser, openSignInGate } = useAuth();
  const {
    readerSettings,
    updateReaderSettings,
    resetReaderSettings,
    getReadingProgress,
    saveReadingProgress,
    fetchChapterContent,
  } = useNovel();
  const {
    isOnline,
    getSavedNovelChapter,
    getActiveDownload,
    saveNovelChapterOffline,
    cancelOfflineDownload,
  } = useOffline();

  const [chapterBody, setChapterBody] = useState<ScrapedNovelChapter | null>(null);
  const [loadingContent, setLoadingContent] = useState<boolean>(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [guestLocked, setGuestLocked] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [showSettings, setShowSettings] = useState(false);
  const [showChaptersDrawer, setShowChaptersDrawer] = useState(false);
  const [chapterFilter, setChapterFilter] = useState('');
  const [scrollPercent, setScrollPercent] = useState(0);

  const lastSavedPercentRef = useRef(-1);
  const completedKeyRef = useRef<string>('');
  const fetchSeqRef = useRef<number>(0);
  const ch1PromptedIdRef = useRef<string>('');
  const settingsPanelRef = useRef<HTMLDivElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);

  const novelRef = useRef(novel);
  novelRef.current = novel;
  const currentChapterRef = useRef(currentChapter);
  currentChapterRef.current = currentChapter;
  const saveReadingProgressRef = useRef(saveReadingProgress);
  saveReadingProgressRef.current = saveReadingProgress;
  const openSignInGateRef = useRef(openSignInGate);
  openSignInGateRef.current = openSignInGate;

  const currentIdx = useMemo(() => {
    if (!currentChapter) return -1;
    return chapters.findIndex(
      (c) => c.id === currentChapter.id || c.url === currentChapter.url
    );
  }, [chapters, currentChapter]);

  const prevChapter = currentIdx > 0 ? chapters[currentIdx - 1] : null;
  const nextChapter =
    currentIdx >= 0 && currentIdx < chapters.length - 1 ? chapters[currentIdx + 1] : null;

  const progress = getReadingProgress(novel.id);
  const completedSet = useMemo(
    () => new Set(progress?.completedChapterIds || []),
    [progress?.completedChapterIds]
  );

  // Guard chapter transitions so guests cannot open Chapter 2+ online (unless saved offline)
  const handleGuardedSelectChapter = useCallback(
    (ch: NovelChapterMeta) => {
      const savedOffline = getSavedNovelChapter(novel.slug, ch.id, ch.number);
      const allowed = isGuestChapterAllowedOnline({
        isAuthenticated: Boolean(firebaseUser),
        isOnline,
        isSavedOffline: Boolean(savedOffline),
        chapterNumber: ch.number,
      });
      if (!allowed) {
        const src = ch.sourceId || activeSourceId;
        const qs = src ? `?source=${encodeURIComponent(src)}` : '';
        openSignInGate('novel_ch1', {
          returnTo: `/read-novel/${novel.slug}/${encodeURIComponent(ch.id)}${qs}`,
        });
        return;
      }
      onSelectChapter(ch);
    },
    [
      firebaseUser,
      isOnline,
      novel.slug,
      activeSourceId,
      getSavedNovelChapter,
      openSignInGate,
      onSelectChapter,
    ]
  );

  // Fetch offline IndexedDB cache first, then live scraped chapter text (fixes stuck loading race!)
  useEffect(() => {
    const ch = currentChapterRef.current;
    if (!ch) {
      setChapterBody(null);
      setGuestLocked(false);
      setLoadingContent(false);
      setContentError(loadingChapters ? null : 'Chapter unavailable');
      return;
    }

    const chapterKey = `${ch.id}::${ch.url || ''}::${activeSourceId}::${reloadNonce}::${
      firebaseUser ? 'auth' : 'guest'
    }::${isOnline ? 'online' : 'offline'}`;

    if (completedKeyRef.current === chapterKey) {
      return;
    }

    const seq = ++fetchSeqRef.current;
    let cancelled = false;

    setLoadingContent(true);
    setContentError(null);
    setGuestLocked(false);
    setChapterBody(null);
    setScrollPercent(0);
    lastSavedPercentRef.current = -1;
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });

    const loadChapter = async () => {
      // 1) Check IndexedDB offline storage first (works 100% offline without sign-in)
      const inMemoryOffline = getSavedNovelChapter(novelRef.current.slug, ch.id, ch.number);
      const idbRecord =
        inMemoryOffline || (await getOfflineNovelChapter(novelRef.current.slug, ch.id));

      if (cancelled || fetchSeqRef.current !== seq) return;

      if (idbRecord && idbRecord.paragraphs.length > 0) {
        completedKeyRef.current = chapterKey;
        setChapterBody({
          title: idbRecord.chapterTitle,
          paragraphs: idbRecord.paragraphs,
          contentText: idbRecord.contentText,
          wordCount: idbRecord.wordCount,
          readingTimeMinutes: idbRecord.readingTimeMinutes,
          sourceId: idbRecord.sourceId,
          sourceName: `${idbRecord.sourceName} (Offline)`,
          chapterUrl: idbRecord.chapterUrl,
        });
        saveReadingProgressRef.current({
          novel: novelRef.current,
          chapter: {
            id: ch.id,
            number: ch.number,
            title: idbRecord.chapterTitle || ch.title,
          },
          scrollPercentage: 5,
          paragraphIndex: 0,
        });
        return;
      }

      // 2) Enforce Chapter-1 guest gate when online and chapter is not saved offline
      const allowed = isGuestChapterAllowedOnline({
        isAuthenticated: Boolean(firebaseUser),
        isOnline,
        isSavedOffline: false,
        chapterNumber: ch.number,
      });

      if (!allowed) {
        if (!isOnline) {
          setContentError('Offline · not saved');
          return;
        }
        setGuestLocked(true);
        openSignInGateRef.current('novel_ch1');
        return;
      }

      if (!ch.url) {
        setContentError('Chapter unavailable');
        return;
      }

      // 3) Fetch real scraped chapter text from server
      const scraped = await fetchChapterContent(
        ch.url,
        ch.sourceId || activeSourceId || undefined
      );
      if (cancelled || fetchSeqRef.current !== seq) return;

      completedKeyRef.current = chapterKey;
      setChapterBody(scraped);
      saveReadingProgressRef.current({
        novel: novelRef.current,
        chapter: {
          id: ch.id,
          number: ch.number,
          title: scraped.title || ch.title,
        },
        scrollPercentage: 5,
        paragraphIndex: 0,
      });
    };

    loadChapter()
      .catch(() => {
        if (cancelled || fetchSeqRef.current !== seq) return;
        setChapterBody(null);
        setContentError(isOnline ? 'Chapter unavailable' : 'Offline · not saved');
      })
      .finally(() => {
        if (!cancelled && fetchSeqRef.current === seq) {
          setLoadingContent(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    currentChapter?.url,
    currentChapter?.id,
    currentChapter?.number,
    currentChapter?.sourceId,
    activeSourceId,
    loadingChapters,
    reloadNonce,
    firebaseUser?.uid,
    isOnline,
    fetchChapterContent,
    getSavedNovelChapter,
  ]);

  // Track reading scroll progress + prompt guests at end of Chapter 1
  useEffect(() => {
    if (!currentChapter || !chapterBody) return;

    const handleScroll = () => {
      const docHeight =
        document.documentElement.scrollHeight - document.documentElement.clientHeight;
      const pct =
        docHeight > 0
          ? Math.min(100, Math.max(0, (window.scrollY / docHeight) * 100))
          : 100;
      const rounded = Math.round(pct);
      setScrollPercent(rounded);

      if (Math.abs(rounded - lastSavedPercentRef.current) >= 10 || rounded >= 95) {
        lastSavedPercentRef.current = rounded;
        const estParagraph = Math.min(
          Math.max(0, chapterBody.paragraphs.length - 1),
          Math.floor((rounded / 100) * chapterBody.paragraphs.length)
        );
        saveReadingProgressRef.current({
          novel: novelRef.current,
          chapter: {
            id: currentChapter.id,
            number: currentChapter.number,
            title: chapterBody.title || currentChapter.title,
          },
          scrollPercentage: rounded,
          paragraphIndex: estParagraph,
          markCompleted: rounded >= 92,
        });
      }

      // Prompt unauthenticated online guests when they reach the end of Chapter 1
      if (
        !firebaseUser &&
        isOnline &&
        currentChapter.number <= 1 &&
        nextChapter &&
        rounded >= 98 &&
        ch1PromptedIdRef.current !== currentChapter.id
      ) {
        const nextSaved = getSavedNovelChapter(
          novelRef.current.slug,
          nextChapter.id,
          nextChapter.number
        );
        if (!nextSaved) {
          ch1PromptedIdRef.current = currentChapter.id;
          openSignInGateRef.current('novel_ch1');
        }
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [
    currentChapter?.id,
    currentChapter?.number,
    currentChapter?.title,
    chapterBody,
    firebaseUser,
    isOnline,
    nextChapter,
    getSavedNovelChapter,
  ]);

  // Keyboard shortcuts (Left/Right arrow chapter navigation, Escape closes drawers)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === 'Escape') {
        setShowSettings(false);
        setShowChaptersDrawer(false);
      } else if (e.key === 'ArrowLeft' && prevChapter) {
        handleGuardedSelectChapter(prevChapter);
      } else if (e.key === 'ArrowRight' && nextChapter) {
        handleGuardedSelectChapter(nextChapter);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [prevChapter, nextChapter, handleGuardedSelectChapter]);

  // Dismiss reader settings popover when tapping or clicking anywhere outside it
  useEffect(() => {
    if (!showSettings) return;
    const handleOutsidePointer = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (settingsPanelRef.current?.contains(target)) return;
      if (settingsButtonRef.current?.contains(target)) return;
      setShowSettings(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointer, true);
    return () => document.removeEventListener('pointerdown', handleOutsidePointer, true);
  }, [showSettings]);

  const filteredChapters = useMemo(() => {
    const q = chapterFilter.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter(
      (ch) =>
        ch.title.toLowerCase().includes(q) ||
        String(ch.number).includes(q) ||
        `ch ${ch.number}`.includes(q)
    );
  }, [chapters, chapterFilter]);

  const theme = THEME_STYLES[readerSettings.theme];
  const fontClass = FONT_CLASS_MAP[readerSettings.fontFamily];
  const activeSourceLabel =
    availableSources.find((s) => s.id === activeSourceId)?.name ||
    chapterBody?.sourceName ||
    'Auto';

  const currentChapterOfflineKey = currentChapter
    ? buildOfflineNovelChapterKey(novel.slug, currentChapter.id)
    : '';
  const savedCurrentChapter = currentChapter
    ? getSavedNovelChapter(novel.slug, currentChapter.id, currentChapter.number)
    : undefined;
  const activeCurrentDownload = currentChapterOfflineKey
    ? getActiveDownload(currentChapterOfflineKey)
    : undefined;

  return (
    <div className={`min-h-screen transition-colors duration-200 ${theme.pageBg}`}>
      {/* Reading Progress Hairline */}
      <div className="fixed top-0 left-0 right-0 z-50 h-0.5 bg-white/10">
        <div
          className="h-full bg-madder-500 transition-all duration-150"
          style={{ width: `${scrollPercent}%` }}
        />
      </div>

      {/* Top Sticky Reader Bar */}
      <header
        className={`sticky top-0 z-40 backdrop-blur-md border-b ${theme.surfaceBg} ${theme.border}`}
      >
        <div className="max-w-5xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={onBackToDetail}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors shrink-0 ${theme.border} ${theme.textSecondary} hover:border-madder-500/50 cursor-pointer`}
              title="Back to Novel Details"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Back</span>
            </button>
            <div className="min-w-0">
              <p className={`text-xs font-semibold truncate ${theme.textPrimary}`}>
                {novel.title}
              </p>
              <p className={`text-[11px] truncate ${theme.textMuted}`}>
                {currentChapter
                  ? `Ch. ${currentChapter.number} · ${currentChapter.title}`
                  : 'Loading chapter...'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Save Chapter Offline */}
            {currentChapter && (
              <button
                type="button"
                onClick={() => {
                  if (activeCurrentDownload) {
                    cancelOfflineDownload(currentChapterOfflineKey);
                    return;
                  }
                  if (savedCurrentChapter) return;
                  void saveNovelChapterOffline({
                    novel,
                    chapter: currentChapter,
                    sourceId: activeSourceId,
                  });
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                  savedCurrentChapter
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                    : activeCurrentDownload
                      ? 'border-madder-500/50 bg-madder-600/20 text-madder-300'
                      : `${theme.border} ${theme.textSecondary} hover:border-madder-500/50`
                }`}
                title={
                  savedCurrentChapter
                    ? 'Saved for offline reading'
                    : activeCurrentDownload
                      ? 'Cancel offline download'
                      : 'Save this chapter offline'
                }
              >
                {activeCurrentDownload ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : savedCurrentChapter ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span className="hidden lg:inline">
                  {savedCurrentChapter
                    ? 'Saved'
                    : activeCurrentDownload
                      ? 'Saving...'
                      : 'Save Offline'}
                </span>
              </button>
            )}

            {/* Source Switcher Dropdown */}
            {isOnline && (
              <label className="relative inline-flex items-center">
                <Globe className={`w-3.5 h-3.5 absolute left-2.5 pointer-events-none ${theme.textMuted}`} />
                <select
                  aria-label="Switch novel source"
                  value={activeSourceId}
                  onChange={(e) => onSwitchSource(e.target.value)}
                  className={`pl-7 pr-6 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer focus:outline-none focus:border-madder-500 ${theme.border} ${theme.surfaceBg} ${theme.textPrimary}`}
                >
                  {availableSources.map((src) => (
                    <option key={src.id} value={src.id} className="bg-[#0B1C16] text-white">
                      {src.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {/* Quick Font Size Controls (A- / A+) */}
            <div
              className={`hidden md:inline-flex items-center rounded-lg border overflow-hidden ${theme.border}`}
            >
              <button
                type="button"
                onClick={() => updateReaderSettings({ fontSizePx: readerSettings.fontSizePx - 1 })}
                className={`px-2 py-1.5 text-xs font-semibold hover:bg-madder-500/15 transition-colors cursor-pointer ${theme.textSecondary}`}
                title="Decrease font size"
                aria-label="Decrease font size"
              >
                A-
              </button>
              <span className={`px-1.5 text-[11px] font-mono ${theme.textMuted}`}>
                {readerSettings.fontSizePx}
              </span>
              <button
                type="button"
                onClick={() => updateReaderSettings({ fontSizePx: readerSettings.fontSizePx + 1 })}
                className={`px-2 py-1.5 text-xs font-semibold hover:bg-madder-500/15 transition-colors cursor-pointer ${theme.textSecondary}`}
                title="Increase font size"
                aria-label="Increase font size"
              >
                A+
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowChaptersDrawer((v) => !v);
                setShowSettings(false);
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${theme.border} ${theme.textSecondary} hover:border-madder-500/50`}
              title="Chapter List"
            >
              <List className="w-4 h-4" />
              <span className="hidden sm:inline">Chapters</span>
            </button>

            <button
              ref={settingsButtonRef}
              type="button"
              onClick={() => {
                setShowSettings((v) => !v);
                setShowChaptersDrawer(false);
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                showSettings
                  ? 'bg-madder-600 text-white border-madder-500'
                  : `${theme.border} ${theme.textSecondary} hover:border-madder-500/50`
              }`}
              title="Reading Controls"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span className="hidden sm:inline">Reader</span>
            </button>
          </div>
        </div>
      </header>

      {/* Reading Controls Panel */}
      {showSettings && (
        <div
          ref={settingsPanelRef}
          className="fixed top-16 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-white/[0.08] bg-[#0F261E] text-white shadow-2xl p-5 space-y-5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-display font-bold flex items-center gap-2">
              <Type className="w-4 h-4 text-madder-400" />
              Reader
            </h3>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={resetReaderSettings}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                title="Reset to defaults"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                aria-label="Close reader settings"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Theme */}
          <div className="space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">Theme</p>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'dark', label: 'Dark', icon: Moon, preview: 'bg-[#071510] text-slate-200' },
                  { id: 'sepia', label: 'Sepia', icon: BookOpen, preview: 'bg-[#F4ECD8] text-[#2C241B]' },
                  { id: 'light', label: 'Light', icon: Sun, preview: 'bg-white text-slate-900' },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = readerSettings.theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => updateReaderSettings({ theme: t.id })}
                    className={`flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                      t.preview
                    } ${
                      active
                        ? 'border-madder-500 ring-2 ring-madder-500/40'
                        : 'border-white/[0.08] opacity-85 hover:opacity-100'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Typeface */}
          <div className="space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">Typeface</p>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'serif', label: 'Serif', cls: 'font-serif' },
                  { id: 'sans', label: 'Sans', cls: 'font-sans' },
                  { id: 'mono', label: 'Mono', cls: 'font-mono' },
                ] as const
              ).map((f) => {
                const active = readerSettings.fontFamily === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => updateReaderSettings({ fontFamily: f.id })}
                    className={`py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${f.cls} ${
                      active
                        ? 'bg-madder-600 text-white border-madder-500'
                        : 'bg-[#0F261E]/75 text-slate-300 border-white/[0.08] hover:bg-white/10'
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font Size */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono uppercase tracking-wider text-[11px] text-slate-400">
                Font Size
              </span>
              <span className="font-mono text-white">{readerSettings.fontSizePx}px</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => updateReaderSettings({ fontSizePx: readerSettings.fontSizePx - 1 })}
                className="p-2 rounded-lg bg-[#0F261E]/75 hover:bg-white/10 border border-white/[0.08] cursor-pointer"
                aria-label="Decrease font size"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <input
                type="range"
                min={14}
                max={28}
                step={1}
                value={readerSettings.fontSizePx}
                onChange={(e) => updateReaderSettings({ fontSizePx: Number(e.target.value) })}
                className="flex-1 accent-madder-500"
              />
              <button
                type="button"
                onClick={() => updateReaderSettings({ fontSizePx: readerSettings.fontSizePx + 1 })}
                className="p-2 rounded-lg bg-[#0F261E]/75 hover:bg-white/10 border border-white/[0.08] cursor-pointer"
                aria-label="Increase font size"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Line Spacing */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono uppercase tracking-wider text-[11px] text-slate-400">
                Line Spacing
              </span>
              <span className="font-mono text-white">{readerSettings.lineHeight.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={1.45}
              max={2.25}
              step={0.05}
              value={readerSettings.lineHeight}
              onChange={(e) => updateReaderSettings({ lineHeight: Number(e.target.value) })}
              className="w-full accent-madder-500"
            />
          </div>

          {/* Column Width */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono uppercase tracking-wider text-[11px] text-slate-400">
                Page Width
              </span>
              <span className="font-mono text-white">{readerSettings.maxWidthCh}ch</span>
            </div>
            <input
              type="range"
              min={54}
              max={86}
              step={2}
              value={readerSettings.maxWidthCh}
              onChange={(e) => updateReaderSettings({ maxWidthCh: Number(e.target.value) })}
              className="w-full accent-madder-500"
            />
          </div>
        </div>
      )}

      {/* Chapters Drawer */}
      {showChaptersDrawer && (
        <div
          onClick={() => setShowChaptersDrawer(false)}
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-[#0B1C16] border-l border-white/[0.08] h-full flex flex-col text-white shadow-2xl"
          >
            <div className="p-4 border-b border-white/[0.08] flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-sm">Chapters ({chapters.length})</h3>
                <p className="text-xs text-slate-400 truncate max-w-[240px]">
                  Source: {activeSourceLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowChaptersDrawer(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                aria-label="Close chapters drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 border-b border-white/[0.08]">
              <input
                type="text"
                value={chapterFilter}
                onChange={(e) => setChapterFilter(e.target.value)}
                placeholder="Filter chapters..."
                className="w-full px-3 py-2 rounded-xl bg-[#0F261E]/75 border border-white/[0.08] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-madder-500"
              />
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
              {filteredChapters.map((ch) => {
                const isActive = currentChapter?.id === ch.id;
                const isDone = completedSet.has(ch.id);
                const isSaved = Boolean(getSavedNovelChapter(novel.slug, ch.id, ch.number));
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      setShowChaptersDrawer(false);
                      handleGuardedSelectChapter(ch);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                      isActive
                        ? 'bg-madder-600/20 border-madder-500/60 text-white'
                        : 'bg-white/[0.02] border-white/5 text-slate-300 hover:bg-[#0F3827]/80'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] font-mono text-madder-400 flex items-center gap-1.5">
                        <span>Chapter {ch.number}</span>
                        {isSaved && (
                          <span className="text-[10px] text-emerald-400">· Offline</span>
                        )}
                      </p>
                      <p className="text-xs font-medium truncate">{ch.title}</p>
                    </div>
                    {isDone && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
                  </button>
                );
              })}
              {filteredChapters.length === 0 && (
                <p className="text-xs text-slate-500 text-center py-8">No matches.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Reading Column */}
      <main className="px-4 sm:px-6 pt-10 pb-24">
        <article
          className="mx-auto transition-all duration-200"
          style={{ maxWidth: `${readerSettings.maxWidthCh}ch` }}
        >
          {/* Loading Skeleton while scraping live chapter */}
          {(loadingChapters || loadingContent) && (
            <div className="space-y-6 animate-pulse">
              <div className="text-center space-y-3 pb-8 border-b border-white/[0.08]">
                <div className="h-3 w-32 bg-madder-500/30 rounded mx-auto" />
                <div className="h-8 w-3/4 bg-white/10 rounded-lg mx-auto" />
                <div className="h-3 w-48 bg-white/10 rounded mx-auto" />
              </div>
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="space-y-2.5">
                  <div className="h-4 bg-white/10 rounded w-full" />
                  <div className="h-4 bg-white/10 rounded w-11/12" />
                  <div className="h-4 bg-white/10 rounded w-4/5" />
                </div>
              ))}
            </div>
          )}

          {/* Guest Sign-In Required State (Chapter 2+ when unauthenticated & online) */}
          {!loadingChapters && !loadingContent && guestLocked && (
            <div
              className={`rounded-2xl border p-8 sm:p-10 text-center space-y-5 ${theme.border} ${theme.surfaceBg}`}
            >
              <Lock className="w-10 h-10 text-madder-400 mx-auto" />
              <div className="space-y-2">
                <h1 className={`font-display text-xl font-bold ${theme.textPrimary}`}>
                  Sign in for Chapter {currentChapter?.number}
                </h1>
                <p className={`text-sm max-w-md mx-auto ${theme.textMuted}`}>
                  Chapter 1 is free. Sign in to unlock all chapters.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openSignInGate('novel_ch1')}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-madder-600 hover:bg-madder-500 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                <span>Sign In</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Graceful Unavailable State — ZERO mocked/AI text */}
          {!loadingChapters && !loadingContent && !guestLocked && (contentError || !chapterBody) && (
            <div
              className={`rounded-2xl border p-8 sm:p-10 text-center space-y-5 ${theme.border} ${theme.surfaceBg}`}
            >
              <AlertCircle className="w-10 h-10 text-madder-400 mx-auto" />
              <div className="space-y-2">
                <h1 className={`font-display text-xl font-bold ${theme.textPrimary}`}>
                  Chapter unavailable
                </h1>
                <p className={`text-sm max-w-md mx-auto ${theme.textMuted}`}>
                  {contentError || 'Switch source or retry.'}
                </p>
              </div>

              {isOnline && (
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <div className="inline-flex items-center gap-2">
                    <label
                      htmlFor="fallback-source-switcher"
                      className={`text-xs font-semibold ${theme.textSecondary}`}
                    >
                      Switch Source:
                    </label>
                    <select
                      id="fallback-source-switcher"
                      value={activeSourceId}
                      onChange={(e) => onSwitchSource(e.target.value)}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold focus:outline-none focus:border-madder-500 ${theme.border} ${theme.surfaceBg} ${theme.textPrimary}`}
                    >
                      {availableSources.map((src) => (
                        <option key={src.id} value={src.id} className="bg-[#0B1C16] text-white">
                          {src.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      completedKeyRef.current = '';
                      setReloadNonce((n) => n + 1);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-madder-600 hover:bg-madder-500 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry Source
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Live or Offline Chapter Typography */}
          {!loadingChapters && !loadingContent && !guestLocked && chapterBody && currentChapter && (
            <>
              <header className={`pb-8 mb-8 border-b text-center space-y-2 ${theme.border}`}>
                <p className="text-xs font-mono uppercase tracking-[0.2em] text-madder-500">
                  Chapter {currentChapter.number} · {chapterBody.sourceName}
                </p>
                <h1 className={`font-display text-2xl sm:text-3xl font-bold ${theme.textPrimary}`}>
                  {chapterBody.title || currentChapter.title}
                </h1>
                <div
                  className={`flex items-center justify-center flex-wrap gap-3 text-xs pt-2 ${theme.textMuted}`}
                >
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    {chapterBody.readingTimeMinutes} min read
                  </span>
                  <span>·</span>
                  <span>{chapterBody.wordCount.toLocaleString()} words</span>
                  <span>·</span>
                  <span>{novel.author}</span>
                </div>
              </header>

              {/* Safe React text rendering — ZERO dangerouslySetInnerHTML */}
              <div
                className={`${fontClass} ${theme.proseColor} space-y-6`}
                style={{
                  fontSize: `${readerSettings.fontSizePx}px`,
                  lineHeight: readerSettings.lineHeight,
                }}
              >
                {chapterBody.paragraphs.map((paragraph, idx) => (
                  <p key={idx} className="tracking-[0.005em] whitespace-pre-line">
                    {paragraph}
                  </p>
                ))}
              </div>

              {!firebaseUser &&
                isOnline &&
                currentChapter.number <= 1 &&
                nextChapter &&
                !getSavedNovelChapter(novel.slug, nextChapter.id, nextChapter.number) && (
                  <div className="mt-12 rounded-2xl border border-madder-500/35 bg-[#0F261E] p-5 text-center space-y-3 text-white">
                    <p className="text-xs font-mono uppercase tracking-wider text-madder-300">
                      Chapter 1 Complete
                    </p>
                    <p className="text-sm text-slate-200">
                      Sign in to read Chapter {nextChapter.number} and beyond.
                    </p>
                    <button
                      type="button"
                      onClick={() => handleGuardedSelectChapter(nextChapter)}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-madder-600 hover:bg-madder-500 text-xs sm:text-sm font-semibold text-white cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      <span>Sign In</span>
                    </button>
                  </div>
                )}
            </>
          )}

          {/* Bottom Chapter Navigation */}
          <footer
            className={`mt-14 pt-8 border-t flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 ${theme.border}`}
          >
            {prevChapter ? (
              <button
                type="button"
                onClick={() => handleGuardedSelectChapter(prevChapter)}
                className={`flex items-center justify-center sm:justify-start gap-2 px-5 py-3 rounded-xl border text-sm font-semibold transition-colors cursor-pointer ${theme.border} ${theme.textPrimary} hover:border-madder-500/60`}
              >
                <ChevronLeft className="w-4 h-4 shrink-0" />
                <span className="truncate max-w-[220px]">
                  Prev: Ch. {prevChapter.number}
                </span>
              </button>
            ) : (
              <div />
            )}

            <button
              type="button"
              onClick={onBackToDetail}
              className={`px-4 py-3 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${theme.border} ${theme.textMuted} hover:text-madder-400`}
            >
              Chapters
            </button>

            {nextChapter ? (
              <button
                type="button"
                onClick={() => handleGuardedSelectChapter(nextChapter)}
                className="flex items-center justify-center sm:justify-end gap-2 px-5 py-3 rounded-xl bg-madder-600 hover:bg-madder-500 text-white text-sm font-semibold shadow-lg shadow-madder-600/25 transition-colors cursor-pointer"
              >
                <span className="truncate max-w-[220px]">
                  Next: Ch. {nextChapter.number}
                </span>
                <ChevronRight className="w-4 h-4 shrink-0" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onBackToDetail}
                className="px-5 py-3 rounded-xl bg-emerald-600/20 border border-emerald-500/30 text-emerald-400 text-sm font-semibold cursor-pointer"
              >
                Latest Chapter
              </button>
            )}
          </footer>
        </article>
      </main>
    </div>
  );
}
