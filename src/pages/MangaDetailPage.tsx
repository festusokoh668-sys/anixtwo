import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  BookText,
  Bookmark,
  Calendar,
  Check,
  ChevronRight,
  Download,
  Heart,
  Loader2,
  MessageSquare,
  Play,
  Search,
  Star,
  Tv,
  X,
} from 'lucide-react';
import { useManga } from '../context/MangaContext';
import { useNovel } from '../context/NovelContext';
import { useLibrary } from '../context/LibraryContext';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { MangaPosterCard } from '../components/MangaPosterCard';
import { subscribeMangaReviews } from '../lib/mangaFirestoreService';
import type { Manga, MangaChapter, MangaLibraryStatus, MangaReview } from '../types/manga';
import {
  computeMangaRatingStats,
  formatReadCount,
  sortChapters,
} from '../utils/mangaLogic';
import { validateReviewInput } from '../utils/catalogLogic';
import {
  buildOfflineChapterKey,
  isGuestChapterAllowedOnline,
} from '../utils/offlineManifestLogic';
import { pickNonAiImageUrl } from '../utils/animeImageLogic';

interface MangaDetailPageProps {
  slug: string;
  onNavigate: (to: string) => void;
}

export function MangaDetailPage({ slug, onNavigate }: MangaDetailPageProps) {
  const {
    getMangaBySlug,
    fetchOrGetMangaBySlug,
    loadLiveChapters,
    isLoadingLiveChapters,
    getLibraryEntry,
    setLibraryStatus,
    removeFromLibrary,
    toggleFavoriteManga,
    toggleFollow,
    getProgressForManga,
    markChapterRead,
    submitMangaReview,
    deleteMangaReviewAction,
  } = useManga();
  const { allKnownAnime, getAnimeBySlug, fetchOrGetAnimeBySlug, notify } = useLibrary();
  const { getNovelsForManga, fetchRelatedNovelsForMedia } = useNovel();
  const { firebaseUser, openSignInGate } = useAuth();
  const {
    isOnline,
    offlineChapters,
    getSavedChapter,
    getActiveDownload,
    saveChapterOffline,
    cancelOfflineDownload,
  } = useOffline();

  const [loadingExternal, setLoadingExternal] = useState(false);
  const catalogManga = getMangaBySlug(slug);

  const offlineFallbackManga = useMemo<Manga | undefined>(() => {
    if (catalogManga) return undefined;
    const saved = offlineChapters
      .filter((c) => c.mangaSlug === slug)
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
  }, [catalogManga, offlineChapters, slug]);

  const manga = catalogManga || offlineFallbackManga;

  useEffect(() => {
    if (catalogManga || !isOnline) {
      setLoadingExternal(false);
      return;
    }
    let cancelled = false;
    setLoadingExternal(true);
    void fetchOrGetMangaBySlug(slug).finally(() => {
      if (!cancelled) setLoadingExternal(false);
    });
    return () => {
      cancelled = true;
    };
  }, [slug, catalogManga, isOnline, fetchOrGetMangaBySlug]);

  useEffect(() => {
    if (!isOnline) return;
    if (manga?.linkedAnimeSlug && !getAnimeBySlug(manga.linkedAnimeSlug)) {
      void fetchOrGetAnimeBySlug(manga.linkedAnimeSlug);
    }
  }, [isOnline, manga?.linkedAnimeSlug, getAnimeBySlug, fetchOrGetAnimeBySlug]);

  // Silently fetch full readable chapters in the background when online
  useEffect(() => {
    if (!manga || !isOnline) return;
    void loadLiveChapters(manga);
  }, [manga?.id, manga?.title, isOnline, loadLiveChapters]);

  const loadingChapters = manga && isOnline ? isLoadingLiveChapters(manga.id) : false;

  const [coverSrc, setCoverSrc] = useState(() =>
    pickNonAiImageUrl(manga?.coverImage, manga?.fallbackCoverImage)
  );
  const [bannerSrc, setBannerSrc] = useState(() =>
    pickNonAiImageUrl(manga?.bannerImage, manga?.coverImage, manga?.fallbackBannerImage)
  );
  const [chapterOrder, setChapterOrder] = useState<'desc' | 'asc'>('asc');
  const [chapterQuery, setChapterQuery] = useState('');
  const [reviews, setReviews] = useState<MangaReview[]>([]);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewScore, setReviewScore] = useState(10);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewBody, setReviewBody] = useState('');
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);

  useEffect(() => {
    setCoverSrc(pickNonAiImageUrl(manga?.coverImage, manga?.fallbackCoverImage));
    setBannerSrc(
      pickNonAiImageUrl(manga?.bannerImage, manga?.coverImage, manga?.fallbackBannerImage)
    );
  }, [
    manga?.id,
    manga?.coverImage,
    manga?.bannerImage,
    manga?.fallbackCoverImage,
    manga?.fallbackBannerImage,
  ]);

  useEffect(() => {
    if (!showReviewModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowReviewModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showReviewModal]);

  useEffect(() => {
    if (!manga?.id || !isOnline) return;
    const unsub = subscribeMangaReviews(
      manga.id,
      (items) => {
        setReviews(items);
      },
      () => {
        // Non-fatal fallback on transient offline/network errors
      }
    );
    return () => unsub();
  }, [manga?.id, isOnline]);

  const libraryEntry = manga ? getLibraryEntry(manga.id) : undefined;
  const progress = manga ? getProgressForManga(manga.id) : undefined;

  const [liveRelatedNovels, setLiveRelatedNovels] = useState<
    ReturnType<typeof getNovelsForManga>
  >([]);

  useEffect(() => {
    if (!manga || !isOnline) {
      setLiveRelatedNovels([]);
      return;
    }
    let cancelled = false;
    const slugIdMatch = manga.slug.match(/anilist-manga-(\d+)/i);
    const anilistId = manga.anilistId || (slugIdMatch ? Number(slugIdMatch[1]) : undefined);
    void fetchRelatedNovelsForMedia({
      anilistId,
      title: manga.title,
      mediaType: 'MANGA',
    }).then((found) => {
      if (!cancelled) setLiveRelatedNovels(found);
    });
    return () => {
      cancelled = true;
    };
  }, [manga?.id, manga?.slug, manga?.title, manga?.anilistId, isOnline, fetchRelatedNovelsForMedia]);

  // Linked Anime & Related Novels
  const linkedAnime = useMemo(() => {
    if (!manga?.linkedAnimeSlug) return undefined;
    return (
      getAnimeBySlug(manga.linkedAnimeSlug) ||
      allKnownAnime.find(
        (a) => a.slug === manga.linkedAnimeSlug || a.id === manga.linkedAnimeSlug
      )
    );
  }, [allKnownAnime, getAnimeBySlug, manga?.linkedAnimeSlug]);

  const relatedNovels = useMemo(() => {
    if (!manga) return [];
    const local = getNovelsForManga(manga.slug, manga.linkedAnimeSlug, manga.linkedNovelSlug);
    const merged = [...local];
    const seen = new Set(
      local.map((n) => (n.anilistId ? `al:${n.anilistId}` : `slug:${n.slug}`))
    );
    for (const item of liveRelatedNovels) {
      const key = item.anilistId ? `al:${item.anilistId}` : `slug:${item.slug}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(item);
      }
    }
    return merged;
  }, [manga, getNovelsForManga, liveRelatedNovels]);

  const completedChapterSet = useMemo(() => {
    return new Set(progress?.completedChapterIds || []);
  }, [progress?.completedChapterIds]);

  const filteredChapters = useMemo(() => {
    if (!manga) return [];
    const ordered = sortChapters(manga.chapters, chapterOrder);
    const q = chapterQuery.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter(
      (ch) =>
        ch.title.toLowerCase().includes(q) ||
        String(ch.chapterNumber).includes(q) ||
        (ch.volume && String(ch.volume).includes(q))
    );
  }, [manga, chapterOrder, chapterQuery]);

  const ratingStats = useMemo(() => {
    if (!manga) return { averageRating: 0, totalCount: 0 };
    return computeMangaRatingStats(manga.communityRating, manga.ratingCount, reviews);
  }, [manga, reviews]);

  if (!manga && loadingExternal) {
    return (
      <div className="min-h-screen bg-transparent flex flex-col items-center justify-center p-6 text-center space-y-3">
        <Loader2 className="w-9 h-9 text-madder-400 animate-spin" />
        <p className="text-sm font-mono text-slate-300">Loading...</p>
      </div>
    );
  }

  if (!manga) {
    return (
      <div className="min-h-screen bg-transparent flex flex-col items-center justify-center p-6 text-center space-y-4">
        <BookOpen className="w-16 h-16 text-slate-600" />
        <h1 className="text-2xl font-display font-bold text-white">Not Found</h1>
        <p className="text-sm text-slate-400 max-w-md">
          Manga unavailable.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('/manga')}
          className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
        >
          Back to Manga
        </button>
      </div>
    );
  }

  const navigateOrGateChapter = (ch: MangaChapter) => {
    const allowed = isGuestChapterAllowedOnline({
      isAuthenticated: Boolean(firebaseUser),
      isOnline,
      isSavedOffline: Boolean(getSavedChapter(manga.slug, ch.id)),
      chapterNumber: ch.chapterNumber,
    });
    if (!allowed) {
      openSignInGate('manga_ch1', { returnTo: `/read/${manga.slug}/${ch.id}` });
      return;
    }
    onNavigate(`/read/${manga.slug}/${ch.id}`);
  };

  const handleStartOrContinueReading = () => {
    if (progress?.chapterId) {
      const exact = manga.chapters.find((c) => c.id === progress.chapterId);
      if (exact) {
        navigateOrGateChapter(exact);
        return;
      }
    }
    if (progress?.chapterNumber) {
      const matched = manga.chapters.find(
        (c) => Math.abs(c.chapterNumber - progress.chapterNumber) < 0.001
      );
      if (matched) {
        navigateOrGateChapter(matched);
        return;
      }
    }
    const orderedAsc = sortChapters(manga.chapters, 'asc');
    const firstChapter = orderedAsc[0];
    if (firstChapter) {
      navigateOrGateChapter(firstChapter);
    }
  };

  const handleChapterClick = (ch: MangaChapter) => {
    navigateOrGateChapter(ch);
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateReviewInput({
      rating: reviewScore,
      title: reviewTitle,
      body: reviewBody,
    });
    if (err) {
      notify('error', err);
      return;
    }
    setIsSubmittingReview(true);
    try {
      await submitMangaReview({
        mangaId: manga.id,
        rating: reviewScore,
        title: reviewTitle,
        body: reviewBody,
      });
      setShowReviewModal(false);
      setReviewTitle('');
      setReviewBody('');
    } finally {
      setIsSubmittingReview(false);
    }
  };

  return (
    <div className="min-h-screen bg-transparent text-slate-100 pb-24">
      {/* Cinematic Widescreen Banner Backdrop */}
      <div className="relative w-full h-[200px] sm:h-[440px] lg:h-[520px] overflow-hidden bg-[#0B1C16]">
        {bannerSrc ? (
          <img
            src={bannerSrc}
            alt={manga.title}
            referrerPolicy="no-referrer"
            onError={() => {
              const fb = pickNonAiImageUrl(manga.fallbackBannerImage, manga.coverImage);
              if (fb && bannerSrc !== fb) {
                setBannerSrc(fb);
              } else {
                setBannerSrc('');
              }
            }}
            className="w-full h-full object-cover object-top filter brightness-[0.65] blur-sm scale-105"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#0F261E] via-[#0A1A14] to-[#07130F]" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#07130F] via-black/25 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-black/70 via-black/25 to-transparent" />

        <div className="absolute top-6 left-4 sm:left-8 z-20">
          <button
            type="button"
            onClick={() => onNavigate('/manga')}
            className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-xs font-semibold text-slate-200 hover:text-madder-400 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Manga</span>
          </button>
        </div>
      </div>

      {/* Main Content Info */}
      <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 -mt-24 sm:-mt-64 z-20 space-y-10">
        <div className="flex flex-col md:flex-row gap-5 sm:gap-6 lg:gap-10 items-start">
          {/* Cover Poster */}
          <div className="w-28 sm:w-56 lg:w-64 shrink-0 mx-auto md:mx-0">
            <div className="aspect-[3/4] w-full rounded-2xl overflow-hidden bg-[#0F261E] border-2 border-white/[0.08] shadow-2xl relative">
              {coverSrc ? (
                <img
                  src={coverSrc}
                  alt={manga.title}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    const fb = pickNonAiImageUrl(manga.fallbackCoverImage);
                    if (fb && coverSrc !== fb) {
                      setCoverSrc(fb);
                    } else {
                      setCoverSrc('');
                    }
                  }}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full bg-gradient-to-br from-[#122D23] to-[#0A1A14] flex items-center justify-center p-4 text-center">
                  <span className="font-display text-sm font-semibold text-[#F2FAF6]">
                    {manga.title}
                  </span>
                </div>
              )}
              <div className="absolute top-3 left-3 flex flex-col gap-0.5 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                <span className="p-0 bg-transparent border-0 font-bold text-[11px] text-madder-300 tracking-wider uppercase">
                  {manga.demographic}
                </span>
                <span className="p-0 bg-transparent border-0 text-[10px] font-mono text-slate-200">
                  {manga.publicationStatus}
                </span>
              </div>
            </div>
          </div>

          {/* Metadata & Actions */}
          <div className="flex-1 space-y-4 text-center md:text-left">
            <div className="space-y-1">
              <h1 className="text-2xl sm:text-4xl lg:text-5xl font-display font-extrabold tracking-tight text-white">
                {manga.title}
              </h1>
              {manga.alternativeTitle && (
                <p className="text-sm sm:text-base text-madder-300 font-serif italic">
                  {manga.alternativeTitle}
                </p>
              )}
            </div>

            {/* Author, Artist, Stats */}
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-x-4 gap-y-2 text-xs text-slate-300 font-mono">
              <span>
                Story & Art: <strong className="text-white">{manga.author}</strong>
              </span>
              <span>·</span>
              <span>
                Released: <strong className="text-white">{manga.releaseYear}</strong>
              </span>
              <span>·</span>
              <span>
                Chapters: <strong className="text-white">{manga.totalChapters}</strong>
              </span>
              <span>·</span>
              <span className="text-slate-400">{formatReadCount(manga.readCount)} reads</span>
            </div>

            {/* Ratings & Genres */}
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-x-3 gap-y-1.5 pt-1 text-xs">
              <div className="inline-flex items-center gap-1.5 text-amber-300 font-mono font-bold">
                <Star className="w-4 h-4 fill-current" />
                <span>{ratingStats.averageRating.toFixed(1)}</span>
                <span className="text-amber-400/60 font-normal">
                  ({ratingStats.totalCount.toLocaleString()} ratings)
                </span>
              </div>

              {manga.genres.map((g) => (
                <span
                  key={g}
                  className="text-slate-300 font-medium"
                >
                  · {g}
                </span>
              ))}
            </div>

            {/* Synopsis */}
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-3xl pt-1">
              {manga.synopsis}
            </p>

            {/* Primary Action Buttons */}
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-x-5 gap-y-2 pt-3">
              <button
                type="button"
                onClick={handleStartOrContinueReading}
                className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
              >
                <BookOpen className="w-4 h-4" />
                <span>
                  {progress?.chapterId
                    ? `Continue Ch. ${progress.chapterNumber}`
                    : 'Read Ch. 1'}
                </span>
              </button>

              {/* Status Selector */}
              <select
                value={libraryEntry?.status || 'none'}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'none') {
                    if (libraryEntry) void removeFromLibrary(manga.id);
                  } else {
                    void setLibraryStatus(manga.id, val as MangaLibraryStatus);
                  }
                }}
                aria-label="Manga library status"
                className="bg-transparent border-0 text-xs font-semibold text-white px-0 py-1.5 focus:outline-none cursor-pointer"
              >
                <option value="none" className="bg-[#0B1C16]">
                  {libraryEntry ? 'In Library' : '+ Add to Library'}
                </option>
                <option value="reading" className="bg-[#0B1C16]">Reading</option>
                <option value="plan_to_read" className="bg-[#0B1C16]">Plan to Read</option>
                <option value="completed" className="bg-[#0B1C16]">Completed</option>
                <option value="on_hold" className="bg-[#0B1C16]">On Hold</option>
                <option value="dropped" className="bg-[#0B1C16]">Dropped</option>
              </select>

              {/* Favorite Toggle */}
              <button
                type="button"
                onClick={() => toggleFavoriteManga(manga.id)}
                className={`p-1 bg-transparent border-0 transition-colors inline-flex items-center justify-center cursor-pointer ${
                  libraryEntry?.isFavorite
                    ? 'text-amber-400 hover:text-amber-300'
                    : 'text-slate-300 hover:text-white'
                }`}
                aria-label={libraryEntry?.isFavorite ? 'Unfavorite manga' : 'Favorite manga'}
                title={libraryEntry?.isFavorite ? 'Favorited' : 'Favorite'}
              >
                <Heart className={`w-4 h-4 ${libraryEntry?.isFavorite ? 'fill-current' : ''}`} />
              </button>

              {/* Follow Toggle */}
              <button
                type="button"
                onClick={() => toggleFollow(manga.id)}
                className={`p-1 bg-transparent border-0 transition-colors inline-flex items-center justify-center cursor-pointer ${
                  libraryEntry?.isFollowing
                    ? 'text-madder-400 hover:text-madder-300'
                    : 'text-slate-300 hover:text-white'
                }`}
                aria-label="Toggle new chapter notifications"
                title={libraryEntry?.isFollowing ? 'Following Updates' : 'Follow for Updates'}
              >
                <Bookmark className={`w-4 h-4 ${libraryEntry?.isFollowing ? 'fill-current' : ''}`} />
              </button>

              {/* Write Review Button */}
              <button
                type="button"
                onClick={() => setShowReviewModal(true)}
                className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-slate-200 hover:text-madder-400 transition-colors cursor-pointer"
              >
                <MessageSquare className="w-4 h-4" />
                <span>Write Review</span>
              </button>
            </div>
          </div>
        </div>

        {/* ========================================================= */}
        {/* WATCH THE ANIME ADAPTATION & RELATED LIGHT NOVELS         */}
        {/* ========================================================= */}
        {(linkedAnime || relatedNovels.length > 0) && (
          <section className="border-y border-white/[0.08] py-5 space-y-5">
            {linkedAnime && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-5">
                <div className="flex items-center gap-4 w-full sm:w-auto">
                  <div className="relative w-24 sm:w-28 aspect-[16/9] rounded-xl overflow-hidden shrink-0 bg-black/60">
                    <img
                      src={linkedAnime.posterImage}
                      alt={linkedAnime.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/30 flex items-center justify-center">
                      <Tv className="w-5 h-5 text-white" />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-madder-400">
                      Anime
                    </span>
                    <h3 className="text-lg sm:text-xl font-display font-bold text-white">
                      {linkedAnime.title}
                    </h3>
                    <p className="text-xs text-slate-300 font-mono">
                      {linkedAnime.studio} · {linkedAnime.episodeCount} Eps ·{' '}
                      {linkedAnime.hasDub ? 'Sub & Dub' : 'Sub'} · ★ {linkedAnime.communityRating.toFixed(1)}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigate(`/anime/${linkedAnime.slug}`)}
                  className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Watch Anime</span>
                </button>
              </div>
            )}

            {linkedAnime && relatedNovels.length > 0 && (
              <div className="border-t border-white/[0.08]" />
            )}

            {relatedNovels.map((novel) => (
              <div
                key={novel.id}
                onClick={() => onNavigate(`/novel/${novel.slug}`)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onNavigate(`/novel/${novel.slug}`);
                  }
                }}
                className="flex flex-col sm:flex-row items-center justify-between gap-5 cursor-pointer group"
              >
                <div className="flex items-center gap-4 w-full sm:w-auto">
                  <div className="relative w-16 sm:w-20 aspect-[3/4] rounded-xl overflow-hidden shrink-0 bg-black/60">
                    <img
                      src={novel.coverUrl}
                      alt={novel.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-400">
                      <BookText className="w-3.5 h-3.5" />
                      Novel
                    </span>
                    <h3 className="text-lg sm:text-xl font-display font-bold text-white group-hover:text-madder-400 transition-colors">
                      {novel.title}
                    </h3>
                    <p className="text-xs text-slate-300 font-mono">
                      By {novel.author}
                      {novel.volumesCount > 0
                        ? ` · ${novel.volumesCount} ${novel.volumesCount === 1 ? 'Volume' : 'Volumes'}`
                        : ''}{' '}
                      · {novel.status} · ★ {novel.rating.toFixed(1)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigate(`/novel/${novel.slug}`);
                  }}
                  className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors shrink-0 cursor-pointer"
                >
                  <BookText className="w-4 h-4" />
                  <span>Read Novel</span>
                </button>
              </div>
            ))}
          </section>
        )}

        {/* ========================================================= */}
        {/* CHAPTER LIST SECTION                                      */}
        {/* ========================================================= */}
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-white/[0.08]">
            <div>
              <h2 className="text-xl sm:text-2xl font-display font-bold text-white flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-madder-400" />
                <span>Chapters</span>
                <span className="text-xs text-slate-400 font-mono font-normal tabular-nums">
                  {loadingChapters ? 'Loading...' : `(${manga.chapters.length})`}
                </span>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Chapter search */}
              <div className="relative flex-1 sm:flex-none sm:w-56">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={chapterQuery}
                  onChange={(e) => setChapterQuery(e.target.value)}
                  placeholder="Search chapters..."
                  aria-label="Search manga chapters"
                  className="w-full pl-7 pr-3 py-1.5 rounded-none bg-transparent border-0 border-b border-white/[0.08] focus:border-madder-500/70 focus:outline-none text-xs text-white placeholder-slate-500"
                />
              </div>

              {/* Sort Order Toggle */}
              <button
                type="button"
                onClick={() => setChapterOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-slate-200 hover:text-white transition-colors cursor-pointer"
              >
                <ArrowUpDown className="w-3.5 h-3.5 text-madder-400" />
                <span>{chapterOrder === 'asc' ? '1 → Latest' : 'Latest → 1'}</span>
              </button>
            </div>
          </div>

          {/* Chapter Items List */}
          {loadingChapters && manga.chapters.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 className="w-6 h-6 text-madder-400 animate-spin" />
              <span className="text-xs font-mono">Loading chapters...</span>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06] max-h-[680px] overflow-y-auto pr-1">
              {filteredChapters.map((ch) => {
                const isRead = completedChapterSet.has(ch.id);
                const isCurrent = progress?.chapterId === ch.id;
                const chapterKey = buildOfflineChapterKey(manga.slug, ch.id);
                const savedOffline = getSavedChapter(manga.slug, ch.id);
                const activeDownload = getActiveDownload(chapterKey);

                return (
                  <div
                    key={ch.id}
                    onClick={() => handleChapterClick(ch)}
                    className="group flex items-center justify-between py-3 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          markChapterRead(manga.id, ch.id);
                        }}
                        title={isRead ? 'Completed' : 'Mark as read'}
                        aria-label={isRead ? `Chapter ${ch.chapterNumber} completed` : `Mark Chapter ${ch.chapterNumber} as read`}
                        className={`p-0 bg-transparent border-0 flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                          isRead
                            ? 'text-madder-400'
                            : 'text-slate-500 hover:text-white'
                        }`}
                      >
                        <Check className="w-4 h-4" />
                      </button>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`font-mono font-bold text-sm tabular-nums ${isCurrent ? 'text-madder-300' : 'text-white'}`}>
                            Ch. {ch.chapterNumber}
                          </span>
                          {ch.volume && (
                            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                              Vol. {ch.volume}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-300 truncate mt-0.5">{ch.title}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 sm:gap-4 shrink-0 ml-3">
                      <span className="hidden sm:inline-flex items-center gap-1 text-xs text-slate-500 font-mono tabular-nums">
                        <Calendar className="w-3 h-3" />
                        {ch.releaseDate}
                      </span>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (activeDownload) {
                            cancelOfflineDownload(chapterKey);
                            return;
                          }
                          if (savedOffline) {
                            onNavigate('/downloads');
                            return;
                          }
                          void saveChapterOffline({ manga, chapter: ch });
                        }}
                        title={
                          activeDownload
                            ? `Saving Chapter ${ch.chapterNumber} (${activeDownload.progress}%) — click to cancel`
                            : savedOffline
                              ? `Chapter ${ch.chapterNumber} saved offline`
                              : `Save Chapter ${ch.chapterNumber} offline`
                        }
                        aria-label={
                          activeDownload
                            ? `Cancel saving Chapter ${ch.chapterNumber}`
                            : savedOffline
                              ? `Chapter ${ch.chapterNumber} saved offline`
                              : `Save Chapter ${ch.chapterNumber} offline`
                        }
                        className={`inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                          activeDownload
                            ? 'text-madder-300'
                            : savedOffline
                              ? 'text-emerald-400 hover:text-emerald-300'
                              : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {activeDownload ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span className="font-mono tabular-nums">{activeDownload.progress}%</span>
                          </>
                        ) : savedOffline ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Saved</span>
                          </>
                        ) : (
                          <>
                            <Download className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Save</span>
                          </>
                        )}
                      </button>

                      <span className="text-xs font-semibold text-madder-400 group-hover:text-madder-300 transition-colors flex items-center gap-1">
                        <span>Read</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* ========================================================= */}
        {/* COMMUNITY REVIEWS & RATINGS                               */}
        {/* ========================================================= */}
        <section className="space-y-4 pt-4 border-t border-white/[0.08]">
          <div className="flex items-center justify-between">
              <h2 className="text-xl font-display font-bold text-white flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-amber-400" />
              <span>Reviews</span>
              <span className="text-xs text-slate-400 font-mono font-normal">
                ({reviews.length})
              </span>
            </h2>

            <button
              type="button"
              onClick={() => setShowReviewModal(true)}
              className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
            >
              Write Review
            </button>
          </div>

          {reviews.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <Star className="w-8 h-8 text-amber-400/60 mx-auto" />
              <p className="text-sm text-slate-300">No reviews yet</p>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {reviews.map((r) => (
                <div
                  key={r.id}
                  className="py-4 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-madder-300">
                        {r.authorName[0]?.toUpperCase() || 'R'}
                      </span>
                      <span className="text-xs font-semibold text-white">{r.authorName}</span>
                    </div>

                    <div className="flex items-center gap-1 text-amber-300 text-xs font-bold font-mono">
                      <Star className="w-3.5 h-3.5 fill-current" />
                      <span>{r.rating}/10</span>
                    </div>
                  </div>

                  <h4 className="text-sm font-semibold text-slate-100">{r.title}</h4>
                  <p className="text-xs text-slate-300 leading-relaxed">{r.body}</p>

                  {firebaseUser?.uid === r.userId && (
                    <div className="pt-1 flex justify-end">
                      <button
                        type="button"
                        onClick={() => deleteMangaReviewAction(manga.id, r.userId)}
                        className="p-0 bg-transparent border-0 text-xs text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
                      >
                        Delete your review
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Review Modal */}
      {showReviewModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setShowReviewModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#0B1C16] p-5 sm:p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display font-bold text-white">Review {manga.title}</h3>
              <button
                type="button"
                onClick={() => setShowReviewModal(false)}
                className="p-0 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleReviewSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Score: {reviewScore} / 10
                </label>
                <input
                  type="range"
                  min="1"
                  max="10"
                  value={reviewScore}
                  onChange={(e) => setReviewScore(Number(e.target.value))}
                  className="w-full accent-madder-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Headline
                </label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={reviewTitle}
                  onChange={(e) => setReviewTitle(e.target.value)}
                  placeholder="Headline..."
                  className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-xs text-white focus:outline-none focus:border-madder-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Review (10–2,000 chars)
                </label>
                <textarea
                  required
                  rows={4}
                  maxLength={2000}
                  value={reviewBody}
                  onChange={(e) => setReviewBody(e.target.value)}
                  placeholder="Write your review..."
                  className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/[0.08] text-xs text-white focus:outline-none focus:border-madder-500 resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => setShowReviewModal(false)}
                  className="p-0 bg-transparent border-0 text-xs text-slate-300 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingReview}
                  className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 disabled:opacity-50 cursor-pointer"
                >
                  {isSubmittingReview ? 'Publishing...' : 'Publish'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
