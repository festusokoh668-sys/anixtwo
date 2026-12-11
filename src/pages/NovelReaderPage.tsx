import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookText, Loader2 } from 'lucide-react';
import { useNovel } from '../context/NovelContext';
import { useOffline } from '../context/OfflineContext';
import { NovelReader } from '../components/NovelReader';
import type { LightNovel } from '../types/novel';
import type { NovelChapterMeta } from '../lib/novels/types';

interface NovelReaderPageProps {
  novelSlug: string;
  chapterId: string;
  onNavigate: (path: string) => void;
}

function readSourceQueryParam(): string {
  try {
    return new URLSearchParams(window.location.search).get('source') || '';
  } catch {
    return '';
  }
}

export function NovelReaderPage({
  novelSlug,
  chapterId,
  onNavigate,
}: NovelReaderPageProps) {
  const {
    getNovelBySlug,
    fetchOrGetNovelBySlug,
    fetchChaptersForNovel,
    availableSources,
  } = useNovel();
  const {
    isOnline,
    isInstalled,
    requirePWAForOffline,
    getSavedNovelChaptersForSlug,
  } = useOffline();

  const cachedNovel = useMemo(() => getNovelBySlug(novelSlug), [getNovelBySlug, novelSlug]);
  const savedOfflineChapters = useMemo(
    () => getSavedNovelChaptersForSlug(novelSlug),
    [getSavedNovelChaptersForSlug, novelSlug]
  );

  // Synthesize offline fallback LightNovel from IndexedDB when offline or not in live catalog
  const offlineFallbackNovel = useMemo<LightNovel | null>(() => {
    if (savedOfflineChapters.length === 0) return null;
    const first = savedOfflineChapters[0];
    return {
      id: first.novelId,
      slug: first.novelSlug,
      title: first.novelTitle,
      japaneseTitle: '',
      altTitles: [],
      author: first.author || 'Saved Offline',
      publisher: 'Saved Offline',
      synopsis: 'Saved locally on this device for offline reading.',
      coverUrl: first.coverUrl || '',
      bannerUrl: first.coverUrl || '',
      genres: [],
      status: 'Ongoing',
      rating: 0,
      viewsCount: 0,
      volumesCount: 0,
      chaptersCount: savedOfflineChapters.length,
      releaseYear: new Date(first.downloadedAt).getFullYear(),
      chapters: [],
    };
  }, [savedOfflineChapters]);

  const [resolvedNovel, setResolvedNovel] = useState<LightNovel | null>(cachedNovel || null);
  const [loadingNovel, setLoadingNovel] = useState<boolean>(!cachedNovel);

  const novel = cachedNovel || resolvedNovel || offlineFallbackNovel;

  const [selectedSourceId, setSelectedSourceId] = useState<string>(() => readSourceQueryParam());
  const [activeSourceId, setActiveSourceId] = useState<string>(() => readSourceQueryParam());
  const [chapters, setChapters] = useState<NovelChapterMeta[]>([]);
  const [loadingChapters, setLoadingChapters] = useState<boolean>(true);
  const offlineGatePromptedRef = useRef(false);

  // Enforce PWA install gate when opening offline reading without installed app
  useEffect(() => {
    const wantsOffline =
      !isOnline || new URLSearchParams(window.location.search).get('offline') === '1';
    if (wantsOffline && !isInstalled && !offlineGatePromptedRef.current) {
      offlineGatePromptedRef.current = true;
      requirePWAForOffline(
        'Install the Sora Two app to read downloaded novel chapters offline inside the platform.'
      );
    }
  }, [isOnline, isInstalled, requirePWAForOffline]);

  useEffect(() => {
    if (cachedNovel) {
      setResolvedNovel(cachedNovel);
      setLoadingNovel(false);
      return;
    }
    if (!isOnline) {
      setLoadingNovel(false);
      return;
    }
    let cancelled = false;
    setLoadingNovel(true);
    fetchOrGetNovelBySlug(novelSlug)
      .then((found) => {
        if (!cancelled) setResolvedNovel(found);
      })
      .finally(() => {
        if (!cancelled) setLoadingNovel(false);
      });
    return () => {
      cancelled = true;
    };
  }, [novelSlug, cachedNovel, isOnline, fetchOrGetNovelBySlug]);

  const offlineSynthesizedChapters = useMemo<NovelChapterMeta[]>(
    () =>
      savedOfflineChapters.map((c) => ({
        id: c.chapterId,
        number: c.chapterNumber,
        title: c.chapterTitle,
        url: c.chapterUrl,
        sourceId: c.sourceId,
      })),
    [savedOfflineChapters]
  );

  useEffect(() => {
    if (!novel) return;
    if (!isOnline) {
      setChapters(offlineSynthesizedChapters);
      setActiveSourceId(savedOfflineChapters[0]?.sourceId || selectedSourceId || 'offline');
      setLoadingChapters(false);
      return;
    }

    let cancelled = false;
    setLoadingChapters(true);

    fetchChaptersForNovel(novel, selectedSourceId || undefined)
      .then((res) => {
        if (cancelled) return;
        const live = res.chapters || [];
        setChapters(live.length > 0 ? live : offlineSynthesizedChapters);
        setActiveSourceId(
          res.sourceUsed || selectedSourceId || res.availableSources?.[0]?.id || ''
        );
      })
      .catch(() => {
        if (!cancelled) setChapters(offlineSynthesizedChapters);
      })
      .finally(() => {
        if (!cancelled) setLoadingChapters(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    novel?.id,
    novel?.title,
    selectedSourceId,
    isOnline,
    offlineSynthesizedChapters,
    fetchChaptersForNovel,
  ]);

  const currentChapter = useMemo<NovelChapterMeta | null>(() => {
    if (chapters.length === 0) return null;
    const exact = chapters.find((c) => c.id === chapterId);
    if (exact) return exact;

    const numMatch = chapterId.match(/(\d+)$/);
    if (numMatch?.[1]) {
      const targetNum = Number(numMatch[1]);
      const byNum = chapters.find((c) => c.number === targetNum);
      if (byNum) return byNum;
    }

    return chapters[0];
  }, [chapters, chapterId]);

  if (!novel && loadingNovel) {
    return (
      <main className="min-h-screen bg-[#050706] text-white flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <Loader2 className="w-8 h-8 text-madder-400 animate-spin mx-auto" />
          <p className="text-sm font-mono text-slate-300">Opening novel reader...</p>
        </div>
      </main>
    );
  }

  if (!novel) {
    return (
      <main className="min-h-screen bg-[#050706] text-white flex items-center justify-center p-6">
        <div className="text-center space-y-4">
          <BookText className="w-10 h-10 text-slate-500 mx-auto" />
          <h1 className="font-display text-2xl font-bold">Novel Not Found</h1>
          <button
            type="button"
            onClick={() => onNavigate(isOnline ? '/novels' : '/downloads')}
            className="px-5 py-2.5 rounded-xl bg-madder-600 hover:bg-madder-500 text-sm font-semibold cursor-pointer"
          >
            {isOnline ? 'Back to Novels' : 'Open Offline Downloads'}
          </button>
        </div>
      </main>
    );
  }

  const handleSelectChapter = (chapter: NovelChapterMeta) => {
    const src = chapter.sourceId || activeSourceId;
    const offlineFlag = !isOnline ? '&offline=1' : '';
    const qs = src ? `?source=${encodeURIComponent(src)}${offlineFlag}` : !isOnline ? '?offline=1' : '';
    onNavigate(`/read-novel/${novel.slug}/${encodeURIComponent(chapter.id)}${qs}`);
  };

  const handleSwitchSource = (nextSourceId: string) => {
    setSelectedSourceId(nextSourceId);
    setActiveSourceId(nextSourceId);
    const chapterNum = currentChapter?.number || 1;
    onNavigate(
      `/read-novel/${novel.slug}/${encodeURIComponent(`${nextSourceId}-ch-${chapterNum}`)}?source=${encodeURIComponent(nextSourceId)}`
    );
  };

  return (
    <NovelReader
      novel={novel}
      chapters={chapters}
      currentChapter={currentChapter}
      activeSourceId={activeSourceId || selectedSourceId || availableSources[0]?.id || 'novelfire'}
      availableSources={availableSources}
      loadingChapters={loadingChapters}
      onSelectChapter={handleSelectChapter}
      onSwitchSource={handleSwitchSource}
      onBackToDetail={() => onNavigate(`/novel/${novel.slug}`)}
    />
  );
}
