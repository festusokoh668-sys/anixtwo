import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  type Auth,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  setLogLevel,
  type Firestore,
} from 'firebase/firestore';
import { getDownloadURL, getStorage, ref, uploadBytes } from 'firebase/storage';
import defaultFirebaseConfig from '../../firebase-applet-config.json';

const cleanEnv = (val: string | undefined) => val?.trim().replace(/^["']+|["']+$/g, '') || '';

const firebaseConfig = {
  apiKey: cleanEnv(import.meta.env.VITE_FIREBASE_API_KEY) || defaultFirebaseConfig.apiKey,
  authDomain: cleanEnv(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) || defaultFirebaseConfig.authDomain,
  projectId: cleanEnv(import.meta.env.VITE_FIREBASE_PROJECT_ID) || defaultFirebaseConfig.projectId,
  storageBucket:
    cleanEnv(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET) || defaultFirebaseConfig.storageBucket,
  messagingSenderId:
    cleanEnv(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID) ||
    defaultFirebaseConfig.messagingSenderId,
  appId: cleanEnv(import.meta.env.VITE_FIREBASE_APP_ID) || defaultFirebaseConfig.appId,
  firestoreDatabaseId:
    cleanEnv(import.meta.env.VITE_FIREBASE_DATABASE_ID) ||
    defaultFirebaseConfig.firestoreDatabaseId,
};

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

const app = initializeApp(firebaseConfig);

try {
  setLogLevel('silent');
} catch {
  // ignore if unsupported in test environment
}

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
        experimentalAutoDetectLongPolling: true,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    try {
      return initializeFirestore(
        app,
        {
          localCache: memoryLocalCache(),
          experimentalAutoDetectLongPolling: true,
        },
        firebaseConfig.firestoreDatabaseId
      );
    } catch {
      // CRITICAL: Always pass firestoreDatabaseId from config
      return getFirestore(app, firebaseConfig.firestoreDatabaseId);
    }
  }
}

function createAuthInstance(): Auth {
  try {
    return initializeAuth(app, {
      persistence: [
        browserLocalPersistence,
        indexedDBLocalPersistence,
        browserSessionPersistence,
      ],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app);
  }
}

export const db = createFirestoreInstance();
export const auth = createAuthInstance();
export const storage = getStorage(app);

import { isOwnerAdminEmail, normalizeAdminEmail } from '../utils/adminAccessLogic';

export const ADMIN_EMAIL = 'festusokoh668@gmail.com';

export function normalizeEmail(email: string): string {
  return normalizeAdminEmail(email);
}

export function isPrimaryAdminEmail(email: string | null | undefined): boolean {
  return isOwnerAdminEmail(email);
}

export async function compressImageFileToDataUrl(file: File, maxWidth = 800): Promise<string> {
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

    for (const quality of [0.78, 0.6, 0.44]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= 260000) return dataUrl;
    }
    throw new Error('Compressed image exceeds Firestore size limit (260KB). Please choose a smaller image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function uploadMediaAsset(
  storagePath: string,
  file: File,
  fallbackMaxWidth = 960
): Promise<{ url: string; via: 'storage' | 'compressed' }> {
  try {
    const storageRef = ref(storage, storagePath);
    const snapshot = await uploadBytes(storageRef, file, {
      contentType: file.type || 'image/jpeg',
    });
    const downloadUrl = await getDownloadURL(snapshot.ref);
    return { url: downloadUrl, via: 'storage' };
  } catch {
    // Fallback cleanly if Firebase Storage bucket rules aren't provisioned in this project tier
    const dataUrl = await compressImageFileToDataUrl(file, fallbackMaxWidth);
    return { url: dataUrl, via: 'compressed' };
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function isFirestoreOfflineError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code).toLowerCase()
      : '';
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore backend') ||
    msg.includes('network error')
  );
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  if (!isFirestoreOfflineError(error)) {
    console.error('Firestore Error: ', JSON.stringify(errInfo));
  }
  throw new Error(JSON.stringify(errInfo));
}

const CONN_CHECK_STORAGE_KEY = 'twintails_fs_conn_checked_at';
const CONN_CHECK_TTL_MS = 30 * 60 * 1000;

async function testConnection() {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const cacheScope = `${firebaseConfig.projectId}:${firebaseConfig.firestoreDatabaseId}`;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(CONN_CHECK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { scope?: string; checkedAt?: number };
        if (
          parsed.scope === cacheScope &&
          typeof parsed.checkedAt === 'number' &&
          Date.now() - parsed.checkedAt < CONN_CHECK_TTL_MS
        ) {
          return;
        }
      }
    }
  } catch {
    // ignore storage errors
  }

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(
          CONN_CHECK_STORAGE_KEY,
          JSON.stringify({ scope: cacheScope, checkedAt: Date.now() })
        );
      }
    } catch {
      // ignore storage errors
    }
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline') &&
      (!firebaseConfig.projectId || !firebaseConfig.apiKey)
    ) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();
