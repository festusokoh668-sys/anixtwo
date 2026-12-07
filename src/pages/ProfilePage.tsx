import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  BookOpen,
  BookText,
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  Globe,
  HardDrive,
  Loader2,
  LogOut,
  Save,
  Share2,
  Shield,
  Star,
} from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { ShareAppModal } from '../components/ShareAppModal';
import { PRESET_AVATARS } from '../data/animeCatalog';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useManga } from '../context/MangaContext';
import { useNovel } from '../context/NovelContext';
import { useOffline } from '../context/OfflineContext';
import { calculateDeviceStorageBreakdown } from '../utils/offlineDownloadResumeLogic';
import { formatOfflineBytes } from '../utils/offlineManifestLogic';
import {
  submitPremiumApplicationToFirestore,
  submitStudentVerificationRequest,
  subscribeMyPremiumApplications,
  subscribeUserReviews,
} from '../lib/firestoreService';
import { isPrimaryAdminEmail } from '../lib/firebase';
import type {
  Anime,
  AnimeReview,
  PremiumApplicationEntry,
  VideoQuality,
} from '../types/anime';
import {
  formatDuration,
  getContinueWatchingItems,
  getPersonalizedRecommendations,
} from '../utils/catalogLogic';
import {
  resolvePremiumPricingForCountry,
  SUPPORTED_PRICING_COUNTRIES,
  type CountryPricingTier,
} from '../utils/dailyAllowanceLogic';
import { ContinueWatchingRail } from '../components/ContinueWatchingRail';
import { HorizontalRail } from '../components/HorizontalRail';

