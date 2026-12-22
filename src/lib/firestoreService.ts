import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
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
import type { User } from 'firebase/auth';
import {
  OperationType,
  db,
  handleFirestoreError,
  isFirestoreOfflineError,
  isPrimaryAdminEmail,
  normalizeEmail,
} from './firebase';
import type {
  Anime,
  AnimeReview,
  EpisodeStreamSources,
  PremiumApplicationEntry,
  StudentVerificationRequest,
  UserProfile,
  VideoQuality,
  WatchHistoryEntry,
  WatchlistEntry,
  WatchlistStatus,
} from '../types/anime';
import {
  DEFAULT_APP_LIVE_SYNC_STATE,
  DEFAULT_MAIN_WEB_URL,
  sanitizeAnnouncementBanner,
  type AppLiveSyncState,
} from '../utils/liveSyncLogic';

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

const CATALOG_CACHE_TTL_MS = 15 * 60 * 1000;
const PROFILE_SESSION_TTL_MS = 10 * 60 * 1000;

interface TimedMemoryCache<T> {
  data: T;
  expiresAt: number;
}

const memoryTimedCache = new Map<string, TimedMemoryCache<unknown>>();

function readTimedCache<T>(storageKey: string, ttlMs = CATALOG_CACHE_TTL_MS): T | null {
  const mem = memoryTimedCache.get(storageKey);
  if (mem && Date.now() < mem.expiresAt) {
    return mem.data as T;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
        if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt < ttlMs && parsed.data !== undefined) {
          memoryTimedCache.set(storageKey, {
            data: parsed.data,
            expiresAt: parsed.savedAt + ttlMs,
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

function writeTimedCache<T>(storageKey: string, data: T, ttlMs = CATALOG_CACHE_TTL_MS): void {
  const now = Date.now();
  memoryTimedCache.set(storageKey, { data, expiresAt: now + ttlMs });
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(storageKey, JSON.stringify({ savedAt: now, data }));
    }
  } catch {
    // ignore storage quota errors; in-memory cache still works
  }
}

function clearTimedCache(storageKey: string): void {
  memoryTimedCache.delete(storageKey);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(storageKey);
    }
  } catch {
    // ignore
  }
}

const knownWatchlistDocs = new Set<string>();
const knownWatchHistoryDocs = new Set<string>();
const knownReviewDocs = new Set<string>();
const knownVideoSourceDocs = new Set<string>();

// ------------------------------------------------------------------
// User Profile & Public Profile
// ------------------------------------------------------------------

const inFlightEnsureProfile = new Map<string, Promise<UserProfile>>();
const resolvedProfileCache = new Map<string, TimedMemoryCache<UserProfile>>();

function readSessionProfileCache(uid: string): UserProfile | null {
  const mem = resolvedProfileCache.get(uid);
  if (mem && Date.now() < mem.expiresAt) {
    return mem.data;
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(`twintails_v2_profile_${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw) as { savedAt?: number; data?: UserProfile };
        if (
          typeof parsed.savedAt === 'number' &&
          Date.now() - parsed.savedAt < PROFILE_SESSION_TTL_MS &&
          parsed.data?.uid === uid
        ) {
          resolvedProfileCache.set(uid, {
            data: parsed.data,
            expiresAt: parsed.savedAt + PROFILE_SESSION_TTL_MS,
          });
          return parsed.data;
        }
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function writeSessionProfileCache(profile: UserProfile): void {
  const now = Date.now();
  resolvedProfileCache.set(profile.uid, {
    data: profile,
    expiresAt: now + PROFILE_SESSION_TTL_MS,
  });
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(
        `twintails_v2_profile_${profile.uid}`,
        JSON.stringify({ savedAt: now, data: profile })
      );
    }
  } catch {
    // ignore
  }
}

export function clearUserProfileCache(uid?: string): void {
  if (uid) {
    resolvedProfileCache.delete(uid);
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(`twintails_v2_profile_${uid}`);
      }
    } catch {
      // ignore
    }
  } else {
    resolvedProfileCache.clear();
  }
}

function mapUserProfileDoc(data: Record<string, unknown>, fallbackUid: string): UserProfile {
  return {
    uid: typeof data.uid === 'string' && data.uid ? data.uid : fallbackUid,
    displayName:
      typeof data.displayName === 'string' && data.displayName ? data.displayName : 'Sora Member',
    email: typeof data.email === 'string' ? data.email : '',
    photoURL: typeof data.photoURL === 'string' ? data.photoURL : '',
    bio: typeof data.bio === 'string' ? data.bio : '',
    preferredQuality: (data.preferredQuality as VideoQuality) || '1080p',
    autoPlayNext: typeof data.autoPlayNext === 'boolean' ? data.autoPlayNext : true,
    accountStatus: (data.accountStatus as 'active' | 'suspended') || 'active',
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
  };
}

export function ensureUserProfile(user: User, fallbackName?: string): Promise<UserProfile> {
  const cached = readSessionProfileCache(user.uid);
  if (cached) {
    return Promise.resolve(cached);
  }

  const existingPromise = inFlightEnsureProfile.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<UserProfile> => {
    const userRef = doc(db, 'users', user.uid);
    const publicRef = doc(db, 'publicProfiles', user.uid);

    const emailLocalPart = user.email?.split('@')[0]?.trim();
    const displayName =
      clampString(user.displayName || fallbackName || emailLocalPart || 'Sora Member', 60) ||
      'Sora Member';
    const rawEmail = clampString(user.email || '', 160);
    const email = rawEmail.length >= 3 ? rawEmail : clampString(`${user.uid}@sora.local`, 160);
    const photoURL = (user.photoURL || '').slice(0, 60000);

    try {
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        const mapped = mapUserProfileDoc(snap.data(), user.uid);
        writeSessionProfileCache(mapped);
        return mapped;
      }

      const serverSnap = await getDocFromServer(userRef).catch(() => null);
      if (serverSnap && serverSnap.exists()) {
        const mapped = mapUserProfileDoc(serverSnap.data(), user.uid);
        writeSessionProfileCache(mapped);
        return mapped;
      }

      try {
        await setDoc(userRef, {
          uid: user.uid,
          displayName,
          email,
          photoURL,
          bio: '',
          preferredQuality: '1080p',
          autoPlayNext: true,
          accountStatus: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (writeError) {
        // If another tab or concurrent listener created the profile milliseconds earlier, read from server instead of failing
        const retrySnap = await getDocFromServer(userRef)
          .catch(() => getDoc(userRef))
          .catch(() => null);
        if (retrySnap && retrySnap.exists()) {
          const mapped = mapUserProfileDoc(retrySnap.data(), user.uid);
          writeSessionProfileCache(mapped);
          return mapped;
        }
        throw writeError;
      }

      try {
        await setDoc(
          publicRef,
          {
            uid: user.uid,
            displayName,
            photoURL,
            updatedAt: serverTimestamp(),
          },
          { merge: false }
        );
      } catch (publicError) {
        console.warn('Public profile sync deferred:', publicError);
      }

      const now = Date.now();
      const created: UserProfile = {
        uid: user.uid,
        displayName,
        email,
        photoURL,
        bio: '',
        preferredQuality: '1080p',
        autoPlayNext: true,
        accountStatus: 'active',
        createdAt: now,
        updatedAt: now,
      };
      writeSessionProfileCache(created);
      return created;
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const now = Date.now();
        return {
          uid: user.uid,
          displayName,
          email,
          photoURL,
          bio: '',
          preferredQuality: '1080p',
          autoPlayNext: true,
          accountStatus: 'active',
          createdAt: now,
          updatedAt: now,
        };
      }
      handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
    }
  })();

  inFlightEnsureProfile.set(user.uid, run);
  return run.finally(() => {
    if (inFlightEnsureProfile.get(user.uid) === run) {
      inFlightEnsureProfile.delete(user.uid);
    }
  });
}

export async function updateUserProfileData(
  uid: string,
  updates: Partial<Pick<UserProfile, 'displayName' | 'photoURL' | 'bio' | 'preferredQuality' | 'autoPlayNext'>>
): Promise<void> {
  const userRef = doc(db, 'users', uid);
  const publicRef = doc(db, 'publicProfiles', uid);
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (typeof updates.displayName === 'string') {
    payload.displayName = clampString(updates.displayName, 60) || 'Member';
  }
  if (typeof updates.photoURL === 'string') {
    payload.photoURL = updates.photoURL.slice(0, 60000);
  }
  if (typeof updates.bio === 'string') {
    payload.bio = updates.bio.trim().slice(0, 300);
  }
  if (updates.preferredQuality) {
    payload.preferredQuality = updates.preferredQuality;
  }
  if (typeof updates.autoPlayNext === 'boolean') {
    payload.autoPlayNext = updates.autoPlayNext;
  }

  try {
    await updateDoc(userRef, payload);
    const cached = readSessionProfileCache(uid);
    if (cached) {
      writeSessionProfileCache({
        ...cached,
        ...(typeof payload.displayName === 'string' ? { displayName: payload.displayName } : {}),
        ...(typeof payload.photoURL === 'string' ? { photoURL: payload.photoURL } : {}),
        ...(typeof payload.bio === 'string' ? { bio: payload.bio } : {}),
        ...(payload.preferredQuality ? { preferredQuality: payload.preferredQuality as VideoQuality } : {}),
        ...(typeof payload.autoPlayNext === 'boolean' ? { autoPlayNext: payload.autoPlayNext } : {}),
        updatedAt: Date.now(),
      });
    }
    if (typeof updates.displayName === 'string' || typeof updates.photoURL === 'string') {
      const nextDisplayName =
        typeof payload.displayName === 'string' ? payload.displayName : cached?.displayName;
      const nextPhoto =
        typeof payload.photoURL === 'string' ? payload.photoURL : cached?.photoURL || '';
      if (nextDisplayName) {
        await setDoc(
          publicRef,
          {
            uid,
            displayName: nextDisplayName,
            photoURL: nextPhoto,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } else {
        const snap = await getDoc(userRef);
        if (snap.exists()) {
          const d = snap.data();
          await setDoc(
            publicRef,
            {
              uid,
              displayName: d.displayName,
              photoURL: d.photoURL || '',
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        }
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

// ------------------------------------------------------------------
// Watchlist (with Custom Collections)
// ------------------------------------------------------------------

export function subscribeWatchlist(
  uid: string,
  onData: (entries: WatchlistEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(
    collection(db, 'users', uid, 'watchlist'),
    where('userId', '==', uid),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: WatchlistEntry[] = snap.docs.map((d) => {
        knownWatchlistDocs.add(`${uid}__${d.id}`);
        const data = d.data();
        return {
          userId: data.userId,
          animeId: data.animeId,
          status: data.status as WatchlistStatus,
          isFavorite: Boolean(data.isFavorite),
          customCollection: typeof data.customCollection === 'string' ? data.customCollection : '',
          addedAt: toMillis(data.addedAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `users/${uid}/watchlist`);
    }
  );
}

export async function upsertWatchlistEntry(
  uid: string,
  animeId: string,
  status: WatchlistStatus,
  isFavorite: boolean,
  customCollection?: string
): Promise<void> {
  const ref = doc(db, 'users', uid, 'watchlist', animeId);
  const key = `${uid}__${animeId}`;
  const cleanCollection =
    typeof customCollection === 'string' ? clampString(customCollection, 60) : undefined;
  const patch: Record<string, unknown> = {
    status,
    isFavorite,
    updatedAt: serverTimestamp(),
  };
  if (cleanCollection !== undefined) {
    patch.customCollection = cleanCollection;
  }

  try {
    if (knownWatchlistDocs.has(key)) {
      try {
        await updateDoc(ref, patch);
        return;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownWatchlistDocs.delete(key);
      }
    }

    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, patch);
    } else {
      await setDoc(ref, {
        userId: uid,
        animeId,
        status,
        isFavorite,
        customCollection: cleanCollection ?? '',
        addedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    knownWatchlistDocs.add(key);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/watchlist/${animeId}`);
  }
}

