import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CreditCard,
  Film,
  Globe,
  Layers,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Star,
  Trash2,
  Upload,
  UserCheck,
  UserX,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ALL_GENRES } from '../data/animeCatalog';
import { MANGA_GENRES } from '../data/mangaCatalog';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useManga } from '../context/MangaContext';
import { ADMIN_EMAIL, isPrimaryAdminEmail, uploadMediaAsset } from '../lib/firebase';
import {
  assignOrRevokeVerifiedStudentBadgeByAdmin,
  deleteReviewById,
  reviewStudentVerificationByAdmin,
  subscribeAllPremiumApplications,
  subscribeAllReviews,
  subscribeAllStudentVerifications,
  subscribeAllUsers,
  subscribeVerifiedStudentsRegistry,
  updateUserAccountStatus,
} from '../lib/firestoreService';
import {
  subscribeAllMangaReviews,
  deleteMangaReviewById,
} from '../lib/mangaFirestoreService';
import type {
  AiringStatus,
  Anime,
  AnimeReview,
  AnimeType,
  CollectionTag,
  Episode,
  PremiumApplicationEntry,
  Season,
  StudentVerificationRequest,
  UserProfile,
} from '../types/anime';
import type {
  Manga,
  MangaChapter,
  MangaDemographic,
  MangaPage,
  MangaPublicationStatus,
  MangaReview,
} from '../types/manga';
import {
  AniListImporterModal,
  type AniListMediaResult,
} from '../components/AniListImporterModal';

interface AdminDashboardPageProps {
  onNavigate: (path: string) => void;
}

type AdminTab = 'anime' | 'manga' | 'genres' | 'reviews' | 'users' | 'students' | 'sync';

async function compressImageFile(file: File, maxWidth: number): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image file.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxWidth / Math.max(1, img.width));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image canvas is unavailable in this browser.');
    ctx.drawImage(img, 0, 0, width, height);

    for (const quality of [0.76, 0.58, 0.42]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= 260000) return dataUrl;
    }
    throw new Error('Compressed image still exceeds Firestore size limit (260KB). Please use a smaller image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function createEmptyEpisode(seasonNumber: number, episodeNumber: number, fallbackThumb: string): Episode {
  return {
    id: `ep-s${seasonNumber}e${episodeNumber}-${Date.now().toString(36)}`,
    seasonNumber,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    description: 'New episode added via Sora Two Admin Console.',
    durationSeconds: 1440,
    thumbnail: fallbackThumb,
    airedDate: new Date().toISOString().slice(0, 10),
    sources: {
      sourceType: 'unavailable',
      url1080p: '',
      url720p: '',
      url480p: '',
      embedUrl: '',
      dubUrl1080p: '',
      dubUrl720p: '',
      dubUrl480p: '',
      dubEmbedUrl: '',
      licenseNote: 'Authorized video source pending upload',
    },
    subtitles: [],
  };
}

function createEmptyAnime(): Anime {
  const stamp = Date.now().toString(36);
  const defaultCover = '/src/assets/images/hero_cursed_domain_1795466326662.jpg';
  const defaultPoster = '/src/assets/images/poster_shadow_monarch_1795466325331.jpg';
  return {
    id: `new-anime-${stamp}`,
    slug: `new-anime-${stamp}`,
    title: '',
    alternativeTitle: '',
    synopsis: '',
    genres: ['Shonen', 'Action'],
    releaseYear: new Date().getFullYear(),
    studio: 'Sora Two Studio',
    director: 'Staff',
    communityRating: 8.6,
    ratingCount: 120,
    popularityScore: 86,
    totalSeasons: 1,
    episodeCount: 1,
    type: 'TV Series',
    airingStatus: 'Currently Airing',
    contentRating: 'TV-14',
    posterImage: defaultPoster,
    coverImage: defaultCover,
    broadcastDay: 'Saturday',
    broadcastTime: '22:00 JST',
    collections: ['recent'],
    seasons: [
      {
        seasonNumber: 1,
        title: 'Season 1',
        episodes: [createEmptyEpisode(1, 1, defaultCover)],
      },
    ],
    similarIds: [],
    isFeatured: false,
    isNewRelease: true,
    isTrending: false,
    isHD: true,
    hasSub: true,
    hasDub: true,
    watchCount: 1000,
    deleted: false,
  };
}

function createEmptyManga(): Manga {
  const stamp = Date.now().toString(36);
  return {
    id: `manga-${stamp}`,
    slug: `manga-${stamp}`,
    title: '',
    alternativeTitle: '',
    author: 'Staff',
    artist: 'Staff',
    synopsis: '',
    genres: ['Shonen', 'Action'],
    releaseYear: new Date().getFullYear(),
    publicationStatus: 'Ongoing',
    demographic: 'Shonen',
    totalChapters: 1,
    latestChapterNumber: 1,
    latestChapterTitle: 'Chapter 1',
    communityRating: 8.8,
    ratingCount: 120,
    popularityScore: 85,
    readCount: 1000,
    coverImage: '/src/assets/images/poster_grand_voyage_1795466327160.jpg',
    bannerImage: '/src/assets/images/hero_chronicle_glass_1795464065655.jpg',
    collections: ['popular'],
    chapters: [],
    similarMangaIds: [],
    isFeatured: false,
    isTrending: false,
    isNewRelease: true,
  };
}

function createEmptyChapter(mangaId: string, chapterNumber: number): MangaChapter {
  return {
    id: `${mangaId}__ch-${chapterNumber}-${Date.now().toString(36)}`,
    mangaId,
    chapterNumber,
    title: `Chapter ${chapterNumber}`,
    releaseDate: new Date().toISOString().slice(0, 10),
    pageCount: 0,
    sourceType: 'pages',
    licenseNote: 'Sora Two Manga Reader',
    isPublished: true,
    pages: [],
  };
}

