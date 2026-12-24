import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getStore } from '@netlify/blobs';
import {
  generateQrShareCode,
  normalizeQrShareCode,
} from './qrVideoShareLogic.ts';

export type SharePeerRole = 'sender' | 'receiver';
export type SharePersistenceMode = 'firestore' | 'netlify-blobs' | 'filesystem' | 'custom';

export interface QueuedShareItem {
  seq: number;
  kind: 'json' | 'bin';
  data: unknown;
}

export interface SharedRoomRecord {
  code: string;
  senderToken: string;
  receiverToken: string | null;
  createdAt: number;
  lastActiveAt: number;
  expiresAt: number;
  senderOnline: boolean;
  senderLastActiveAt: number;
  receiverJoined: boolean;
  receiverLastActiveAt: number;
  senderSeq: number;
  receiverSeq: number;
  senderInbox: QueuedShareItem[];
  receiverInbox: QueuedShareItem[];
  version?: number;
}

export interface StoredShareEntry {
  room: SharedRoomRecord;
  etag: string;
}

export interface ShareStoreBackendDriver {
  mode: SharePersistenceMode;
  maxInboxBytes: number;
  createExclusive: (code: string, room: SharedRoomRecord) => Promise<boolean>;
  getWithEtag: (code: string) => Promise<StoredShareEntry | null>;
  replaceIfMatch: (code: string, room: SharedRoomRecord, expectedEtag: string) => Promise<boolean>;
  remove: (code: string) => Promise<void>;
  listCodes: () => Promise<string[]>;
}

export interface SharePersistenceInfo {
  persistent: boolean;
  backend: SharePersistenceMode;
}

export const SHARE_ROOM_TTL_MS = 30 * 60 * 1000;
export const RECEIVER_STALE_RECLAIM_MS = 10_000;
export const MAX_INBOX_FRAMES = 48;
export const DEFAULT_MAX_INBOX_BYTES = 2_600_000;
export const FIRESTORE_MAX_INBOX_BYTES = 650_000;
export const MAX_POLL_RETURN_ITEMS = 24;
export const MAX_POLL_RETURN_BYTES = 2_500_000;
const HEARTBEAT_WRITE_THROTTLE_MS = 2_500;
const PRUNE_SWEEP_INTERVAL_MS = 2 * 60 * 1000;
const MAX_CAS_ATTEMPTS = 12;
const NETLIFY_BLOBS_STORE_NAME = 'sora-qr-share-v1';

let testingBackendOverride: ShareStoreBackendDriver | null = null;
let lastPruneSweepAt = 0;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateSessionToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function estimateQueuedItemBytes(item: QueuedShareItem): number {
  if (item.kind === 'bin' && typeof item.data === 'string') {
    return item.data.length + 32;
  }
  try {
    return JSON.stringify(item.data).length + 32;
  } catch {
    return 128;
  }
}

function estimateInboxBytes(inbox: QueuedShareItem[]): number {
  let total = 0;
  for (let i = 0; i < inbox.length; i += 1) {
    total += estimateQueuedItemBytes(inbox[i]);
  }
  return total;
}

function isRoomExpired(room: Pick<SharedRoomRecord, 'lastActiveAt' | 'expiresAt'>, now: number): boolean {
  if (typeof room.expiresAt === 'number' && room.expiresAt > 0 && now > room.expiresAt) {
    return true;
  }
  return now - room.lastActiveAt > SHARE_ROOM_TTL_MS;
}

function normalizeStoredRoom(raw: unknown): SharedRoomRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<SharedRoomRecord>;
  const code = normalizeQrShareCode(rec.code);
  if (!code || typeof rec.senderToken !== 'string' || !rec.senderToken) return null;
  const now = Date.now();
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : now;
  const lastActiveAt =
    typeof rec.lastActiveAt === 'number' && Number.isFinite(rec.lastActiveAt) ? rec.lastActiveAt : createdAt;
  const expiresAt =
    typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt)
      ? rec.expiresAt
      : lastActiveAt + SHARE_ROOM_TTL_MS;

  return {
    code,
    senderToken: rec.senderToken,
    receiverToken: typeof rec.receiverToken === 'string' && rec.receiverToken ? rec.receiverToken : null,
    createdAt,
    lastActiveAt,
    expiresAt,
    senderOnline: rec.senderOnline !== false,
    senderLastActiveAt:
      typeof rec.senderLastActiveAt === 'number' && Number.isFinite(rec.senderLastActiveAt)
        ? rec.senderLastActiveAt
        : lastActiveAt,
    receiverJoined: Boolean(rec.receiverJoined && rec.receiverToken),
    receiverLastActiveAt:
      typeof rec.receiverLastActiveAt === 'number' && Number.isFinite(rec.receiverLastActiveAt)
        ? rec.receiverLastActiveAt
        : 0,
    senderSeq: typeof rec.senderSeq === 'number' && Number.isFinite(rec.senderSeq) ? rec.senderSeq : 0,
    receiverSeq: typeof rec.receiverSeq === 'number' && Number.isFinite(rec.receiverSeq) ? rec.receiverSeq : 0,
    senderInbox: Array.isArray(rec.senderInbox) ? rec.senderInbox.slice() : [],
    receiverInbox: Array.isArray(rec.receiverInbox) ? rec.receiverInbox.slice() : [],
    version: typeof rec.version === 'number' && Number.isFinite(rec.version) ? rec.version : 1,
  };
}