export async function removeWatchlistEntry(uid: string, animeId: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'watchlist', animeId);
  try {
    await deleteDoc(ref);
    knownWatchlistDocs.delete(`${uid}__${animeId}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}/watchlist/${animeId}`);
  }
}

// ------------------------------------------------------------------
// Watch History
// ------------------------------------------------------------------

export function subscribeWatchHistory(
  uid: string,
  onData: (entries: WatchHistoryEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(
    collection(db, 'users', uid, 'watchHistory'),
    where('userId', '==', uid),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: WatchHistoryEntry[] = snap.docs.map((d) => {
        knownWatchHistoryDocs.add(`${uid}__${d.id}`);
        const data = d.data();
        return {
          userId: data.userId,
          animeId: data.animeId,
          episodeId: data.episodeId,
          episodeNumber: Number(data.episodeNumber),
          episodeTitle: String(data.episodeTitle),
          positionSeconds: Number(data.positionSeconds),
          durationSeconds: Number(data.durationSeconds),
          completed: Boolean(data.completed),
          lastWatchedAt: toMillis(data.lastWatchedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `users/${uid}/watchHistory`);
    }
  );
}

export async function saveWatchProgress(entry: Omit<WatchHistoryEntry, 'lastWatchedAt'>): Promise<void> {
  const episodeKey = `${entry.animeId}__${entry.episodeId}`;
  const docKey = `${entry.userId}__${episodeKey}`;
  const ref = doc(db, 'users', entry.userId, 'watchHistory', episodeKey);
  const safeTitle = clampString(entry.episodeTitle || 'Episode', 160);
  const safePos = Math.max(0, Math.min(86400, Math.round(entry.positionSeconds)));
  const safeDur = Math.max(0, Math.min(86400, Math.round(entry.durationSeconds)));
  const safeEpNum = Math.max(1, Math.min(2000, Math.round(entry.episodeNumber)));

  const patch = {
    episodeNumber: safeEpNum,
    episodeTitle: safeTitle,
    positionSeconds: safePos,
    durationSeconds: safeDur,
    completed: Boolean(entry.completed),
    lastWatchedAt: serverTimestamp(),
  };

  try {
    if (knownWatchHistoryDocs.has(docKey)) {
      try {
        await updateDoc(ref, patch);
        return;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownWatchHistoryDocs.delete(docKey);
      }
    }

    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, patch);
    } else {
      await setDoc(ref, {
        userId: entry.userId,
        animeId: entry.animeId,
        episodeId: entry.episodeId,
        ...patch,
      });
    }
    knownWatchHistoryDocs.add(docKey);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${entry.userId}/watchHistory/${episodeKey}`);
  }
}

export async function deleteWatchHistoryEntry(
  uid: string,
  animeId: string,
  episodeId: string
): Promise<void> {
  const episodeKey = `${animeId}__${episodeId}`;
  const docKey = `${uid}__${episodeKey}`;
  const ref = doc(db, 'users', uid, 'watchHistory', episodeKey);
  try {
    await deleteDoc(ref);
    knownWatchHistoryDocs.delete(docKey);
  } catch (error) {
    if (!isDocNotFoundError(error)) {
      handleFirestoreError(error, OperationType.DELETE, `users/${uid}/watchHistory/${episodeKey}`);
    } else {
      knownWatchHistoryDocs.delete(docKey);
    }
  }
}

export async function deleteWatchHistoryByAnime(
  uid: string,
  animeId: string
): Promise<void> {
  try {
    const q = query(
      collection(db, 'users', uid, 'watchHistory'),
      where('userId', '==', uid),
      limit(250)
    );
    const snap = await getDocs(q);
    if (snap.empty) return;
    const matchingDocs = snap.docs.filter((d) => {
      const data = d.data();
      return data.animeId === animeId || d.id.startsWith(`${animeId}__`);
    });
    for (let i = 0; i < matchingDocs.length; i += 15) {
      const chunk = matchingDocs.slice(i, i + 15);
      await Promise.all(
        chunk.map((d) =>
          deleteDoc(d.ref).then(() => {
            knownWatchHistoryDocs.delete(`${uid}__${d.id}`);
          })
        )
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}/watchHistory/${animeId}`);
  }
}