export function AdminDashboardPage({ onNavigate }: AdminDashboardPageProps) {
  const { firebaseUser, canAccessAdminConsole, loading } = useAuth();
  const {
    catalog,
    activeGenres,
    videoSourcesMap,
    saveAdminAnime,
    deleteAdminAnime,
    saveManagedGenres,
    saveVideoSourceOverride,
    liveSyncState,
    broadcastSyncToApps,
    notify,
  } = useLibrary();

  const {
    mangaCatalog,
    saveAdminManga,
    deleteAdminManga,
    saveAdminChapter,
    deleteAdminChapter,
    deleteMangaReviewByIdAction,
  } = useManga();

  const [tab, setTab] = useState<AdminTab>('anime');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingAnime, setEditingAnime] = useState<Anime | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [savingAnime, setSavingAnime] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // AniList Importer Modal state
  const [importerOpen, setImporterOpen] = useState(false);
  const [importerType, setImporterType] = useState<'ANIME' | 'MANGA'>('ANIME');

  // Manga management state
  const [mangaSearchQuery, setMangaSearchQuery] = useState('');
  const [editingManga, setEditingManga] = useState<Manga | null>(null);
  const [isCreatingManga, setIsCreatingManga] = useState(false);
  const [savingManga, setSavingManga] = useState(false);
  const [selectedMangaForChapters, setSelectedMangaForChapters] = useState<Manga | null>(null);
  const [editingChapter, setEditingChapter] = useState<MangaChapter | null>(null);
  const [isCreatingChapter, setIsCreatingChapter] = useState(false);
  const [savingChapter, setSavingChapter] = useState(false);
  const [chapterPageUrlsText, setChapterPageUrlsText] = useState('');
  const [uploadingPages, setUploadingPages] = useState(false);
  const [allMangaReviews, setAllMangaReviews] = useState<MangaReview[]>([]);
  const [confirmDeleteMangaId, setConfirmDeleteMangaId] = useState<string | null>(null);

  // Genres state
  const [genreDraft, setGenreDraft] = useState('');
  const [savingGenres, setSavingGenres] = useState(false);

  // Reviews moderation state
  const [allReviews, setAllReviews] = useState<AnimeReview[]>([]);
  const [reviewFilter, setReviewFilter] = useState('');
  const [confirmDeleteReviewId, setConfirmDeleteReviewId] = useState<string | null>(null);

  // Users, Student Verifications & Premium Applications state
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [studentRequests, setStudentRequests] = useState<StudentVerificationRequest[]>([]);
  const [verifiedStudentUids, setVerifiedStudentUids] = useState<Set<string>>(new Set());
  const [premiumApplications, setPremiumApplications] = useState<PremiumApplicationEntry[]>([]);
  const [showAnalytics, setShowAnalytics] = useState(true);

  // Live Cross-App Web Sync state
  const [syncMainWebUrl, setSyncMainWebUrl] = useState(liveSyncState.mainWebUrl);
  const [announcementEnabled, setAnnouncementEnabled] = useState(liveSyncState.announcementEnabled);
  const [announcementTitle, setAnnouncementTitle] = useState(liveSyncState.announcementTitle);
  const [announcementMessage, setAnnouncementMessage] = useState(liveSyncState.announcementMessage);
  const [publishingSync, setPublishingSync] = useState(false);

  useEffect(() => {
    setSyncMainWebUrl(liveSyncState.mainWebUrl);
    setAnnouncementEnabled(liveSyncState.announcementEnabled);
    setAnnouncementTitle(liveSyncState.announcementTitle);
    setAnnouncementMessage(liveSyncState.announcementMessage);
  }, [
    liveSyncState.mainWebUrl,
    liveSyncState.announcementEnabled,
    liveSyncState.announcementTitle,
    liveSyncState.announcementMessage,
  ]);

  useEffect(() => {
    if (!canAccessAdminConsole) return;
    const ignoreError = () => {
      // Non-fatal fallback on transient offline/network errors
    };
    const unsubReviews = subscribeAllReviews((list) => setAllReviews(list), ignoreError);
    const unsubMangaReviews = subscribeAllMangaReviews((list) => setAllMangaReviews(list), ignoreError);
    const unsubUsers = subscribeAllUsers((list) => setUsersList(list), ignoreError);
    const unsubStudentReqs = subscribeAllStudentVerifications(
      (list) => setStudentRequests(list),
      ignoreError
    );
    const unsubVerifiedStudents = subscribeVerifiedStudentsRegistry(
      (uids) => setVerifiedStudentUids(uids),
      ignoreError
    );
    const unsubPremiumApps = subscribeAllPremiumApplications(
      (list) => setPremiumApplications(list),
      ignoreError
    );
    return () => {
      unsubReviews();
      unsubMangaReviews();
      unsubUsers();
      unsubStudentReqs();
      unsubVerifiedStudents();
      unsubPremiumApps();
    };
  }, [canAccessAdminConsole]);

  const editableGenres = useMemo(
    () => activeGenres.filter((g) => g.toLowerCase() !== 'all'),
    [activeGenres]
  );

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.alternativeTitle.toLowerCase().includes(q) ||
        a.studio.toLowerCase().includes(q) ||
        a.genres.some((g) => g.toLowerCase().includes(q))
    );
  }, [catalog, searchQuery]);

  const filteredReviews = useMemo(() => {
    const q = reviewFilter.trim().toLowerCase();
    if (!q) return allReviews;
    return allReviews.filter((r) => {
      const animeTitle = catalog.find((a) => a.id === r.animeId)?.title || r.animeId;
      return (
        r.authorName.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.body.toLowerCase().includes(q) ||
        animeTitle.toLowerCase().includes(q)
      );
    });
  }, [allReviews, catalog, reviewFilter]);

  const filteredManga = useMemo(() => {
    const q = mangaSearchQuery.trim().toLowerCase();
    if (!q) return mangaCatalog;
    return mangaCatalog.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.alternativeTitle.toLowerCase().includes(q) ||
        m.author.toLowerCase().includes(q) ||
        m.genres.some((g) => g.toLowerCase().includes(q))
    );
  }, [mangaCatalog, mangaSearchQuery]);

  const filteredMangaReviews = useMemo(() => {
    const q = reviewFilter.trim().toLowerCase();
    if (!q) return allMangaReviews;
    return allMangaReviews.filter((r) => {
      const mangaTitle = mangaCatalog.find((m) => m.id === r.mangaId)?.title || r.mangaId;
      return (
        r.authorName.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.body.toLowerCase().includes(q) ||
        mangaTitle.toLowerCase().includes(q)
      );
    });
  }, [allMangaReviews, mangaCatalog, reviewFilter]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return usersList;
    return usersList.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q)
    );
  }, [usersList, userSearch]);

  const analyticsActivityTimeline = useMemo(() => {
    const now = Date.now();
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    const buckets: Array<{
      label: string;
      startMs: number;
      endMs: number;
      users: number;
      reviews: number;
      requests: number;
    }> = [];

    for (let i = 5; i >= 0; i -= 1) {
      const endMs = now - i * weekMs;
      const startMs = endMs - weekMs;
      const d = new Date(endMs);
      const label = i === 0 ? 'Now' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      buckets.push({
        label,
        startMs,
        endMs,
        users: 0,
        reviews: 0,
        requests: 0,
      });
    }

    const assignBucket = (ts: number | undefined): number => {
      if (!ts || !Number.isFinite(ts)) return buckets.length - 1;
      for (let i = 0; i < buckets.length; i += 1) {
        if (ts >= buckets[i].startMs && ts <= buckets[i].endMs) return i;
      }
      return ts < buckets[0].startMs ? 0 : buckets.length - 1;
    };

    for (const u of usersList) {
      const idx = assignBucket(u.createdAt);
      buckets[idx].users += 1;
    }
    for (const r of allReviews) {
      const idx = assignBucket(r.createdAt);
      buckets[idx].reviews += 1;
    }
    for (const r of allMangaReviews) {
      const idx = assignBucket(r.createdAt);
      buckets[idx].reviews += 1;
    }
    for (const req of studentRequests) {
      const idx = assignBucket(req.submittedAt);
      buckets[idx].requests += 1;
    }

    return buckets.map(({ label, users, reviews, requests }) => ({
      label,
      users,
      reviews,
      requests,
    }));
  }, [usersList, allReviews, allMangaReviews, studentRequests]);

  const analyticsMemberBreakdown = useMemo(() => {
    const activeCount = usersList.filter((u) => u.accountStatus !== 'suspended').length;
    const suspendedCount = usersList.filter((u) => u.accountStatus === 'suspended').length;
    const pendingStudents = studentRequests.filter((r) => r.status === 'pending').length;

    return [
      { label: 'Active', count: activeCount, color: '#10B981' },
      { label: 'Students', count: verifiedStudentUids.size, color: '#059669' },
      { label: 'Pending', count: pendingStudents, color: '#F59E0B' },
      { label: 'Premium', count: premiumApplications.length, color: '#34D399' },
      { label: 'Owner', count: 1, color: '#A855F7' },
      { label: 'Suspended', count: suspendedCount, color: '#64748B' },
    ];
  }, [
    usersList,
    verifiedStudentUids,
    studentRequests,
    premiumApplications,
  ]);

  const analyticsGenreBreakdown = useMemo(() => {
    const genreMap = new Map<string, { genre: string; anime: number; manga: number }>();

    for (const a of catalog) {
      for (const g of a.genres || []) {
        const clean = g.trim();
        if (!clean) continue;
        const curr = genreMap.get(clean) || { genre: clean, anime: 0, manga: 0 };
        curr.anime += 1;
        genreMap.set(clean, curr);
      }
    }

    for (const m of mangaCatalog) {
      for (const g of m.genres || []) {
        const clean = g.trim();
        if (!clean) continue;
        const curr = genreMap.get(clean) || { genre: clean, anime: 0, manga: 0 };
        curr.manga += 1;
        genreMap.set(clean, curr);
      }
    }

    return Array.from(genreMap.values())
      .sort((a, b) => b.anime + b.manga - (a.anime + a.manga))
      .slice(0, 7);
  }, [catalog, mangaCatalog]);

  if (loading || !firebaseUser || !canAccessAdminConsole) {
    return null;
  }

  const openEditorForAnime = (anime: Anime) => {
    // Hydrate any videoSourcesMap overrides directly into the editor episode objects
    const hydratedSeasons: Season[] = anime.seasons.map((s) => ({
      ...s,
      episodes: s.episodes.map((ep) => {
        const override = videoSourcesMap[`${anime.id}__${ep.id}`];
        return override ? { ...ep, sources: { ...override } } : { ...ep, sources: { ...ep.sources } };
      }),
    }));
    setIsCreatingNew(false);
    setEditingAnime({
      ...anime,
      genres: [...anime.genres],
      collections: [...anime.collections],
      seasons: hydratedSeasons,
    });
  };

  const openNewAnimeForm = () => {
    setIsCreatingNew(true);
    setEditingAnime(createEmptyAnime());
  };

  const handleTitleChange = (val: string) => {
    setEditingAnime((prev) => {
      if (!prev) return prev;
      if (!isCreatingNew) return { ...prev, title: val };
      const autoSlug =
        val
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 64) || prev.slug;
      return {
        ...prev,
        title: val,
        slug: autoSlug,
        id: autoSlug,
      };
    });
  };

  const handleUploadImage = async (field: 'posterImage' | 'coverImage', file: File) => {
    try {
      const maxWidth = field === 'posterImage' ? 540 : 1080;
      const dataUrl = await compressImageFile(file, maxWidth);
      setEditingAnime((prev) => (prev ? { ...prev, [field]: dataUrl } : prev));
      notify('success', `${field === 'posterImage' ? 'Poster' : 'Cover'} image compressed & ready.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not process image upload.');
    }
  };

  const handleSaveAnime = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAnime) return;
    if (!editingAnime.title.trim()) {
      notify('error', 'Anime title is required.');
      return;
    }
    if (editingAnime.genres.length === 0) {
      notify('error', 'Select at least one genre.');
      return;
    }

    setSavingAnime(true);
    try {
      const computedCollections: CollectionTag[] = Array.from(
        new Set<CollectionTag>([
          ...editingAnime.collections,
          ...(editingAnime.isTrending ? (['trending'] as CollectionTag[]) : []),
          ...(editingAnime.isNewRelease ? (['recent'] as CollectionTag[]) : []),
          ...(editingAnime.type === 'Movie' ? (['movies'] as CollectionTag[]) : []),
          ...(editingAnime.airingStatus === 'Currently Airing'
            ? (['airing'] as CollectionTag[])
            : []),
        ])
      );

      const safeAnime: Anime = {
        ...editingAnime,
        collections: computedCollections,
        totalSeasons: editingAnime.seasons.length || 1,
        episodeCount: editingAnime.seasons.reduce((acc, s) => acc + s.episodes.length, 0),
      };

      await saveAdminAnime(safeAnime);

      // Sync episode authorized sources into /videoSources collection too
      for (const season of safeAnime.seasons) {
        for (const ep of season.episodes) {
          await saveVideoSourceOverride(safeAnime.id, ep.id, ep.sources);
        }
      }

      setEditingAnime(null);
      setIsCreatingNew(false);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save anime.');
    } finally {
      setSavingAnime(false);
    }
  };

  const handleToggleFeatured = async (anime: Anime) => {
    try {
      await saveAdminAnime({ ...anime, isFeatured: !anime.isFeatured });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not toggle featured flag.');
    }
  };

  const handleSaveManga = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingManga) return;
    if (!editingManga.title.trim()) {
      notify('error', 'Manga title is required.');
      return;
    }
    if (editingManga.genres.length === 0) {
      notify('error', 'Select at least one genre.');
      return;
    }
    setSavingManga(true);
    try {
      await saveAdminManga(editingManga);
      setEditingManga(null);
      setIsCreatingManga(false);
      notify('success', `Saved manga "${editingManga.title}".`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save manga.');
    } finally {
      setSavingManga(false);
    }
  };

  const handleDeleteManga = async (manga: Manga) => {
    try {
      await deleteAdminManga(manga);
      setConfirmDeleteMangaId(null);
      if (selectedMangaForChapters?.id === manga.id) {
        setSelectedMangaForChapters(null);
      }
      notify('info', `Removed "${manga.title}" from catalog.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not delete manga.');
    }
  };

  const handleSaveChapter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingChapter || !selectedMangaForChapters) return;
    if (!editingChapter.title.trim()) {
      notify('error', 'Chapter title is required.');
      return;
    }
    setSavingChapter(true);
    try {
      let finalPages = [...editingChapter.pages];
      if (chapterPageUrlsText.trim()) {
        const rawUrls = chapterPageUrlsText
          .split('\n')
          .map((u) => u.trim())
          .filter(Boolean);
        if (rawUrls.length > 0) {
          finalPages = rawUrls.map((imageUrl, idx) => ({
            id: `p-${idx + 1}-${Date.now().toString(36)}`,
            chapterId: editingChapter.id,
            mangaId: selectedMangaForChapters.id,
            pageNumber: idx + 1,
            imageUrl,
          }));
        }
      }

      const chapterToSave: MangaChapter = {
        ...editingChapter,
        mangaId: selectedMangaForChapters.id,
        pages: finalPages,
        pageCount: finalPages.length,
      };

      await saveAdminChapter(chapterToSave);
      setEditingChapter(null);
      setIsCreatingChapter(false);
      setChapterPageUrlsText('');
      notify('success', `Chapter "${chapterToSave.title}" saved.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save chapter.');
    } finally {
      setSavingChapter(false);
    }
  };

  const handleDeleteChapter = async (chapterId: string) => {
    if (!selectedMangaForChapters) return;
    try {
      await deleteAdminChapter(chapterId);
      notify('info', 'Chapter removed.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not delete chapter.');
    }
  };

  const handleMangaImageUpload = async (
    file: File,
    field: 'coverImage' | 'bannerImage'
  ) => {
    if (!editingManga) return;
    try {
      const maxWidth = field === 'coverImage' ? 640 : 1280;
      const { url: uploadedUrl } = await uploadMediaAsset(`manga/${editingManga.slug}/${field}`, file, maxWidth);
      setEditingManga({
        ...editingManga,
        [field]: uploadedUrl,
        [`fallback${field.charAt(0).toUpperCase() + field.slice(1)}`]: uploadedUrl,
      });
      notify('success', `${field === 'coverImage' ? 'Cover' : 'Banner'} uploaded successfully.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not upload image.');
    }
  };

  const handleAniListAnimeSelected = (media: AniListMediaResult) => {
    const englishTitle = media.title?.english || media.title?.romaji || 'Untitled Anime';
    const slug =
      editingAnime?.slug && !isCreatingNew
        ? editingAnime.slug
        : englishTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || `anime-${media.id}`;

    const coverUrl = media.coverImage?.extraLarge || media.coverImage?.large || '';
    const bannerUrl = media.bannerImage || coverUrl;

    const studioName = media.studios?.nodes?.[0]?.name || 'Unknown Studio';
    const directorStaff = media.staff?.edges?.find((e) =>
      e.role?.toLowerCase().includes('director')
    );
    const directorName = directorStaff?.node?.name?.full || '';

    let airingStatus: AiringStatus = 'Finished Airing';
    if (media.status === 'RELEASING') airingStatus = 'Currently Airing';
    else if (media.status === 'NOT_YET_RELEASED') airingStatus = 'Upcoming';

    const type: AnimeType = media.episodes === 1 ? 'Movie' : 'TV Series';

    setEditingAnime((prev) => {
      const base = prev || createEmptyAnime();
      return {
        ...base,
        anilistId: media.id,
        title: englishTitle,
        alternativeTitle: media.title?.romaji || media.title?.native || base.alternativeTitle,
        slug,
        type,
        airingStatus,
        communityRating: media.averageScore
          ? Number((media.averageScore / 10).toFixed(1))
          : base.communityRating,
        popularityScore: media.popularity
          ? Math.min(100, Math.round(media.popularity / 1000))
          : base.popularityScore,
        synopsis: media.description
          ? media.description.replace(/<[^>]*>/g, '')
          : base.synopsis,
        posterImage: coverUrl || base.posterImage,
        coverImage: bannerUrl || base.coverImage,
        fallbackPosterImage: coverUrl || base.fallbackPosterImage,
        fallbackCoverImage: bannerUrl || base.fallbackCoverImage,
        genres: media.genres && media.genres.length > 0 ? media.genres : base.genres,
        studio: studioName || base.studio,
        director: directorName || base.director,
        releaseYear: media.seasonYear || media.startDate?.year || base.releaseYear,
        episodeCount: media.episodes || base.episodeCount,
      };
    });
    setImporterOpen(false);
    notify('success', `Imported metadata for "${englishTitle}".`);
  };

  const handleAniListMangaSelected = (media: AniListMediaResult) => {
    const englishTitle = media.title?.english || media.title?.romaji || 'Untitled Manga';
    const slug =
      editingManga?.slug && !isCreatingManga
        ? editingManga.slug
        : englishTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || `manga-${media.id}`;

    const coverUrl = media.coverImage?.extraLarge || media.coverImage?.large || '';
    const bannerUrl = media.bannerImage || coverUrl;

    const authorStaff = media.staff?.edges?.find(
      (e) =>
        e.role?.toLowerCase().includes('story') ||
        e.role?.toLowerCase().includes('author') ||
        e.role?.toLowerCase().includes('original creator')
    );
    const authorName = authorStaff?.node?.name?.full || '';
    const artistStaff = media.staff?.edges?.find(
      (e) => e.role?.toLowerCase().includes('art') || e.role?.toLowerCase().includes('illustrator')
    );
    const artistName = artistStaff?.node?.name?.full || authorName;

    let status: MangaPublicationStatus = 'Completed';
    if (media.status === 'RELEASING') status = 'Ongoing';
    else if (media.status === 'ON_HIATUS') status = 'Hiatus';

    let demographic: MangaDemographic = 'Shonen';
    const gLower = (media.genres || []).map((g) => g.toLowerCase());
    if (gLower.includes('seinen')) demographic = 'Seinen';
    else if (gLower.includes('shoujo') || gLower.includes('romance')) demographic = 'Shojo';
    else if (gLower.includes('josei')) demographic = 'Josei';

    setEditingManga((prev) => {
      const base = prev || createEmptyManga();
      return {
        ...base,
        anilistId: media.id,
        title: englishTitle,
        alternativeTitle: media.title?.romaji || media.title?.native || base.alternativeTitle,
        slug,
        id: slug,
        publicationStatus: status,
        demographic,
        communityRating: media.averageScore
          ? Number((media.averageScore / 10).toFixed(1))
          : base.communityRating,
        popularityScore: media.popularity
          ? Math.min(100, Math.round(media.popularity / 1000))
          : base.popularityScore,
        synopsis: media.description
          ? media.description.replace(/<[^>]*>/g, '')
          : base.synopsis,
        coverImage: coverUrl || base.coverImage,
        bannerImage: bannerUrl || base.bannerImage,
        fallbackCoverImage: coverUrl || base.fallbackCoverImage,
        fallbackBannerImage: bannerUrl || base.fallbackBannerImage,
        genres: media.genres && media.genres.length > 0 ? media.genres : base.genres,
        author: authorName || base.author,
        artist: artistName || base.artist,
        releaseYear: media.seasonYear || media.startDate?.year || base.releaseYear,
        totalChapters: media.chapters || base.totalChapters,
      };
    });
    setImporterOpen(false);
    notify('success', `Imported metadata for "${englishTitle}".`);
  };

  const handleAddGenre = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = genreDraft.trim();
    if (!clean) return;
    if (editableGenres.some((g) => g.toLowerCase() === clean.toLowerCase())) {
      notify('info', `"${clean}" already exists.`);
      return;
    }
    setSavingGenres(true);
    try {
      await saveManagedGenres([...editableGenres, clean]);
      setGenreDraft('');
    } finally {
      setSavingGenres(false);
    }
  };

  const handleRemoveGenre = async (genre: string) => {
    if (editableGenres.length <= 1) {
      notify('error', 'At least one genre must remain active.');
      return;
    }
    setSavingGenres(true);
    try {
      await saveManagedGenres(editableGenres.filter((g) => g !== genre));
    } finally {
      setSavingGenres(false);
    }
  };

  const handleResetGenres = async () => {
    setSavingGenres(true);
    try {
      await saveManagedGenres(ALL_GENRES.filter((g) => g !== 'All'));
    } finally {
      setSavingGenres(false);
    }
  };

  const totalEpisodes = catalog.reduce((acc, a) => acc + a.episodeCount, 0);
  const featuredCount = catalog.filter((a) => a.isFeatured).length;
  const airingCount = catalog.filter((a) => a.airingStatus === 'Currently Airing').length;

  return (
    <main className="min-h-screen bg-[#050706] pt-24 pb-24 lg:pb-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-8">
        {/* Header */}
        <header className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-emerald-400/15 pb-5">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-madder-300 uppercase tracking-wider">
              <Shield className="w-4 h-4" />
              <span>Sora Two Studio Console</span>
            </div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold text-white tracking-tight">
              Admin Dashboard
            </h1>
          </div>

          <div className="flex flex-wrap gap-5">
            {(
              [
                { id: 'anime', label: 'Catalog & Episodes', icon: Film },
                { id: 'manga', label: 'Manga & Chapters', icon: BookOpen },
                { id: 'genres', label: 'Genres', icon: Layers },
                { id: 'reviews', label: 'Reviews', icon: MessageSquare },
                {
                  id: 'students',
                  label: `Student Verification (${studentRequests.filter((r) => r.status === 'pending').length})`,
                  icon: Award,
                },
                { id: 'users', label: 'Users & Owner Lock', icon: Users },
                { id: 'sync', label: 'Live App Sync', icon: RefreshCw },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-2 p-0 pb-1 bg-transparent border-0 border-b-2 text-sm font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'border-madder-500 text-madder-400'
                      : 'border-transparent text-slate-300 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </header>

        {/* Summary KPIs */}
        <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-6">
          <div>
            <p className="text-xs text-slate-400">Anime Titles Live</p>
            <p className="font-display text-2xl font-bold text-white mt-1 tabular-nums">
              {catalog.length}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Manga In Library</p>
            <p className="font-display text-2xl font-bold text-amber-300 mt-1 tabular-nums">
              {mangaCatalog.length}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Featured Hero Banners</p>
            <p className="font-display text-2xl font-bold text-madder-300 mt-1 tabular-nums">
              {featuredCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Total Episodes Indexed</p>
            <p className="font-display text-2xl font-bold text-emerald-300 mt-1 tabular-nums">
              {totalEpisodes}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Simulcast Airing</p>
            <p className="font-display text-2xl font-bold text-madder-300 mt-1 tabular-nums">
              {airingCount}
            </p>
          </div>
        </section>

        {/* Live Platform Analytics (Recharts backed strictly by Firestore subscriptions) */}
        <section className="space-y-4">
          <div className="flex items-center justify-between border-t border-emerald-400/15 pt-5">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-madder-400" />
              <h2 className="text-sm font-semibold text-white tracking-tight">
                Platform Analytics
              </h2>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                ({usersList.length} accounts · {allReviews.length + allMangaReviews.length} reviews)
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowAnalytics((prev) => !prev)}
              className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <span>{showAnalytics ? 'Hide Charts' : 'Show Charts'}</span>
              {showAnalytics ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {showAnalytics && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Chart 1: 6-Week Account & Community Activity */}
              <div className="rounded-xl bg-[#0A0F0D] border border-emerald-400/15 p-4 space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-white">Account & Review Activity</h3>
                    <p className="text-[11px] text-slate-400">6-week Firestore timeline</p>
                  </div>
                  <div className="flex items-center gap-3 text-[10px] font-mono text-slate-300">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-[#059669]" />
                      Users
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-[#34D399]" />
                      Reviews
                    </span>
                  </div>
                </div>
                <div className="w-full min-w-0" style={{ height: 210 }}>
                  <ResponsiveContainer width="100%" height={210}>
                    <AreaChart
                      data={analyticsActivityTimeline}
                      margin={{ top: 6, right: 8, left: -24, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="ttUsersGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#059669" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#059669" stopOpacity={0.02} />
                        </linearGradient>
                        <linearGradient id="ttReviewsGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#34D399" stopOpacity={0.28} />
                          <stop offset="95%" stopColor="#34D399" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: '#94a3b8', fontSize: 11 }}
                        axisLine={{ stroke: 'rgba(255,255,255,0.08)' }}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fill: '#94a3b8', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0A0F0D',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '8px',
                          fontSize: '12px',
                          color: '#f8fafc',
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="users"
                        name="New Accounts"
                        stroke="#059669"
                        strokeWidth={2}
                        fill="url(#ttUsersGrad)"
                      />
                      <Area
                        type="monotone"
                        dataKey="reviews"
                        name="Reviews"
                        stroke="#34D399"
                        strokeWidth={2}
                        fill="url(#ttReviewsGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Chart 2: Member Tier & Verification Breakdown */}
              <div className="rounded-xl bg-[#0A0F0D] border border-emerald-400/15 p-4 space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-white">Member Tier & Access</h3>
                    <p className="text-[11px] text-slate-400">Live user & verification roles</p>
                  </div>
                  <span className="text-[11px] font-mono text-emerald-400 tabular-nums">
                    {verifiedStudentUids.size} verified
                  </span>
                </div>
                <div className="w-full min-w-0" style={{ height: 210 }}>
                  <ResponsiveContainer width="100%" height={210}>
                    <BarChart
                      data={analyticsMemberBreakdown}
                      margin={{ top: 6, right: 8, left: -24, bottom: 0 }}
                    >
                      <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: '#94a3b8', fontSize: 11 }}
                        axisLine={{ stroke: 'rgba(255,255,255,0.08)' }}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fill: '#94a3b8', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                        contentStyle={{
                          backgroundColor: '#0A0F0D',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '8px',
                          fontSize: '12px',
                          color: '#f8fafc',
                        }}
                      />
                      <Bar dataKey="count" name="Accounts" radius={[4, 4, 0, 0]}>
                        {analyticsMemberBreakdown.map((entry) => (
                          <Cell key={entry.label} fill={entry.color} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Chart 3: Top Catalog Genres (Anime vs Manga) */}
              <div className="rounded-xl bg-[#0A0F0D] border border-emerald-400/15 p-4 space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-white">Catalog Genre Coverage</h3>
                    <p className="text-[11px] text-slate-400">Top genres by indexed titles</p>
                  </div>
                  <div className="flex items-center gap-3 text-[10px] font-mono text-slate-300">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-[#059669]" />
                      Anime
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-full bg-[#F59E0B]" />
                      Manga
                    </span>
                  </div>
                </div>
                <div className="w-full min-w-0" style={{ height: 210 }}>
                  <ResponsiveContainer width="100%" height={210}>
                    <BarChart
                      data={analyticsGenreBreakdown}
                      margin={{ top: 6, right: 8, left: -24, bottom: 0 }}
                    >
                      <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                      <XAxis
                        dataKey="genre"
                        tick={{ fill: '#94a3b8', fontSize: 10 }}
                        axisLine={{ stroke: 'rgba(255,255,255,0.08)' }}
                        tickLine={false}
                        interval={0}
                        tickFormatter={(val: string) =>
                          val.length > 8 ? `${val.slice(0, 7)}…` : val
                        }
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fill: '#94a3b8', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                        contentStyle={{
                          backgroundColor: '#0A0F0D',
                          border: '1px solid rgba(255,255,255,0.12)',
                          borderRadius: '8px',
                          fontSize: '12px',
                          color: '#f8fafc',
                        }}
                      />
                      <Bar dataKey="anime" name="Anime" stackId="a" fill="#059669" />
                      <Bar
                        dataKey="manga"
                        name="Manga"
                        stackId="a"
                        fill="#F59E0B"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* TAB 1: ANIME CATALOG & EPISODE / STREAM MANAGER */}
        {tab === 'anime' && (
          <section className="space-y-6">
            {editingAnime ? (
              <form
                onSubmit={handleSaveAnime}
                className="space-y-8"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-400/15 pb-4">
                  <div>
                    <h2 className="font-display text-2xl font-bold text-white">
                      {isCreatingNew ? 'Add New Anime Title' : `Edit "${editingAnime.title}"`}
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Changes publish immediately to Firestore and update the live storefront.
                    </p>
                  </div>
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => {
                        setImporterType('ANIME');
                        setImporterOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-300 hover:text-madder-200 cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5 text-madder-400" />
                      <span>Import Metadata</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAnime(null);
                        setIsCreatingNew(false);
                      }}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                      <span>Cancel</span>
                    </button>
                  </div>
                </div>

                {/* Core Metadata Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Anime Title *
                    </label>
                    <input
                      type="text"
                      required
                      value={editingAnime.title}
                      onChange={(e) => handleTitleChange(e.target.value)}
                      placeholder="e.g. Solo Leveling"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Alternative / Japanese Title
                    </label>
                    <input
                      type="text"
                      value={editingAnime.alternativeTitle}
                      onChange={(e) =>
                        setEditingAnime({ ...editingAnime, alternativeTitle: e.target.value })
                      }
                      placeholder="e.g. Ore dake Level Up na Ken"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      URL Slug
                    </label>
                    <input
                      type="text"
                      disabled={!isCreatingNew}
                      value={editingAnime.slug}
                      onChange={(e) =>
                        setEditingAnime({
                          ...editingAnime,
                          slug: e.target.value,
                          id: e.target.value,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm font-mono text-slate-200 disabled:opacity-60 focus:outline-none focus:border-madder-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Format
                    </label>
                    <select
                      value={editingAnime.type}
                      onChange={(e) =>
                        setEditingAnime({ ...editingAnime, type: e.target.value as AnimeType })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    >
                      <option value="TV Series" className="bg-[#0A0F0D]">TV Series</option>
                      <option value="Movie" className="bg-[#0A0F0D]">Movie</option>
                      <option value="OVA" className="bg-[#0A0F0D]">OVA</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Airing Status
                    </label>
                    <select
                      value={editingAnime.airingStatus}
                      onChange={(e) =>
                        setEditingAnime({
                          ...editingAnime,
                          airingStatus: e.target.value as AiringStatus,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    >
                      <option value="Currently Airing" className="bg-[#0A0F0D]">Currently Airing</option>
                      <option value="Finished Airing" className="bg-[#0A0F0D]">Finished Airing</option>
                      <option value="Upcoming" className="bg-[#0A0F0D]">Upcoming</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Release Year
                    </label>
                    <input
                      type="number"
                      min={1950}
                      max={2100}
                      value={editingAnime.releaseYear}
                      onChange={(e) =>
                        setEditingAnime({
                          ...editingAnime,
                          releaseYear: Number(e.target.value) || 2026,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Animation Studio
                    </label>
                    <input
                      type="text"
                      value={editingAnime.studio}
                      onChange={(e) => setEditingAnime({ ...editingAnime, studio: e.target.value })}
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Director
                    </label>
                    <input
                      type="text"
                      value={editingAnime.director}
                      onChange={(e) => setEditingAnime({ ...editingAnime, director: e.target.value })}
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Rating (0-10)
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        min={0}
                        max={10}
                        value={editingAnime.communityRating}
                        onChange={(e) =>
                          setEditingAnime({
                            ...editingAnime,
                            communityRating: Number(e.target.value),
                          })
                        }
                        className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Popularity (0-100)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={editingAnime.popularityScore}
                        onChange={(e) =>
                          setEditingAnime({
                            ...editingAnime,
                            popularityScore: Number(e.target.value),
                          })
                        }
                        className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                      />
                    </div>
                  </div>
                </div>

                {/* Synopsis */}
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Synopsis
                  </label>
                  <textarea
                    rows={3}
                    value={editingAnime.synopsis}
                    onChange={(e) => setEditingAnime({ ...editingAnime, synopsis: e.target.value })}
                    placeholder="Concise, engaging anime summary..."
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                  />
                </div>

                {/* Broadcast & Homepage Promotion Badges */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="space-y-3">
                    <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider">
                      Genres *
                    </label>
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      {editableGenres.map((g) => {
                        const selected = editingAnime.genres.includes(g);
                        return (
                          <button
                            key={g}
                            type="button"
                            onClick={() => {
                              const next = selected
                                ? editingAnime.genres.filter((x) => x !== g)
                                : [...editingAnime.genres, g];
                              setEditingAnime({ ...editingAnime, genres: next });
                            }}
                            className={`p-0 bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                              selected
                                ? 'text-madder-400 underline underline-offset-4 font-semibold'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {g}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-3">
                    <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider">
                      Homepage Promotion, Status & Audio Flags
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      {(
                        [
                          { key: 'isFeatured', label: 'Featured Hero Banner' },
                          { key: 'isTrending', label: 'Trending Badge' },
                          { key: 'isNewRelease', label: 'NEW Badge' },
                          { key: 'isHD', label: 'HD Master Badge' },
                          { key: 'hasSub', label: 'Japanese Audio (Sub)' },
                          { key: 'hasDub', label: 'English Dub Available' },
                        ] as const
                      ).map((flag) => {
                        const checked =
                          flag.key === 'hasSub'
                            ? editingAnime.hasSub !== false
                            : Boolean(editingAnime[flag.key]);
                        return (
                          <label
                            key={flag.key}
                            className={`flex items-center gap-2 py-1.5 cursor-pointer text-xs font-medium ${
                              checked
                                ? 'text-madder-300'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setEditingAnime({
                                  ...editingAnime,
                                  [flag.key]: e.target.checked,
                                })
                              }
                              className="rounded accent-madder-500"
                            />
                            <span>{flag.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Artwork URLs + Client-Compressed Image Upload */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white uppercase tracking-wider">
                        Poster Artwork (2:3)
                      </span>
                      <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Upload File</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadImage('posterImage', f);
                          }}
                        />
                      </label>
                    </div>
                    <input
                      type="text"
                      value={editingAnime.posterImage}
                      onChange={(e) =>
                        setEditingAnime({ ...editingAnime, posterImage: e.target.value })
                      }
                      placeholder="https://... or uploaded image"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                    />
                    {editingAnime.posterImage && (
                      <img
                        src={editingAnime.posterImage}
                        alt="Poster preview"
                        className="w-28 aspect-[2/3] object-cover rounded-lg"
                      />
                    )}
                  </div>

                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white uppercase tracking-wider">
                        Cover Banner (16:9)
                      </span>
                      <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 hover:text-emerald-300 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Upload File</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadImage('coverImage', f);
                          }}
                        />
                      </label>
                    </div>
                    <input
                      type="text"
                      value={editingAnime.coverImage}
                      onChange={(e) =>
                        setEditingAnime({ ...editingAnime, coverImage: e.target.value })
                      }
                      placeholder="https://... or uploaded image"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                    />
                    {editingAnime.coverImage && (
                      <img
                        src={editingAnime.coverImage}
                        alt="Cover banner preview"
                        className="w-48 aspect-video object-cover rounded-lg"
                      />
                    )}
                  </div>
                </div>

                {/* Seasons, Episodes & Authorized Video Sources */}
                <div className="space-y-4 border-t border-emerald-400/15 pt-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-lg font-bold text-white flex items-center gap-2">
                        <Video className="w-4 h-4 text-madder-400" />
                        <span>Seasons, Episodes & Authorized Video Sources</span>
                      </h3>
                      <p className="text-xs text-slate-400">
                        Configure direct licensed MP4 streams (1080p/720p/480p), authorized embeds,
                        or mark an episode unavailable.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const nextNum = editingAnime.seasons.length + 1;
                        setEditingAnime({
                          ...editingAnime,
                          seasons: [
                            ...editingAnime.seasons,
                            {
                              seasonNumber: nextNum,
                              title: `Season ${nextNum}`,
                              episodes: [
                                createEmptyEpisode(nextNum, 1, editingAnime.coverImage),
                              ],
                            },
                          ],
                        });
                      }}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Season</span>
                    </button>
                  </div>

                  <div className="divide-y divide-white/[0.08]">
                    {editingAnime.seasons.map((season, sIdx) => (
                      <div
                        key={season.seasonNumber}
                        className="py-4 space-y-4"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <Layers className="w-4 h-4 text-emerald-400" />
                            <input
                              type="text"
                              value={season.title}
                              onChange={(e) => {
                                const nextSeasons = [...editingAnime.seasons];
                                nextSeasons[sIdx] = { ...season, title: e.target.value };
                                setEditingAnime({ ...editingAnime, seasons: nextSeasons });
                              }}
                              className="px-0 py-1 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm font-semibold text-white focus:outline-none focus:border-madder-500"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const nextEpNum = season.episodes.length + 1;
                              const nextSeasons = [...editingAnime.seasons];
                              nextSeasons[sIdx] = {
                                ...season,
                                episodes: [
                                  ...season.episodes,
                                  createEmptyEpisode(
                                    season.seasonNumber,
                                    nextEpNum,
                                    editingAnime.coverImage
                                  ),
                                ],
                              };
                              setEditingAnime({ ...editingAnime, seasons: nextSeasons });
                            }}
                            className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add Episode</span>
                          </button>
                        </div>

                        <div className="divide-y divide-white/[0.06]">
                          {season.episodes.map((ep, eIdx) => {
                            const updateEp = (patch: Partial<Episode>) => {
                              const nextSeasons = [...editingAnime.seasons];
                              const nextEps = [...season.episodes];
                              nextEps[eIdx] = { ...ep, ...patch };
                              nextSeasons[sIdx] = { ...season, episodes: nextEps };
                              setEditingAnime({ ...editingAnime, seasons: nextSeasons });
                            };

                            return (
                              <div
                                key={ep.id}
                                className="py-3.5 space-y-3"
                              >
                                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                                  <div className="sm:col-span-2">
                                    <label className="block text-[10px] text-slate-400 mb-0.5">
                                      Ep #
                                    </label>
                                    <input
                                      type="number"
                                      min={1}
                                      value={ep.episodeNumber}
                                      onChange={(e) =>
                                        updateEp({ episodeNumber: Number(e.target.value) || 1 })
                                      }
                                      className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-white focus:outline-none focus:border-madder-500"
                                    />
                                  </div>
                                  <div className="sm:col-span-5">
                                    <label className="block text-[10px] text-slate-400 mb-0.5">
                                      Episode Title
                                    </label>
                                    <input
                                      type="text"
                                      value={ep.title}
                                      onChange={(e) => updateEp({ title: e.target.value })}
                                      className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-white focus:outline-none focus:border-madder-500"
                                    />
                                  </div>
                                  <div className="sm:col-span-3">
                                    <label className="block text-[10px] text-slate-400 mb-0.5">
                                      Stream Source Type
                                    </label>
                                    <select
                                      value={ep.sources.sourceType}
                                      onChange={(e) =>
                                        updateEp({
                                          sources: {
                                            ...ep.sources,
                                            sourceType: e.target.value as
                                              | 'mp4'
                                              | 'embed'
                                              | 'unavailable',
                                          },
                                        })
                                      }
                                      className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-white focus:outline-none focus:border-madder-500"
                                    >
                                      <option value="mp4" className="bg-[#0A0F0D]">Authorized MP4</option>
                                      <option value="embed" className="bg-[#0A0F0D]">Authorized Embed</option>
                                      <option value="unavailable" className="bg-[#0A0F0D]">Stream Unavailable</option>
                                    </select>
                                  </div>
                                  <div className="sm:col-span-2 flex justify-end pt-3 sm:pt-4">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const nextSeasons = [...editingAnime.seasons];
                                        nextSeasons[sIdx] = {
                                          ...season,
                                          episodes: season.episodes.filter((_, idx) => idx !== eIdx),
                                        };
                                        setEditingAnime({ ...editingAnime, seasons: nextSeasons });
                                      }}
                                      aria-label={`Remove Episode ${ep.episodeNumber}`}
                                      className="p-1 bg-transparent border-0 text-amber-400 hover:text-amber-300 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>

                                {ep.sources.sourceType === 'mp4' && (
                                  <div className="space-y-2">
                                    <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                                      <input
                                        type="text"
                                        placeholder="JP Sub 1080p MP4 URL"
                                        value={ep.sources.url1080p}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, url1080p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                      <input
                                        type="text"
                                        placeholder="JP Sub 720p MP4 URL"
                                        value={ep.sources.url720p}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, url720p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                      <input
                                        type="text"
                                        placeholder="JP Sub 480p MP4 URL"
                                        value={ep.sources.url480p}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, url480p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                      <input
                                        type="text"
                                        placeholder="JP Sub 360p MP4 URL"
                                        value={ep.sources.url360p || ''}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, url360p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                      <input
                                        type="text"
                                        placeholder="JP Sub 240p MP4 URL"
                                        value={ep.sources.url240p || ''}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, url240p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                      <input
                                        type="text"
                                        placeholder="EN Dub 1080p MP4 URL (optional)"
                                        value={ep.sources.dubUrl1080p || ''}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, dubUrl1080p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                      <input
                                        type="text"
                                        placeholder="EN Dub 720p MP4 URL (optional)"
                                        value={ep.sources.dubUrl720p || ''}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, dubUrl720p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                      <input
                                        type="text"
                                        placeholder="EN Dub 360p MP4 URL (optional)"
                                        value={ep.sources.dubUrl360p || ''}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, dubUrl360p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                      <input
                                        type="text"
                                        placeholder="EN Dub 240p MP4 URL (optional)"
                                        value={ep.sources.dubUrl240p || ''}
                                        onChange={(e) =>
                                          updateEp({
                                            sources: { ...ep.sources, dubUrl240p: e.target.value },
                                          })
                                        }
                                        className="px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                      />
                                    </div>
                                  </div>
                                )}

                                {ep.sources.sourceType === 'embed' && (
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <input
                                      type="url"
                                      placeholder="Authorized Sub Embed URL"
                                      value={ep.sources.embedUrl}
                                      onChange={(e) =>
                                        updateEp({
                                          sources: { ...ep.sources, embedUrl: e.target.value },
                                        })
                                      }
                                      className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                    />
                                    <input
                                      type="url"
                                      placeholder="Authorized EN Dub Embed URL (optional)"
                                      value={ep.sources.dubEmbedUrl || ''}
                                      onChange={(e) =>
                                        updateEp({
                                          sources: { ...ep.sources, dubEmbedUrl: e.target.value },
                                        })
                                      }
                                      className="w-full px-0 py-1.5 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-slate-200 font-mono focus:outline-none focus:border-madder-500"
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-6 border-t border-emerald-400/15 pt-5">
                  <button
                    type="button"
                    onClick={() => setEditingAnime(null)}
                    className="p-0 bg-transparent border-0 text-sm font-medium text-slate-300 hover:text-white cursor-pointer"
                  >
                    Discard Changes
                  </button>
                  <button
                    type="submit"
                    disabled={savingAnime}
                    className="inline-flex items-center gap-2 p-0 bg-transparent border-0 disabled:opacity-60 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>{savingAnime ? 'Publishing...' : 'Publish Anime to Storefront'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search className="w-4 h-4 text-slate-400 absolute left-0 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter anime by title, studio, or genre..."
                      className="w-full pl-6 pr-2 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div className="flex items-center gap-5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setImporterType('ANIME');
                        setImporterOpen(true);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-slate-200 hover:text-madder-300 cursor-pointer"
                    >
                      <Search className="w-4 h-4 text-madder-400" />
                      <span>Import Metadata</span>
                    </button>
                    <button
                      type="button"
                      onClick={openNewAnimeForm}
                      className="inline-flex items-center justify-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Add New Anime</span>
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-white/[0.06]">
                  {filteredCatalog.map((anime) => (
                    <div
                      key={anime.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-4 min-w-0">
                        <img
                          src={anime.posterImage}
                          alt={anime.title}
                          referrerPolicy="no-referrer"
                          className="w-12 h-16 rounded-lg object-cover shrink-0"
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-3">
                            <h3 className="font-display text-base font-semibold text-white truncate">
                              {anime.title}
                            </h3>
                            {anime.isFeatured && (
                              <span className="text-[10px] font-semibold text-madder-300">
                                HERO FEATURED
                              </span>
                            )}
                            {anime.isTrending && (
                              <span className="text-[10px] font-semibold text-amber-300">
                                TRENDING
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 truncate">
                            {anime.type} · {anime.releaseYear} · {anime.episodeCount} eps ·{' '}
                            {anime.studio} · ★ {anime.communityRating.toFixed(1)}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleFeatured(anime)}
                          className={`inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                            anime.isFeatured
                              ? 'text-madder-300'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          <Star className="w-3.5 h-3.5" />
                          <span>{anime.isFeatured ? 'Featured' : 'Feature'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditorForAnime(anime)}
                          className="p-0 bg-transparent border-0 text-xs font-semibold text-white hover:text-madder-300 cursor-pointer"
                        >
                          Edit & Episodes
                        </button>
                        {confirmDeleteId === anime.id ? (
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteAdminAnime(anime);
                                setConfirmDeleteId(null);
                              }}
                              className="p-0 bg-transparent border-0 text-xs font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="p-0 bg-transparent border-0 text-xs text-slate-300 hover:text-white cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(anime.id)}
                            aria-label={`Delete ${anime.title}`}
                            className="p-0 bg-transparent border-0 text-amber-400 hover:text-amber-300 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {/* TAB 2: MANGA CATALOG & CHAPTER / READER MANAGER */}
        {tab === 'manga' && (
          <section className="space-y-6">
            {selectedMangaForChapters ? (
              // CHAPTER & PAGE MANAGER FOR SELECTED MANGA
              <div className="space-y-6">
                <div className="border-b border-emerald-400/15 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMangaForChapters(null);
                        setEditingChapter(null);
                        setIsCreatingChapter(false);
                      }}
                      className="p-1 bg-transparent border-0 text-slate-300 hover:text-white cursor-pointer"
                      title="Back to Manga Catalog"
                    >
                      <X className="w-5 h-5" />
                    </button>
                    <img
                      src={selectedMangaForChapters.coverImage}
                      alt={selectedMangaForChapters.title}
                      referrerPolicy="no-referrer"
                      className="w-12 h-16 rounded-lg object-cover"
                    />
                    <div>
                      <div className="flex items-center gap-3">
                        <span className="text-[10px] font-semibold text-amber-300">
                          {selectedMangaForChapters.demographic}
                        </span>
                        <span className="text-xs text-slate-400">
                          {selectedMangaForChapters.chapters?.length || 0} Chapters
                        </span>
                      </div>
                      <h2 className="font-display text-xl font-bold text-white mt-0.5">
                        {selectedMangaForChapters.title}
                      </h2>
                    </div>
                  </div>

                  {!editingChapter && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsCreatingChapter(true);
                        const nextNum = (selectedMangaForChapters.chapters?.length || 0) + 1;
                        setEditingChapter(createEmptyChapter(selectedMangaForChapters.id, nextNum));
                        setChapterPageUrlsText('');
                      }}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 shrink-0 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Add Chapter</span>
                    </button>
                  )}
                </div>

                {editingChapter ? (
                  // CHAPTER FORM
                  <form
                    onSubmit={handleSaveChapter}
                    className="space-y-6"
                  >
                    <div className="flex items-center justify-between border-b border-emerald-400/15 pb-4">
                      <h3 className="font-display text-lg font-bold text-white">
                        {isCreatingChapter
                          ? 'Add New Chapter'
                          : `Edit "${editingChapter.title}"`}
                      </h3>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingChapter(null);
                          setIsCreatingChapter(false);
                        }}
                        className="p-1 bg-transparent border-0 text-slate-300 hover:text-white cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Chapter Number *
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          required
                          value={editingChapter.chapterNumber}
                          onChange={(e) =>
                            setEditingChapter({
                              ...editingChapter,
                              chapterNumber: parseFloat(e.target.value) || 1,
                            })
                          }
                          className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Chapter Title *
                        </label>
                        <input
                          type="text"
                          required
                          value={editingChapter.title}
                          onChange={(e) =>
                            setEditingChapter({ ...editingChapter, title: e.target.value })
                          }
                          placeholder="e.g. Chapter 1: Romance Dawn"
                          className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Volume Number
                        </label>
                        <input
                          type="number"
                          value={editingChapter.volume || ''}
                          onChange={(e) =>
                            setEditingChapter({
                              ...editingChapter,
                              volume: e.target.value ? parseInt(e.target.value, 10) : undefined,
                            })
                          }
                          placeholder="Optional (e.g. 1)"
                          className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Release Date
                        </label>
                        <input
                          type="date"
                          value={editingChapter.releaseDate}
                          onChange={(e) =>
                            setEditingChapter({ ...editingChapter, releaseDate: e.target.value })
                          }
                          className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Source Type
                        </label>
                        <select
                          value={editingChapter.sourceType}
                          onChange={(e) =>
                            setEditingChapter({
                              ...editingChapter,
                              sourceType: e.target.value as MangaChapter['sourceType'],
                            })
                          }
                          className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                        >
                          <option value="pages" className="bg-[#0A0F0D]">Hosted / SVG Reader Pages</option>
                          <option value="external" className="bg-[#0A0F0D]">External Authorized Reader (Link)</option>
                          <option value="unavailable" className="bg-[#0A0F0D]">Unavailable / Licensing Pending</option>
                        </select>
                      </div>

                      {editingChapter.sourceType === 'external' ? (
                        <div>
                          <label className="block text-xs font-medium text-slate-300 mb-1">
                            External Reader URL *
                          </label>
                          <input
                            type="url"
                            value={editingChapter.externalUrl || ''}
                            onChange={(e) =>
                              setEditingChapter({ ...editingChapter, externalUrl: e.target.value })
                            }
                            placeholder="https://mangaplus.shueisha.co.jp/..."
                            className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                          />
                        </div>
                      ) : (
                        <div>
                          <label className="block text-xs font-medium text-slate-300 mb-1">
                            License / Publisher Note
                          </label>
                          <input
                            type="text"
                            value={editingChapter.licenseNote}
                            onChange={(e) =>
                              setEditingChapter({ ...editingChapter, licenseNote: e.target.value })
                            }
                            placeholder="Official Japanese Shonen Jump serialisation"
                            className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                          />
                        </div>
                      )}
                    </div>

                    {editingChapter.sourceType === 'pages' && (
                      <div className="space-y-3 pt-2 border-t border-emerald-400/15">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <label className="block text-xs font-medium text-slate-300">
                              Manga Reader Pages ({editingChapter.pages.length} loaded)
                            </label>
                            <p className="text-[11px] text-slate-400">
                              Enter image URLs (one per line) or use high-contrast SVG spread generator.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const slug = selectedMangaForChapters.slug;
                              const chNum = editingChapter.chapterNumber;
                              const sampleUrls = Array.from(
                                { length: 6 },
                                (_, i) => `/api/manga/sample-page/${slug}/${chNum}/${i + 1}`
                              ).join('\n');
                              setChapterPageUrlsText(sampleUrls);
                            }}
                            className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                          >
                            Generate 6 Official Spreads
                          </button>
                        </div>

                        <textarea
                          rows={6}
                          value={chapterPageUrlsText}
                          onChange={(e) => setChapterPageUrlsText(e.target.value)}
                          placeholder="/api/manga/sample-page/one-piece/1/1&#10;/api/manga/sample-page/one-piece/1/2"
                          className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs font-mono text-slate-200 focus:outline-none focus:border-madder-500"
                        />
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-5 pt-4 border-t border-emerald-400/15">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingChapter(null);
                          setIsCreatingChapter(false);
                        }}
                        className="p-0 bg-transparent border-0 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingChapter}
                        className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 disabled:opacity-50 cursor-pointer"
                      >
                        <Check className="w-4 h-4" />
                        <span>{savingChapter ? 'Saving Chapter...' : 'Save Chapter'}</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  // CHAPTERS LIST
                  <div className="divide-y divide-white/[0.06]">
                    {(!selectedMangaForChapters.chapters ||
                      selectedMangaForChapters.chapters.length === 0) ? (
                      <div className="py-8 text-center text-slate-400 text-sm">
                        No chapters registered yet for this manga. Click "Add Chapter" above.
                      </div>
                    ) : (
                      selectedMangaForChapters.chapters.map((ch) => (
                        <div
                          key={ch.id}
                          className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-3">
                              <span className="font-mono text-xs font-bold text-madder-400">
                                Ch. {ch.chapterNumber}
                              </span>
                              <span className="text-sm font-semibold text-white">{ch.title}</span>
                              <span
                                className={`text-[10px] font-semibold ${
                                  ch.sourceType === 'pages'
                                    ? 'text-madder-300'
                                    : ch.sourceType === 'external'
                                    ? 'text-emerald-300'
                                    : 'text-amber-300'
                                }`}
                              >
                                {ch.sourceType === 'pages'
                                  ? `${ch.pages.length} Pages`
                                  : ch.sourceType === 'external'
                                  ? 'External Link'
                                  : 'Unavailable'}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400">
                              Released: {ch.releaseDate} · {ch.licenseNote}
                            </p>
                          </div>

                          <div className="flex items-center gap-4 shrink-0">
                            {ch.sourceType === 'pages' && (
                              <button
                                type="button"
                                onClick={() =>
                                  onNavigate(
                                    `/read/${selectedMangaForChapters.slug}/${ch.id}`
                                  )
                                }
                                className="p-0 bg-transparent border-0 text-xs font-medium text-madder-300 hover:text-madder-200 cursor-pointer"
                              >
                                Reader Preview
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingChapter(ch);
                                setIsCreatingChapter(false);
                                setChapterPageUrlsText(ch.pages.map((p) => p.imageUrl).join('\n'));
                              }}
                              className="p-0 bg-transparent border-0 text-xs font-medium text-slate-200 hover:text-white cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteChapter(ch.id)}
                              className="p-0 bg-transparent border-0 text-amber-400 hover:text-amber-300 cursor-pointer"
                              title="Delete Chapter"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ) : editingManga ? (
              // MANGA SERIES FORM
              <form
                onSubmit={handleSaveManga}
                className="space-y-8"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-400/15 pb-4">
                  <div>
                    <h2 className="font-display text-2xl font-bold text-white">
                      {isCreatingManga ? 'Add New Manga Series' : `Edit "${editingManga.title}"`}
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Saves to Firestore and updates the manga discovery catalog.
                    </p>
                  </div>
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => {
                        setImporterType('MANGA');
                        setImporterOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-300 hover:text-madder-200 cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5 text-madder-400" />
                      <span>Import Metadata</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingManga(null);
                        setIsCreatingManga(false);
                      }}
                      className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                      <span>Cancel</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Manga Title *
                    </label>
                    <input
                      type="text"
                      required
                      value={editingManga.title}
                      onChange={(e) =>
                        setEditingManga({
                          ...editingManga,
                          title: e.target.value,
                          slug: isCreatingManga
                            ? e.target.value
                                .toLowerCase()
                                .replace(/[^a-z0-9]+/g, '-')
                                .replace(/^-|-$/g, '')
                            : editingManga.slug,
                        })
                      }
                      placeholder="e.g. Jujutsu Kaisen"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Alternative Title
                    </label>
                    <input
                      type="text"
                      value={editingManga.alternativeTitle}
                      onChange={(e) =>
                        setEditingManga({ ...editingManga, alternativeTitle: e.target.value })
                      }
                      placeholder="e.g. Sorcery Fight"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      URL Slug
                    </label>
                    <input
                      type="text"
                      disabled={!isCreatingManga}
                      value={editingManga.slug}
                      onChange={(e) =>
                        setEditingManga({
                          ...editingManga,
                          slug: e.target.value,
                          id: e.target.value,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm font-mono text-slate-200 disabled:opacity-60 focus:outline-none focus:border-madder-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Author (Story)
                    </label>
                    <input
                      type="text"
                      value={editingManga.author}
                      onChange={(e) => setEditingManga({ ...editingManga, author: e.target.value })}
                      placeholder="e.g. Gege Akutami"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Artist (Illustrator)
                    </label>
                    <input
                      type="text"
                      value={editingManga.artist}
                      onChange={(e) => setEditingManga({ ...editingManga, artist: e.target.value })}
                      placeholder="e.g. Gege Akutami"
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Release Year
                    </label>
                    <input
                      type="number"
                      value={editingManga.releaseYear}
                      onChange={(e) =>
                        setEditingManga({
                          ...editingManga,
                          releaseYear: parseInt(e.target.value, 10) || 2020,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Demographic
                    </label>
                    <select
                      value={editingManga.demographic}
                      onChange={(e) =>
                        setEditingManga({
                          ...editingManga,
                          demographic: e.target.value as MangaDemographic,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    >
                      <option value="Shonen" className="bg-[#0A0F0D]">Shonen (Young Men / Action)</option>
                      <option value="Seinen" className="bg-[#0A0F0D]">Seinen (Adult / Mature)</option>
                      <option value="Shojo" className="bg-[#0A0F0D]">Shojo (Young Women / Romance)</option>
                      <option value="Josei" className="bg-[#0A0F0D]">Josei (Adult Women)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Publication Status
                    </label>
                    <select
                      value={editingManga.publicationStatus}
                      onChange={(e) =>
                        setEditingManga({
                          ...editingManga,
                          publicationStatus: e.target.value as MangaPublicationStatus,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    >
                      <option value="Ongoing" className="bg-[#0A0F0D]">Ongoing (Publishing)</option>
                      <option value="Completed" className="bg-[#0A0F0D]">Completed (Finished)</option>
                      <option value="Hiatus" className="bg-[#0A0F0D]">On Hiatus</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">
                      Linked Anime Series (Cross-Promotion)
                    </label>
                    <select
                      value={editingManga.linkedAnimeSlug || ''}
                      onChange={(e) =>
                        setEditingManga({
                          ...editingManga,
                          linkedAnimeSlug: e.target.value || undefined,
                        })
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    >
                      <option value="" className="bg-[#0A0F0D]">None (Manga Only)</option>
                      {catalog.map((a) => (
                        <option key={a.id} value={a.slug} className="bg-[#0A0F0D]">
                          {a.title} ({a.type})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Genres */}
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-300">
                    Genres * (Select at least one)
                  </label>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {MANGA_GENRES.map((g) => {
                      const active = editingManga.genres.includes(g);
                      return (
                        <button
                          key={g}
                          type="button"
                          onClick={() => {
                            const next = active
                              ? editingManga.genres.filter((x) => x !== g)
                              : [...editingManga.genres, g];
                            setEditingManga({ ...editingManga, genres: next });
                          }}
                          className={`p-0 bg-transparent border-0 text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'text-amber-400 underline underline-offset-4 font-semibold'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {g}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Artwork URLs & Upload */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-slate-300">
                      Cover Image (Poster)
                    </label>
                    <div className="flex items-center gap-3">
                      <input
                        type="url"
                        value={editingManga.coverImage}
                        onChange={(e) =>
                          setEditingManga({
                            ...editingManga,
                            coverImage: e.target.value,
                            fallbackCoverImage: e.target.value,
                          })
                        }
                        className="flex-1 px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-white focus:outline-none focus:border-madder-500"
                      />
                      <label className="cursor-pointer text-xs font-medium text-madder-400 hover:text-madder-300 shrink-0 inline-flex items-center gap-1.5">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Upload</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleMangaImageUpload(file, 'coverImage');
                          }}
                        />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-slate-300">
                      Banner Image (Landscape)
                    </label>
                    <div className="flex items-center gap-3">
                      <input
                        type="url"
                        value={editingManga.bannerImage}
                        onChange={(e) =>
                          setEditingManga({
                            ...editingManga,
                            bannerImage: e.target.value,
                            fallbackBannerImage: e.target.value,
                          })
                        }
                        className="flex-1 px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-xs text-white focus:outline-none focus:border-madder-500"
                      />
                      <label className="cursor-pointer text-xs font-medium text-madder-400 hover:text-madder-300 shrink-0 inline-flex items-center gap-1.5">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Upload</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleMangaImageUpload(file, 'bannerImage');
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </div>

                {/* Synopsis */}
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Manga Synopsis
                  </label>
                  <textarea
                    rows={4}
                    value={editingManga.synopsis}
                    onChange={(e) => setEditingManga({ ...editingManga, synopsis: e.target.value })}
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                  />
                </div>

                {/* Submit */}
                <div className="flex items-center justify-end gap-5 pt-4 border-t border-emerald-400/15">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingManga(null);
                      setIsCreatingManga(false);
                    }}
                    className="p-0 bg-transparent border-0 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingManga}
                    className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 disabled:opacity-50 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>{savingManga ? 'Saving Manga...' : 'Save Manga Series'}</span>
                  </button>
                </div>
              </form>
            ) : (
              // MANGA CATALOG LIST
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search className="w-4 h-4 text-slate-400 absolute left-0 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={mangaSearchQuery}
                      onChange={(e) => setMangaSearchQuery(e.target.value)}
                      placeholder="Filter manga by title, author, or genre..."
                      className="w-full pl-6 pr-2 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div className="flex items-center gap-5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setImporterType('MANGA');
                        setImporterOpen(true);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-slate-200 hover:text-amber-300 cursor-pointer"
                    >
                      <Search className="w-4 h-4 text-amber-400" />
                      <span>Import Metadata</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCreatingManga(true);
                        setEditingManga(createEmptyManga());
                      }}
                      className="inline-flex items-center justify-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Add Manga Series</span>
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-white/[0.06]">
                  {filteredManga.map((manga) => (
                    <div
                      key={manga.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-4 min-w-0">
                        <img
                          src={manga.coverImage}
                          alt={manga.title}
                          referrerPolicy="no-referrer"
                          className="w-12 h-16 rounded-lg object-cover shrink-0"
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="font-display font-bold text-white text-base truncate">
                              {manga.title}
                            </span>
                            <span className="text-[10px] font-semibold text-amber-300">
                              {manga.demographic}
                            </span>
                            <span className="text-[10px] font-semibold text-slate-300">
                              {manga.publicationStatus}
                            </span>
                            {manga.linkedAnimeSlug && (
                              <span className="text-[10px] font-semibold text-madder-300">
                                Linked Anime
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 truncate">
                            {manga.author} · {manga.genres.join(', ')} ·{' '}
                            {manga.chapters?.length || 0} chapters
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-4 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSelectedMangaForChapters(manga)}
                          className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-amber-300 hover:text-amber-200 cursor-pointer"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          <span>Chapters & Pages</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingManga(manga);
                            setIsCreatingManga(false);
                          }}
                          className="p-0 bg-transparent border-0 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
                        >
                          Edit
                        </button>
                        {confirmDeleteMangaId === manga.id ? (
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => handleDeleteManga(manga)}
                              className="p-0 bg-transparent border-0 text-xs font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMangaId(null)}
                              className="p-0 bg-transparent border-0 text-xs text-slate-300 hover:text-white cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteMangaId(manga.id)}
                            className="p-0 bg-transparent border-0 text-amber-400 hover:text-amber-300 cursor-pointer"
                            title="Delete Manga"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {/* TAB 3: GENRES */}
        {tab === 'genres' && (
          <section className="max-w-2xl space-y-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-bold text-white">Managed Genres</h2>
                <p className="text-xs text-slate-400">
                  Synced to Discover filters, Homepage genre tabs, and Anime Editors.
                </p>
              </div>
              <button
                type="button"
                disabled={savingGenres}
                onClick={handleResetGenres}
                className="p-0 bg-transparent border-0 text-xs text-slate-400 hover:text-white underline cursor-pointer"
              >
                Reset Defaults
              </button>
            </div>

            <form onSubmit={handleAddGenre} className="flex items-center gap-3">
              <input
                type="text"
                value={genreDraft}
                onChange={(e) => setGenreDraft(e.target.value)}
                placeholder="Add anime genre (e.g. Mecha)"
                className="flex-1 px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
              />
              <button
                type="submit"
                disabled={savingGenres || !genreDraft.trim()}
                className="p-0 bg-transparent border-0 disabled:opacity-50 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
              >
                Add
              </button>
            </form>

            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {editableGenres.map((genre) => (
                <span
                  key={genre}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-200"
                >
                  <span>{genre}</span>
                  <button
                    type="button"
                    disabled={savingGenres}
                    aria-label={`Remove genre ${genre}`}
                    onClick={() => void handleRemoveGenre(genre)}
                    className="p-0 bg-transparent border-0 text-slate-400 hover:text-amber-300 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </span>
              ))}
            </div>
          </section>
        )}

        {/* TAB 3: COMMUNITY REVIEWS MODERATION */}
        {tab === 'reviews' && (
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-0 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={reviewFilter}
                  onChange={(e) => setReviewFilter(e.target.value)}
                  placeholder="Search reviews by anime, member name, or text..."
                  className="w-full pl-6 pr-2 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                />
              </div>
              <span className="text-xs text-slate-400 font-mono">
                {filteredReviews.length} {filteredReviews.length === 1 ? 'review' : 'reviews'}
              </span>
            </div>

            {filteredReviews.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <p className="font-display text-lg font-semibold text-white">No community reviews found</p>
                <p className="text-sm text-slate-400">
                  Member reviews submitted on anime detail pages appear here for moderation.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {filteredReviews.map((review) => {
                  const animeTitle =
                    catalog.find((a) => a.id === review.animeId)?.title || review.animeId;
                  return (
                    <div
                      key={review.id}
                      className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-madder-300">{animeTitle}</span>
                          <span className="text-slate-500">·</span>
                          <span className="text-white font-medium">{review.authorName}</span>
                          <span className="inline-flex items-center gap-1 text-amber-300 font-mono">
                            <Star className="w-3 h-3 fill-current" />
                            {review.rating}/10
                          </span>
                        </div>
                        <h3 className="text-sm font-semibold text-white">{review.title}</h3>
                        <p className="text-xs text-slate-300 leading-relaxed">{review.body}</p>
                      </div>

                      <div className="shrink-0">
                        {confirmDeleteReviewId === review.id ? (
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteReviewById(review.id);
                                setConfirmDeleteReviewId(null);
                                notify('info', 'Removed community review.');
                              }}
                              className="p-0 bg-transparent border-0 text-xs font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                            >
                              Confirm Remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteReviewId(null)}
                              className="p-0 bg-transparent border-0 text-xs text-slate-300 hover:text-white cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteReviewId(review.id)}
                            className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-amber-400 hover:text-amber-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB: JAYSTARBLISS STUDIOS STUDENT VERIFICATION & PREMIUM APPLICATIONS */}
        {tab === 'students' && (
          <section className="space-y-10">
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
                  <Award className="w-5 h-5 text-emerald-400" />
                  <span>Jaystarbliss Studios Student Verification Requests</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Approve verified students of Jaystarbliss Studios to grant them the Verified
                  Student badge and unlimited daily anime episode viewing. You can also revoke a
                  badge at any time.
                </p>
              </div>

              {studentRequests.length === 0 ? (
                <div className="rounded-xl border border-emerald-400/15 bg-[#121B16] p-8 text-center">
                  <p className="text-sm text-slate-400">
                    No student verification requests submitted yet. You can also assign the Verified
                    Student badge directly to any member from the &ldquo;Users &amp; Roles&rdquo;
                    tab.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-white/[0.08]">
                  {studentRequests.map((req) => {
                    const isVerified = verifiedStudentUids.has(req.uid) || req.status === 'approved';
                    return (
                      <div
                        key={req.uid}
                        className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="text-sm font-bold text-white">{req.fullName}</span>
                            <span className="text-xs text-slate-400">({req.email})</span>
                            <span
                              className={`text-[11px] font-bold uppercase ${
                                isVerified
                                  ? 'text-emerald-400'
                                  : req.status === 'rejected'
                                  ? 'text-amber-400'
                                  : 'text-amber-400'
                              }`}
                            >
                              {isVerified
                                ? 'VERIFIED STUDENT (UNLIMITED)'
                                : req.status.toUpperCase()}
                            </span>
                          </div>
                          <p className="text-xs font-mono text-slate-300">
                            Student ID / Cohort: <strong className="text-white">{req.studentIdOrCohort}</strong>
                          </p>
                          {req.verificationNote && (
                            <p className="text-xs text-slate-400">Note: {req.verificationNote}</p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-4 shrink-0">
                          {!isVerified && (
                            <button
                              type="button"
                              onClick={async () => {
                                await reviewStudentVerificationByAdmin({
                                  targetUid: req.uid,
                                  targetEmail: req.email,
                                  targetDisplayName: req.displayName,
                                  fullName: req.fullName,
                                  studentIdOrCohort: req.studentIdOrCohort,
                                  verificationNote: req.verificationNote,
                                  status: 'approved',
                                  reviewedBy: firebaseUser.uid,
                                  reviewNote: 'Verified Jaystarbliss Studios Student.',
                                });
                                notify(
                                  'success',
                                  `Approved ${req.fullName} as a Verified Jaystarbliss Studios Student.`
                                );
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500 cursor-pointer border-0"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Approve &amp; Grant Badge</span>
                            </button>
                          )}

                          {req.status !== 'rejected' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await reviewStudentVerificationByAdmin({
                                  targetUid: req.uid,
                                  targetEmail: req.email,
                                  targetDisplayName: req.displayName,
                                  fullName: req.fullName,
                                  studentIdOrCohort: req.studentIdOrCohort,
                                  verificationNote: req.verificationNote,
                                  status: 'rejected',
                                  reviewedBy: firebaseUser.uid,
                                  reviewNote: 'Application not verified.',
                                });
                                notify(
                                  'info',
                                  isVerified
                                    ? `Revoked Verified Student badge from ${req.fullName}.`
                                    : `Rejected verification request for ${req.fullName}.`
                                );
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>{isVerified ? 'Revoke Student Badge' : 'Reject Request'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Premium Membership Applications Ledger */}
            <div className="space-y-4 border-t border-emerald-400/15 pt-8">
              <div>
                <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-amber-400" />
                  <span>Premium Membership Applications ({premiumApplications.length})</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Regional membership applications and Stripe checkout session logs (₦500 in Nigeria
                  and local currencies globally).
                </p>
              </div>

              {premiumApplications.length === 0 ? (
                <p className="text-xs text-slate-500">No premium membership applications logged yet.</p>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  {premiumApplications.map((app) => (
                    <div
                      key={app.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div>
                        <p className="text-sm font-semibold text-white">
                          {app.displayName} <span className="text-xs text-slate-400">({app.email})</span>
                        </p>
                        <p className="text-xs font-mono text-slate-300 mt-0.5">
                          Tier: {app.amountFormatted}/month · {app.currency} ({app.countryCode}) ·{' '}
                          {new Date(app.createdAt).toLocaleString()}
                        </p>
                        {app.note && <p className="text-xs text-slate-400 mt-0.5">Note: {app.note}</p>}
                      </div>
                      <span className="text-xs font-mono font-bold text-amber-400">
                        {app.paymentStatus.toUpperCase()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* TAB 4: USERS & OWNER LOCK */}
        {tab === 'users' && (
          <section className="space-y-6">
            <div className="rounded-xl border border-emerald-400/20 bg-[#0A0F0D] p-5 space-y-2">
              <div className="flex items-center gap-2 text-madder-300 text-xs font-bold uppercase tracking-wider">
                <Shield className="w-4 h-4" />
                <span>Single-Owner Admin Lock Active</span>
              </div>
              <h2 className="font-display text-lg font-bold text-white">
                Exclusive Studio Administrator: {ADMIN_EMAIL}
              </h2>
              <p className="text-xs text-slate-300 leading-relaxed max-w-2xl">
                Admin privileges are permanently locked to your verified owner account and only appear inside Google AI Studio. Installed Sora Two apps and shared web apps never display admin controls, and database security rules block admin actions from every other account.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-0 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search members by name, email, or UID..."
                  className="w-full pl-6 pr-2 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                />
              </div>
              <span className="text-xs text-slate-400 font-mono">
                {filteredUsers.length} registered {filteredUsers.length === 1 ? 'account' : 'accounts'}
              </span>
            </div>

            <div className="divide-y divide-white/[0.06]">
              {filteredUsers.map((user) => {
                const isPrimary = isPrimaryAdminEmail(user.email);
                const isSelf = user.uid === firebaseUser.uid;
                const isSuspended = user.accountStatus === 'suspended';
                const isVerifiedStudentUser = verifiedStudentUids.has(user.uid);

                return (
                  <div
                    key={user.uid}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-8 h-8 rounded-full bg-madder-600/25 text-madder-200 flex items-center justify-center text-xs font-bold shrink-0">
                        {(user.displayName || 'M').slice(0, 1).toUpperCase()}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-3">
                          <p className="text-sm font-semibold text-white truncate">
                            {user.displayName}
                          </p>
                          {isPrimary && (
                            <span className="text-[10px] font-semibold text-madder-300">
                              OWNER ADMIN
                            </span>
                          )}
                          {isVerifiedStudentUser && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400">
                              <Award className="w-3 h-3" />
                              VERIFIED JAYSTARBLISS STUDENT
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-semibold ${
                              isSuspended
                                ? 'text-amber-300'
                                : 'text-madder-300'
                            }`}
                          >
                            {isSuspended ? 'SUSPENDED' : 'ACTIVE'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 truncate">
                          {user.email} · {user.preferredQuality}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await assignOrRevokeVerifiedStudentBadgeByAdmin({
                            targetUid: user.uid,
                            targetEmail: user.email,
                            targetDisplayName: user.displayName,
                            grant: !isVerifiedStudentUser,
                            reviewedBy: firebaseUser.uid,
                          });
                          notify(
                            'success',
                            !isVerifiedStudentUser
                              ? `Assigned Verified Jaystarbliss Studios Student badge to ${user.displayName}.`
                              : `Revoked Verified Student badge from ${user.displayName}.`
                          );
                        }}
                        className={`inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium cursor-pointer ${
                          isVerifiedStudentUser
                            ? 'text-amber-300 hover:text-amber-200'
                            : 'text-emerald-400 hover:text-emerald-300'
                        }`}
                      >
                        <Award className="w-3.5 h-3.5" />
                        <span>
                          {isVerifiedStudentUser ? 'Revoke Student Badge' : 'Grant Student Badge'}
                        </span>
                      </button>

                      {!isPrimary && (
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={async () => {
                            await updateUserAccountStatus(
                              user.uid,
                              isSuspended ? 'active' : 'suspended'
                            );
                            notify(
                              'success',
                              `${user.displayName} marked ${isSuspended ? 'active' : 'suspended'}.`
                            );
                          }}
                          className={`inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium disabled:opacity-40 cursor-pointer ${
                            isSuspended
                              ? 'text-madder-300 hover:text-madder-200'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {isSuspended ? (
                            <>
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>Activate</span>
                            </>
                          ) : (
                            <>
                              <UserX className="w-3.5 h-3.5" />
                              <span>Suspend</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* TAB 5: LIVE CROSS-APP WEB SYNC */}
        {tab === 'sync' && (
          <section className="space-y-6">
            <div className="rounded-xl border border-emerald-400/20 bg-[#0A0F0D] p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-emerald-400/15 pb-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-300">
                    <Globe className="w-4 h-4" />
                    <span>Connected Web Sync Active</span>
                  </div>
                  <h2 className="font-display text-xl font-bold text-white mt-1">
                    Sync Google AI Studio With All Sora Two Apps
                  </h2>
                  <p className="text-xs text-slate-300 mt-1 max-w-2xl leading-relaxed">
                    Every anime edit, episode source, genre change, manga chapter, announcement, and deployed web update from Google AI Studio automatically syncs over the web to all installed Sora Two apps and shared web sessions.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={publishingSync}
                  onClick={async () => {
                    setPublishingSync(true);
                    try {
                      await broadcastSyncToApps();
                    } finally {
                      setPublishingSync(false);
                    }
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-4 h-4 ${publishingSync ? 'animate-spin' : ''}`} />
                  <span>{publishingSync ? 'Syncing...' : 'Sync All Sora Two Apps Now'}</span>
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="rounded-lg bg-[#050706] border border-emerald-400/15 p-3">
                  <p className="text-[11px] text-slate-400">Anime & Source Rev</p>
                  <p className="font-mono text-xl font-bold text-white mt-0.5 tabular-nums">
                    v{liveSyncState.catalogRevision}
                  </p>
                </div>
                <div className="rounded-lg bg-[#050706] border border-emerald-400/15 p-3">
                  <p className="text-[11px] text-slate-400">Manga Rev</p>
                  <p className="font-mono text-xl font-bold text-amber-300 mt-0.5 tabular-nums">
                    v{liveSyncState.mangaRevision}
                  </p>
                </div>
                <div className="rounded-lg bg-[#050706] border border-emerald-400/15 p-3">
                  <p className="text-[11px] text-slate-400">Genres & Settings Rev</p>
                  <p className="font-mono text-xl font-bold text-emerald-300 mt-0.5 tabular-nums">
                    v{liveSyncState.settingsRevision}
                  </p>
                </div>
                <div className="rounded-lg bg-[#050706] border border-emerald-400/15 p-3">
                  <p className="text-[11px] text-slate-400">Last Web Push</p>
                  <p className="font-mono text-xs font-semibold text-emerald-300 mt-1.5 truncate">
                    {liveSyncState.updatedAt
                      ? new Date(liveSyncState.updatedAt).toLocaleString()
                      : 'Ready'}
                  </p>
                </div>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setPublishingSync(true);
                  try {
                    await broadcastSyncToApps({
                      mainWebUrl: syncMainWebUrl,
                      announcementEnabled,
                      announcementTitle,
                      announcementMessage,
                    });
                  } finally {
                    setPublishingSync(false);
                  }
                }}
                className="space-y-4 pt-2"
              >
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-300">
                    Connected Sora Two Main Web URL
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="url"
                      value={syncMainWebUrl}
                      onChange={(e) => setSyncMainWebUrl(e.target.value)}
                      className="flex-1 rounded-lg bg-[#050706] border border-emerald-400/20 px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-madder-500"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(syncMainWebUrl).then(() => {
                          notify('success', 'Main Sora Two web link copied.');
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/20 bg-[#050706] hover:bg-emerald-900/30 px-3 py-2 text-xs font-medium text-slate-200 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy URL</span>
                    </button>
                  </div>
                </div>

                <div className="rounded-lg bg-[#050706] border border-emerald-400/15 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Megaphone className="w-4 h-4 text-madder-400" />
                      <span className="text-sm font-semibold text-white">
                        Live Broadcast Notice on Connected Sora Two Apps
                      </span>
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={announcementEnabled}
                        onChange={(e) => setAnnouncementEnabled(e.target.checked)}
                        className="accent-madder-500 w-4 h-4"
                      />
                      <span>Show Live Notice</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      maxLength={100}
                      value={announcementTitle}
                      onChange={(e) => setAnnouncementTitle(e.target.value)}
                      placeholder="Notice title (e.g. New Episodes Live)"
                      className="rounded-lg bg-[#0A0F0D] border border-emerald-400/20 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
                    />
                    <input
                      type="text"
                      maxLength={300}
                      value={announcementMessage}
                      onChange={(e) => setAnnouncementMessage(e.target.value)}
                      placeholder="Short update shown on connected Sora Two apps..."
                      className="rounded-lg bg-[#0A0F0D] border border-emerald-400/20 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={publishingSync}
                    className="inline-flex items-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-500/15 hover:bg-emerald-500/25 px-4 py-2 text-xs sm:text-sm font-semibold text-emerald-200 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>Save & Broadcast Notice</span>
                  </button>
                </div>
              </form>
            </div>
          </section>
        )}
      </div>

      <AniListImporterModal
        open={importerOpen}
        type={importerType}
        onClose={() => setImporterOpen(false)}
        onSelect={
          importerType === 'ANIME'
            ? handleAniListAnimeSelected
            : handleAniListMangaSelected
        }
      />
    </main>
  );
}