// ------------------------------------------------------------------
// Backend 1: Firebase Firestore REST API (Service Account OAuth2)
// ------------------------------------------------------------------
interface ServiceAccountCreds {
  projectId: string;
  databaseId: string;
  clientEmail: string;
  privateKey: string;
}

let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

function loadDefaultFirebaseProjectConfig(): { projectId: string; firestoreDatabaseId: string } {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      return {
        projectId: String(parsed.projectId || '').trim(),
        firestoreDatabaseId: String(parsed.firestoreDatabaseId || '(default)').trim() || '(default)',
      };
    }
  } catch {
    // ignore
  }
  return { projectId: '', firestoreDatabaseId: '(default)' };
}

function loadFirestoreServiceAccount(): ServiceAccountCreds | null {
  const defaults = loadDefaultFirebaseProjectConfig();
  const dbIdOverride =
    (process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || '').trim() ||
    defaults.firestoreDatabaseId;

  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      const projectId =
        String(parsed.project_id || process.env.FIREBASE_PROJECT_ID || defaults.projectId).trim();
      const clientEmail = String(parsed.client_email || '').trim();
      const privateKey = String(parsed.private_key || '').replace(/\\n/g, '\n').trim();
      if (projectId && clientEmail && privateKey) {
        return { projectId, databaseId: dbIdOverride, clientEmail, privateKey };
      }
    } catch {
      // ignore invalid JSON
    }
  }

  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  const projectId = (process.env.FIREBASE_PROJECT_ID || defaults.projectId).trim();
  if (projectId && clientEmail && privateKey) {
    return { projectId, databaseId: dbIdOverride, clientEmail, privateKey };
  }

  return null;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getGoogleAccessToken(creds: ServiceAccountCreds): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && Date.now() < cachedAccessToken.expiresAtMs - 60_000) {
    return cachedAccessToken.token;
  }

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64UrlEncode(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      exp: nowSec + 3600,
      iat: nowSec,
    })
  );
  const signingInput = `${header}.${claims}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(creds.privateKey));
  const assertion = `${signingInput}.${signature}`;

  const body = new URLSearchParams();
  body.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  body.set('assertion', assertion);

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`Google OAuth token exchange failed (${res.status}).`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google OAuth response missing access_token.');
  }
  const expiresInMs = Math.max(120, Number(data.expires_in || 3600)) * 1000;
  cachedAccessToken = { token: data.access_token, expiresAtMs: Date.now() + expiresInMs };
  return data.access_token;
}

interface FirestoreDocFields {
  code?: { stringValue?: string };
  expiresAt?: { integerValue?: string };
  payloadJson?: { stringValue?: string };
}

interface FirestoreDocumentResponse {
  name?: string;
  updateTime?: string;
  fields?: FirestoreDocFields;
}

function createFirestoreRestDriver(creds: ServiceAccountCreds): ShareStoreBackendDriver {
  const baseDocCollection = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    creds.projectId
  )}/databases/${encodeURIComponent(creds.databaseId)}/documents/qrShareRooms`;

  const serializeFields = (room: SharedRoomRecord): FirestoreDocFields => ({
    code: { stringValue: room.code },
    expiresAt: { integerValue: String(Math.floor(room.expiresAt)) },
    payloadJson: { stringValue: JSON.stringify(room) },
  });

  return {
    mode: 'firestore',
    maxInboxBytes: FIRESTORE_MAX_INBOX_BYTES,
    async createExclusive(code, room) {
      const token = await getGoogleAccessToken(creds);
      const url = `${baseDocCollection}?documentId=${encodeURIComponent(code)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields: serializeFields(room) }),
      });
      if (res.status === 409) return false;
      if (!res.ok) {
        throw new Error(`Firestore createShareRoom failed (${res.status}).`);
      }
      return true;
    },
    async getWithEtag(code) {
      const token = await getGoogleAccessToken(creds);
      const url = `${baseDocCollection}/${encodeURIComponent(code)}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`Firestore getShareRoom failed (${res.status}).`);
      }
      const doc = (await res.json()) as FirestoreDocumentResponse;
      const rawJson = doc.fields?.payloadJson?.stringValue;
      if (!rawJson) return null;
      try {
        const room = normalizeStoredRoom(JSON.parse(rawJson));
        if (!room) return null;
        return { room, etag: doc.updateTime || String(room.version || 1) };
      } catch {
        return null;
      }
    },
    async replaceIfMatch(code, room, expectedEtag) {
      const token = await getGoogleAccessToken(creds);
      const url =
        `${baseDocCollection}/${encodeURIComponent(code)}` +
        `?currentDocument.updateTime=${encodeURIComponent(expectedEtag)}`;
      const res = await fetch(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields: serializeFields(room) }),
      });
      if (res.status === 400 || res.status === 404 || res.status === 409 || res.status === 412) {
        return false;
      }
      if (!res.ok) {
        throw new Error(`Firestore updateShareRoom failed (${res.status}).`);
      }
      return true;
    },
    async remove(code) {
      const token = await getGoogleAccessToken(creds);
      const url = `${baseDocCollection}/${encodeURIComponent(code)}`;
      await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    },
    async listCodes() {
      const token = await getGoogleAccessToken(creds);
      const res = await fetch(`${baseDocCollection}?pageSize=50`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { documents?: FirestoreDocumentResponse[] };
      const docs = Array.isArray(data.documents) ? data.documents : [];
      const out: string[] = [];
      for (let i = 0; i < docs.length; i += 1) {
        const fullName = docs[i]?.name || '';
        const parts = fullName.split('/');
        const docId = parts.length > 0 ? parts[parts.length - 1] : '';
        const norm = normalizeQrShareCode(docId);
        if (norm) out.push(norm);
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------
// Backend 2: Netlify Blobs (Strong Consistency + ETag Optimistic CAS)
// ------------------------------------------------------------------
function hasNetlifyBlobsEnvironment(): boolean {
  const g = globalThis as Record<string, unknown>;
  if (Boolean(process.env.NETLIFY_BLOBS_CONTEXT || g.netlifyBlobsContext)) {
    return true;
  }
  return Boolean((process.env.NETLIFY_SITE_ID || '').trim() && (process.env.NETLIFY_AUTH_TOKEN || '').trim());
}

function openNetlifyBlobsStore() {
  const explicitSiteId = (process.env.NETLIFY_SITE_ID || '').trim();
  const explicitToken = (process.env.NETLIFY_AUTH_TOKEN || '').trim();
  if (
    explicitSiteId &&
    explicitToken &&
    !process.env.NETLIFY_BLOBS_CONTEXT &&
    !(globalThis as Record<string, unknown>).netlifyBlobsContext
  ) {
    return getStore({
      name: NETLIFY_BLOBS_STORE_NAME,
      consistency: 'strong',
      siteID: explicitSiteId,
      token: explicitToken,
    });
  }
  return getStore({
    name: NETLIFY_BLOBS_STORE_NAME,
    consistency: 'strong',
  });
}

function createNetlifyBlobsDriver(): ShareStoreBackendDriver {
  const keyFor = (code: string) => `rooms/${code}`;
  return {
    mode: 'netlify-blobs',
    maxInboxBytes: DEFAULT_MAX_INBOX_BYTES,
    async createExclusive(code, room) {
      const store = openNetlifyBlobsStore();
      const res = await store.setJSON(keyFor(code), room, {
        onlyIfNew: true,
        metadata: { expiresAt: String(Math.floor(room.expiresAt)) },
      });
      return Boolean(res.modified);
    },
    async getWithEtag(code) {
      const store = openNetlifyBlobsStore();
      const res = await store.getWithMetadata(keyFor(code), {
        type: 'json',
        consistency: 'strong',
      });
      if (!res || !res.data) return null;
      const room = normalizeStoredRoom(res.data);
      if (!room) return null;
      return { room, etag: res.etag || String(room.version || 1) };
    },
    async replaceIfMatch(code, room, expectedEtag) {
      const store = openNetlifyBlobsStore();
      const res = await store.setJSON(keyFor(code), room, {
        onlyIfMatch: expectedEtag,
        metadata: { expiresAt: String(Math.floor(room.expiresAt)) },
      });
      return Boolean(res.modified);
    },
    async remove(code) {
      const store = openNetlifyBlobsStore();
      await store.delete(keyFor(code)).catch(() => {});
    },
    async listCodes() {
      const store = openNetlifyBlobsStore();
      const res = await store.list({ prefix: 'rooms/' });
      const blobs = Array.isArray(res?.blobs) ? res.blobs : [];
      const out: string[] = [];
      for (let i = 0; i < blobs.length; i += 1) {
        const key = String(blobs[i]?.key || '');
        const rawCode = key.startsWith('rooms/') ? key.slice('rooms/'.length) : key;
        const norm = normalizeQrShareCode(rawCode);
        if (norm) out.push(norm);
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------
// Backend 3: Atomic Local Filesystem Store (Local Node / Multi-Process)
// ------------------------------------------------------------------
function resolveFilesystemStoreDir(): string {
  const customDir = (process.env.SORA_QR_SHARE_DIR || '').trim();
  if (customDir) return customDir;
  return path.join(os.tmpdir(), 'sora-qr-share-store-v1');
}

function createFilesystemDriver(): ShareStoreBackendDriver {
  const dir = resolveFilesystemStoreDir();
  const ensureDir = () => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  };
  const fileFor = (code: string) => path.join(dir, `${code}.json`);
  const lockFor = (code: string) => path.join(dir, `${code}.lock`);

  async function withFileLock<T>(code: string, fn: () => T): Promise<T> {
    ensureDir();
    const lockPath = lockFor(code);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        const fd = fs.openSync(lockPath, 'wx');
        try {
          return fn();
        } finally {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
          try {
            fs.unlinkSync(lockPath);
          } catch {
            // ignore
          }
        }
      } catch (err) {
        const codeErr = (err as NodeJS.ErrnoException)?.code;
        if (codeErr !== 'EEXIST') throw err;
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 2000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          // lock released concurrently
        }
        await sleepMs(4 + attempt * 2);
      }
    }
    throw new Error('Timed out acquiring QR share store lock.');
  }

  return {
    mode: 'filesystem',
    maxInboxBytes: DEFAULT_MAX_INBOX_BYTES,
    async createExclusive(code, room) {
      return withFileLock(code, () => {
        const target = fileFor(code);
        if (fs.existsSync(target)) return false;
        const payload = JSON.stringify({ ...room, version: 1 });
        const tmp = path.join(dir, `.${code}.${process.pid}.${Date.now()}.tmp`);
        fs.writeFileSync(tmp, payload, 'utf8');
        fs.renameSync(tmp, target);
        return true;
      });
    },
    async getWithEtag(code) {
      ensureDir();
      const target = fileFor(code);
      if (!fs.existsSync(target)) return null;
      try {
        const raw = fs.readFileSync(target, 'utf8');
        const room = normalizeStoredRoom(JSON.parse(raw));
        if (!room) return null;
        return { room, etag: String(room.version || 1) };
      } catch {
        return null;
      }
    },
    async replaceIfMatch(code, room, expectedEtag) {
      return withFileLock(code, () => {
        const target = fileFor(code);
        if (!fs.existsSync(target)) return false;
        let currentVersion = '0';
        try {
          const raw = fs.readFileSync(target, 'utf8');
          const parsed = normalizeStoredRoom(JSON.parse(raw));
          if (!parsed) return false;
          currentVersion = String(parsed.version || 1);
        } catch {
          return false;
        }
        if (currentVersion !== expectedEtag) {
          return false;
        }
        const nextVersion = Number(currentVersion) + 1;
        const tmp = path.join(dir, `.${code}.${process.pid}.${Date.now()}.tmp`);
        fs.writeFileSync(tmp, JSON.stringify({ ...room, version: nextVersion }), 'utf8');
        fs.renameSync(tmp, target);
        return true;
      });
    },
    async remove(code) {
      ensureDir();
      const target = fileFor(code);
      try {
        if (fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
      } catch {
        // ignore
      }
    },
    async listCodes() {
      ensureDir();
      try {
        const entries = fs.readdirSync(dir);
        const out: string[] = [];
        for (let i = 0; i < entries.length; i += 1) {
          const name = entries[i];
          if (!name.endsWith('.json')) continue;
          const norm = normalizeQrShareCode(name.slice(0, -5));
          if (norm) out.push(norm);
        }
        return out;
      } catch {
        return [];
      }
    },
  };
}

function getActiveBackend(): ShareStoreBackendDriver {
  if (testingBackendOverride) return testingBackendOverride;

  const fsCreds = loadFirestoreServiceAccount();
  if (fsCreds) {
    return createFirestoreRestDriver(fsCreds);
  }
  if (hasNetlifyBlobsEnvironment()) {
    return createNetlifyBlobsDriver();
  }
  return createFilesystemDriver();
}

export function setShareStoreDriverForTesting(driver: ShareStoreBackendDriver | null): void {
  testingBackendOverride = driver;
}

export function getSharePersistenceInfo(): SharePersistenceInfo {
  const backend = getActiveBackend().mode;
  return {
    persistent: true,
    backend,
  };
}

export async function pruneExpiredShareRooms(
  now = Date.now(),
  options?: { force?: boolean }
): Promise<number> {
  if (!options?.force && now - lastPruneSweepAt < PRUNE_SWEEP_INTERVAL_MS) {
    return 0;
  }
  lastPruneSweepAt = now;
  const driver = getActiveBackend();
  const codes = await driver.listCodes().catch(() => [] as string[]);
  let pruned = 0;
  const maxInspect = Math.min(codes.length, 40);
  for (let i = 0; i < maxInspect; i += 1) {
    const code = codes[i];
    const entry = await driver.getWithEtag(code).catch(() => null);
    if (entry && isRoomExpired(entry.room, now)) {
      await driver.remove(code);
      pruned += 1;
    }
  }
  return pruned;
}

export async function createShareRoom(): Promise<SharedRoomRecord> {
  const driver = getActiveBackend();
  void pruneExpiredShareRooms(Date.now()).catch(() => {});

  for (let attempt = 0; attempt < 16; attempt += 1) {
    const code = generateQrShareCode(attempt < 12 ? 6 : 8);
    const now = Date.now();
    const existing = await driver.getWithEtag(code).catch(() => null);
    if (existing) {
      if (isRoomExpired(existing.room, now)) {
        await driver.remove(code);
      } else {
        continue;
      }
    }
    const room: SharedRoomRecord = {
      code,
      senderToken: generateSessionToken(),
      receiverToken: null,
      createdAt: now,
      lastActiveAt: now,
      expiresAt: now + SHARE_ROOM_TTL_MS,
      senderOnline: true,
      senderLastActiveAt: now,
      receiverJoined: false,
      receiverLastActiveAt: 0,
      senderSeq: 0,
      receiverSeq: 0,
      senderInbox: [],
      receiverInbox: [],
      version: 1,
    };
    const created = await driver.createExclusive(code, room);
    if (created) {
      return room;
    }
  }

  throw new Error('Could not allocate a unique QR share session code.');
}

export async function getShareRoom(rawCode: string): Promise<SharedRoomRecord | null> {
  const code = normalizeQrShareCode(rawCode);
  if (!code) return null;
  const driver = getActiveBackend();
  const entry = await driver.getWithEtag(code);
  if (!entry) return null;
  if (isRoomExpired(entry.room, Date.now())) {
    await driver.remove(code);
    return null;
  }
  return entry.room;
}

export async function deleteShareRoom(rawCode: string): Promise<void> {
  const code = normalizeQrShareCode(rawCode);
  if (!code) return;
  const driver = getActiveBackend();
  await driver.remove(code);
}

export function verifyRoomParticipant(
  room: Pick<SharedRoomRecord, 'senderToken' | 'receiverToken'>,
  role: SharePeerRole,
  token: string
): boolean {
  if (!token || typeof token !== 'string' || token.length > 256) return false;
  if (role === 'sender') {
    return constantTimeEqual(room.senderToken, token);
  }
  if (!room.receiverToken) return false;
  return constantTimeEqual(room.receiverToken, token);
}

/**
 * Enforces that a sender can only transmit video metadata/chunks after a
 * receiver device has scanned the QR code and joined the room.
 */
export function canRelaySharePayload(
  room: Pick<SharedRoomRecord, 'receiverJoined' | 'receiverToken'>,
  fromRole: SharePeerRole,
  kind: 'json' | 'bin',
  msgType?: string
): { ok: true } | { ok: false; status: number; error: string } {
  if (fromRole === 'sender') {
    const isTransferMessage =
      kind === 'bin' ||
      msgType === 'share:meta' ||
      msgType === 'share:ack' ||
      msgType === 'share:complete';
    if (isTransferMessage && (!room.receiverJoined || !room.receiverToken)) {
      return {
        ok: false,
        status: 409,
        error: 'Receiver must scan the QR code before videos can be sent.',
      };
    }
  }
  return { ok: true };
}

export function pushToShareInbox(
  room: SharedRoomRecord,
  targetRole: SharePeerRole,
  kind: 'json' | 'bin',
  data: unknown,
  maxBytes = DEFAULT_MAX_INBOX_BYTES
): boolean {
  const now = Date.now();
  room.lastActiveAt = now;
  room.expiresAt = now + SHARE_ROOM_TTL_MS;
  const inbox = targetRole === 'sender' ? room.senderInbox : room.receiverInbox;
  const nextSeq = targetRole === 'sender' ? room.senderSeq + 1 : room.receiverSeq + 1;
  const nextItem: QueuedShareItem = { seq: nextSeq, kind, data };

  if (kind === 'bin') {
    if (inbox.length >= MAX_INBOX_FRAMES) {
      return false;
    }
    if (estimateInboxBytes(inbox) + estimateQueuedItemBytes(nextItem) > maxBytes) {
      return false;
    }
  }

  if (targetRole === 'sender') {
    room.senderSeq = nextSeq;
  } else {
    room.receiverSeq = nextSeq;
  }
  inbox.push(nextItem);
  if (inbox.length > MAX_INBOX_FRAMES + 32) {
    inbox.splice(0, inbox.length - (MAX_INBOX_FRAMES + 32));
  }
  return true;
}

export function drainShareInbox(
  room: SharedRoomRecord,
  role: SharePeerRole,
  afterSeq: number
): { items: QueuedShareItem[]; latestSeq: number } {
  const now = Date.now();
  room.lastActiveAt = now;
  room.expiresAt = now + SHARE_ROOM_TTL_MS;
  if (role === 'sender') {
    room.senderLastActiveAt = now;
  } else {
    room.receiverLastActiveAt = now;
  }
  const inbox = role === 'sender' ? room.senderInbox : room.receiverInbox;
  const unread = inbox.filter((item) => item.seq > afterSeq);
  if (role === 'sender') {
    room.senderInbox = unread;
  } else {
    room.receiverInbox = unread;
  }

  const batch: QueuedShareItem[] = [];
  let batchBytes = 0;
  for (let i = 0; i < unread.length && batch.length < MAX_POLL_RETURN_ITEMS; i += 1) {
    const item = unread[i];
    const itemBytes = estimateQueuedItemBytes(item);
    if (batch.length > 0 && batchBytes + itemBytes > MAX_POLL_RETURN_BYTES) {
      break;
    }
    batch.push(item);
    batchBytes += itemBytes;
  }

  const latestSeq = batch.length > 0 ? batch[batch.length - 1].seq : afterSeq;
  return { items: batch, latestSeq };
}

type CasMutationResult<T> =
  | { outcome: 'ok'; result: T; room: SharedRoomRecord }
  | { outcome: 'not_found' }
  | { outcome: 'conflict' }
  | { outcome: 'abort'; result: T };

async function mutateShareRoomAtomic<T>(
  rawCode: string,
  mutator: (
    room: SharedRoomRecord,
    driver: ShareStoreBackendDriver
  ) =>
    | { action: 'save'; result: T }
    | { action: 'delete'; result: T }
    | { action: 'noop'; result: T }
): Promise<CasMutationResult<T>> {
  const code = normalizeQrShareCode(rawCode);
  if (!code) return { outcome: 'not_found' };
  const driver = getActiveBackend();

  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const entry = await driver.getWithEtag(code);
    if (!entry) return { outcome: 'not_found' };

    const now = Date.now();
    if (isRoomExpired(entry.room, now)) {
      await driver.remove(code);
      return { outcome: 'not_found' };
    }

    const workingRoom: SharedRoomRecord = {
      ...entry.room,
      senderInbox: entry.room.senderInbox.slice(),
      receiverInbox: entry.room.receiverInbox.slice(),
    };
    const decision = mutator(workingRoom, driver);

    if (decision.action === 'noop') {
      return { outcome: 'abort', result: decision.result };
    }
    if (decision.action === 'delete') {
      await driver.remove(code);
      return { outcome: 'ok', result: decision.result, room: workingRoom };
    }

    const ok = await driver.replaceIfMatch(code, workingRoom, entry.etag);
    if (ok) {
      return { outcome: 'ok', result: decision.result, room: workingRoom };
    }
    await sleepMs(8 + attempt * 6 + Math.floor(Math.random() * 14));
  }

  return { outcome: 'conflict' };
}

export async function joinShareRoom(
  rawCode: string,
  options?: { allowReclaimIfReceiverSocketClosed?: boolean; previousToken?: string | null }
): Promise<
  | { ok: true; room: SharedRoomRecord; receiverToken: string }
  | { ok: false; status: number; error: string }
> {
  const code = normalizeQrShareCode(rawCode);
  if (!code) {
    return { ok: false, status: 400, error: 'Invalid QR share code.' };
  }

  const prevTok = typeof options?.previousToken === 'string' ? options.previousToken.trim() : '';

  const cas = await mutateShareRoomAtomic<
    { ok: true; receiverToken: string } | { ok: false; status: number; error: string }
  >(code, (room, driver) => {
    if (!room.senderOnline) {
      return {
        action: 'noop',
        result: {
          ok: false,
          status: 404,
          error: 'Share session expired or sender closed the QR screen.',
        },
      };
    }

    const now = Date.now();
    const sameReceiverRejoin = Boolean(
      prevTok && room.receiverToken && constantTimeEqual(room.receiverToken, prevTok)
    );
    const receiverIsStale =
      Boolean(options?.allowReclaimIfReceiverSocketClosed) &&
      room.receiverLastActiveAt > 0 &&
      now - room.receiverLastActiveAt > RECEIVER_STALE_RECLAIM_MS;

    if (room.receiverJoined && room.receiverToken && !receiverIsStale && !sameReceiverRejoin) {
      return {
        action: 'noop',
        result: {
          ok: false,
          status: 409,
          error: 'Another device is already receiving from this QR code.',
        },
      };
    }

    const token = sameReceiverRejoin && room.receiverToken ? room.receiverToken : generateSessionToken();
    const wasAlreadyPairedSameToken = sameReceiverRejoin && room.receiverJoined;
    room.receiverToken = token;
    room.receiverJoined = true;
    room.receiverLastActiveAt = now;
    room.lastActiveAt = now;
    room.expiresAt = now + SHARE_ROOM_TTL_MS;
    if (!wasAlreadyPairedSameToken) {
      pushToShareInbox(room, 'sender', 'json', { type: 'share:peer_joined', code }, driver.maxInboxBytes);
    }

    return { action: 'save', result: { ok: true, receiverToken: token } };
  });

  if (cas.outcome === 'not_found') {
    return {
      ok: false,
      status: 404,
      error: 'Share session expired or sender closed the QR screen.',
    };
  }
  if (cas.outcome === 'conflict') {
    return {
      ok: false,
      status: 409,
      error: 'Share session busy during pairing. Please try again.',
    };
  }
  if (cas.outcome === 'abort') {
    return cas.result.ok
      ? { ok: false, status: 409, error: 'Share session pairing aborted.' }
      : cas.result;
  }
  if (!cas.result.ok) {
    return cas.result;
  }
  return {
    ok: true,
    room: cas.room,
    receiverToken: cas.result.receiverToken,
  };
}

export type AppendMessagesResult =
  | { ok: true; acceptedCount: number; room: SharedRoomRecord }
  | { ok: false; status: number; error?: string; queueFull?: boolean; acceptedCount?: number };

export async function appendShareMessages(params: {
  code: string;
  role: SharePeerRole;
  token: string;
  messages: Array<{ kind: 'json' | 'bin'; data: unknown }>;
}): Promise<AppendMessagesResult> {
  const { code, role, token, messages } = params;
  const cas = await mutateShareRoomAtomic<
    | { ok: true; acceptedCount: number }
    | { ok: false; status: number; error?: string; queueFull?: boolean; acceptedCount?: number }
  >(code, (room, driver) => {
    if (!verifyRoomParticipant(room, role, token)) {
      return {
        action: 'noop',
        result: { ok: false, status: 403, error: 'Unauthorized share participant.' },
      };
    }

    const activeNow = Date.now();
    room.lastActiveAt = activeNow;
    room.expiresAt = activeNow + SHARE_ROOM_TTL_MS;
    if (role === 'sender') {
      room.senderLastActiveAt = activeNow;
    } else {
      room.receiverLastActiveAt = activeNow;
    }

    const targetRole: SharePeerRole = role === 'sender' ? 'receiver' : 'sender';
    let acceptedCount = 0;

    for (let i = 0; i < messages.length; i += 1) {
      const item = messages[i];
      if (!item || typeof item !== 'object') continue;
      if (item.kind === 'bin' && typeof item.data === 'string') {
        const guard = canRelaySharePayload(room, role, 'bin');
        if (!guard.ok) {
          return {
            action: 'noop',
            result: { ok: false, status: guard.status, error: guard.error },
          };
        }
        const pushed = pushToShareInbox(room, targetRole, 'bin', item.data, driver.maxInboxBytes);
        if (!pushed) {
          return {
            action: acceptedCount > 0 ? 'save' : 'noop',
            result: { ok: false, status: 200, queueFull: true, acceptedCount },
          };
        }
        acceptedCount += 1;
      } else if (item.kind === 'json' && item.data && typeof item.data === 'object') {
        const payloadData = item.data as Record<string, unknown>;
        const guard = canRelaySharePayload(room, role, 'json', String(payloadData.type || ''));
        if (!guard.ok) {
          return {
            action: 'noop',
            result: { ok: false, status: guard.status, error: guard.error },
          };
        }
        pushToShareInbox(room, targetRole, 'json', payloadData, driver.maxInboxBytes);
        acceptedCount += 1;
      }
    }

    return { action: 'save', result: { ok: true, acceptedCount } };
  });

  if (cas.outcome === 'not_found') {
    return { ok: false, status: 404, error: 'Share session expired or was closed.' };
  }
  if (cas.outcome === 'conflict') {
    return { ok: false, status: 503, error: 'Temporary relay conflict. Retrying.' };
  }
  if (cas.outcome === 'abort') {
    return cas.result.ok
      ? { ok: false, status: 409, error: 'Share transfer aborted.' }
      : cas.result;
  }
  if (!cas.result.ok) {
    return cas.result;
  }
  return { ok: true, acceptedCount: cas.result.acceptedCount, room: cas.room };
}

export type DrainPeerInboxResult =
  | { ok: true; items: QueuedShareItem[]; latestSeq: number; room: SharedRoomRecord }
  | { ok: false; status: number; error: string };

export async function drainShareInboxForPeer(params: {
  code: string;
  role: SharePeerRole;
  token: string;
  afterSeq: number;
}): Promise<DrainPeerInboxResult> {
  const { code, role, token, afterSeq } = params;
  let capturedRoom: SharedRoomRecord | null = null;

  const cas = await mutateShareRoomAtomic<
    { ok: true; items: QueuedShareItem[]; latestSeq: number } | { ok: false; status: number; error: string }
  >(code, (room) => {
    capturedRoom = room;
    if (!verifyRoomParticipant(room, role, token)) {
      return {
        action: 'noop',
        result: { ok: false, status: 403, error: 'Unauthorized share participant.' },
      };
    }

    const prevInboxLen = role === 'sender' ? room.senderInbox.length : room.receiverInbox.length;
    const prevHeartbeat = role === 'sender' ? room.senderLastActiveAt : room.receiverLastActiveAt;
    const now = Date.now();
    const drained = drainShareInbox(room, role, afterSeq);
    const nextInboxLen = role === 'sender' ? room.senderInbox.length : room.receiverInbox.length;

    // Avoid redundant storage writes on empty polls unless heartbeat needs refreshing
    const trimmedAckedItems = nextInboxLen < prevInboxLen;
    const heartbeatDue = now - prevHeartbeat >= HEARTBEAT_WRITE_THROTTLE_MS;
    if (!trimmedAckedItems && drained.items.length === 0 && !heartbeatDue) {
      return {
        action: 'noop',
        result: { ok: true, items: drained.items, latestSeq: drained.latestSeq },
      };
    }

    return {
      action: 'save',
      result: { ok: true, items: drained.items, latestSeq: drained.latestSeq },
    };
  });

  if (cas.outcome === 'not_found') {
    return { ok: false, status: 404, error: 'Share session expired or was closed.' };
  }
  if (cas.outcome === 'conflict') {
    return { ok: false, status: 503, error: 'Temporary relay conflict. Retrying.' };
  }
  if (cas.outcome === 'abort') {
    if (!cas.result.ok) {
      return cas.result;
    }
    if (!capturedRoom) {
      return { ok: false, status: 404, error: 'Share session expired or was closed.' };
    }
    return {
      ok: true,
      items: cas.result.items,
      latestSeq: cas.result.latestSeq,
      room: capturedRoom,
    };
  }
  if (!cas.result.ok) {
    return cas.result;
  }
  return {
    ok: true,
    items: cas.result.items,
    latestSeq: cas.result.latestSeq,
    room: cas.room,
  };
}

export async function leaveShareRoom(params: {
  code: string;
  role: SharePeerRole;
  token: string;
}): Promise<{ ok: boolean }> {
  const { code, role, token } = params;
  const cas = await mutateShareRoomAtomic<{ ok: boolean }>(code, (room, driver) => {
    if (!verifyRoomParticipant(room, role, token)) {
      return { action: 'noop', result: { ok: false } };
    }
    if (role === 'sender') {
      room.senderOnline = false;
      return { action: 'delete', result: { ok: true } };
    }
    room.receiverJoined = false;
    room.receiverToken = null;
    room.receiverLastActiveAt = 0;
    pushToShareInbox(
      room,
      'sender',
      'json',
      { type: 'share:peer_left', role: 'receiver' },
      driver.maxInboxBytes
    );
    return { action: 'save', result: { ok: true } };
  });

  if (cas.outcome === 'ok') return cas.result;
  return { ok: true };
}