export async function clearAllWatchHistory(uid: string): Promise<void> {
  try {
    const q = query(
      collection(db, 'users', uid, 'watchHistory'),
      where('userId', '==', uid),
      limit(250)
    );
    const snap = await getDocs(q);
    if (snap.empty) return;
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 15) {
      const chunk = docs.slice(i, i + 15);
      await Promise.all(
        chunk.map((d) =>
          deleteDoc(d.ref).then(() => {
            knownWatchHistoryDocs.delete(`${uid}__${d.id}`);
          })
        )
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}/watchHistory`);
  }
}

// ------------------------------------------------------------------
// Community Ratings & Reviews
// ------------------------------------------------------------------

export function subscribeAnimeReviews(
  animeId: string,
  onData: (reviews: AnimeReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'reviews'), where('animeId', '==', animeId));
  return onSnapshot(
    q,
    (snap) => {
      const items: AnimeReview[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          animeId: data.animeId,
          userId: data.userId,
          authorName: data.authorName,
          authorPhoto: data.authorPhoto || '',
          rating: Number(data.rating),
          title: data.title,
          body: data.body,
          createdAt: toMillis(data.createdAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'reviews');
    }
  );
}

export function subscribeUserReviews(
  userId: string,
  onData: (reviews: AnimeReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'reviews'), where('userId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const items: AnimeReview[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          animeId: data.animeId,
          userId: data.userId,
          authorName: data.authorName,
          authorPhoto: data.authorPhoto || '',
          rating: Number(data.rating),
          title: data.title,
          body: data.body,
          createdAt: toMillis(data.createdAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'reviews');
    }
  );
}

export function subscribeAllReviews(
  onData: (reviews: AnimeReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'reviews'),
    (snap) => {
      const items: AnimeReview[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            animeId: data.animeId,
            userId: data.userId,
            authorName: data.authorName,
            authorPhoto: data.authorPhoto || '',
            rating: Number(data.rating),
            title: data.title,
            body: data.body,
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'reviews');
    }
  );
}

export async function upsertAnimeReview(params: {
  animeId: string;
  userId: string;
  authorName: string;
  authorPhoto: string;
  rating: number;
  title: string;
  body: string;
}): Promise<void> {
  const reviewId = `${params.animeId}__${params.userId}`;
  const ref = doc(db, 'reviews', reviewId);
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
    if (knownReviewDocs.has(reviewId)) {
      try {
        await updateDoc(ref, patch);
        return;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownReviewDocs.delete(reviewId);
      }
    }

    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, patch);
    } else {
      await setDoc(ref, {
        animeId: params.animeId,
        userId: params.userId,
        ...patch,
        createdAt: serverTimestamp(),
      });
    }
    knownReviewDocs.add(reviewId);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `reviews/${reviewId}`);
  }
}

export async function deleteAnimeReview(animeId: string, userId: string): Promise<void> {
  const reviewId = `${animeId}__${userId}`;
  const ref = doc(db, 'reviews', reviewId);
  try {
    await deleteDoc(ref);
    knownReviewDocs.delete(reviewId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `reviews/${reviewId}`);
  }
}

export async function deleteReviewById(reviewId: string): Promise<void> {
  const ref = doc(db, 'reviews', reviewId);
  try {
    await deleteDoc(ref);
    knownReviewDocs.delete(reviewId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `reviews/${reviewId}`);
  }
}

// ------------------------------------------------------------------
// Admin Authorized Video Sources
// ------------------------------------------------------------------

const VIDEO_SOURCES_CACHE_KEY = 'twintails_v2_video_sources_cache';
const ANIME_CATALOG_CACHE_KEY = 'twintails_v2_anime_catalog_cache';
const SITE_SETTINGS_CACHE_KEY = 'twintails_v2_site_genres_cache';

let inFlightVideoSources: Promise<Record<string, EpisodeStreamSources>> | null = null;
let inFlightAnimeCatalog: Promise<Anime[]> | null = null;
let inFlightSiteSettings: Promise<string[] | null> | null = null;

function mapVideoSourcesDocs(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>
): Record<string, EpisodeStreamSources> {
  const map: Record<string, EpisodeStreamSources> = {};
  for (const d of docs) {
    knownVideoSourceDocs.add(d.id);
    const data = d.data();
    map[d.id] = {
      sourceType: data.sourceType as EpisodeStreamSources['sourceType'],
      url1080p: String(data.url1080p || ''),
      url720p: String(data.url720p || ''),
      url480p: String(data.url480p || ''),
      url360p: String(data.url360p || ''),
      url240p: String(data.url240p || ''),
      embedUrl: String(data.embedUrl || ''),
      dubUrl1080p: String(data.dubUrl1080p || ''),
      dubUrl720p: String(data.dubUrl720p || ''),
      dubUrl480p: String(data.dubUrl480p || ''),
      dubUrl360p: String(data.dubUrl360p || ''),
      dubUrl240p: String(data.dubUrl240p || ''),
      dubEmbedUrl: String(data.dubEmbedUrl || ''),
      licenseNote: String(data.licenseNote || ''),
    };
  }
  return map;
}

export function invalidateVideoSourcesCache(): void {
  clearTimedCache(VIDEO_SOURCES_CACHE_KEY);
}

export async function fetchVideoSourcesCached(): Promise<Record<string, EpisodeStreamSources>> {
  const cached = readTimedCache<Record<string, EpisodeStreamSources>>(VIDEO_SOURCES_CACHE_KEY);
  if (cached) {
    Object.keys(cached).forEach((id) => knownVideoSourceDocs.add(id));
    return cached;
  }
  if (inFlightVideoSources) return inFlightVideoSources;

  inFlightVideoSources = getDocs(collection(db, 'videoSources'))
    .then((snap) => {
      const map = mapVideoSourcesDocs(snap.docs);
      writeTimedCache(VIDEO_SOURCES_CACHE_KEY, map);
      return map;
    })
    .finally(() => {
      inFlightVideoSources = null;
    });
  return inFlightVideoSources;
}

export function subscribeVideoSources(
  onData: (sourcesMap: Record<string, EpisodeStreamSources>) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'videoSources'),
    (snap) => {
      const map = mapVideoSourcesDocs(snap.docs);
      writeTimedCache(VIDEO_SOURCES_CACHE_KEY, map);
      onData(map);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'videoSources');
    }
  );
}

export async function saveAuthorizedVideoSource(params: {
  animeId: string;
  episodeId: string;
  updatedBy: string;
  source: EpisodeStreamSources;
}): Promise<void> {
  const sourceId = `${params.animeId}__${params.episodeId}`;
  const ref = doc(db, 'videoSources', sourceId);
  try {
    const payload = {
      sourceType: params.source.sourceType,
      url1080p: clampString(params.source.url1080p, 500),
      url720p: clampString(params.source.url720p, 500),
      url480p: clampString(params.source.url480p, 500),
      url360p: clampString(params.source.url360p || '', 500),
      url240p: clampString(params.source.url240p || '', 500),
      embedUrl: clampString(params.source.embedUrl, 500),
      dubUrl1080p: clampString(params.source.dubUrl1080p || '', 500),
      dubUrl720p: clampString(params.source.dubUrl720p || '', 500),
      dubUrl480p: clampString(params.source.dubUrl480p || '', 500),
      dubUrl360p: clampString(params.source.dubUrl360p || '', 500),
      dubUrl240p: clampString(params.source.dubUrl240p || '', 500),
      dubEmbedUrl: clampString(params.source.dubEmbedUrl || '', 500),
      licenseNote: clampString(params.source.licenseNote, 240),
      updatedBy: params.updatedBy,
      updatedAt: serverTimestamp(),
    };

    if (knownVideoSourceDocs.has(sourceId)) {
      try {
        await updateDoc(ref, payload);
        invalidateVideoSourcesCache();
        void bumpLiveAppSync({ bumpCatalog: true, updatedBy: params.updatedBy }).catch(() => {});
        return;
      } catch (err) {
        if (!isDocNotFoundError(err)) throw err;
        knownVideoSourceDocs.delete(sourceId);
      }
    }

    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        animeId: params.animeId,
        episodeId: params.episodeId,
        ...payload,
      });
    }
    knownVideoSourceDocs.add(sourceId);
    invalidateVideoSourcesCache();
    void bumpLiveAppSync({ bumpCatalog: true, updatedBy: params.updatedBy }).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `videoSources/${sourceId}`);
  }
}

// ------------------------------------------------------------------
// Admin Live Anime Catalog & Genre Settings
// ------------------------------------------------------------------

function mapAnimeCatalogDocs(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>
): Anime[] {
  return docs.map((d) => {
    const data = d.data();
    return {
      id: String(data.id || d.id),
      slug: String(data.slug || d.id),
      title: String(data.title || 'Untitled Anime'),
      alternativeTitle: String(data.alternativeTitle || ''),
      synopsis: String(data.synopsis || ''),
      genres: Array.isArray(data.genres) ? data.genres.map(String) : ['Action'],
      releaseYear: Number(data.releaseYear) || 2026,
      studio: String(data.studio || 'Sora Studio'),
      director: String(data.director || ''),
      communityRating: Number(data.communityRating) || 8.5,
      ratingCount: Number(data.ratingCount) || 100,
      popularityScore: Number(data.popularityScore) || 80,
      totalSeasons: Number(data.totalSeasons) || 1,
      episodeCount: Number(data.episodeCount) || 0,
      type: (data.type as Anime['type']) || 'TV Series',
      airingStatus: (data.airingStatus as Anime['airingStatus']) || 'Currently Airing',
      contentRating: String(data.contentRating || 'TV-14'),
      posterImage: String(data.posterImage || ''),
      coverImage: String(data.coverImage || ''),
      anilistId: typeof data.anilistId === 'number' ? data.anilistId : undefined,
      linkedMangaSlug:
        typeof data.linkedMangaSlug === 'string' && data.linkedMangaSlug
          ? data.linkedMangaSlug
          : undefined,
      linkedNovelSlug:
        typeof data.linkedNovelSlug === 'string' && data.linkedNovelSlug
          ? data.linkedNovelSlug
          : undefined,
      broadcastDay: (data.broadcastDay || undefined) as Anime['broadcastDay'],
      broadcastTime: String(data.broadcastTime || ''),
      collections: Array.isArray(data.collections)
        ? (data.collections as Anime['collections'])
        : [],
      seasons: Array.isArray(data.seasons) ? (data.seasons as Anime['seasons']) : [],
      similarIds: Array.isArray(data.similarIds) ? data.similarIds.map(String) : [],
      hasSub: data.hasSub !== false,
      hasDub: Boolean(data.hasDub),
      isFeatured: Boolean(data.isFeatured),
      isNewRelease: Boolean(data.isNewRelease),
      isTrending: Boolean(data.isTrending),
      isHD: data.isHD !== false,
      watchCount: Number(data.watchCount) || 0,
      deleted: Boolean(data.deleted),
    };
  });
}

export function invalidateAnimeCatalogCache(): void {
  clearTimedCache(ANIME_CATALOG_CACHE_KEY);
}

export async function fetchAnimeCatalogOverridesCached(): Promise<Anime[]> {
  const cached = readTimedCache<Anime[]>(ANIME_CATALOG_CACHE_KEY);
  if (cached) return cached;
  if (inFlightAnimeCatalog) return inFlightAnimeCatalog;

  inFlightAnimeCatalog = getDocs(collection(db, 'animeCatalog'))
    .then((snap) => {
      const items = mapAnimeCatalogDocs(snap.docs);
      writeTimedCache(ANIME_CATALOG_CACHE_KEY, items);
      return items;
    })
    .finally(() => {
      inFlightAnimeCatalog = null;
    });
  return inFlightAnimeCatalog;
}

export function subscribeAnimeCatalogOverrides(
  onData: (items: Anime[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'animeCatalog'),
    (snap) => {
      const items = mapAnimeCatalogDocs(snap.docs);
      writeTimedCache(ANIME_CATALOG_CACHE_KEY, items);
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'animeCatalog');
    }
  );
}

export async function saveAnimeCatalogItem(anime: Anime, updatedBy: string): Promise<void> {
  const safeId =
    anime.id.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 128) ||
    `anime-${Date.now()}`;
  const safeSlug =
    (anime.slug || safeId)
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 128) || safeId;
  const ref = doc(db, 'animeCatalog', safeId);

  const computedEpisodeCount =
    anime.seasons.reduce((acc, s) => acc + s.episodes.length, 0) || anime.episodeCount || 0;

  const payload: Record<string, unknown> = {
    id: safeId,
    slug: safeSlug,
    title: clampString(anime.title, 160) || 'Untitled Anime',
    alternativeTitle: clampString(anime.alternativeTitle || '', 160),
    synopsis: clampString(anime.synopsis || '', 2000),
    genres: anime.genres.slice(0, 12),
    releaseYear: Math.max(1950, Math.min(2100, Math.round(anime.releaseYear || 2026))),
    studio: clampString(anime.studio || 'Independent Studio', 120),
    director: clampString(anime.director || 'Staff', 120),
    communityRating: Math.max(0, Math.min(10, Number(anime.communityRating) || 8.5)),
    ratingCount: Math.max(0, Math.round(anime.ratingCount || 100)),
    popularityScore: Math.max(0, Math.min(100, Number(anime.popularityScore) || 85)),
    totalSeasons: Math.max(1, Math.min(50, anime.seasons.length || anime.totalSeasons || 1)),
    episodeCount: Math.max(0, Math.min(2000, computedEpisodeCount)),
    type: anime.type || 'TV Series',
    airingStatus: anime.airingStatus || 'Currently Airing',
    contentRating: clampString(anime.contentRating || 'TV-14', 24),
    posterImage: (anime.posterImage || '').slice(0, 300000),
    coverImage: (anime.coverImage || '').slice(0, 300000),
    broadcastDay: clampString(anime.broadcastDay || '', 20),
    broadcastTime: clampString(anime.broadcastTime || '', 32),
    collections: anime.collections.slice(0, 16),
    seasons: anime.seasons.slice(0, 50),
    similarIds: anime.similarIds.slice(0, 20),
    hasSub: anime.hasSub !== false,
    hasDub: Boolean(anime.hasDub),
    isFeatured: Boolean(anime.isFeatured),
    isNewRelease: Boolean(anime.isNewRelease),
    isTrending: Boolean(anime.isTrending),
    isHD: anime.isHD !== false,
    watchCount: Math.max(0, Math.round(anime.watchCount || 0)),
    deleted: Boolean(anime.deleted),
    updatedBy,
    updatedAt: serverTimestamp(),
  };

  if (typeof anime.anilistId === 'number' && Number.isInteger(anime.anilistId)) {
    payload.anilistId = anime.anilistId;
  }
  if (typeof anime.linkedMangaSlug === 'string' && anime.linkedMangaSlug.trim()) {
    payload.linkedMangaSlug = clampString(anime.linkedMangaSlug, 128);
  }
  if (typeof anime.linkedNovelSlug === 'string' && anime.linkedNovelSlug.trim()) {
    payload.linkedNovelSlug = clampString(anime.linkedNovelSlug, 128);
  }

  try {
    await setDoc(ref, payload);
    invalidateAnimeCatalogCache();
    void bumpLiveAppSync({ bumpCatalog: true, updatedBy }).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `animeCatalog/${safeId}`);
  }
}

export function invalidateSiteSettingsCache(): void {
  clearTimedCache(SITE_SETTINGS_CACHE_KEY);
}

export async function fetchSiteCatalogSettingsCached(): Promise<string[] | null> {
  const cached = readTimedCache<{ genres: string[] | null }>(SITE_SETTINGS_CACHE_KEY);
  if (cached) return cached.genres;
  if (inFlightSiteSettings) return inFlightSiteSettings;

  const ref = doc(db, 'siteSettings', 'catalog');
  inFlightSiteSettings = getDoc(ref)
    .then((snap) => {
      const genres = snap.exists()
        ? Array.isArray(snap.data().genres)
          ? snap.data().genres.map(String)
          : null
        : null;
      writeTimedCache(SITE_SETTINGS_CACHE_KEY, { genres });
      return genres;
    })
    .finally(() => {
      inFlightSiteSettings = null;
    });
  return inFlightSiteSettings;
}

export function subscribeSiteCatalogSettings(
  onData: (genres: string[] | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const ref = doc(db, 'siteSettings', 'catalog');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        writeTimedCache(SITE_SETTINGS_CACHE_KEY, { genres: null });
        onData(null);
        return;
      }
      const data = snap.data();
      const genres = Array.isArray(data.genres) ? data.genres.map(String) : null;
      writeTimedCache(SITE_SETTINGS_CACHE_KEY, { genres });
      onData(genres);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.GET, 'siteSettings/catalog');
    }
  );
}

export async function saveSiteGenres(genres: string[], updatedBy: string): Promise<void> {
  const clean = Array.from(
    new Set(
      genres
        .map((g) => clampString(g, 40))
        .filter((g) => g.length > 0 && g.toLowerCase() !== 'all')
    )
  ).slice(0, 40);

  if (clean.length === 0) return;

  const ref = doc(db, 'siteSettings', 'catalog');
  try {
    await setDoc(ref, {
      genres: clean,
      updatedBy,
      updatedAt: serverTimestamp(),
    });
    invalidateSiteSettingsCache();
    void bumpLiveAppSync({ bumpSettings: true, updatedBy }).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'siteSettings/catalog');
  }
}

// ------------------------------------------------------------------
// Cross-App Web Live Sync (siteSettings/appSync)
// ------------------------------------------------------------------

function mapLiveSyncDoc(data: Record<string, unknown> | undefined): AppLiveSyncState {
  if (!data) return { ...DEFAULT_APP_LIVE_SYNC_STATE };
  return {
    catalogRevision: Math.max(0, Math.round(Number(data.catalogRevision) || 0)),
    mangaRevision: Math.max(0, Math.round(Number(data.mangaRevision) || 0)),
    settingsRevision: Math.max(0, Math.round(Number(data.settingsRevision) || 0)),
    appBuildVersion: String(data.appBuildVersion || ''),
    mainWebUrl: String(data.mainWebUrl || DEFAULT_MAIN_WEB_URL),
    announcementEnabled: Boolean(data.announcementEnabled),
    announcementTitle: String(data.announcementTitle || ''),
    announcementMessage: String(data.announcementMessage || ''),
    updatedBy: String(data.updatedBy || ''),
    updatedAt: toMillis(data.updatedAt),
  };
}

export async function fetchLiveSyncSettings(): Promise<AppLiveSyncState> {
  const ref = doc(db, 'siteSettings', 'appSync');
  const snap = await getDoc(ref);
  return snap.exists() ? mapLiveSyncDoc(snap.data() as Record<string, unknown>) : { ...DEFAULT_APP_LIVE_SYNC_STATE };
}

export function subscribeLiveSyncSettings(
  onData: (state: AppLiveSyncState) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const ref = doc(db, 'siteSettings', 'appSync');
  return onSnapshot(
    ref,
    (snap) => {
      onData(
        snap.exists()
          ? mapLiveSyncDoc(snap.data() as Record<string, unknown>)
          : { ...DEFAULT_APP_LIVE_SYNC_STATE }
      );
    },
    (error) => {
      if (onError) onError(error);
    }
  );
}

export async function publishLiveAppSync(params: {
  updatedBy: string;
  catalogRevision?: number;
  mangaRevision?: number;
  settingsRevision?: number;
  appBuildVersion?: string;
  mainWebUrl?: string;
  announcementEnabled?: boolean;
  announcementTitle?: string;
  announcementMessage?: string;
}): Promise<AppLiveSyncState> {
  const ref = doc(db, 'siteSettings', 'appSync');
  let current = { ...DEFAULT_APP_LIVE_SYNC_STATE };
  try {
    current = await fetchLiveSyncSettings();
  } catch {
    // start from defaults if unreadable or missing
  }

  const nextAnnouncement =
    params.announcementEnabled !== undefined ||
    params.announcementTitle !== undefined ||
    params.announcementMessage !== undefined
      ? sanitizeAnnouncementBanner({
          enabled: params.announcementEnabled ?? current.announcementEnabled,
          title: params.announcementTitle ?? current.announcementTitle,
          message: params.announcementMessage ?? current.announcementMessage,
        })
      : {
          announcementEnabled: current.announcementEnabled,
          announcementTitle: current.announcementTitle,
          announcementMessage: current.announcementMessage,
        };

  const payload = {
    catalogRevision: Math.max(
      0,
      Math.min(100_000_000, Math.round(params.catalogRevision ?? current.catalogRevision))
    ),
    mangaRevision: Math.max(
      0,
      Math.min(100_000_000, Math.round(params.mangaRevision ?? current.mangaRevision))
    ),
    settingsRevision: Math.max(
      0,
      Math.min(100_000_000, Math.round(params.settingsRevision ?? current.settingsRevision))
    ),
    appBuildVersion: clampString(params.appBuildVersion ?? current.appBuildVersion, 64),
    mainWebUrl: clampString(params.mainWebUrl ?? (current.mainWebUrl || DEFAULT_MAIN_WEB_URL), 300),
    announcementEnabled: nextAnnouncement.announcementEnabled,
    announcementTitle: clampString(nextAnnouncement.announcementTitle, 100),
    announcementMessage: clampString(nextAnnouncement.announcementMessage, 300),
    updatedBy: params.updatedBy,
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
    return {
      ...payload,
      updatedAt: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'siteSettings/appSync');
  }
}

export async function bumpLiveAppSync(params: {
  updatedBy: string;
  bumpCatalog?: boolean;
  bumpManga?: boolean;
  bumpSettings?: boolean;
  appBuildVersion?: string;
  mainWebUrl?: string;
}): Promise<AppLiveSyncState> {
  let current = { ...DEFAULT_APP_LIVE_SYNC_STATE };
  try {
    current = await fetchLiveSyncSettings();
  } catch {
    // ignore
  }
  return publishLiveAppSync({
    updatedBy: params.updatedBy,
    catalogRevision: current.catalogRevision + (params.bumpCatalog ? 1 : 0),
    mangaRevision: current.mangaRevision + (params.bumpManga ? 1 : 0),
    settingsRevision: current.settingsRevision + (params.bumpSettings ? 1 : 0),
    appBuildVersion: params.appBuildVersion ?? current.appBuildVersion,
    mainWebUrl: params.mainWebUrl ?? current.mainWebUrl,
  });
}

// ------------------------------------------------------------------
// Admin User & Role Management
// ------------------------------------------------------------------

export function subscribeAllUsers(
  onData: (users: UserProfile[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'users'),
    (snap) => {
      const list: UserProfile[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            uid: data.uid || d.id,
            displayName: data.displayName || 'Member',
            email: data.email || '',
            photoURL: data.photoURL || '',
            bio: data.bio || '',
            preferredQuality: (data.preferredQuality as VideoQuality) || '1080p',
            autoPlayNext: typeof data.autoPlayNext === 'boolean' ? data.autoPlayNext : true,
            accountStatus: (data.accountStatus as 'active' | 'suspended') || 'active',
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'users');
    }
  );
}

export async function updateUserAccountStatus(
  targetUid: string,
  status: 'active' | 'suspended'
): Promise<void> {
  const ref = doc(db, 'users', targetUid);
  try {
    await updateDoc(ref, {
      accountStatus: status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUid}`);
  }
}

