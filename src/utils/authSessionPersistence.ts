import type { UserProfile } from '../types/anime';

export const AUTH_SESSION_STORAGE_KEY = 'sora_auth_session_mirror_v1';
export const AUTH_VAULT_CACHE_NAME = 'sora-auth-vault-v1';
const AUTH_VAULT_URL = 'https://sora.local/__sora_auth/session.json';

export interface PersistedAuthSession {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  emailVerified: boolean;
  isLocalFallback: boolean;
  profile?: UserProfile | null;
  signedInAt: number;
  updatedAt: number;
}

export function serializePersistedAuthSession(session: PersistedAuthSession): string {
  return JSON.stringify(session);
}

export function parsePersistedAuthSession(raw: string | null | undefined): PersistedAuthSession | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedAuthSession>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.uid !== 'string' || !parsed.uid.trim()) return null;
    return {
      uid: parsed.uid.trim(),
      email: typeof parsed.email === 'string' ? parsed.email : '',
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName : '',
      photoURL: typeof parsed.photoURL === 'string' ? parsed.photoURL : '',
      emailVerified: Boolean(parsed.emailVerified),
      isLocalFallback: Boolean(parsed.isLocalFallback),
      profile: parsed.profile && typeof parsed.profile === 'object' ? parsed.profile : null,
      signedInAt:
        typeof parsed.signedInAt === 'number' && Number.isFinite(parsed.signedInAt)
          ? parsed.signedInAt
          : Date.now(),
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

export function readSyncPersistedAuthSession(): PersistedAuthSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return parsePersistedAuthSession(localStorage.getItem(AUTH_SESSION_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeSyncPersistedAuthSession(session: PersistedAuthSession): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(AUTH_SESSION_STORAGE_KEY, serializePersistedAuthSession(session));
  } catch {
    // ignore storage errors
  }
}

export function clearSyncPersistedAuthSession(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export async function writeVaultPersistedAuthSession(
  session: PersistedAuthSession
): Promise<void> {
  try {
    if (typeof caches === 'undefined' || typeof caches.open !== 'function') return;
    const cache = await caches.open(AUTH_VAULT_CACHE_NAME);
    const body = serializePersistedAuthSession(session);
    await cache.put(
      AUTH_VAULT_URL,
      new Response(body, {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      })
    );
  } catch {
    // non-fatal
  }
}

export async function readVaultPersistedAuthSession(): Promise<PersistedAuthSession | null> {
  try {
    if (typeof caches === 'undefined' || typeof caches.open !== 'function') return null;
    const cache = await caches.open(AUTH_VAULT_CACHE_NAME);
    const match = await cache.match(AUTH_VAULT_URL);
    if (!match) return null;
    const text = await match.text();
    return parsePersistedAuthSession(text);
  } catch {
    return null;
  }
}

export async function clearVaultPersistedAuthSession(): Promise<void> {
  try {
    if (typeof caches === 'undefined' || typeof caches.open !== 'function') return;
    const cache = await caches.open(AUTH_VAULT_CACHE_NAME);
    await cache.delete(AUTH_VAULT_URL);
  } catch {
    // non-fatal
  }
}

/**
 * Builds a Firebase-User-compatible object for offline/local-restored sessions so UI
 * components and context hooks never throw if Firebase IndexedDB lags or drops on app clear.
 */
export function buildRestoredSessionUser<TUser>(session: PersistedAuthSession): TUser {
  const userObj = {
    uid: session.uid,
    email: session.email || null,
    displayName: session.displayName || session.email.split('@')[0] || 'Sora Member',
    photoURL: session.photoURL || null,
    emailVerified: Boolean(session.emailVerified),
    isLocalFallback: Boolean(session.isLocalFallback),
    isAnonymous: false,
    providerData: [],
    metadata: {},
    refreshToken: '',
    tenantId: null,
    phoneNumber: null,
    providerId: 'firebase',
    getIdToken: async () => '',
    getIdTokenResult: async () => ({
      token: '',
      expirationTime: '',
      authTime: '',
      issuedAtTime: '',
      signInProvider: null,
      signInSecondFactor: null,
      claims: {},
    }),
    reload: async () => {},
    delete: async () => {},
    toJSON: () => ({
      uid: session.uid,
      email: session.email,
      displayName: session.displayName,
      photoURL: session.photoURL,
    }),
  };
  return userObj as unknown as TUser;
}
