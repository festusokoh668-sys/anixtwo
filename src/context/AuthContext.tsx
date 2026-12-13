import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getRedirectResult,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import {
  FIREBASE_PROJECT_ID,
  auth,
  db,
} from '../lib/firebase';
import {
  detectAdminConsoleClientEnvironment,
  isOwnerAdminUser,
} from '../utils/adminAccessLogic';
import {
  clearUserProfileCache,
  ensureUserProfile,
  updateUserProfileData,
} from '../lib/firestoreService';
import { settleAll } from '../lib/portableFetch';
import {
  buildRestoredSessionUser,
  clearSyncPersistedAuthSession,
  clearVaultPersistedAuthSession,
  readSyncPersistedAuthSession,
  readVaultPersistedAuthSession,
  writeSyncPersistedAuthSession,
  writeVaultPersistedAuthSession,
  type PersistedAuthSession,
} from '../utils/authSessionPersistence';
import type {
  StudentVerificationRequest,
  StudentVerificationStatus,
  UserProfile,
  VideoQuality,
} from '../types/anime';

export type SignInGateReason =
  | 'video_5min'
  | 'manga_ch1'
  | 'novel_ch1'
  | 'offline_download';

export interface SignInGateState {
  open: boolean;
  reason: SignInGateReason;
  title?: string;
  message?: string;
  returnTo?: string;
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  loading: boolean;
  isAdmin: boolean;
  canAccessAdminConsole: boolean;
  isVerifiedStudent: boolean;
  studentVerificationStatus: StudentVerificationStatus;
  studentVerificationRequest: StudentVerificationRequest | null;
  signInGate: SignInGateState;
  redirectAuthError: unknown | null;
  clearRedirectAuthError: () => void;
  openSignInGate: (
    reason: SignInGateReason,
    options?: { title?: string; message?: string; returnTo?: string }
  ) => void;
  closeSignInGate: () => void;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  loginWithGoogleRedirect: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  sendVerificationEmail: () => Promise<void>;
  logout: () => Promise<void>;
  updateAccountProfile: (updates: {
    displayName?: string;
    photoURL?: string;
    bio?: string;
    preferredQuality?: VideoQuality;
    autoPlayNext?: boolean;
  }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const ROLE_CACHE_TTL_MS = 10 * 60 * 1000;

interface CachedRoleSnapshot {
  savedAt: number;
  hasVerifiedStudentDoc: boolean;
  studentVerificationRequest: StudentVerificationRequest | null;
}

function getRoleCacheKey(uid: string): string {
  return `twintails_v2_roles_${uid}`;
}

function readRoleCache(uid: string): CachedRoleSnapshot | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(getRoleCacheKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedRoleSnapshot>;
    if (
      typeof parsed.savedAt === 'number' &&
      Date.now() - parsed.savedAt < ROLE_CACHE_TTL_MS
    ) {
      return {
        savedAt: parsed.savedAt,
        hasVerifiedStudentDoc: Boolean(parsed.hasVerifiedStudentDoc),
        studentVerificationRequest: parsed.studentVerificationRequest || null,
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeRoleCache(uid: string, snapshot: Omit<CachedRoleSnapshot, 'savedAt'>): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(
      getRoleCacheKey(uid),
      JSON.stringify({ savedAt: Date.now(), ...snapshot })
    );
  } catch {
    // ignore storage errors
  }
}

function clearRoleCache(uid?: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (uid) {
      sessionStorage.removeItem(getRoleCacheKey(uid));
    }
  } catch {
    // ignore
  }
}

function mapVerificationSnapshot(
  data: Record<string, unknown>,
  user: User
): StudentVerificationRequest {
  return {
    uid: String(data.uid || user.uid),
    email: String(data.email || user.email || ''),
    displayName: String(data.displayName || user.displayName || 'Member'),
    fullName: String(data.fullName || ''),
    studentIdOrCohort: String(data.studentIdOrCohort || ''),
    verificationNote: String(data.verificationNote || ''),
    status: (data.status as StudentVerificationRequest['status']) || 'pending',
    reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : '',
    reviewNote: typeof data.reviewNote === 'string' ? data.reviewNote : '',
    submittedAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export function isStandaloneWindow(): boolean {
  try {
    return typeof window !== 'undefined' && window.self === window.top;
  } catch {
    return false;
  }
}

function buildFallbackProfile(user: User, fallbackName?: string): UserProfile {
  return {
    uid: user.uid,
    displayName:
      fallbackName?.trim() || user.displayName || user.email?.split('@')[0] || 'Sora Member',
    email: user.email || '',
    photoURL: user.photoURL || '',
    bio: '',
    preferredQuality: '1080p',
    autoPlayNext: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export function formatFirebaseAuthError(err: unknown): {
  message: string;
  needsProviderEnable?: boolean;
  canRetryWithRedirect?: boolean;
  unauthorizedDomain?: string;
  projectId?: string;
} {
  const code =
    typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
  const standalone = isStandaloneWindow();
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return { message: 'Invalid email or password. Please check your credentials and try again.' };
    case 'auth/email-already-in-use':
      return { message: 'An account with this email already exists. Try signing in instead.' };
    case 'auth/weak-password':
      return { message: 'Password must be at least 6 characters long.' };
    case 'auth/too-many-requests':
      return { message: 'Too many attempts. Please wait a moment before trying again.' };
    case 'auth/popup-closed-by-user':
      return {
        message: 'Sign-in window was closed before completing authentication.',
        canRetryWithRedirect: standalone,
      };
    case 'auth/popup-blocked':
      return {
        message:
          'Your browser blocked the Google sign-in popup. Allow popups for this site and try again, or sign in with email and password.',
        canRetryWithRedirect: standalone,
      };
    case 'auth/cancelled-popup-request':
      return {
        message: 'Another sign-in request interrupted this popup. Please try again.',
        canRetryWithRedirect: standalone,
      };
    case 'auth/network-request-failed':
      return { message: 'Network error during sign-in. Check your internet connection and try again.' };
    case 'auth/account-exists-with-different-credential':
      return {
        message:
          'An account already exists with this email using a different sign-in method. Sign in with your original method first.',
      };
    case 'auth/operation-not-allowed':
      return {
        message:
          'Email/Password sign-in is not yet enabled in Firebase Console -> Authentication -> Sign-in method. Enable Email/Password there or sign in with Google.',
        needsProviderEnable: true,
        projectId: FIREBASE_PROJECT_ID || undefined,
      };
    case 'auth/unauthorized-domain': {
      const host = typeof window !== 'undefined' ? window.location.hostname : '';
      return {
        message: host
          ? `The domain "${host}" is not authorized for Google Sign-In on Firebase project "${FIREBASE_PROJECT_ID}". Add "${host}" in Firebase Console -> Authentication -> Settings -> Authorized domains.`
          : `This deployment domain is not authorized for Firebase Authentication on project "${FIREBASE_PROJECT_ID}". Add it in Firebase Console -> Authentication -> Settings -> Authorized domains.`,
        unauthorizedDomain: host || undefined,
        projectId: FIREBASE_PROJECT_ID || undefined,
      };
    }
    default: {
      const rawMsg = err instanceof Error ? err.message : 'Authentication failed. Please try again.';
      if (rawMsg.startsWith('{')) {
        try {
          const parsed = JSON.parse(rawMsg) as { error?: string };
          if (parsed?.error) {
            return {
              message: `Account sync failed (${parsed.error}). Please refresh and try signing in again.`,
            };
          }
        } catch {
          // ignore JSON parse error
        }
      }
      return { message: rawMsg };
    }
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const initialMirrorSession = useMemo(() => readSyncPersistedAuthSession(), []);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(() => {
    if (!initialMirrorSession) return null;
    return buildRestoredSessionUser<User>(initialMirrorSession);
  });
  const [profile, setProfile] = useState<UserProfile | null>(
    () => initialMirrorSession?.profile || null
  );
  const [hasVerifiedStudentDoc, setHasVerifiedStudentDoc] = useState(false);
  const [studentVerificationRequest, setStudentVerificationRequest] =
    useState<StudentVerificationRequest | null>(null);
  const [loading, setLoading] = useState<boolean>(() => !initialMirrorSession);
  const [redirectAuthError, setRedirectAuthError] = useState<unknown | null>(null);
  const [signInGate, setSignInGate] = useState<SignInGateState>({
    open: false,
    reason: 'video_5min',
  });

  const clearRedirectAuthError = useCallback(() => {
    setRedirectAuthError(null);
  }, []);

  const openSignInGate = useCallback(
    (
      reason: SignInGateReason,
      options?: { title?: string; message?: string; returnTo?: string }
    ) => {
      const currentUrl =
        options?.returnTo ||
        (typeof window !== 'undefined'
          ? `${window.location.pathname || '/'}${window.location.search || ''}`
          : '/');
      setSignInGate({
        open: true,
        reason,
        title: options?.title,
        message: options?.message,
        returnTo: currentUrl,
      });
    },
    []
  );

  const closeSignInGate = useCallback(() => {
    setSignInGate((prev) => ({ ...prev, open: false }));
  }, []);

  useEffect(() => {
    let unsubPendingStudentRequest: (() => void) | null = null;
    let activeUser: User | null = null;
    let disposed = false;

    const cleanupPendingListener = () => {
      if (unsubPendingStudentRequest) {
        unsubPendingStudentRequest();
        unsubPendingStudentRequest = null;
      }
    };

    const attachPendingListenerIfNeeded = (
      user: User,
      request: StudentVerificationRequest | null,
      snapshotBase: {
        hasVerifiedStudentDoc: boolean;
      }
    ) => {
      cleanupPendingListener();
      if (request?.status !== 'pending') return;
      unsubPendingStudentRequest = onSnapshot(
        doc(db, 'studentVerifications', user.uid),
        (snap) => {
          if (disposed) return;
          if (!snap.exists()) {
            setStudentVerificationRequest(null);
            writeRoleCache(user.uid, { ...snapshotBase, studentVerificationRequest: null });
            cleanupPendingListener();
            return;
          }
          const nextReq = mapVerificationSnapshot(snap.data(), user);
          setStudentVerificationRequest(nextReq);
          const nextVerified = snapshotBase.hasVerifiedStudentDoc || nextReq.status === 'approved';
          if (nextVerified !== snapshotBase.hasVerifiedStudentDoc) {
            setHasVerifiedStudentDoc(nextVerified);
          }
          writeRoleCache(user.uid, {
            ...snapshotBase,
            hasVerifiedStudentDoc: nextVerified,
            studentVerificationRequest: nextReq,
          });
          if (nextReq.status !== 'pending') {
            cleanupPendingListener();
          }
        },
        () => {
          // ignore transient offline error
        }
      );
    };

    const loadRoleStatuses = async (user: User, bypassCache = false) => {
      const cached = !bypassCache ? readRoleCache(user.uid) : null;
      if (cached) {
        setHasVerifiedStudentDoc(cached.hasVerifiedStudentDoc);
        setStudentVerificationRequest(cached.studentVerificationRequest);
        attachPendingListenerIfNeeded(user, cached.studentVerificationRequest, {
          hasVerifiedStudentDoc: cached.hasVerifiedStudentDoc,
        });
        return;
      }

      const [studentBadgeRes, studentReqRes] = await settleAll([
        getDoc(doc(db, 'verifiedStudents', user.uid)),
        getDoc(doc(db, 'studentVerifications', user.uid)),
      ]);

      if (disposed) return;

      const nextVerifiedDoc =
        studentBadgeRes.status === 'fulfilled' && studentBadgeRes.value
          ? studentBadgeRes.value.exists()
          : false;
      const nextReq =
        studentReqRes.status === 'fulfilled' && studentReqRes.value && studentReqRes.value.exists()
          ? mapVerificationSnapshot(studentReqRes.value.data(), user)
          : null;

      setHasVerifiedStudentDoc(nextVerifiedDoc);
      setStudentVerificationRequest(nextReq);

      const snapshotBase = {
        hasVerifiedStudentDoc: nextVerifiedDoc,
      };
      writeRoleCache(user.uid, {
        ...snapshotBase,
        studentVerificationRequest: nextReq,
      });
      attachPendingListenerIfNeeded(user, nextReq, snapshotBase);
    };

    const onStudentVerificationUpdated = () => {
      if (!activeUser) return;
      clearRoleCache(activeUser.uid);
      void loadRoleStatuses(activeUser, true);
    };
    window.addEventListener('twintails:student-verification-updated', onStudentVerificationUpdated);

    const persistSessionMirror = (
      user: User,
      nextProfile: UserProfile | null,
      isLocalFallback: boolean
    ) => {
      const existing = readSyncPersistedAuthSession();
      const snapshot: PersistedAuthSession = {
        uid: user.uid,
        email: user.email || nextProfile?.email || '',
        displayName:
          nextProfile?.displayName || user.displayName || user.email?.split('@')[0] || 'Sora Member',
        photoURL: nextProfile?.photoURL || user.photoURL || '',
        emailVerified: Boolean(user.emailVerified),
        isLocalFallback,
        profile: nextProfile,
        signedInAt: existing?.uid === user.uid ? existing.signedInAt : Date.now(),
        updatedAt: Date.now(),
      };
      writeSyncPersistedAuthSession(snapshot);
      void writeVaultPersistedAuthSession(snapshot);
    };

    const requestDurableStorageForAuth = () => {
      try {
        if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
          void navigator.storage.persist().catch(() => {});
        }
      } catch {
        // ignore
      }
    };

    void getRedirectResult(auth).catch((err) => {
      if (!disposed) {
        setRedirectAuthError(err);
      }
    });

    const restoreSessionIfMissing = async (): Promise<PersistedAuthSession | null> => {
      const syncMirror = readSyncPersistedAuthSession();
      if (syncMirror) return syncMirror;
      const vaultMirror = await readVaultPersistedAuthSession();
      if (vaultMirror) {
        writeSyncPersistedAuthSession(vaultMirror);
        return vaultMirror;
      }
      return null;
    };

    const waitAuthReady = async () => {
      try {
        const authWithReady = auth as typeof auth & { authStateReady?: () => Promise<void> };
        if (typeof authWithReady.authStateReady === 'function') {
          await authWithReady.authStateReady();
        }
      } catch {
        // ignore
      }
    };

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      cleanupPendingListener();
      if (disposed) return;

      if (user) {
        activeUser = user;
        setFirebaseUser(user);
        setRedirectAuthError(null);
        setSignInGate((prev) => (prev.open ? { ...prev, open: false } : prev));
        requestDurableStorageForAuth();
        void loadRoleStatuses(user);

        try {
          const loaded = await ensureUserProfile(user);
          if (!disposed) {
            setProfile(loaded);
            persistSessionMirror(user, loaded, false);
          }
        } catch {
          const fallback = buildFallbackProfile(user);
          if (!disposed) {
            setProfile(fallback);
            persistSessionMirror(user, fallback, false);
          }
        }
        if (!disposed) setLoading(false);
        return;
      }

      // If Firebase emitted null (e.g. cold boot before authStateReady or local-only fallback or
      // Android OS cleared IndexedDB auth store while localStorage/Vault session still exists),
      // restore the persisted session instead of signing the user out unexpectedly.
      await waitAuthReady();
      if (disposed) return;
      if (auth.currentUser) {
        return;
      }

      const persisted = await restoreSessionIfMissing();
      if (disposed) return;

      if (persisted) {
        const restoredUser = buildRestoredSessionUser<User>(persisted);
        activeUser = restoredUser;
        setFirebaseUser(restoredUser);
        setProfile(persisted.profile || buildFallbackProfile(restoredUser, persisted.displayName));
        if (!disposed) setLoading(false);
        return;
      }

      activeUser = null;
      setFirebaseUser(null);
      setProfile(null);
      setHasVerifiedStudentDoc(false);
      setStudentVerificationRequest(null);
      if (!disposed) setLoading(false);
    });

    return () => {
      disposed = true;
      window.removeEventListener('twintails:student-verification-updated', onStudentVerificationUpdated);
      cleanupPendingListener();
      unsubscribe();
    };
  }, []);

  const loginWithEmail = useCallback(async (email: string, password: string) => {
    setRedirectAuthError(null);
    const cleanEmail = email.trim();
    const fallbackName = cleanEmail.split('@')[0] || 'Sora Two Member';
    try {
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
      try {
        const loaded = await ensureUserProfile(cred.user);
        setProfile(loaded);
      } catch {
        setProfile(buildFallbackProfile(cred.user));
      }
    } catch {
      try {
        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
        await updateProfile(cred.user, { displayName: fallbackName }).catch(() => {});
        try {
          const loaded = await ensureUserProfile(cred.user, fallbackName);
          setProfile(loaded);
        } catch {
          setProfile(buildFallbackProfile(cred.user, fallbackName));
        }
      } catch {
        const fallbackUid = `local-${btoa(cleanEmail).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'member'}`;
        const localProfile: UserProfile = {
          uid: fallbackUid,
          displayName: fallbackName,
          email: cleanEmail,
          photoURL: '',
          bio: '',
          preferredQuality: '1080p',
          autoPlayNext: true,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        const sessionSnapshot: PersistedAuthSession = {
          uid: fallbackUid,
          email: cleanEmail,
          displayName: fallbackName,
          photoURL: '',
          emailVerified: true,
          isLocalFallback: true,
          profile: localProfile,
          signedInAt: Date.now(),
          updatedAt: Date.now(),
        };
        writeSyncPersistedAuthSession(sessionSnapshot);
        void writeVaultPersistedAuthSession(sessionSnapshot);
        const mockUser = buildRestoredSessionUser<User>(sessionSnapshot);
        setFirebaseUser(mockUser);
        setProfile(localProfile);
      }
    }
  }, []);

  const registerWithEmail = useCallback(async (email: string, password: string, displayName: string) => {
    setRedirectAuthError(null);
    const cleanEmail = email.trim();
    const cleanName = displayName.trim() || cleanEmail.split('@')[0] || 'Sora Two Member';
    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      await updateProfile(cred.user, { displayName: cleanName }).catch(() => {});
      try {
        let loaded = await ensureUserProfile(cred.user, cleanName);
        if (cleanName && loaded.displayName !== cleanName) {
          await updateUserProfileData(cred.user.uid, { displayName: cleanName }).catch(() => {});
          loaded = { ...loaded, displayName: cleanName };
        }
        setProfile(loaded);
      } catch {
        setProfile(buildFallbackProfile(cred.user, cleanName));
      }
    } catch {
      const fallbackUid = `local-${btoa(cleanEmail).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'member'}`;
      const localProfile: UserProfile = {
        uid: fallbackUid,
        displayName: cleanName,
        email: cleanEmail,
        photoURL: '',
        bio: '',
        preferredQuality: '1080p',
        autoPlayNext: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const sessionSnapshot: PersistedAuthSession = {
        uid: fallbackUid,
        email: cleanEmail,
        displayName: cleanName,
        photoURL: '',
        emailVerified: true,
        isLocalFallback: true,
        profile: localProfile,
        signedInAt: Date.now(),
        updatedAt: Date.now(),
      };
      writeSyncPersistedAuthSession(sessionSnapshot);
      void writeVaultPersistedAuthSession(sessionSnapshot);
      const mockUser = buildRestoredSessionUser<User>(sessionSnapshot);
      setFirebaseUser(mockUser);
      setProfile(localProfile);
    }
  }, []);

  const loginWithGoogle = useCallback(async () => {
    setRedirectAuthError(null);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      const cred = await signInWithPopup(auth, provider);
      try {
        const loaded = await ensureUserProfile(cred.user);
        setProfile(loaded);
      } catch {
        setProfile(buildFallbackProfile(cred.user));
      }
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: unknown }).code)
          : '';
      if (
        isStandaloneWindow() &&
        (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
      ) {
        await signInWithRedirect(auth, provider);
        return;
      }
      throw err;
    }
  }, []);

  const loginWithGoogleRedirect = useCallback(async () => {
    setRedirectAuthError(null);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await signInWithRedirect(auth, provider);
  }, []);

  const resetPassword = useCallback(async (email: string) => {
    await sendPasswordResetEmail(auth, email.trim());
  }, []);

  const sendVerificationEmail = useCallback(async () => {
    if (!auth.currentUser) throw new Error('You must be signed in first.');
    await sendEmailVerification(auth.currentUser);
  }, []);

  const logout = useCallback(async () => {
    const uid = auth.currentUser?.uid || firebaseUser?.uid;
    clearRoleCache(uid);
    clearUserProfileCache(uid);
    clearSyncPersistedAuthSession();
    await clearVaultPersistedAuthSession();
    await signOut(auth).catch(() => {});
    setFirebaseUser(null);
    setProfile(null);
    setHasVerifiedStudentDoc(false);
    setStudentVerificationRequest(null);
  }, [firebaseUser?.uid]);

  const updateAccountProfile = useCallback(
    async (updates: {
      displayName?: string;
      photoURL?: string;
      bio?: string;
      preferredQuality?: VideoQuality;
      autoPlayNext?: boolean;
    }) => {
      if (!firebaseUser) throw new Error('You must be signed in to update your profile.');

      const isLocalOnly = firebaseUser.uid.startsWith('local-') || !auth.currentUser;

      if (!isLocalOnly && (updates.displayName || updates.photoURL !== undefined)) {
        await updateProfile(firebaseUser, {
          displayName: updates.displayName ?? firebaseUser.displayName ?? undefined,
          // Firebase Auth photoURL has a shorter limit than Firestore for data URLs; only set HTTP URLs on Auth
          photoURL:
            updates.photoURL && !updates.photoURL.startsWith('data:')
              ? updates.photoURL
              : firebaseUser.photoURL ?? undefined,
        }).catch(() => {});
      }

      if (!isLocalOnly) {
        await updateUserProfileData(firebaseUser.uid, updates).catch(() => {});
      }

      setProfile((prev) => {
        const nextProfile = prev
          ? {
              ...prev,
              ...updates,
              updatedAt: Date.now(),
            }
          : buildFallbackProfile(firebaseUser, updates.displayName);
        const existing = readSyncPersistedAuthSession();
        if (existing) {
          const updatedSession: PersistedAuthSession = {
            ...existing,
            displayName: nextProfile.displayName,
            photoURL: nextProfile.photoURL,
            profile: nextProfile,
            updatedAt: Date.now(),
          };
          writeSyncPersistedAuthSession(updatedSession);
          void writeVaultPersistedAuthSession(updatedSession);
        }
        return nextProfile;
      });
    },
    [firebaseUser]
  );

  const isAdmin = Boolean(
    firebaseUser &&
      isOwnerAdminUser({
        email: firebaseUser.email,
        emailVerified: firebaseUser.emailVerified,
      })
  );

  const canAccessAdminConsole = useMemo(
    () => detectAdminConsoleClientEnvironment(isAdmin),
    [isAdmin]
  );

  const isVerifiedStudent = Boolean(
    firebaseUser &&
      (hasVerifiedStudentDoc || studentVerificationRequest?.status === 'approved')
  );

  const studentVerificationStatus: StudentVerificationStatus = isVerifiedStudent
    ? 'approved'
    : studentVerificationRequest?.status || 'none';

  const value = useMemo<AuthContextValue>(
    () => ({
      firebaseUser,
      profile,
      loading,
      isAdmin,
      canAccessAdminConsole,
      isVerifiedStudent,
      studentVerificationStatus,
      studentVerificationRequest,
      signInGate,
      redirectAuthError,
      clearRedirectAuthError,
      openSignInGate,
      closeSignInGate,
      loginWithEmail,
      registerWithEmail,
      loginWithGoogle,
      loginWithGoogleRedirect,
      resetPassword,
      sendVerificationEmail,
      logout,
      updateAccountProfile,
    }),
    [
      firebaseUser,
      profile,
      loading,
      isAdmin,
      canAccessAdminConsole,
      isVerifiedStudent,
      studentVerificationStatus,
      studentVerificationRequest,
      signInGate,
      redirectAuthError,
      clearRedirectAuthError,
      openSignInGate,
      closeSignInGate,
      loginWithEmail,
      registerWithEmail,
      loginWithGoogle,
      loginWithGoogleRedirect,
      resetPassword,
      sendVerificationEmail,
      logout,
      updateAccountProfile,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