export interface AdminEmailEntry {
  email: string;
  grantedBy: string;
  grantedByEmail: string;
  createdAt: number;
}

const ADMIN_EMAIL_REGEX = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

export function subscribeAdminRegistry(
  onData: (adminUids: Set<string>) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'admins'),
    (snap) => {
      onData(new Set(snap.docs.map((d) => d.id)));
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'admins');
    }
  );
}

export function subscribeAdminEmails(
  onData: (entries: AdminEmailEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'adminEmails'),
    (snap) => {
      const list: AdminEmailEntry[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            email: normalizeEmail(String(data.email || d.id)),
            grantedBy: String(data.grantedBy || ''),
            grantedByEmail: String(data.grantedByEmail || ''),
            createdAt: toMillis(data.createdAt),
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'adminEmails');
    }
  );
}

export async function grantAdminByEmail(params: {
  email: string;
  grantedBy: string;
  grantedByEmail: string;
  targetUid?: string;
}): Promise<string> {
  const normalized = normalizeEmail(params.email);
  if (!ADMIN_EMAIL_REGEX.test(normalized) || normalized.length > 160) {
    throw new Error('Please enter a valid email address.');
  }
  if (isPrimaryAdminEmail(normalized)) {
    return normalized;
  }

  const emailRef = doc(db, 'adminEmails', normalized);
  try {
    await setDoc(emailRef, {
      email: normalized,
      grantedBy: params.grantedBy,
      grantedByEmail: clampString(params.grantedByEmail || '', 160),
      createdAt: serverTimestamp(),
    });
    if (params.targetUid) {
      await setDoc(doc(db, 'admins', params.targetUid), {
        uid: params.targetUid,
        email: normalized,
        grantedBy: params.grantedBy,
        createdAt: serverTimestamp(),
      });
    }
    return normalized;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `adminEmails/${normalized}`);
  }
}