interface ProfilePageProps {
  onNavigate: (path: string) => void;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const size = 160;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  const minSide = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - minSide) / 2;
  const sy = (bitmap.height - minSide) / 2;
  ctx.drawImage(bitmap, sx, sy, minSide, minSide, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export function ProfilePage({ onNavigate }: ProfilePageProps) {
  const {
    firebaseUser,
    profile,
    loading,
    isAdmin,
    canAccessAdminConsole,
    isVerifiedStudent,
    studentVerificationStatus,
    studentVerificationRequest,
    updateAccountProfile,
    resetPassword,
    sendVerificationEmail,
    logout,
  } = useAuth();
  const {
    catalog,
    allKnownAnime,
    watchlist,
    watchHistory,
    notify,
    fetchOrGetAnimeBySlug,
  } = useLibrary();
  const {
    allKnownManga,
    mangaLibrary,
    readingProgress,
    readingHistory,
    fetchOrGetMangaBySlug,
  } = useManga();
  const { novelCatalog, novelProgress } = useNovel();
  const { storageSummary } = useOffline();
  const mangaMap = useMemo(() => new Map(allKnownManga.map((m) => [m.id, m])), [allKnownManga]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [bio, setBio] = useState(profile?.bio || '');
  const [photoURL, setPhotoURL] = useState(profile?.photoURL || '');
  const [preferredQuality, setPreferredQuality] = useState<VideoQuality>(
    profile?.preferredQuality || '1080p'
  );
  const [autoPlayNext, setAutoPlayNext] = useState(profile?.autoPlayNext ?? true);
  const [saving, setSaving] = useState(false);
  const [userReviews, setUserReviews] = useState<AnimeReview[]>([]);
  const [activeSection, setActiveSection] = useState<
    'overview' | 'membership' | 'history' | 'reviews' | 'settings'
  >(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('section') === 'membership' ? 'membership' : 'overview';
  });

  // Student Verification form state
  const [studentFullName, setStudentFullName] = useState('');
  const [studentIdOrCohort, setStudentIdOrCohort] = useState('');
  const [studentNote, setStudentNote] = useState('');
  const [submittingStudentReq, setSubmittingStudentReq] = useState(false);
  const [showStudentRequestForm, setShowStudentRequestForm] = useState(false);

  // Premium Membership & country-aware pricing state
  const [selectedCountry, setSelectedCountry] = useState<string>('NG');
  const [pricingTier, setPricingTier] = useState<CountryPricingTier>(() =>
    resolvePremiumPricingForCountry('NG')
  );
  const [stripeConfigured, setStripeConfigured] = useState(false);
  const [premiumNote, setPremiumNote] = useState('');
  const [submittingPremium, setSubmittingPremium] = useState(false);
  const [myPremiumApps, setMyPremiumApps] = useState<PremiumApplicationEntry[]>([]);
  const [shareModalOpen, setShareModalOpen] = useState(false);

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName);
      setBio(profile.bio);
      setPhotoURL(profile.photoURL);
      setPreferredQuality(profile.preferredQuality);
      setAutoPlayNext(profile.autoPlayNext);
    }
  }, [profile]);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = subscribeUserReviews(
      firebaseUser.uid,
      (items) => setUserReviews(items),
      () => {
        // Non-fatal fallback on transient offline/network errors
      }
    );
    return () => unsub();
  }, [firebaseUser]);

  useEffect(() => {
    if (studentVerificationRequest) {
      setStudentFullName(studentVerificationRequest.fullName || '');
      setStudentIdOrCohort(studentVerificationRequest.studentIdOrCohort || '');
      setStudentNote(studentVerificationRequest.verificationNote || '');
    } else if (profile?.displayName && !studentFullName) {
      setStudentFullName(profile.displayName);
    }
  }, [studentVerificationRequest, profile?.displayName]);

  useEffect(() => {
    if (!firebaseUser?.uid) {
      setMyPremiumApps([]);
      return;
    }
    const unsub = subscribeMyPremiumApplications(
      firebaseUser.uid,
      (items) => setMyPremiumApps(items),
      () => {}
    );
    return () => unsub();
  }, [firebaseUser?.uid]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/premium/pricing?country=${encodeURIComponent(selectedCountry)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            pricing?: CountryPricingTier;
            stripeConfigured?: boolean;
          } | null
        ) => {
          if (cancelled) return;
          if (data?.pricing) {
            setPricingTier(data.pricing);
          } else {
            setPricingTier(resolvePremiumPricingForCountry(selectedCountry));
          }
          setStripeConfigured(Boolean(data?.stripeConfigured));
        }
      )
      .catch(() => {
        if (!cancelled) {
          setPricingTier(resolvePremiumPricingForCountry(selectedCountry));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCountry]);

  const animeMap = useMemo(() => new Map(allKnownAnime.map((a) => [a.id, a])), [allKnownAnime]);

  const attemptedAnimeHydrationRef = React.useRef<Set<string>>(new Set());
  const attemptedMangaHydrationRef = React.useRef<Set<string>>(new Set());

  // Hydrate any external anime in watchHistory or watchlist so Continue Watching and Watch History always show every watched anime
  useEffect(() => {
    for (const h of watchHistory) {
      if (
        !animeMap.has(h.animeId) &&
        h.animeId.startsWith('anilist-') &&
        !attemptedAnimeHydrationRef.current.has(h.animeId)
      ) {
        attemptedAnimeHydrationRef.current.add(h.animeId);
        void fetchOrGetAnimeBySlug(h.animeId);
      }
    }
    for (const w of watchlist) {
      if (
        !animeMap.has(w.animeId) &&
        w.animeId.startsWith('anilist-') &&
        !attemptedAnimeHydrationRef.current.has(w.animeId)
      ) {
        attemptedAnimeHydrationRef.current.add(w.animeId);
        void fetchOrGetAnimeBySlug(w.animeId);
      }
    }
  }, [watchHistory, watchlist, animeMap, fetchOrGetAnimeBySlug]);

  // Hydrate any external manga in readingHistory or readingProgress
  useEffect(() => {
    for (const rh of readingHistory) {
      if (
        !mangaMap.has(rh.mangaId) &&
        rh.mangaId.startsWith('anilist-') &&
        !attemptedMangaHydrationRef.current.has(rh.mangaId)
      ) {
        attemptedMangaHydrationRef.current.add(rh.mangaId);
        void fetchOrGetMangaBySlug(rh.mangaId);
      }
    }
    for (const rp of readingProgress) {
      if (
        !mangaMap.has(rp.mangaId) &&
        rp.mangaId.startsWith('anilist-') &&
        !attemptedMangaHydrationRef.current.has(rp.mangaId)
      ) {
        attemptedMangaHydrationRef.current.add(rp.mangaId);
        void fetchOrGetMangaBySlug(rp.mangaId);
      }
    }
  }, [readingHistory, readingProgress, mangaMap, fetchOrGetMangaBySlug]);

  const continueWatching = useMemo(
    () => getContinueWatchingItems(watchHistory, allKnownAnime, { includeCompleted: true }),
    [watchHistory, allKnownAnime]
  );

  const continueReadingManga = useMemo(() => {
    const sorted = [...readingHistory].sort((a, b) => b.lastReadAt - a.lastReadAt);
    const seenManga = new Set<string>();
    const list: Array<{
      manga: NonNullable<ReturnType<typeof mangaMap.get>>;
      chapterId: string;
      chapterNumber: number;
      chapterTitle: string;
      lastPage: number;
      totalPages: number;
      completed: boolean;
      progressPercent: number;
    }> = [];

    for (const rh of sorted) {
      if (seenManga.has(rh.mangaId)) continue;
      const manga = mangaMap.get(rh.mangaId);
      if (!manga) continue;
      seenManga.add(rh.mangaId);
      const total = Math.max(1, rh.totalPages || 1);
      const pct = rh.completed
        ? 100
        : Math.min(100, Math.max(4, Math.round((rh.lastPage / total) * 100)));
      list.push({
        manga,
        chapterId: rh.chapterId,
        chapterNumber: rh.chapterNumber,
        chapterTitle: rh.chapterTitle,
        lastPage: rh.lastPage,
        totalPages: rh.totalPages,
        completed: rh.completed,
        progressPercent: pct,
      });
    }
    return list;
  }, [readingHistory, mangaMap]);

  const continueReadingNovels = useMemo(() => {
    const map = new Map(novelCatalog.map((n) => [n.id, n]));
    return Object.values(novelProgress)
      .sort((a, b) => b.lastReadAt - a.lastReadAt)
      .map((prog) => {
        const novel = map.get(prog.novelId);
        if (!novel) return null;
        return { novel, progress: prog };
      })
      .filter(
        (
          item
        ): item is {
          novel: (typeof novelCatalog)[number];
          progress: (typeof novelProgress)[string];
        } => item !== null
      );
  }, [novelCatalog, novelProgress]);

  const personalizedRecs = useMemo(
    () => getPersonalizedRecommendations(catalog, watchHistory, watchlist, 8),
    [catalog, watchHistory, watchlist]
  );

  const handleSubmitStudentVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) {
      onNavigate('/login');
      return;
    }
    setSubmittingStudentReq(true);
    try {
      await submitStudentVerificationRequest({
        uid: firebaseUser.uid,
        email: firebaseUser.email || '',
        displayName: profile?.displayName || firebaseUser.displayName || 'Member',
        fullName: studentFullName,
        studentIdOrCohort,
        verificationNote: studentNote,
      });
      notify(
        'success',
        'Jaystarbliss Studios Student Verification request submitted for admin review.'
      );
    } catch (err) {
      notify(
        'error',
        err instanceof Error ? err.message : 'Could not submit verification request.'
      );
    } finally {
      setSubmittingStudentReq(false);
    }
  };

  const handleInitiatePremiumApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) {
      onNavigate('/login');
      return;
    }
    setSubmittingPremium(true);
    try {
      const res = await fetch('/api/premium/create-checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: firebaseUser.uid,
          email: firebaseUser.email || '',
          displayName: profile?.displayName || firebaseUser.displayName || 'Member',
          countryCode: pricingTier.countryCode,
          note: premiumNote,
        }),
      });
      const json = (await res.json()) as {
        applicationId?: string;
        paymentStatus?: 'application_submitted' | 'checkout_pending';
        checkoutUrl?: string | null;
        stripeSessionId?: string;
        message?: string;
        error?: string;
      };

      if (!res.ok) {
        throw new Error(json.error || 'Could not process membership application.');
      }

      const appId = json.applicationId || `prem-${Date.now()}`;
      await submitPremiumApplicationToFirestore({
        id: appId,
        uid: firebaseUser.uid,
        email: firebaseUser.email || '',
        displayName: profile?.displayName || firebaseUser.displayName || 'Member',
        countryCode: pricingTier.countryCode,
        currency: pricingTier.currency,
        amountFormatted: pricingTier.amountFormatted,
        amountMinor: pricingTier.amountMinor,
        paymentProvider: 'stripe',
        paymentStatus: json.paymentStatus || 'application_submitted',
        stripeSessionId: json.stripeSessionId || '',
        note: premiumNote,
      });

      setPremiumNote('');
      notify(
        'success',
        json.message || 'Premium membership application recorded.'
      );

      if (json.checkoutUrl) {
        window.location.href = json.checkoutUrl;
      }
    } catch (err) {
      notify(
        'error',
        err instanceof Error ? err.message : 'Could not submit Premium application.'
      );
    } finally {
      setSubmittingPremium(false);
    }
  };

  if (!loading && !firebaseUser) {
    return (
      <main className="min-h-screen bg-[#04140E] pt-28 pb-24 px-4">
        <div className="max-w-lg mx-auto py-8 text-center space-y-6">
          <div className="space-y-3">
            <h1 className="font-display text-2xl font-bold text-white">Member Profile</h1>
            <p className="text-sm text-slate-400">
              Sign in to sync Continue Watching across devices, unlock personalized anime recommendations, manage your Watchlist, and customize your account.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-5 pt-1">
              <button
                type="button"
                onClick={() => onNavigate('/login')}
                className="px-5 py-2.5 rounded-lg bg-madder-600 hover:bg-madder-500 border-0 text-sm font-semibold text-white cursor-pointer transition-colors"
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/register')}
                className="px-5 py-2.5 rounded-lg border border-emerald-400/25 bg-[#082117] hover:bg-[#0C2E20] text-sm font-medium text-white cursor-pointer transition-colors"
              >
                Create Account
              </button>
            </div>
          </div>

          <section className="rounded-2xl border border-emerald-400/20 bg-[#082117] p-5 text-left flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <HardDrive className="w-5 h-5 text-emerald-400" />
              </span>
              <div className="min-w-0 space-y-0.5">
                <h2 className="font-display text-sm font-semibold text-white">Device Storage Remaining</h2>
                <p className="text-xs text-slate-300">
                  {(() => {
                    const ds = calculateDeviceStorageBreakdown(
                      storageSummary.browserQuotaBytes,
                      storageSummary.browserUsageBytes
                    );
                    if (ds.hasDeviceQuota && ds.availableBytes !== null) {
                      return (
                        <>
                          <span className="text-emerald-300 font-semibold">
                            {formatOfflineBytes(ds.availableBytes)} available
                          </span>{' '}
                          ({formatOfflineBytes(storageSummary.totalOfflineBytes)} saved in Sora)
                        </>
                      );
                    }
                    return (
                      <>
                        Sora local library: <span className="text-emerald-300 font-semibold">{formatOfflineBytes(storageSummary.totalOfflineBytes)}</span>
                      </>
                    );
                  })()}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/downloads')}
              className="px-3 py-2 rounded-lg border border-emerald-400/25 bg-[#0C2E20] hover:bg-[#113D2B] text-xs font-semibold text-emerald-200 hover:text-white transition-colors shrink-0 cursor-pointer"
            >
              Downloads
            </button>
          </section>

          <section className="rounded-2xl border border-emerald-400/20 bg-[#082117] p-5 text-left flex items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <h2 className="font-display text-base font-semibold text-white">Share Sora</h2>
              <p className="text-xs text-slate-400">
                Invite friends to stream anime, read manga, and explore novels on Sora.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShareModalOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-madder-600 hover:bg-madder-500 px-4 py-2.5 text-xs font-semibold text-white shrink-0 border-0 cursor-pointer transition-colors"
            >
              <Share2 className="w-4 h-4" />
              <span>Share App</span>
            </button>
          </section>
        </div>

        <ShareAppModal
          open={shareModalOpen}
          onClose={() => setShareModalOpen(false)}
          onCopied={() => notify('success', 'Sora link copied to clipboard.')}
        />
      </main>
    );
  }

  const favorites = watchlist.filter((w) => w.isFavorite);
  const completedAnime = watchlist.filter((w) => w.status === 'completed');
  const watchingAnime = watchlist.filter((w) => w.status === 'watching');
  const completedEpisodesCount = watchHistory.filter((h) => h.completed).length;
  const totalSecondsWatched = watchHistory.reduce((acc, h) => acc + h.positionSeconds, 0);
  const totalMinutesWatched = Math.round(totalSecondsWatched / 60);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setPhotoURL(dataUrl);
      await updateAccountProfile({ photoURL: dataUrl });
      notify('success', 'Profile picture updated.');
    } catch {
      notify('error', 'Could not process image file.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      notify('error', 'Display name cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      await updateAccountProfile({
        displayName: displayName.trim(),
        bio: bio.trim(),
        photoURL,
        preferredQuality,
        autoPlayNext,
      });
      notify('success', 'Profile & settings saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenDetails = (anime: Anime) => onNavigate(`/anime/${anime.slug}`);
  const handleQuickPlay = (anime: Anime) => {
    const ep = anime.seasons[0]?.episodes[0];
    onNavigate(ep ? `/watch/${anime.slug}/${ep.id}` : `/anime/${anime.slug}`);
  };

  return (
    <main className="min-h-screen bg-[#04140E] pt-20 sm:pt-24 pb-20 lg:pb-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-8">
        {/* Profile Header */}
        <section className="py-4 border-b border-emerald-400/15 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="flex items-center gap-5">
            <div className="relative">
              {photoURL ? (
                <img
                  src={photoURL}
                  alt={profile?.displayName || 'User avatar'}
                  referrerPolicy="no-referrer"
                  className="w-20 h-20 rounded-2xl object-cover"
                />
              ) : (
                <div className="w-20 h-20 rounded-2xl bg-madder-600/25 flex items-center justify-center font-display text-2xl font-bold text-madder-200">
                  {(profile?.displayName || 'M').slice(0, 1).toUpperCase()}
                </div>
              )}
              <button
                type="button"
                aria-label="Upload profile picture"
                onClick={() => fileInputRef.current?.click()}
                className="absolute -bottom-1 -right-1 p-1 bg-transparent border-0 text-madder-400 hover:text-madder-300 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] cursor-pointer"
              >
                <Camera className="w-4 h-4" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarUpload}
                className="hidden"
              />
            </div>

            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
                  {profile?.displayName || 'Sora Member'}
                </h1>
                {isVerifiedStudent && (
                  <span
                    title="Verified Jaystarbliss Studios Student · Unlimited Access"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-xs font-bold text-emerald-300"
                  >
                    <BrandLogo size={16} variant="mark" />
                    <span>Student</span>
                  </span>
                )}
                {canAccessAdminConsole && (
                  <span className="text-[11px] font-semibold text-madder-400">
                    Administrator · Unlimited Episodes
                  </span>
                )}
                {!canAccessAdminConsole && !isVerifiedStudent && studentVerificationStatus === 'pending' && (
                  <span className="text-[11px] font-semibold text-amber-400">
                    Student Access Pending
                  </span>
                )}
                {!canAccessAdminConsole && !isVerifiedStudent && studentVerificationStatus !== 'pending' && (
                  <span className="text-[11px] font-medium text-slate-400">
                    Sora Member
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-slate-400">
                {firebaseUser?.email} · Member since{' '}
                <span className="font-mono">
                  {new Date(profile?.createdAt || Date.now()).toLocaleDateString()}
                </span>
              </p>
              {profile?.bio && <p className="text-sm text-slate-300 pt-1 max-w-xl">{profile.bio}</p>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <button
              type="button"
              onClick={() => setShareModalOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-400/25 bg-[#082117] hover:bg-[#0C2E20] px-3.5 py-2 text-xs sm:text-sm font-semibold text-emerald-200 hover:text-white transition-colors cursor-pointer"
            >
              <Share2 className="w-4 h-4 text-madder-400" />
              <span>Share App</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('membership')}
              className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-xs sm:text-sm font-semibold text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer"
            >
              <BrandLogo size={18} variant="mark" />
              <span>
                {isVerifiedStudent ? 'Student Premium Active' : 'Become a Premium Member'}
              </span>
            </button>
            {firebaseUser && isPrimaryAdminEmail(firebaseUser.email) && !firebaseUser.emailVerified && canAccessAdminConsole && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await sendVerificationEmail();
                    notify('success', 'Verification email sent. Verify your email or sign in with Google to activate admin access.');
                  } catch (err) {
                    notify('error', err instanceof Error ? err.message : 'Could not send verification email.');
                  }
                }}
                className="p-0 bg-transparent border-0 text-xs font-semibold text-amber-300 hover:text-amber-200 transition-colors cursor-pointer"
              >
                Verify Email for Admin Access
              </button>
            )}
            {canAccessAdminConsole && (
              <button
                type="button"
                onClick={() => onNavigate('/admin')}
                className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
              >
                <Shield className="w-4 h-4" />
                <span>Admin Dashboard</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                await logout();
                onNavigate('/');
              }}
              className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-medium text-slate-200 hover:text-amber-300 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </section>

        {/* Device Storage & Share Cards */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section className="rounded-2xl border border-emerald-500/25 bg-[#072118]/85 p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <HardDrive className="w-5 h-5 text-emerald-400" />
              </span>
              <div className="min-w-0 space-y-0.5">
                <h2 className="font-display text-base font-bold text-white">Device Storage Remaining</h2>
                <p className="text-xs text-slate-300">
                  {(() => {
                    const ds = calculateDeviceStorageBreakdown(
                      storageSummary.browserQuotaBytes,
                      storageSummary.browserUsageBytes
                    );
                    if (ds.hasDeviceQuota && ds.availableBytes !== null) {
                      return (
                        <>
                          <span className="text-emerald-300 font-semibold">
                            {formatOfflineBytes(ds.availableBytes)} available
                          </span>{' '}
                          ({formatOfflineBytes(storageSummary.browserUsageBytes || 0)} used ·{' '}
                          {formatOfflineBytes(storageSummary.totalOfflineBytes)} in Sora)
                        </>
                      );
                    }
                    return (
                      <>
                        Sora offline storage used:{' '}
                        <span className="text-emerald-300 font-semibold">
                          {formatOfflineBytes(storageSummary.totalOfflineBytes)}
                        </span>
                      </>
                    );
                  })()}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/downloads')}
              className="px-3.5 py-2 rounded-xl border border-emerald-400/25 bg-[#0C2E20] hover:bg-[#113D2B] text-xs font-semibold text-emerald-200 hover:text-white shrink-0 transition-colors cursor-pointer"
            >
              Downloads
            </button>
          </section>

          <section className="rounded-2xl border border-emerald-400/20 bg-[#082117] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <BrandLogo size={38} />
              <div className="min-w-0">
                <h2 className="font-display text-base font-bold text-white">Share Sora with Friends</h2>
                <p className="text-xs text-slate-400">
                  Send the official Sora link via WhatsApp, Telegram, X, Facebook, Messages, or copy it directly.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShareModalOpen(true)}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-madder-600 hover:bg-madder-500 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white shrink-0 border-0 cursor-pointer transition-colors"
            >
              <Share2 className="w-4 h-4" />
              <span>Share App</span>
            </button>
          </section>
        </div>

        {/* Continue Watching Rail */}
        <ContinueWatchingRail
          items={continueWatching}
          onResume={(slug, episodeId) => onNavigate(`/watch/${slug}/${episodeId}`)}
          onViewAll={() => setActiveSection('history')}
        />

        {/* Continue Reading Manga Rail */}
        {continueReadingManga.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-end justify-between gap-4">
              <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-white">
                Continue Reading Manga
              </h2>
              <button
                type="button"
                onClick={() => setActiveSection('history')}
                className="text-xs sm:text-sm font-medium text-madder-400 hover:text-madder-300 whitespace-nowrap cursor-pointer bg-transparent border-0 p-0"
              >
                View All
              </button>
            </div>

            <div className="flex items-stretch gap-3 sm:gap-4 overflow-x-auto scrollbar-hide pb-2">
              {continueReadingManga.map((item) => (
                <article
                  key={`${item.manga.id}-${item.chapterId}`}
                  className="group w-[205px] sm:w-[280px] shrink-0"
                >
                  <div className="relative aspect-video rounded-xl bg-[#0C2E20] overflow-hidden border border-emerald-400/15 group-hover:border-madder-500/55 transition-colors">
                    <img
                      src={item.manga.bannerImage || item.manga.coverImage}
                      alt={`${item.manga.title} Chapter ${item.chapterNumber}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent" />

                    <img
                      src={item.manga.coverImage}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="absolute bottom-2.5 left-2.5 w-8 h-11 rounded object-cover border border-white/20 shadow-md"
                    />

                    <button
                      type="button"
                      aria-label={`Continue reading ${item.manga.title} Chapter ${item.chapterNumber}`}
                      onClick={() => onNavigate(`/read/${item.manga.slug}/${item.chapterId}`)}
                      className="absolute inset-0 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500 bg-transparent border-0"
                    />

                    <span className="pointer-events-none absolute bottom-2 right-2.5 text-[11px] font-mono tabular-nums text-slate-100 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                      {item.completed
                        ? 'Finished'
                        : `Page ${item.lastPage}/${Math.max(1, item.totalPages)}`}
                    </span>

                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/15">
                      <div
                        className="h-full bg-madder-500"
                        style={{ width: `${item.progressPercent}%` }}
                      />
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => onNavigate(`/read/${item.manga.slug}/${item.chapterId}`)}
                      className="min-w-0 text-left w-full cursor-pointer p-0 bg-transparent border-0"
                    >
                      <p className="font-display text-sm font-semibold text-white hover:text-madder-300 transition-colors truncate">
                        {item.manga.title}
                      </p>
                      <p className="text-xs text-slate-400 truncate mt-0.5">
                        Ch. {item.chapterNumber} · {item.chapterTitle}
                      </p>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* Continue Reading Novels Rail */}
        {continueReadingNovels.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-end justify-between gap-4">
              <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-white">
                Continue Reading Novels
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('/novels')}
                className="text-xs sm:text-sm font-medium text-madder-400 hover:text-madder-300 whitespace-nowrap cursor-pointer bg-transparent border-0 p-0"
              >
                Browse Novels
              </button>
            </div>

            <div className="flex items-stretch gap-3 sm:gap-4 overflow-x-auto scrollbar-hide pb-2">
              {continueReadingNovels.map(({ novel, progress }) => (
                <article
                  key={`${novel.id}-${progress.chapterId}`}
                  className="group w-[220px] sm:w-[290px] shrink-0"
                >
                  <div className="relative aspect-video rounded-xl bg-[#0C2E20] overflow-hidden border border-emerald-400/15 group-hover:border-madder-500/55 transition-colors">
                    <img
                      src={novel.bannerUrl || novel.coverUrl}
                      alt={`${novel.title} Chapter ${progress.chapterNumber}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent" />

                    <img
                      src={novel.coverUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="absolute bottom-2.5 left-2.5 w-8 h-11 rounded object-cover border border-white/20 shadow-md"
                    />

                    <button
                      type="button"
                      aria-label={`Continue reading ${novel.title} Chapter ${progress.chapterNumber}`}
                      onClick={() => onNavigate(`/read-novel/${novel.slug}/${progress.chapterId}`)}
                      className="absolute inset-0 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500 bg-transparent border-0"
                    />

                    <span className="pointer-events-none absolute bottom-2 right-2.5 text-[11px] font-mono tabular-nums text-slate-100 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                      {progress.scrollPercentage}% read
                    </span>

                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/15">
                      <div
                        className="h-full bg-madder-500"
                        style={{ width: `${Math.max(8, progress.scrollPercentage)}%` }}
                      />
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => onNavigate(`/read-novel/${novel.slug}/${progress.chapterId}`)}
                      className="min-w-0 text-left w-full cursor-pointer p-0 bg-transparent border-0"
                    >
                      <p className="font-display text-sm font-semibold text-white hover:text-madder-300 transition-colors truncate">
                        {novel.title}
                      </p>
                      <p className="text-xs text-slate-400 truncate mt-0.5">
                        Ch. {progress.chapterNumber} · {progress.chapterTitle}
                      </p>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* Viewing Statistics Row */}
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-6" aria-label="Viewing statistics">
          <div className="py-2">
            <p className="text-xs text-slate-400">Episodes Completed</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {completedEpisodesCount}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Minutes Streamed</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {totalMinutesWatched}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Completed Series</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {completedAnime.length}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Manga In Library</p>
            <p className="font-display text-3xl font-bold text-madder-300 mt-1 tabular-nums">
              {mangaLibrary.length}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Written Reviews</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {userReviews.length}
            </p>
          </div>
        </section>

        {/* Section Tabs */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2" role="tablist">
          {(
            [
              { id: 'overview', label: 'My List Overview' },
              { id: 'membership', label: 'Become a Premium Member' },
              { id: 'history', label: 'Watch History' },
              { id: 'reviews', label: 'Personal Reviews' },
              { id: 'settings', label: 'Account Settings' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeSection === t.id}
              onClick={() => setActiveSection(t.id)}
              className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-sm font-medium transition-colors cursor-pointer ${
                activeSection === t.id
                  ? 'border-madder-500 text-madder-400 font-semibold'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeSection === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {[
              { title: 'Favourite Anime', entries: favorites },
              { title: 'Currently Watching', entries: watchingAnime },
              { title: 'Completed Anime', entries: completedAnime },
            ].map((group) => (
              <section
                key={group.title}
                className="space-y-4"
              >
                <div className="flex items-center justify-between border-b border-emerald-400/15 pb-3">
                  <h2 className="font-display text-lg font-semibold text-white">{group.title}</h2>
                  <span className="text-xs font-mono text-slate-400 tabular-nums">
                    {group.entries.length}
                  </span>
                </div>
                {group.entries.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4">No titles in this group yet.</p>
                ) : (
                  <div className="divide-y divide-white/[0.06]">
                    {group.entries.map((entry) => {
                      const anime = animeMap.get(entry.animeId);
                      if (!anime) return null;
                      return (
                        <button
                          key={anime.id}
                          type="button"
                          onClick={() => onNavigate(`/anime/${anime.slug}`)}
                          className="w-full flex items-center gap-3 py-2.5 bg-transparent border-0 hover:text-madder-300 text-left transition-colors cursor-pointer"
                        >
                          <img
                            src={anime.posterImage}
                            alt={anime.title}
                            referrerPolicy="no-referrer"
                            className="w-11 h-15 rounded-md object-cover shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-white truncate">{anime.title}</p>
                            <p className="text-xs text-slate-400 font-mono">
                              {anime.releaseYear} · {anime.communityRating.toFixed(1)} ★
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}

        {activeSection === 'membership' && (
          <div className="max-w-2xl space-y-6">
            {/* Primary Card: Become a Premium Member */}
            <section className="rounded-2xl border border-emerald-400/15 bg-[#082117] p-6 sm:p-7 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <BrandLogo size={38} />
                  <div>
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-400">
                      Sora Premium
                    </span>
                    <h2 className="mt-0.5 font-display text-xl sm:text-2xl font-bold text-white">
                      Become a Premium Member
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-400">
                      Unlock unlimited daily anime streaming with localized pricing for your region.
                    </p>
                  </div>
                </div>

                {/* Country / Region Currency Selector */}
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-slate-400" />
                  <select
                    value={selectedCountry}
                    onChange={(e) => setSelectedCountry(e.target.value)}
                    aria-label="Select billing country for local currency pricing"
                    className="rounded-xl border border-emerald-400/20 bg-[#0C2E20] px-3 py-1.5 text-xs font-semibold text-white focus:border-madder-500 focus:outline-none"
                  >
                    {SUPPORTED_PRICING_COUNTRIES.map((c) => (
                      <option key={c.countryCode} value={c.countryCode}>
                        {c.countryName} ({c.currency})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Dynamic Regional Price Box */}
              <div className="rounded-xl border border-emerald-500/35 bg-[#0C2E20]/90 p-5">
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                      {pricingTier.countryName} Monthly Plan
                    </p>
                    <p className="mt-1 font-display text-3xl sm:text-4xl font-extrabold text-white">
                      {pricingTier.amountFormatted}
                      <span className="ml-1.5 text-xs font-normal text-slate-400">
                        / {pricingTier.intervalLabel} ({pricingTier.currency})
                      </span>
                    </p>
                  </div>
                  <BrandLogo size={32} variant="mark" />
                </div>

                <ul className="mt-4 space-y-1.5 text-xs text-slate-300">
                  <li>· Unlimited anime streaming with priority member support</li>
                  <li>· Full 1080p, 720p, 480p, 360p, 240p &amp; Auto adaptive video quality</li>
                  <li>· Synchronized Watch Parties, Manga Reader &amp; Novels Library</li>
                </ul>
              </div>

              <form onSubmit={handleInitiatePremiumApplication} className="space-y-4">
                <div>
                  <label
                    htmlFor="premium-note"
                    className="block text-xs font-semibold text-slate-300 mb-1.5"
                  >
                    Membership Note (Optional)
                  </label>
                  <input
                    id="premium-note"
                    type="text"
                    value={premiumNote}
                    onChange={(e) => setPremiumNote(e.target.value)}
                    placeholder="Billing preference or account note..."
                    className="w-full rounded-xl border border-emerald-400/20 bg-[#082117] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-madder-500 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submittingPremium}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#047857] via-[#059669] to-[#10B981] px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-emerald-500/25 transition-all hover:brightness-110 disabled:opacity-50 cursor-pointer border-0"
                >
                  {submittingPremium ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CreditCard className="w-4 h-4" />
                  )}
                  <span>
                    {stripeConfigured
                      ? `Pay ${pricingTier.amountFormatted} with Stripe`
                      : `Become a Premium Member (${pricingTier.amountFormatted}/mo)`}
                  </span>
                </button>
              </form>

              {myPremiumApps.length > 0 && (
                <div className="border-t border-emerald-400/15 pt-4 space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Your Recent Premium Applications
                  </p>
                  {myPremiumApps.slice(0, 3).map((app) => (
                    <div
                      key={app.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-emerald-400/15 bg-[#082117] px-3.5 py-2.5 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-white">
                          {app.amountFormatted}/month ({app.currency} · {app.countryCode})
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {new Date(app.createdAt).toLocaleDateString()} · Provider: Stripe
                        </p>
                      </div>
                      <span className="font-mono text-[11px] font-semibold text-amber-400">
                        {app.paymentStatus === 'checkout_pending'
                          ? 'Checkout Initialized'
                          : 'Application Recorded'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Subtle Student Free Access Subtitle at the end of the Premium card */}
              <div className="border-t border-emerald-400/15 pt-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <BrandLogo size={18} variant="mark" />
                  <span>
                    Are you a student of <strong className="text-white">Jaystarbliss Studios</strong>? Get Premium for free.
                  </span>
                </div>
                {isVerifiedStudent ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-400">
                    <CheckCircle2 className="w-4 h-4" />
                    Student Badge Active
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowStudentRequestForm((prev) => !prev)}
                    className="p-0 bg-transparent border-0 text-xs font-bold text-emerald-400 hover:text-emerald-300 underline underline-offset-4 cursor-pointer"
                  >
                    {showStudentRequestForm ? 'Hide request form' : 'Only request access'}
                  </button>
                )}
              </div>
            </section>

            {/* Expandable Student Access Request Panel */}
            {(showStudentRequestForm ||
              isVerifiedStudent ||
              studentVerificationStatus === 'pending' ||
              studentVerificationStatus === 'rejected') && (
              <section className="rounded-2xl border border-emerald-400/15 bg-[#082117] p-6 space-y-5">
                <div className="flex items-center gap-3">
                  <BrandLogo size={28} variant="mark" />
                  <div>
                    <h3 className="font-display text-lg font-bold text-white">
                      Jaystarbliss Studios Student Access
                    </h3>
                    <p className="text-xs text-slate-400">
                      Verified students receive the Sora Student badge attached to their account and free unlimited access.
                    </p>
                  </div>
                </div>

                {/* Status Banner */}
                <div className="rounded-xl border border-emerald-400/15 bg-[#0C2E20] p-4">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Student Access Status
                  </p>
                  {isVerifiedStudent ? (
                    <div className="mt-2 space-y-1">
                      <p className="inline-flex items-center gap-2 text-sm font-bold text-emerald-400">
                        <BrandLogo size={16} variant="mark" />
                        Verified Student Badge Active (Unlimited Daily Episodes)
                      </p>
                      <p className="text-xs text-slate-400">
                        Your Sora Student badge is attached to your account. Enjoy free unlimited streaming.
                      </p>
                    </div>
                  ) : studentVerificationStatus === 'pending' ? (
                    <div className="mt-2 space-y-1">
                      <p className="inline-flex items-center gap-2 text-sm font-bold text-amber-400">
                        <Clock className="w-4 h-4" />
                        Access Request Pending Admin Review
                      </p>
                      <p className="text-xs text-slate-400">
                        Your account remains active with full standard Sora access while an administrator reviews your request.
                      </p>
                    </div>
                  ) : studentVerificationStatus === 'rejected' ? (
                    <div className="mt-2 space-y-1">
                      <p className="text-sm font-bold text-amber-400">
                        Previous Access Request Not Approved
                      </p>
                      {studentVerificationRequest?.reviewNote && (
                        <p className="text-xs text-slate-300">
                          Admin Note: {studentVerificationRequest.reviewNote}
                        </p>
                      )}
                      <p className="text-xs text-slate-400">
                        You may update your student details below and resubmit for review.
                      </p>
                    </div>
                  ) : (
                    <p className="mt-1.5 text-xs text-slate-300">
                      Submit your student details below to request free Premium access and your Sora Student badge.
                    </p>
                  )}
                </div>

                {!isVerifiedStudent && (
                  <form onSubmit={handleSubmitStudentVerification} className="space-y-4">
                    <div>
                      <label
                        htmlFor="student-full-name"
                        className="block text-xs font-semibold text-slate-300 mb-1.5"
                      >
                        Full Name (as registered with Jaystarbliss Studios)
                      </label>
                      <input
                        id="student-full-name"
                        type="text"
                        required
                        value={studentFullName}
                        onChange={(e) => setStudentFullName(e.target.value)}
                        placeholder="e.g. Chinedu Okafor"
                        className="w-full rounded-xl border border-emerald-400/20 bg-[#082117] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-madder-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="student-cohort-id"
                        className="block text-xs font-semibold text-slate-300 mb-1.5"
                      >
                        Student ID, Cohort, or Registered Student Email
                      </label>
                      <input
                        id="student-cohort-id"
                        type="text"
                        required
                        value={studentIdOrCohort}
                        onChange={(e) => setStudentIdOrCohort(e.target.value)}
                        placeholder="e.g. JSB-2026-SWE-042 or student email"
                        className="w-full rounded-xl border border-emerald-400/20 bg-[#082117] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-madder-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="student-note"
                        className="block text-xs font-semibold text-slate-300 mb-1.5"
                      >
                        Verification Note (Optional)
                      </label>
                      <textarea
                        id="student-note"
                        rows={2}
                        value={studentNote}
                        onChange={(e) => setStudentNote(e.target.value)}
                        placeholder="Program track, instructor name, or cohort details..."
                        className="w-full rounded-xl border border-emerald-400/20 bg-[#082117] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-madder-500 focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submittingStudentReq}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-white/10 hover:bg-white/15 border border-emerald-400/20 px-5 py-3 text-sm font-bold text-white transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {submittingStudentReq ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <BrandLogo size={16} variant="mark" />
                      )}
                      <span>
                        {studentVerificationStatus === 'pending'
                          ? 'Update Student Access Request'
                          : 'Request Free Student Access'}
                      </span>
                    </button>
                  </form>
                )}
              </section>
            )}
          </div>
        )}

        {activeSection === 'history' && (
          <div className="space-y-8">
            <section className="space-y-4">
              <h2 className="font-display text-xl font-semibold text-white">Watch History</h2>
            {watchHistory.length === 0 ? (
              <p className="text-sm text-slate-400 py-6">No episodes watched yet.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {[...watchHistory]
                  .sort((a, b) => b.lastWatchedAt - a.lastWatchedAt)
                  .map((h) => {
                    const anime = animeMap.get(h.animeId);
                    if (!anime) return null;
                    return (
                      <div
                        key={`${h.animeId}-${h.episodeId}`}
                        className="py-3.5 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onNavigate(`/watch/${anime.slug}/${h.episodeId}`)}
                            className="p-0 bg-transparent border-0 text-sm font-semibold text-white hover:text-madder-300 truncate block text-left cursor-pointer"
                          >
                            {anime.title} — Ep. {h.episodeNumber}: {h.episodeTitle}
                          </button>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                            {formatDuration(h.positionSeconds)} / {formatDuration(h.durationSeconds)}{' '}
                            · {new Date(h.lastWatchedAt).toLocaleString()}
                          </p>
                        </div>
                        {h.completed ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-madder-400 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Completed</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onNavigate(`/watch/${anime.slug}/${h.episodeId}`)}
                            className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 shrink-0 cursor-pointer"
                          >
                            Resume
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </section>

          {/* Manga Reading History Section */}
          <section className="space-y-4">
            <h2 className="font-display text-xl font-semibold text-white flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-madder-400" />
              <span>Manga Reading History</span>
            </h2>
            {readingHistory.length === 0 ? (
              <p className="text-sm text-slate-400 py-6">No manga chapters read yet.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {[...readingHistory]
                  .sort((a, b) => b.lastReadAt - a.lastReadAt)
                  .map((rh) => {
                    const manga = mangaMap.get(rh.mangaId);
                    if (!manga) return null;
                    return (
                      <div
                        key={`${rh.mangaId}-${rh.chapterId}`}
                        className="py-3.5 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onNavigate(`/read/${manga.slug}/${rh.chapterId}`)}
                            className="p-0 bg-transparent border-0 text-sm font-semibold text-white hover:text-madder-300 truncate block text-left cursor-pointer"
                          >
                            {manga.title} — Ch. {rh.chapterNumber}: {rh.chapterTitle}
                          </button>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                            Page {rh.lastPage} / {rh.totalPages} · {new Date(rh.lastReadAt).toLocaleString()}
                          </p>
                        </div>
                        {rh.completed ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-madder-400 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Finished</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onNavigate(`/read/${manga.slug}/${rh.chapterId}`)}
                            className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 shrink-0 cursor-pointer"
                          >
                            Continue
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </section>
        </div>
        )}

        {activeSection === 'reviews' && (
          <section className="space-y-4">
            <h2 className="font-display text-xl font-semibold text-white">Your Personal Reviews</h2>
            {userReviews.length === 0 ? (
              <p className="text-sm text-slate-400 py-6">
                You have not written any anime reviews yet.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {userReviews.map((rev) => {
                  const anime = animeMap.get(rev.animeId);
                  return (
                    <article
                      key={rev.id}
                      className="py-4 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => anime && onNavigate(`/anime/${anime.slug}`)}
                          className="p-0 bg-transparent border-0 font-display text-base font-semibold text-white hover:text-madder-300 cursor-pointer"
                        >
                          {anime?.title || rev.animeId}
                        </button>
                        <span className="inline-flex items-center gap-1 text-xs font-mono text-amber-300">
                          <Star className="w-3.5 h-3.5 fill-current" />
                          {rev.rating}/10
                        </span>
                      </div>
                      <p className="text-sm font-medium text-slate-200">{rev.title}</p>
                      <p className="text-xs text-slate-400 leading-relaxed">{rev.body}</p>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {activeSection === 'settings' && (
          <section className="max-w-2xl space-y-6">
            <h2 className="font-display text-xl font-semibold text-white">
              Edit Profile &amp; Account Settings
            </h2>

            {/* Device Storage Remaining Card */}
            <div className="rounded-xl border border-emerald-500/25 bg-[#072118]/80 p-4 flex items-center gap-3">
              <span className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <HardDrive className="w-4 h-4 text-emerald-400" />
              </span>
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-white">Device Storage Remaining</h3>
                <p className="text-xs text-slate-300">
                  {storageSummary.browserQuotaBytes !== null && storageSummary.browserUsageBytes !== null ? (
                    <>
                      <span className="text-emerald-300 font-semibold">
                        {formatOfflineBytes(Math.max(0, storageSummary.browserQuotaBytes - storageSummary.browserUsageBytes))} available
                      </span>{' '}
                      ({formatOfflineBytes(storageSummary.browserUsageBytes)} used of {formatOfflineBytes(storageSummary.browserQuotaBytes)} device quota)
                    </>
                  ) : (
                    <>
                      Sora local library: <span className="text-emerald-300 font-semibold">{formatOfflineBytes(storageSummary.totalOfflineBytes)}</span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveSettings} className="space-y-5">
              <div>
                <label htmlFor="prof-name" className="block text-xs text-slate-400 mb-1.5">
                  Display Name
                </label>
                <input
                  id="prof-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                />
              </div>

              <div>
                <label htmlFor="prof-bio" className="block text-xs text-slate-400 mb-1.5">
                  Bio (optional)
                </label>
                <textarea
                  id="prof-bio"
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Favorite genres, studios, or current seasonal watch..."
                  className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500"
                />
              </div>

              <div className="space-y-2">
                <span className="block text-xs text-slate-400">
                  Choose an Anime Avatar or Upload Custom Photo
                </span>
                <div className="flex flex-wrap items-center gap-4">
                  {PRESET_AVATARS.map((url, idx) => (
                    <button
                      key={url}
                      type="button"
                      aria-label={`Select preset avatar ${idx + 1}`}
                      onClick={() => setPhotoURL(url)}
                      className={`w-12 h-12 rounded-xl overflow-hidden border-2 transition-all cursor-pointer ${
                        photoURL === url ? 'border-madder-500 scale-105' : 'border-transparent'
                      }`}
                    >
                      <img
                        src={url}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="p-0 bg-transparent border-0 text-xs font-medium text-madder-400 hover:text-madder-300 cursor-pointer"
                  >
                    Upload Photo
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <div>
                  <label htmlFor="prof-quality" className="block text-xs text-slate-400 mb-1.5">
                    Default Streaming Quality
                  </label>
                  <select
                    id="prof-quality"
                    value={preferredQuality}
                    onChange={(e) => setPreferredQuality(e.target.value as VideoQuality)}
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-emerald-400/20 text-sm text-white focus:outline-none focus:border-madder-500 cursor-pointer"
                  >
                    <option value="auto" className="bg-[#082117]">Auto (Adaptive Connection Quality)</option>
                    <option value="1080p" className="bg-[#082117]">1080p Full HD</option>
                    <option value="720p" className="bg-[#082117]">720p HD</option>
                    <option value="480p" className="bg-[#082117]">480p Standard</option>
                    <option value="360p" className="bg-[#082117]">360p Low Data</option>
                    <option value="240p" className="bg-[#082117]">240p Ultra Data Saver</option>
                  </select>
                </div>

                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2.5 cursor-pointer text-sm text-slate-200">
                    <input
                      type="checkbox"
                      checked={autoPlayNext}
                      onChange={(e) => setAutoPlayNext(e.target.checked)}
                      className="w-4 h-4 accent-madder-600 rounded"
                    />
                    <span>Automatically play next episode</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-emerald-400/15">
                <button
                  type="button"
                  onClick={async () => {
                    if (firebaseUser?.email) {
                      await resetPassword(firebaseUser.email);
                      notify('success', 'Password reset email sent to your inbox.');
                    }
                  }}
                  className="p-0 bg-transparent border-0 text-xs font-medium text-madder-400 hover:text-madder-300 cursor-pointer"
                >
                  Send Password Reset Email
                </button>

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>Save Changes</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Personalized Recommendations Section */}
        <HorizontalRail
          title="Personalized Picks For You"
          subtitle={personalizedRecs.reason}
          items={personalizedRecs.items}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover')}
        />
      </div>

      <ShareAppModal
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        onCopied={() => notify('success', 'Sora link copied to clipboard.')}
      />
    </main>
  );
}