export async function revokeAdminByEmail(params: {
  email: string;
  targetUid?: string;
}): Promise<void> {
  const normalized = normalizeEmail(params.email);
  if (isPrimaryAdminEmail(normalized)) {
    throw new Error('The primary administrator email cannot be revoked.');
  }

  try {
    if (ADMIN_EMAIL_REGEX.test(normalized)) {
      await deleteDoc(doc(db, 'adminEmails', normalized));
    }
    if (params.targetUid) {
      await deleteDoc(doc(db, 'admins', params.targetUid));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `adminEmails/${normalized}`);
  }
}

export async function setAdminRole(params: {
  targetUid: string;
  email: string;
  grantedBy: string;
  grantedByEmail?: string;
  makeAdmin: boolean;
}): Promise<void> {
  const normalized = normalizeEmail(params.email || '');
  if (!params.makeAdmin && isPrimaryAdminEmail(normalized)) {
    throw new Error('The primary administrator email cannot be revoked.');
  }
  const ref = doc(db, 'admins', params.targetUid);
  try {
    if (params.makeAdmin) {
      await setDoc(ref, {
        uid: params.targetUid,
        email: clampString(normalized || params.email, 160),
        grantedBy: params.grantedBy,
        createdAt: serverTimestamp(),
      });
      if (ADMIN_EMAIL_REGEX.test(normalized) && !isPrimaryAdminEmail(normalized)) {
        await setDoc(doc(db, 'adminEmails', normalized), {
          email: normalized,
          grantedBy: params.grantedBy,
          grantedByEmail: clampString(params.grantedByEmail || '', 160),
          createdAt: serverTimestamp(),
        });
      }
    } else {
      await deleteDoc(ref);
      if (ADMIN_EMAIL_REGEX.test(normalized)) {
        await deleteDoc(doc(db, 'adminEmails', normalized));
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${params.targetUid}`);
  }
}

// ------------------------------------------------------------------
// Watch Party Persistence (Signed-In Sessions)
// ------------------------------------------------------------------

export interface FirestoreWatchPartyRoom {
  roomCode: string;
  hostUid: string;
  hostName: string;
  animeSlug: string;
  episodeId: string;
  isPlaying: boolean;
  positionSeconds: number;
  playbackRate: number;
  hostOnlyControls: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FirestoreWatchPartyMessage {
  id: string;
  roomCode: string;
  senderUid: string;
  senderName: string;
  senderPhoto: string;
  text: string;
  createdAt: number;
}

export async function getWatchPartyFromFirestore(
  roomCode: string
): Promise<FirestoreWatchPartyRoom | null> {
  const safeCode = roomCode.trim().toUpperCase().slice(0, 16);
  if (!safeCode) return null;
  const ref = doc(db, 'watchParties', safeCode);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      roomCode: String(data.roomCode || safeCode),
      hostUid: String(data.hostUid || ''),
      hostName: String(data.hostName || 'Host'),
      animeSlug: String(data.animeSlug || ''),
      episodeId: String(data.episodeId || ''),
      isPlaying: Boolean(data.isPlaying),
      positionSeconds: Number(data.positionSeconds) || 0,
      playbackRate: Number(data.playbackRate) || 1,
      hostOnlyControls: Boolean(data.hostOnlyControls),
      createdAt: toMillis(data.createdAt),
      updatedAt: toMillis(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `watchParties/${safeCode}`);
  }
}

export function subscribeWatchPartyRoom(
  roomCode: string,
  onData: (room: FirestoreWatchPartyRoom | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const safeCode = roomCode.trim().toUpperCase().slice(0, 16);
  const ref = doc(db, 'watchParties', safeCode);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data();
      onData({
        roomCode: String(data.roomCode || safeCode),
        hostUid: String(data.hostUid || ''),
        hostName: String(data.hostName || 'Host'),
        animeSlug: String(data.animeSlug || ''),
        episodeId: String(data.episodeId || ''),
        isPlaying: Boolean(data.isPlaying),
        positionSeconds: Number(data.positionSeconds) || 0,
        playbackRate: Number(data.playbackRate) || 1,
        hostOnlyControls: Boolean(data.hostOnlyControls),
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      });
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.GET, `watchParties/${safeCode}`);
    }
  );
}

export function subscribeWatchPartyMessages(
  roomCode: string,
  onData: (messages: FirestoreWatchPartyMessage[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const safeCode = roomCode.trim().toUpperCase().slice(0, 16);
  const q = query(
    collection(db, 'watchParties', safeCode, 'messages'),
    where('roomCode', '==', safeCode)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: FirestoreWatchPartyMessage[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            roomCode: String(data.roomCode || safeCode),
            senderUid: String(data.senderUid || ''),
            senderName: String(data.senderName || 'Member'),
            senderPhoto: String(data.senderPhoto || ''),
            text: String(data.text || ''),
            createdAt: toMillis(data.createdAt),
          };
        })
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-150);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `watchParties/${safeCode}/messages`);
    }
  );
}

export async function syncWatchPartyRoomToFirestore(params: {
  roomCode: string;
  hostUid: string;
  hostName: string;
  animeSlug: string;
  episodeId: string;
  isPlaying: boolean;
  positionSeconds: number;
  playbackRate: number;
  hostOnlyControls?: boolean;
}): Promise<void> {
  const safeCode = params.roomCode.trim().toUpperCase().slice(0, 16);
  const ref = doc(db, 'watchParties', safeCode);
  try {
    const snap = await getDoc(ref);
    const safePos = Math.max(0, Math.min(86400, Number(params.positionSeconds) || 0));
    const safeRate = Math.min(4, Math.max(0.25, Number(params.playbackRate) || 1));

    if (snap.exists()) {
      const existingData = snap.data();
      const payload: Record<string, unknown> = {
        animeSlug: clampString(params.animeSlug, 128),
        episodeId: clampString(params.episodeId, 128),
        isPlaying: Boolean(params.isPlaying),
        positionSeconds: safePos,
        playbackRate: safeRate,
        updatedAt: serverTimestamp(),
      };
      if (
        typeof params.hostOnlyControls === 'boolean' &&
        existingData.hostUid === params.hostUid
      ) {
        payload.hostOnlyControls = params.hostOnlyControls;
      }
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        roomCode: safeCode,
        hostUid: params.hostUid,
        hostName: clampString(params.hostName || 'Host', 60),
        animeSlug: clampString(params.animeSlug, 128),
        episodeId: clampString(params.episodeId, 128),
        isPlaying: Boolean(params.isPlaying),
        positionSeconds: safePos,
        playbackRate: safeRate,
        hostOnlyControls: Boolean(params.hostOnlyControls ?? true),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `watchParties/${safeCode}`);
  }
}

export async function postWatchPartyMessageToFirestore(params: {
  roomCode: string;
  messageId: string;
  senderUid: string;
  senderName: string;
  senderPhoto: string;
  text: string;
}): Promise<void> {
  const safeCode = params.roomCode.trim().toUpperCase().slice(0, 16);
  const safeId = params.messageId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || `${Date.now()}`;
  const ref = doc(db, 'watchParties', safeCode, 'messages', safeId);
  const cleanText = clampString(params.text, 400);
  if (!cleanText) return;

  try {
    await setDoc(ref, {
      roomCode: safeCode,
      senderUid: params.senderUid,
      senderName: clampString(params.senderName || 'Member', 60),
      senderPhoto: (params.senderPhoto || '').slice(0, 60000),
      text: cleanText,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `watchParties/${safeCode}/messages/${safeId}`);
  }
}

// ------------------------------------------------------------------
// Jaystarbliss Studios Student Verification & Unlimited Access
// ------------------------------------------------------------------

export async function submitStudentVerificationRequest(params: {
  uid: string;
  email: string;
  displayName: string;
  fullName: string;
  studentIdOrCohort: string;
  verificationNote: string;
}): Promise<void> {
  const ref = doc(db, 'studentVerifications', params.uid);
  const safeEmail = clampString(params.email || `${params.uid}@sora.local`, 160);
  const safeDisplayName = clampString(params.displayName || 'Sora Member', 60);
  const safeFullName = clampString(params.fullName, 100);
  const safeStudentId = clampString(params.studentIdOrCohort, 100);
  const safeNote = clampString(params.verificationNote, 600);

  if (safeFullName.length < 2) {
    throw new Error('Please enter your full name.');
  }
  if (safeStudentId.length < 2) {
    throw new Error('Please enter your Jaystarbliss Studios student ID, cohort, or registered email.');
  }

  try {
    await setDoc(ref, {
      uid: params.uid,
      email: safeEmail,
      displayName: safeDisplayName,
      fullName: safeFullName,
      studentIdOrCohort: safeStudentId,
      verificationNote: safeNote,
      status: 'pending',
      reviewedBy: '',
      reviewNote: '',
      submittedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('twintails:student-verification-updated'));
    }
  } catch (error) {
    if (isFirestoreOfflineError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, `studentVerifications/${params.uid}`);
  }
}

export function subscribeAllStudentVerifications(
  onData: (items: StudentVerificationRequest[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'studentVerifications'),
    (snap) => {
      const list: StudentVerificationRequest[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            uid: String(data.uid || d.id),
            email: String(data.email || ''),
            displayName: String(data.displayName || 'Member'),
            fullName: String(data.fullName || ''),
            studentIdOrCohort: String(data.studentIdOrCohort || ''),
            verificationNote: String(data.verificationNote || ''),
            status: (data.status as StudentVerificationRequest['status']) || 'pending',
            reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : '',
            reviewNote: typeof data.reviewNote === 'string' ? data.reviewNote : '',
            submittedAt: toMillis(data.submittedAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'studentVerifications');
    }
  );
}

export function subscribeVerifiedStudentsRegistry(
  onData: (verifiedUids: Set<string>) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'verifiedStudents'),
    (snap) => {
      const uids = new Set<string>(snap.docs.map((d) => d.id));
      onData(uids);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'verifiedStudents');
    }
  );
}

export async function reviewStudentVerificationByAdmin(params: {
  targetUid: string;
  targetEmail: string;
  targetDisplayName: string;
  fullName: string;
  studentIdOrCohort: string;
  verificationNote: string;
  status: 'approved' | 'rejected';
  reviewedBy: string;
  reviewNote?: string;
}): Promise<void> {
  const reqRef = doc(db, 'studentVerifications', params.targetUid);
  const badgeRef = doc(db, 'verifiedStudents', params.targetUid);
  try {
    await setDoc(reqRef, {
      uid: params.targetUid,
      email: clampString(params.targetEmail || `${params.targetUid}@sora.local`, 160),
      displayName: clampString(params.targetDisplayName || 'Member', 60),
      fullName: clampString(params.fullName || params.targetDisplayName || 'Student', 100),
      studentIdOrCohort: clampString(params.studentIdOrCohort || 'Jaystarbliss Cohort', 100),
      verificationNote: clampString(params.verificationNote || '', 600),
      status: params.status,
      reviewedBy: clampString(params.reviewedBy, 128),
      reviewNote: clampString(params.reviewNote || '', 300),
      submittedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (params.status === 'approved') {
      await setDoc(badgeRef, {
        uid: params.targetUid,
        email: clampString(params.targetEmail || `${params.targetUid}@sora.local`, 160),
        displayName: clampString(params.targetDisplayName || 'Member', 60),
        studentIdOrCohort: clampString(params.studentIdOrCohort || 'Jaystarbliss Cohort', 100),
        grantedBy: clampString(params.reviewedBy, 128),
        grantedAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(badgeRef).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `studentVerifications/${params.targetUid}`);
  }
}

export async function assignOrRevokeVerifiedStudentBadgeByAdmin(params: {
  targetUid: string;
  targetEmail: string;
  targetDisplayName: string;
  grant: boolean;
  reviewedBy: string;
}): Promise<void> {
  const badgeRef = doc(db, 'verifiedStudents', params.targetUid);
  const reqRef = doc(db, 'studentVerifications', params.targetUid);
  try {
    if (params.grant) {
      await setDoc(badgeRef, {
        uid: params.targetUid,
        email: clampString(params.targetEmail || `${params.targetUid}@sora.local`, 160),
        displayName: clampString(params.targetDisplayName || 'Member', 60),
        studentIdOrCohort: 'Jaystarbliss Studios Verified',
        grantedBy: clampString(params.reviewedBy, 128),
        grantedAt: serverTimestamp(),
      });
      await setDoc(reqRef, {
        uid: params.targetUid,
        email: clampString(params.targetEmail || `${params.targetUid}@sora.local`, 160),
        displayName: clampString(params.targetDisplayName || 'Member', 60),
        fullName: clampString(params.targetDisplayName || 'Student', 100),
        studentIdOrCohort: 'Jaystarbliss Studios Verified',
        verificationNote: 'Assigned directly by Sora Administrator.',
        status: 'approved',
        reviewedBy: clampString(params.reviewedBy, 128),
        reviewNote: 'Verified Jaystarbliss Studios Student badge granted.',
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(badgeRef);
      const existingReq = await getDoc(reqRef);
      if (existingReq.exists()) {
        await updateDoc(reqRef, {
          status: 'rejected',
          reviewedBy: clampString(params.reviewedBy, 128),
          reviewNote: 'Student verification badge revoked by administrator.',
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `verifiedStudents/${params.targetUid}`);
  }
}

// ------------------------------------------------------------------
// Daily Free Episode Allowance (Users Subcollection)
// ------------------------------------------------------------------

export function subscribeUserDailyAllowance(
  userId: string,
  dayKey: string,
  onData: (startedEpisodeKeys: string[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const safeDayKey = clampString(dayKey, 16);
  const ref = doc(db, 'users', userId, 'dailyAllowance', safeDayKey);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData([]);
        return;
      }
      const data = snap.data();
      const raw = Array.isArray(data.startedEpisodeKeys)
        ? data.startedEpisodeKeys.map((k: unknown) => String(k || '').trim()).filter(Boolean)
        : [];
      onData(Array.from(new Set(raw)));
    },
    (error) => {
      if (onError) onError(error);
    }
  );
}

export async function recordUserDailyAllowanceEpisode(
  userId: string,
  dayKey: string,
  startedEpisodeKeys: string[]
): Promise<void> {
  const safeDayKey = clampString(dayKey, 16);
  const ref = doc(db, 'users', userId, 'dailyAllowance', safeDayKey);
  const cleanKeys = Array.from(
    new Set(startedEpisodeKeys.map((k) => clampString(k, 160)).filter(Boolean))
  ).slice(0, 50);

  try {
    await setDoc(ref, {
      userId,
      dayKey: safeDayKey,
      startedEpisodeKeys: cleanKeys,
      usedCount: cleanKeys.length,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isFirestoreOfflineError(error)) return;
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/dailyAllowance/${safeDayKey}`);
  }
}

// ------------------------------------------------------------------
// Premium Membership Applications
// ------------------------------------------------------------------

export async function submitPremiumApplicationToFirestore(params: {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  countryCode: string;
  currency: string;
  amountFormatted: string;
  amountMinor: number;
  paymentProvider: 'stripe';
  paymentStatus: 'application_submitted' | 'checkout_pending';
  stripeSessionId?: string;
  note?: string;
}): Promise<void> {
  const safeId = params.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || `prem-${Date.now()}`;
  const ref = doc(db, 'premiumApplications', safeId);
  try {
    await setDoc(ref, {
      id: safeId,
      uid: params.uid,
      email: clampString(params.email || `${params.uid}@sora.local`, 160),
      displayName: clampString(params.displayName || 'Sora Member', 60),
      countryCode: clampString(params.countryCode || 'NG', 8),
      currency: clampString(params.currency || 'NGN', 8),
      amountFormatted: clampString(params.amountFormatted || '₦500', 32),
      amountMinor: Math.max(0, Math.round(params.amountMinor || 50000)),
      paymentProvider: 'stripe',
      paymentStatus: params.paymentStatus,
      stripeSessionId: clampString(params.stripeSessionId || '', 160),
      note: clampString(params.note || '', 400),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isFirestoreOfflineError(error)) return;
    handleFirestoreError(error, OperationType.CREATE, `premiumApplications/${safeId}`);
  }
}

export function subscribeMyPremiumApplications(
  uid: string,
  onData: (items: PremiumApplicationEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'premiumApplications'), where('uid', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const list: PremiumApplicationEntry[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            uid: String(data.uid || uid),
            email: String(data.email || ''),
            displayName: String(data.displayName || 'Member'),
            countryCode: String(data.countryCode || 'NG'),
            currency: String(data.currency || 'NGN'),
            amountFormatted: String(data.amountFormatted || '₦500'),
            amountMinor: Number(data.amountMinor) || 50000,
            paymentProvider: 'stripe' as const,
            paymentStatus:
              (data.paymentStatus as PremiumApplicationEntry['paymentStatus']) ||
              'application_submitted',
            stripeSessionId: typeof data.stripeSessionId === 'string' ? data.stripeSessionId : '',
            note: typeof data.note === 'string' ? data.note : '',
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
    }
  );
}

export function subscribeAllPremiumApplications(
  onData: (items: PremiumApplicationEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'premiumApplications'),
    (snap) => {
      const list: PremiumApplicationEntry[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            uid: String(data.uid || ''),
            email: String(data.email || ''),
            displayName: String(data.displayName || 'Member'),
            countryCode: String(data.countryCode || 'NG'),
            currency: String(data.currency || 'NGN'),
            amountFormatted: String(data.amountFormatted || '₦500'),
            amountMinor: Number(data.amountMinor) || 50000,
            paymentProvider: 'stripe' as const,
            paymentStatus:
              (data.paymentStatus as PremiumApplicationEntry['paymentStatus']) ||
              'application_submitted',
            stripeSessionId: typeof data.stripeSessionId === 'string' ? data.stripeSessionId : '',
            note: typeof data.note === 'string' ? data.note : '',
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
    }
  );
}

// ------------------------------------------------------------------
// Cross-Device QR Share WebRTC Signaling (qrShareSignals/{shareCode})
// ------------------------------------------------------------------

export interface QrShareSignalDoc {
  code: string;
  senderUid: string;
  receiverUid: string;
  status: 'waiting' | 'paired' | 'closed';
  offerSdp: string;
  offerCandidates: string[];
  answerSdp: string;
  answerCandidates: string[];
  createdAt: number;
  updatedAt: number;
}

function sanitizeShareCodeId(rawCode: string): string {
  return String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function sanitizeCandidateList(candidates: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < candidates.length && out.length < 16; i += 1) {
    const item = String(candidates[i] || '').trim().slice(0, 600);
    if (item) out.push(item);
  }
  return out;
}

function mapQrShareSignalDoc(
  data: Record<string, unknown> | undefined,
  code: string
): QrShareSignalDoc | null {
  if (!data) return null;
  const statusRaw = String(data.status || 'waiting');
  const status: QrShareSignalDoc['status'] =
    statusRaw === 'paired' || statusRaw === 'closed' ? statusRaw : 'waiting';
  return {
    code: String(data.code || code),
    senderUid: String(data.senderUid || ''),
    receiverUid: String(data.receiverUid || ''),
    status,
    offerSdp: String(data.offerSdp || ''),
    offerCandidates: Array.isArray(data.offerCandidates)
      ? data.offerCandidates.filter((x): x is string => typeof x === 'string')
      : [],
    answerSdp: String(data.answerSdp || ''),
    answerCandidates: Array.isArray(data.answerCandidates)
      ? data.answerCandidates.filter((x): x is string => typeof x === 'string')
      : [],
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
  };
}

export async function publishQrShareSignalOffer(params: {
  code: string;
  senderUid: string;
  offerSdp: string;
  offerCandidates: string[];
}): Promise<boolean> {
  const safeCode = sanitizeShareCodeId(params.code);
  const safeUid = clampString(params.senderUid, 128);
  const safeSdp = String(params.offerSdp || '').slice(0, 20000);
  if (safeCode.length < 4 || !safeUid || safeSdp.length < 10) return false;

  const path = `qrShareSignals/${safeCode}`;
  const ref = doc(db, 'qrShareSignals', safeCode);
  try {
    await setDoc(ref, {
      code: safeCode,
      senderUid: safeUid,
      receiverUid: '',
      status: 'waiting',
      offerSdp: safeSdp,
      offerCandidates: sanitizeCandidateList(params.offerCandidates),
      answerSdp: '',
      answerCandidates: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    if (isFirestoreOfflineError(error)) return false;
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateQrShareSignalOfferCandidates(params: {
  code: string;
  offerSdp: string;
  offerCandidates: string[];
}): Promise<void> {
  const safeCode = sanitizeShareCodeId(params.code);
  const safeSdp = String(params.offerSdp || '').slice(0, 20000);
  if (safeCode.length < 4 || safeSdp.length < 10) return;

  const path = `qrShareSignals/${safeCode}`;
  const ref = doc(db, 'qrShareSignals', safeCode);
  try {
    await updateDoc(ref, {
      offerSdp: safeSdp,
      offerCandidates: sanitizeCandidateList(params.offerCandidates),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isFirestoreOfflineError(error) || isDocNotFoundError(error)) return;
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchQrShareSignal(code: string): Promise<QrShareSignalDoc | null> {
  const safeCode = sanitizeShareCodeId(code);
  if (safeCode.length < 4) return null;
  const path = `qrShareSignals/${safeCode}`;
  const ref = doc(db, 'qrShareSignals', safeCode);
  try {
    const snap = await getDocFromServer(ref);
    if (!snap.exists()) return null;
    return mapQrShareSignalDoc(snap.data() as Record<string, unknown>, safeCode);
  } catch (error) {
    if (isFirestoreOfflineError(error)) return null;
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeQrShareSignal(
  code: string,
  onData: (signal: QrShareSignalDoc | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const safeCode = sanitizeShareCodeId(code);
  if (safeCode.length < 4) return () => {};
  const path = `qrShareSignals/${safeCode}`;
  const ref = doc(db, 'qrShareSignals', safeCode);
  return onSnapshot(
    ref,
    (snap) => {
      onData(
        snap.exists()
          ? mapQrShareSignalDoc(snap.data() as Record<string, unknown>, safeCode)
          : null
      );
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export async function submitQrShareSignalAnswer(params: {
  code: string;
  receiverUid: string;
  answerSdp: string;
  answerCandidates: string[];
}): Promise<void> {
  const safeCode = sanitizeShareCodeId(params.code);
  const safeUid = clampString(params.receiverUid, 128);
  const safeSdp = String(params.answerSdp || '').slice(0, 20000);
  if (safeCode.length < 4 || !safeUid || safeSdp.length < 10) return;

  const path = `qrShareSignals/${safeCode}`;
  const ref = doc(db, 'qrShareSignals', safeCode);
  try {
    await updateDoc(ref, {
      receiverUid: safeUid,
      answerSdp: safeSdp,
      answerCandidates: sanitizeCandidateList(params.answerCandidates),
      status: 'paired',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    if (isFirestoreOfflineError(error) || isDocNotFoundError(error)) return;
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function closeQrShareSignal(code: string): Promise<void> {
  const safeCode = sanitizeShareCodeId(code);
  if (safeCode.length < 4) return;
  const path = `qrShareSignals/${safeCode}`;
  const ref = doc(db, 'qrShareSignals', safeCode);
  try {
    await deleteDoc(ref);
  } catch (error) {
    if (isFirestoreOfflineError(error) || isDocNotFoundError(error)) return;
    try {
      await updateDoc(ref, { status: 'closed', updatedAt: serverTimestamp() });
    } catch {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}


