import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  PartyChatMessage,
  PartyParticipant,
  WatchPartyState,
} from './src/types/anime.ts';
import {
  appendMessageIdempotent,
  computeProjectedTime,
  generatePartyCode,
  normalizePartyCode,
  sanitizeChatText,
  sanitizeDisplayName,
} from './src/utils/watchPartyLogic.ts';
import {
  base64ToUint8,
  normalizeQrShareCode,
  uint8ToBase64,
} from './src/utils/qrVideoShareLogic.ts';
import {
  appendShareMessages,
  canRelaySharePayload,
  createShareRoom,
  drainShareInboxForPeer,
  getSharePersistenceInfo,
  getShareRoom,
  joinShareRoom,
  leaveShareRoom,
  verifyRoomParticipant,
  type SharePeerRole,
} from './src/utils/qrShareServerStore.ts';
import {
  buildMangaSpreadSvg,
  fetchAniListMediaById,
  fetchAniListRecommendations,
  resolveLicensedStreamQuery,
  searchAniListCatalog,
} from './src/utils/serverApiLogic.ts';
import { extractAnimeStream } from './src/utils/streamExtractor.ts';
import { fetchAndProxyStream } from './src/utils/hlsProxyLogic.ts';
import { extractMangaChapters, extractMangaPages } from './src/utils/mangaExtractor.ts';
import { resolveAnimeSeasons } from './src/utils/animeSeasonsResolver.ts';
import { resolveAnimeCast } from './src/utils/animeCastResolver.ts';
import {
  probeEpisodeDownloadSize,
  streamEpisodeDownloadToResponse,
} from './src/utils/episodeDownloadServer.ts';
import {
  injectAbsoluteOgMetadata,
  resolveRequestOrigin,
} from './src/utils/ogMetadata.ts';
import {
  clearAdminSkipOverride,
  resolveEpisodeSkipTimes,
  saveAdminSkipOverride,
} from './src/utils/skipTimesResolver.ts';
import {
  buildDailyEpisodeAllowanceKey,
  DAILY_FREE_EPISODE_LIMIT,
  evaluateEpisodeAllowance,
  getLagosViewingDayKey,
  getNextLagosResetTimestamp,
  resolvePremiumPricingForCountry,
  SUPPORTED_PRICING_COUNTRIES,
} from './src/utils/dailyAllowanceLogic.ts';
import {
  fetchAniListNovelById,
  fetchAniListNovelsCatalog,
  fetchRelatedNovelsForMedia,
} from './src/lib/novels/anilistNovels.ts';
import {
  listNovelSources,
  readScrapedNovelChapter,
  resolveNovelChapters,
} from './src/lib/novels/providers/index.ts';
import { verifyAdminBearerToken } from './src/utils/adminAuthServer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);



interface ServerRoom {
  roomCode: string;
  animeSlug: string;
  episodeId: string;
  hostClientId: string;
  hostOnlyControls: boolean;
  isPlaying: boolean;
  positionSeconds: number;
  playbackRate: number;
  updatedAt: number;
  participants: Map<string, PartyParticipant>;
  sockets: Map<string, WebSocket>;
  messages: PartyChatMessage[];
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

interface SocketMeta {
  clientId: string;
  roomCode: string | null;
}

const rooms = new Map<string, ServerRoom>();
const socketMeta = new WeakMap<WebSocket, SocketMeta>();

const ROOM_IDLE_TTL_MS = 5 * 60 * 1000;

function serializeRoom(room: ServerRoom): WatchPartyState {
  return {
    roomCode: room.roomCode,
    animeSlug: room.animeSlug,
    episodeId: room.episodeId,
    hostClientId: room.hostClientId,
    hostOnlyControls: room.hostOnlyControls,
    isPlaying: room.isPlaying,
    positionSeconds: computeProjectedTime({
      positionSeconds: room.positionSeconds,
      isPlaying: room.isPlaying,
      playbackRate: room.playbackRate,
      updatedAt: room.updatedAt,
    }),
    playbackRate: room.playbackRate,
    updatedAt: Date.now(),
    participants: Array.from(room.participants.values()).sort(
      (a, b) => Number(b.isHost) - Number(a.isHost) || a.joinedAt - b.joinedAt
    ),
    messages: room.messages,
  };
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(room: ServerRoom, payload: unknown, excludeClientId?: string): void {
  const serialized = JSON.stringify(payload);
  for (const [cid, sock] of room.sockets.entries()) {
    if (excludeClientId && cid === excludeClientId) continue;
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

function addSystemMessage(room: ServerRoom, text: string): PartyChatMessage {
  const msg: PartyChatMessage = {
    id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    clientId: 'system',
    senderName: 'Watch Party',
    text: sanitizeChatText(text),
    kind: 'system',
    createdAt: Date.now(),
  };
  room.messages = appendMessageIdempotent(room.messages, msg);
  return msg;
}

function detachClientFromCurrentRoom(ws: WebSocket): void {
  const meta = socketMeta.get(ws);
  if (!meta || !meta.roomCode) return;

  const room = rooms.get(meta.roomCode);
  const leavingId = meta.clientId;
  meta.roomCode = null;
  if (!room) return;

  const existingSocket = room.sockets.get(leavingId);
  if (existingSocket && existingSocket !== ws) {
    return;
  }

  const participant = room.participants.get(leavingId);
  room.sockets.delete(leavingId);
  room.participants.delete(leavingId);

  if (participant) {
    const sysMsg = addSystemMessage(room, `${participant.displayName} left the watch party`);
    broadcastToRoom(room, { type: 'party:chat', message: sysMsg });
  }

  if (room.participants.size === 0) {
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    room.cleanupTimer = setTimeout(() => {
      const latest = rooms.get(room.roomCode);
      if (latest && latest.participants.size === 0) {
        rooms.delete(room.roomCode);
      }
    }, ROOM_IDLE_TTL_MS);
    return;
  }

  // Transfer host if the host departed while others remain
  if (room.hostClientId === leavingId) {
    const nextHost = Array.from(room.participants.values()).sort(
      (a, b) => a.joinedAt - b.joinedAt
    )[0];
    if (nextHost) {
      room.hostClientId = nextHost.clientId;
      for (const p of room.participants.values()) {
        p.isHost = p.clientId === nextHost.clientId;
      }
      const hostMsg = addSystemMessage(room, `${nextHost.displayName} is now the host`);
      broadcastToRoom(room, { type: 'party:chat', message: hostMsg });
    }
  }

  broadcastToRoom(room, { type: 'party:state', state: serializeRoom(room) });
}

function createUniqueCode(): string {
  for (let i = 0; i < 12; i += 1) {
    const code = generatePartyCode(6);
    if (!rooms.has(code)) return code;
  }
  return generatePartyCode(8);
}

interface ShareRoomSockets {
  senderWs: WebSocket | null;
  receiverWs: WebSocket | null;
  senderGraceTimer: ReturnType<typeof setTimeout> | null;
  receiverGraceTimer: ReturnType<typeof setTimeout> | null;
}

const shareSocketsByCode = new Map<string, ShareRoomSockets>();
const shareSocketMeta = new WeakMap<
  WebSocket,
  { code: string; role: SharePeerRole; token: string; alive: boolean; missedPongs: number }
>();

function getOrCreateRoomSockets(code: string): ShareRoomSockets {
  let entry = shareSocketsByCode.get(code);
  if (!entry) {
    entry = {
      senderWs: null,
      receiverWs: null,
      senderGraceTimer: null,
      receiverGraceTimer: null,
    };
    shareSocketsByCode.set(code, entry);
  }
  return entry;
}

function clearShareGraceTimer(code: string, role: SharePeerRole): void {
  const entry = shareSocketsByCode.get(code);
  if (!entry) return;
  if (role === 'sender' && entry.senderGraceTimer) {
    clearTimeout(entry.senderGraceTimer);
    entry.senderGraceTimer = null;
  } else if (role === 'receiver' && entry.receiverGraceTimer) {
    clearTimeout(entry.receiverGraceTimer);
    entry.receiverGraceTimer = null;
  }
}

async function deliverShareJson(
  code: string,
  fromRole: SharePeerRole,
  token: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: number; error?: string }> {
  const targetRole: SharePeerRole = fromRole === 'sender' ? 'receiver' : 'sender';
  const sockets = shareSocketsByCode.get(code);
  const targetWs = targetRole === 'sender' ? sockets?.senderWs : sockets?.receiverWs;
  if (targetWs && targetWs.readyState === WebSocket.OPEN) {
    sendJson(targetWs, payload);
    return { ok: true, status: 200 };
  }
  const appended = await appendShareMessages({
    code,
    role: fromRole,
    token,
    messages: [{ kind: 'json', data: payload }],
  });
  return appended.ok
    ? { ok: true, status: 200 }
    : { ok: false, status: appended.status, error: appended.error };
}

async function deliverShareBinary(
  code: string,
  fromRole: SharePeerRole,
  token: string,
  rawBufferOrBase64: Buffer | Uint8Array | ArrayBuffer | string
): Promise<{ ok: boolean; status: number; queueFull?: boolean; error?: string }> {
  const targetRole: SharePeerRole = fromRole === 'sender' ? 'receiver' : 'sender';
  const sockets = shareSocketsByCode.get(code);
  const targetWs = targetRole === 'sender' ? sockets?.senderWs : sockets?.receiverWs;
  if (targetWs && targetWs.readyState === WebSocket.OPEN) {
    if (typeof rawBufferOrBase64 === 'string') {
      const bytes = base64ToUint8(rawBufferOrBase64);
      targetWs.send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
        binary: true,
      });
    } else if (rawBufferOrBase64 instanceof ArrayBuffer) {
      targetWs.send(Buffer.from(rawBufferOrBase64), { binary: true });
    } else {
      targetWs.send(rawBufferOrBase64, { binary: true });
    }
    return { ok: true, status: 200 };
  }
  let b64: string;
  if (typeof rawBufferOrBase64 === 'string') {
    b64 = rawBufferOrBase64;
  } else if (rawBufferOrBase64 instanceof ArrayBuffer) {
    b64 = uint8ToBase64(new Uint8Array(rawBufferOrBase64));
  } else {
    b64 = uint8ToBase64(
      new Uint8Array(
        rawBufferOrBase64.buffer,
        rawBufferOrBase64.byteOffset,
        rawBufferOrBase64.byteLength
      )
    );
  }
  const appended = await appendShareMessages({
    code,
    role: fromRole,
    token,
    messages: [{ kind: 'bin', data: b64 }],
  });
  return appended.ok
    ? { ok: true, status: 200 }
    : {
        ok: false,
        status: appended.status,
        queueFull: appended.queueFull,
        error: appended.error,
      };
}

async function handleShareLeave(code: string, role: SharePeerRole, token: string): Promise<void> {
  const cleanCode = normalizeQrShareCode(code);
  if (!cleanCode) return;
  clearShareGraceTimer(cleanCode, role);
  const sockets = shareSocketsByCode.get(cleanCode);

  if (role === 'sender') {
    if (sockets?.senderWs) {
      shareSocketMeta.delete(sockets.senderWs);
      sockets.senderWs = null;
    }
    if (sockets?.receiverGraceTimer) clearTimeout(sockets.receiverGraceTimer);
    if (sockets?.receiverWs && sockets.receiverWs.readyState === WebSocket.OPEN) {
      sendJson(sockets.receiverWs, { type: 'share:peer_left', role: 'sender' });
    }
    await leaveShareRoom({ code: cleanCode, role: 'sender', token });
    shareSocketsByCode.delete(cleanCode);
    return;
  }

  if (sockets?.receiverWs) {
    shareSocketMeta.delete(sockets.receiverWs);
    sockets.receiverWs = null;
  }
  if (sockets?.senderWs && sockets.senderWs.readyState === WebSocket.OPEN) {
    sendJson(sockets.senderWs, { type: 'share:peer_left', role: 'receiver' });
  }
  await leaveShareRoom({ code: cleanCode, role: 'receiver', token });
}

function detachShareSocket(ws: WebSocket, explicitLeave: boolean): void {
  const meta = shareSocketMeta.get(ws);
  if (!meta) return;
  shareSocketMeta.delete(ws);

  const { code, role, token } = meta;
  if (explicitLeave) {
    void handleShareLeave(code, role, token).catch(() => {});
    return;
  }

  // Passive WebSocket drop (mobile backgrounding, camera switch, proxy idle):
  // Clear only the WS reference so HTTP polling and WS share:resume continue uninterrupted
  // until an explicit share:leave or the 30-minute room TTL expires.
  const sockets = shareSocketsByCode.get(code);
  if (!sockets) return;
  clearShareGraceTimer(code, role);
  if (role === 'sender' && sockets.senderWs === ws) {
    sockets.senderWs = null;
  } else if (role === 'receiver' && sockets.receiverWs === ws) {
    sockets.receiverWs = null;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  const resolveServerBuildId = (): string => {
    const envBuild = (
      process.env.COMMIT_REF ||
      process.env.DEPLOY_ID ||
      process.env.VERCEL_GIT_COMMIT_SHA ||
      process.env.BUILD_ID ||
      ''
    ).trim();
    if (envBuild) return envBuild;
    try {
      const distIndex = path.resolve(__dirname, 'dist', 'index.html');
      if (fs.existsSync(distIndex)) {
        return `dist-${Math.floor(fs.statSync(distIndex).mtimeMs)}`;
      }
    } catch {
      // ignore
    }
    return (process.env.DEV_BUILD_ID || 'sora-dev-stable').trim();
  };
  const SERVER_BUILD_ID = resolveServerBuildId();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeParties: rooms.size, buildId: SERVER_BUILD_ID });
  });

  app.get('/api/app-version', (req, res) => {
    const origin = resolveRequestOrigin({
      forwardedHost: String(req.headers['x-forwarded-host'] || ''),
      host: String(req.headers.host || ''),
      forwardedProto: String(req.headers['x-forwarded-proto'] || req.protocol || 'https'),
      envOrigin: process.env.APP_URL,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      buildId: SERVER_BUILD_ID,
      mainWebUrl: origin || 'https://ais-pre-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app',
      serverNowMs: Date.now(),
    });
  });

  app.use(['/api/stream', '/api/anime', '/api/anilist'], (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, Accept');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/stream/provider-status', (_req, res) => {
    res.json({
      licensedStreamProviderConfigured: Boolean(process.env.LICENSED_STREAM_PROVIDER_URL),
    });
  });

  app.get('/api/stream/resolve', async (req, res) => {
    const result = await resolveLicensedStreamQuery({
      animeId: req.query.animeId ? String(req.query.animeId) : undefined,
      slug: req.query.slug ? String(req.query.slug) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
      season: req.query.season ? String(req.query.season) : undefined,
      episode: req.query.episode ? String(req.query.episode) : undefined,
      audio: req.query.audio ? String(req.query.audio) : undefined,
    });
    res.status(result.status).json(result.body);
  });

  app.get('/api/stream', async (req, res) => {
    const result = await extractAnimeStream({
      title: req.query.title ? String(req.query.title) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
      season: req.query.season ? String(req.query.season) : undefined,
      episode: req.query.episode ? String(req.query.episode) : undefined,
      provider: req.query.provider ? String(req.query.provider) : undefined,
      exclude: req.query.exclude ? String(req.query.exclude) : undefined,
      audio: req.query.audio ? String(req.query.audio) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=300');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/stream/download', async (req, res) => {
    await streamEpisodeDownloadToResponse(req, res, {
      title: req.query.title ? String(req.query.title) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
      season: req.query.season ? String(req.query.season) : undefined,
      episode: req.query.episode ? String(req.query.episode) : undefined,
      audio: req.query.audio ? String(req.query.audio) : undefined,
      quality: req.query.quality ? String(req.query.quality) : undefined,
    });
  });

  app.get('/api/stream/size', async (req, res) => {
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    const result = await probeEpisodeDownloadSize(
      {
        title: req.query.title ? String(req.query.title) : undefined,
        slug: req.query.slug ? String(req.query.slug) : undefined,
        animeId: req.query.animeId ? String(req.query.animeId) : undefined,
        anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
        season: req.query.season ? String(req.query.season) : undefined,
        episode: req.query.episode ? String(req.query.episode) : undefined,
        audio: req.query.audio ? String(req.query.audio) : undefined,
        quality: req.query.quality ? String(req.query.quality) : undefined,
      },
      controller.signal
    );
    if (result.bytes && result.bytes > 0) {
      res.setHeader('Cache-Control', 'public, max-age=1800, stale-while-revalidate=3600');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
    res.json(result);
  });

  app.get('/api/anime/seasons', async (req, res) => {
    const result = await resolveAnimeSeasons({
      title: req.query.title ? String(req.query.title) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=1800, stale-while-revalidate=3600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/anime/cast', async (req, res) => {
    const result = await resolveAnimeCast({
      title: req.query.title ? String(req.query.title) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=1800, stale-while-revalidate=3600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/skip-times', async (req, res) => {
    const animeSlug = String(req.query.animeSlug || '').trim().slice(0, 128);
    const animeTitle = String(req.query.title || '').trim().slice(0, 180);
    const episodeId = String(req.query.episodeId || '').trim().slice(0, 128);
    const episodeNumber = Number(req.query.episode || 1);
    const seasonNumber = req.query.season ? Number(req.query.season) : undefined;
    const anilistId = req.query.anilistId ? Number(req.query.anilistId) : undefined;
    const malId = req.query.malId ? Number(req.query.malId) : undefined;
    const durationSeconds = req.query.duration ? Number(req.query.duration) : undefined;
    const mediaType = req.query.mediaType ? String(req.query.mediaType).slice(0, 32) : undefined;

    if (!animeSlug || !episodeId) {
      res.status(400).json({ error: 'animeSlug and episodeId are required.' });
      return;
    }

    const result = await resolveEpisodeSkipTimes({
      animeSlug,
      animeTitle: animeTitle || animeSlug,
      anilistId: anilistId && Number.isInteger(anilistId) && anilistId > 0 ? anilistId : undefined,
      malId: malId && Number.isInteger(malId) && malId > 0 ? malId : undefined,
      seasonNumber:
        seasonNumber && Number.isInteger(seasonNumber) && seasonNumber > 0
          ? seasonNumber
          : undefined,
      episodeNumber:
        Number.isFinite(episodeNumber) && episodeNumber > 0 ? Math.floor(episodeNumber) : 1,
      episodeId,
      durationSeconds:
        durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
          ? durationSeconds
          : undefined,
      mediaType,
    });

    if (result.source === 'admin') {
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    }
    res.json(result);
  });

  app.post('/api/skip-times/override', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(403).json({ error: authCheck.error || 'Forbidden' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const animeSlug = String(body.animeSlug || '').trim().slice(0, 128);
    const episodeId = String(body.episodeId || '').trim().slice(0, 128);
    if (!animeSlug || !episodeId) {
      res.status(400).json({ error: 'animeSlug and episodeId are required.' });
      return;
    }

    const parseOptionalNum = (val: unknown): number | null => {
      if (val === null || val === undefined || val === '') return null;
      const num = Number(val);
      return Number.isFinite(num) && num >= 0 ? num : null;
    };

    const introStart = parseOptionalNum(body.introStart);
    const introEnd = parseOptionalNum(body.introEnd);
    const outroStart = parseOptionalNum(body.outroStart);
    const outroEnd = parseOptionalNum(body.outroEnd);
    const durationSeconds = parseOptionalNum(body.durationSeconds) ?? undefined;

    const saved = saveAdminSkipOverride({
      animeSlug,
      episodeId,
      introStart,
      introEnd,
      outroStart,
      outroEnd,
      durationSeconds,
      updatedBy: authCheck.email,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(saved);
  });

  app.delete('/api/skip-times/override', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(403).json({ error: authCheck.error || 'Forbidden' });
      return;
    }

    const animeSlug = String(req.query.animeSlug || '').trim().slice(0, 128);
    const episodeId = String(req.query.episodeId || '').trim().slice(0, 128);
    if (!animeSlug || !episodeId) {
      res.status(400).json({ error: 'animeSlug and episodeId are required.' });
      return;
    }

    clearAdminSkipOverride(animeSlug, episodeId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/manga/chapters', async (req, res) => {
    const result = await extractMangaChapters({
      title: req.query.title ? String(req.query.title) : undefined,
      altTitle: req.query.altTitle ? String(req.query.altTitle) : undefined,
      exclude: req.query.exclude ? String(req.query.exclude) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=600, stale-while-revalidate=1200');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/manga/pages', async (req, res) => {
    const result = await extractMangaPages({
      chapterId: req.query.chapterId ? String(req.query.chapterId) : undefined,
      title: req.query.title ? String(req.query.title) : undefined,
      altTitle: req.query.altTitle ? String(req.query.altTitle) : undefined,
      chapterNumber: req.query.chapterNumber ? String(req.query.chapterNumber) : undefined,
      exclude: req.query.exclude ? String(req.query.exclude) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=900, stale-while-revalidate=1800');
    }
    res.status(result.status).json(result.body);
  });

  // ------------------------------------------------------------------
  // Real Multi-Source Novels Engine (AniList Metadata + Live Scrapers)
  // ------------------------------------------------------------------
  app.get('/api/novels', async (req, res) => {
    try {
      const idParam = req.query.id ? Number(req.query.id) : undefined;
      if (idParam && Number.isInteger(idParam) && idParam > 0) {
        const novel = await fetchAniListNovelById(idParam);
        if (!novel) {
          res.status(404).json({ error: 'Novel not found on AniList.' });
          return;
        }
        res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
        res.json({ novel, sources: listNovelSources() });
        return;
      }

      const relatedAnilistId = req.query.relatedToAnilistId
        ? Number(req.query.relatedToAnilistId)
        : undefined;
      const relatedTitle = req.query.relatedTitle ? String(req.query.relatedTitle).trim() : '';
      const relatedMediaType =
        String(req.query.mediaType || 'ANIME').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME';

      if ((relatedAnilistId && Number.isInteger(relatedAnilistId) && relatedAnilistId > 0) || relatedTitle) {
        const novels = await fetchRelatedNovelsForMedia({
          anilistId:
            relatedAnilistId && Number.isInteger(relatedAnilistId) && relatedAnilistId > 0
              ? relatedAnilistId
              : undefined,
          title: relatedTitle || undefined,
          mediaType: relatedMediaType,
        });
        res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
        res.json({ novels, sources: listNovelSources() });
        return;
      }

      const catalog = await fetchAniListNovelsCatalog({
        q: req.query.q ? String(req.query.q) : undefined,
        genre: req.query.genre ? String(req.query.genre) : undefined,
        status: req.query.status ? String(req.query.status) : undefined,
        sort: req.query.sort ? String(req.query.sort) : undefined,
        page: req.query.page ? Number(req.query.page) : 1,
        perPage: req.query.perPage ? Number(req.query.perPage) : 24,
      });
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
      res.json({ ...catalog, sources: listNovelSources() });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to fetch novels metadata from AniList.',
        novels: [],
        sources: listNovelSources(),
      });
    }
  });

  app.get('/api/novels/chapters', async (req, res) => {
    const title = String(req.query.title || '').trim().slice(0, 180);
    const source = req.query.source ? String(req.query.source).trim().slice(0, 40) : undefined;
    const altTitlesRaw = req.query.altTitles ? String(req.query.altTitles).slice(0, 600) : '';
    const altTitles = altTitlesRaw
      ? altTitlesRaw
          .split('||')
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 6)
      : [];

    if (!title) {
      res.status(400).json({
        error: 'Missing required "title" query parameter.',
        availableSources: listNovelSources(),
        chapters: [],
      });
      return;
    }

    try {
      const result = await resolveNovelChapters({ title, altTitles, source });
      if (result.chapters.length > 0) {
        res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
      } else {
        res.setHeader('Cache-Control', 'no-store');
      }
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to fetch chapters from external sources.',
        sourceUsed: null,
        sourceName: null,
        availableSources: listNovelSources(),
        novelTitleMatched: null,
        novelUrl: null,
        chapters: [],
        attemptedSources: [],
      });
    }
  });

  app.get('/api/novels/read', async (req, res) => {
    const url = String(req.query.url || '').trim();
    const source = req.query.source ? String(req.query.source).trim().slice(0, 40) : undefined;

    if (!url) {
      res.status(400).json({ error: 'Missing required "url" query parameter.' });
      return;
    }

    try {
      const chapter = await readScrapedNovelChapter({ url, source });
      res.setHeader('Cache-Control', 'public, max-age=600, stale-while-revalidate=1200');
      res.json({
        title: chapter.title,
        paragraphs: chapter.paragraphs,
        contentText: chapter.contentText,
        wordCount: chapter.wordCount,
        readingTimeMinutes: chapter.readingTimeMinutes,
        sourceUsed: chapter.sourceId,
        sourceName: chapter.sourceName,
        chapterUrl: chapter.chapterUrl,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chapter currently unavailable from external sources';
      const isValidationError =
        /not permitted|invalid target url|blocked|unsupported|missing required|protocol|credentials/i.test(
          msg
        );
      res.status(isValidationError ? 400 : 502).json({
        error: isValidationError
          ? msg
          : 'Chapter currently unavailable from external sources',
        availableSources: listNovelSources(),
      });
    }
  });

  app.options('/api/proxy', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
    res.status(204).end();
  });

  app.get('/api/proxy', async (req, res) => {
    const abortController = new AbortController();
    let activeNodeStream: Readable | null = null;
    res.on('close', () => {
      if (!res.writableFinished) {
        abortController.abort();
        activeNodeStream?.destroy();
      }
    });

    const kindParam = req.query.kind ? String(req.query.kind) : '';
    const audioParam = req.query.audio ? String(req.query.audio).toLowerCase() : '';
    const result = await fetchAndProxyStream({
      url: req.query.url ? String(req.query.url) : undefined,
      referer: req.query.referer ? String(req.query.referer) : undefined,
      userAgent: req.headers['user-agent'] ? String(req.headers['user-agent']) : undefined,
      rangeHeader: req.headers.range ? String(req.headers.range) : undefined,
      kind: kindParam === 'image' ? 'image' : 'stream',
      preferredAudio:
        audioParam === 'dub' ? 'dub' : audioParam === 'sub' ? 'sub' : undefined,
      abortSignal: abortController.signal,
    });

    if (abortController.signal.aborted || res.writableEnded) {
      if (result.upstreamResponse?.body) {
        void result.upstreamResponse.body.cancel().catch(() => {});
      }
      return;
    }

    for (const [key, val] of Object.entries(result.headers)) {
      res.setHeader(key, val);
    }

    if (result.errorBody) {
      res.status(result.status).json(result.errorBody);
      return;
    }

    if (typeof result.manifestBody === 'string') {
      res.status(result.status).send(result.manifestBody);
      return;
    }

    if (result.binaryBody) {
      res.status(result.status).send(Buffer.from(result.binaryBody));
      return;
    }

    if (result.upstreamResponse?.body) {
      res.status(result.status);
      const nodeStream = Readable.fromWeb(
        result.upstreamResponse.body as unknown as NodeWebReadableStream
      );
      activeNodeStream = nodeStream;
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
      return;
    }

    res.status(502).json({ error: 'Empty response from upstream media host.' });
  });

  app.get('/api/anilist/search', async (req, res) => {
    const result = await searchAniListCatalog({
      q: req.query.q ? String(req.query.q) : undefined,
      type: req.query.type ? String(req.query.type) : undefined,
      genre: req.query.genre ? String(req.query.genre) : undefined,
      format: req.query.format ? String(req.query.format) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      sort: req.query.sort ? String(req.query.sort) : undefined,
      year: req.query.year ? String(req.query.year) : undefined,
      page: req.query.page ? String(req.query.page) : undefined,
      perPage: req.query.perPage ? String(req.query.perPage) : undefined,
      discover: req.query.discover ? String(req.query.discover) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/anilist/media', async (req, res) => {
    const result = await fetchAniListMediaById({
      id: req.query.id ? String(req.query.id) : undefined,
      type: req.query.type ? String(req.query.type) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/anilist/recommendations', async (req, res) => {
    const result = await fetchAniListRecommendations({
      id: req.query.id ? String(req.query.id) : undefined,
      type: req.query.type ? String(req.query.type) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/manga/sample-page/:mangaSlug/:chapterNum/:pageNum', (req, res) => {
    const svg = buildMangaSpreadSvg(
      req.params.mangaSlug || 'manga',
      Number(req.params.chapterNum) || 1,
      Number(req.params.pageNum) || 1
    );
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(svg);
  });

  app.get('/api/party/:code', (req, res) => {
    const normalized = normalizePartyCode(req.params.code || '');
    if (!normalized) {
      res.status(400).json({ error: 'Invalid party code format.' });
      return;
    }
    const room = rooms.get(normalized);
    if (!room) {
      res.status(404).json({ exists: false });
      return;
    }
    res.json({
      exists: true,
      roomCode: room.roomCode,
      animeSlug: room.animeSlug,
      episodeId: room.episodeId,
      participantCount: room.participants.size,
    });
  });

  // ------------------------------------------------------------------
  // Authoritative Daily Free Anime Episode Allowance (8:00 AM Africa/Lagos Reset)
  // ------------------------------------------------------------------
  const serverAllowanceLedger = new Map<string, Set<string>>();

  function resolveAllowanceBucketKeys(req: express.Request, actorId?: string): string[] {
    const dayKey = getLagosViewingDayKey(Date.now());
    const forwarded = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'local')
      .split(',')[0]
      .trim()
      .slice(0, 64);
    const cleanActor = String(actorId || '').trim().slice(0, 128);
    const keys: string[] = [];
    if (cleanActor) {
      keys.push(`${dayKey}::uid:${cleanActor}`);
    }
    if (forwarded) {
      keys.push(`${dayKey}::ip:${forwarded}`);
    }
    return keys.length > 0 ? keys : [`${dayKey}::anon`];
  }

  function getMergedServerStartedEpisodes(
    bucketKeys: string[],
    clientReported: string[] = []
  ): string[] {
    const merged = new Set<string>();
    for (const k of clientReported) {
      const clean = String(k || '').trim().toLowerCase().slice(0, 160);
      if (clean) merged.add(clean);
    }
    for (const bk of bucketKeys) {
      const set = serverAllowanceLedger.get(bk);
      if (set) {
        for (const item of set) merged.add(item);
      }
    }
    return Array.from(merged);
  }

  function saveMergedServerStartedEpisodes(bucketKeys: string[], episodeKeys: string[]): void {
    for (const bk of bucketKeys) {
      let set = serverAllowanceLedger.get(bk);
      if (!set) {
        set = new Set<string>();
        serverAllowanceLedger.set(bk, set);
      }
      for (const ek of episodeKeys) {
        set.add(ek);
      }
    }
  }

  app.get('/api/allowance/status', (req, res) => {
    const nowMs = Date.now();
    const dayKey = getLagosViewingDayKey(nowMs);
    const nextResetMs = getNextLagosResetTimestamp(nowMs);
    const actorId = req.query.actorId ? String(req.query.actorId) : undefined;
    const bucketKeys = resolveAllowanceBucketKeys(req, actorId);
    const startedEpisodeKeys = getMergedServerStartedEpisodes(bucketKeys);
    const usedCount = startedEpisodeKeys.length;
    const remainingCount = Math.max(0, DAILY_FREE_EPISODE_LIMIT - usedCount);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      dayKey,
      timezone: 'Africa/Lagos',
      resetHourLocal: '08:00 WAT',
      serverNowMs: nowMs,
      nextResetMs,
      maxAllowance: DAILY_FREE_EPISODE_LIMIT,
      startedEpisodeKeys,
      usedCount,
      remainingCount,
    });
  });

  app.post('/api/allowance/consume', (req, res) => {
    const nowMs = Date.now();
    const dayKey = getLagosViewingDayKey(nowMs);
    const nextResetMs = getNextLagosResetTimestamp(nowMs);
    const body = (req.body || {}) as Record<string, unknown>;
    const actorId = typeof body.actorId === 'string' ? body.actorId : undefined;
    const animeSlug = String(body.animeSlug || '').trim().slice(0, 128);
    const episodeId = String(body.episodeId || '').trim().slice(0, 128);
    const isUnlimited = Boolean(body.isUnlimited);
    const clientKeys = Array.isArray(body.startedEpisodeKeys)
      ? body.startedEpisodeKeys.map((k) => String(k || '').trim()).filter(Boolean)
      : [];

    if (!animeSlug || !episodeId) {
      res.status(400).json({ error: 'animeSlug and episodeId are required.' });
      return;
    }

    const bucketKeys = resolveAllowanceBucketKeys(req, actorId);
    const currentStarted = getMergedServerStartedEpisodes(bucketKeys, clientKeys);
    const targetKey = buildDailyEpisodeAllowanceKey(animeSlug, episodeId);

    const evaluation = evaluateEpisodeAllowance({
      startedEpisodeKeys: currentStarted,
      targetEpisodeKey: targetKey,
      isUnlimited,
      maxAllowance: DAILY_FREE_EPISODE_LIMIT,
    });

    if (evaluation.allowed) {
      saveMergedServerStartedEpisodes(bucketKeys, evaluation.updatedStartedEpisodeKeys);
    } else {
      saveMergedServerStartedEpisodes(bucketKeys, currentStarted);
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...evaluation,
      dayKey,
      timezone: 'Africa/Lagos',
      resetHourLocal: '08:00 WAT',
      serverNowMs: nowMs,
      nextResetMs,
    });
  });

  // ------------------------------------------------------------------
  // Country-Aware Premium Membership & Stripe Checkout Readiness
  // ------------------------------------------------------------------
  app.get('/api/premium/pricing', (req, res) => {
    const queryCountry = req.query.country ? String(req.query.country) : '';
    const headerCountry =
      String(
        req.headers['x-appengine-country'] ||
          req.headers['cf-ipcountry'] ||
          req.headers['x-country-code'] ||
          ''
      )
        .trim()
        .toUpperCase();

    const effectiveCountry = (queryCountry || headerCountry || 'NG').trim().toUpperCase();
    const tier = resolvePremiumPricingForCountry(effectiveCountry);
    const stripeConfigured = Boolean((process.env.STRIPE_SECRET_KEY || '').trim());

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      detectedCountry: effectiveCountry,
      pricing: tier,
      supportedCountries: SUPPORTED_PRICING_COUNTRIES,
      paymentProvider: 'stripe',
      stripeConfigured,
    });
  });

  app.post('/api/premium/create-checkout-session', async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const countryCode = String(body.countryCode || 'NG').trim().toUpperCase();
    const email = String(body.email || '').trim().slice(0, 160);
    const uid = String(body.uid || '').trim().slice(0, 128);
    const tier = resolvePremiumPricingForCountry(countryCode);
    const stripeSecretKey = (process.env.STRIPE_SECRET_KEY || '').trim();

    if (!uid || !email) {
      res.status(400).json({ error: 'Please sign in with your Sora account to apply for Premium Membership.' });
      return;
    }

    if (stripeSecretKey) {
      try {
        const origin =
          (process.env.APP_URL || '').trim().replace(/\/+$/, '') ||
          `${req.protocol}://${req.get('host')}`;
        const form = new URLSearchParams();
        form.set('mode', 'subscription');
        form.set('customer_email', email);
        form.set('client_reference_id', uid);
        form.set('success_url', `${origin}/profile?premium_checkout=success`);
        form.set('cancel_url', `${origin}/profile?premium_checkout=cancelled`);
        form.set('line_items[0][quantity]', '1');
        form.set('line_items[0][price_data][currency]', tier.currency.toLowerCase());
        form.set('line_items[0][price_data][unit_amount]', String(tier.amountMinor));
        form.set('line_items[0][price_data][recurring][interval]', 'month');
        form.set('line_items[0][price_data][product_data][name]', 'Sora Premium Membership');
        form.set(
          'line_items[0][price_data][product_data][description]',
          'Unlimited daily anime episodes and supporter recognition on Sora.'
        );

        const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeSecretKey}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
          signal: AbortSignal.timeout(8000),
        });

        if (stripeRes.ok) {
          const session = (await stripeRes.json()) as { id?: string; url?: string };
          if (session.url) {
            res.json({
              ok: true,
              mode: 'stripe_redirect',
              stripeConfigured: true,
              sessionId: session.id || '',
              checkoutUrl: session.url,
              pricing: tier,
            });
            return;
          }
        }
      } catch {
        // Fall through to application-recorded status if live Stripe session creation fails
      }
    }

    // Security requirement: Do NOT automatically grant unlimited viewing before verified payment
    res.json({
      ok: true,
      mode: 'application_recorded',
      stripeConfigured: false,
      pricing: tier,
      message:
        'Your Premium Membership application has been recorded. Live Stripe checkout credentials are being finalized; your account remains active on the standard plan until payment verification is completed.',
    });
  });

  // ── Hybrid HTTP QR Video Share Relay & Signaling (works when WS proxies reject upgrade) ──
  app.use('/api/share', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const handleShareCreateRequest = async (_req: express.Request, res: express.Response) => {
    try {
      const room = await createShareRoom();
      const persistence = getSharePersistenceInfo();
      getOrCreateRoomSockets(room.code);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Sora-Share-Persistence', persistence.persistent ? 'persistent' : 'ephemeral');
      res.json({
        ok: true,
        code: room.code,
        token: room.senderToken,
        ephemeral: !persistence.persistent,
        persistence: persistence.backend,
        supportsWebSocket: true,
      });
    } catch (err) {
      res.status(503).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to create QR share session.',
      });
    }
  };

  app.post('/api/share/create', handleShareCreateRequest);
  app.get('/api/share/create', handleShareCreateRequest);

  app.post('/api/share/join', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body || {}) as Record<string, unknown>;
    const cleanCode = normalizeQrShareCode(String(body.code || ''));
    const existingSockets = cleanCode ? shareSocketsByCode.get(cleanCode) : undefined;
    const allowReclaim = Boolean(
      !existingSockets?.receiverWs || existingSockets.receiverWs.readyState !== WebSocket.OPEN
    );
    const joined = await joinShareRoom(String(body.code || ''), {
      allowReclaimIfReceiverSocketClosed: allowReclaim,
      previousToken: typeof body.previousToken === 'string' ? body.previousToken : null,
    });
    if (!joined.ok) {
      res.status(joined.status).json({ ok: false, error: joined.error });
      return;
    }
    const sockets = getOrCreateRoomSockets(joined.room.code);
    if (sockets.senderWs && sockets.senderWs.readyState === WebSocket.OPEN) {
      sendJson(sockets.senderWs, { type: 'share:peer_joined', code: joined.room.code });
    }
    const persistence = getSharePersistenceInfo();
    res.setHeader('X-Sora-Share-Persistence', persistence.persistent ? 'persistent' : 'ephemeral');
    res.json({
      ok: true,
      code: joined.room.code,
      token: joined.receiverToken,
      ephemeral: !persistence.persistent,
      persistence: persistence.backend,
      supportsWebSocket: true,
    });
  });

  app.post('/api/share/send', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body || {}) as Record<string, unknown>;
    const code = normalizeQrShareCode(String(body.code || ''));
    const role = body.role === 'receiver' ? 'receiver' : body.role === 'sender' ? 'sender' : null;
    const token = String(body.token || '');

    if (!code || !role) {
      res.status(404).json({ ok: false, error: 'Share session expired or was closed.' });
      return;
    }

    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const targetRole: SharePeerRole = role === 'sender' ? 'receiver' : 'sender';
    const sockets = shareSocketsByCode.get(code);
    const targetWs = targetRole === 'sender' ? sockets?.senderWs : sockets?.receiverWs;

    if (targetWs && targetWs.readyState === WebSocket.OPEN) {
      const room = await getShareRoom(code);
      if (!room) {
        res.status(404).json({ ok: false, error: 'Share session expired or was closed.' });
        return;
      }
      if (!verifyRoomParticipant(room, role, token)) {
        res.status(403).json({ ok: false, error: 'Unauthorized share participant.' });
        return;
      }
      clearShareGraceTimer(room.code, role);
      for (let i = 0; i < rawMessages.length; i += 1) {
        const item = rawMessages[i] as Record<string, unknown> | null;
        if (!item || typeof item !== 'object') continue;
        if (item.kind === 'bin' && typeof item.data === 'string') {
          const guard = canRelaySharePayload(room, role, 'bin');
          if (!guard.ok) {
            res.status(guard.status).json({ ok: false, error: guard.error });
            return;
          }
          await deliverShareBinary(room.code, role, token, item.data);
        } else if (item.kind === 'json' && item.data && typeof item.data === 'object') {
          const payloadData = item.data as Record<string, unknown>;
          const guard = canRelaySharePayload(room, role, 'json', String(payloadData.type || ''));
          if (!guard.ok) {
            res.status(guard.status).json({ ok: false, error: guard.error });
            return;
          }
          await deliverShareJson(room.code, role, token, payloadData);
        }
      }
      res.json({ ok: true, acceptedCount: rawMessages.length });
      return;
    }

    const sanitizedMessages: Array<{ kind: 'json' | 'bin'; data: unknown }> = [];
    for (let i = 0; i < rawMessages.length; i += 1) {
      const item = rawMessages[i] as Record<string, unknown> | null;
      if (!item || typeof item !== 'object') continue;
      if (item.kind === 'bin' && typeof item.data === 'string') {
        sanitizedMessages.push({ kind: 'bin', data: item.data });
      } else if (item.kind === 'json' && item.data && typeof item.data === 'object') {
        sanitizedMessages.push({ kind: 'json', data: item.data });
      }
    }

    const relayed = await appendShareMessages({
      code,
      role,
      token,
      messages: sanitizedMessages,
    });
    if (!relayed.ok) {
      if (relayed.queueFull) {
        res.json({ ok: false, queueFull: true, acceptedCount: relayed.acceptedCount || 0 });
        return;
      }
      res.status(relayed.status).json({ ok: false, error: relayed.error || 'Share transfer failed.' });
      return;
    }
    clearShareGraceTimer(code, role);
    res.json({ ok: true, acceptedCount: relayed.acceptedCount });
  });

  app.get('/api/share/poll', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const code = normalizeQrShareCode(String(req.query.code || ''));
    const roleRaw = String(req.query.role || '');
    const role: SharePeerRole | null =
      roleRaw === 'sender' ? 'sender' : roleRaw === 'receiver' ? 'receiver' : null;
    const token = String(req.query.token || '');
    const afterSeq = Math.max(0, Math.floor(Number(req.query.after || 0) || 0));

    if (!code || !role) {
      res.status(404).json({ ok: false, error: 'Share session expired or was closed.' });
      return;
    }
    const drained = await drainShareInboxForPeer({ code, role, token, afterSeq });
    if (!drained.ok) {
      res.status(drained.status).json({ ok: false, error: drained.error });
      return;
    }
    clearShareGraceTimer(code, role);
    res.json({ ok: true, items: drained.items, latestSeq: drained.latestSeq });
  });

  app.post('/api/share/leave', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body || {}) as Record<string, unknown>;
    const code = normalizeQrShareCode(String(body.code || ''));
    const role = body.role === 'receiver' ? 'receiver' : body.role === 'sender' ? 'sender' : null;
    const token = String(body.token || '');
    if (code && role && token) {
      const room = await getShareRoom(code);
      if (room && verifyRoomParticipant(room, role, token)) {
        await handleShareLeave(room.code, role, token);
      }
    }
    res.json({ ok: true });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  const shareWss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

  const shareKeepaliveInterval = setInterval(() => {
    shareWss.clients.forEach((client) => {
      const meta = shareSocketMeta.get(client);
      if (meta) {
        if (!meta.alive) {
          meta.missedPongs += 1;
          if (meta.missedPongs >= 4) {
            client.terminate();
            return;
          }
        } else {
          meta.missedPongs = 0;
        }
        meta.alive = false;
      }
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.ping();
        } catch {
          // ignore
        }
      }
    });
  }, 15_000);
  if (typeof shareKeepaliveInterval.unref === 'function') {
    shareKeepaliveInterval.unref();
  }

  server.on('upgrade', (request, socket, head) => {
    try {
      const pathname = new URL(request.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws/party') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
        return;
      }
      if (pathname === '/ws/share') {
        shareWss.handleUpgrade(request, socket, head, (ws) => {
          shareWss.emit('connection', ws, request);
        });
      }
    } catch {
      // Leave non-party upgrades untouched so Vite HMR can handle them
    }
  });

  shareWss.on('connection', (ws) => {
    ws.on('pong', () => {
      const meta = shareSocketMeta.get(ws);
      if (meta) {
        meta.alive = true;
        meta.missedPongs = 0;
      }
    });

    ws.on('message', (raw, isBinary) => {
      void (async () => {
        const activeMeta = shareSocketMeta.get(ws);
        if (activeMeta) {
          activeMeta.alive = true;
          activeMeta.missedPongs = 0;
        }

        if (isBinary) {
          if (!activeMeta) return;
          const activeRoom = await getShareRoom(activeMeta.code);
          if (!activeRoom) return;
          const guard = canRelaySharePayload(activeRoom, activeMeta.role, 'bin');
          if (!guard.ok) {
            sendJson(ws, { type: 'share:error', message: guard.error });
            return;
          }
          const payloadBuf = Array.isArray(raw) ? Buffer.concat(raw) : raw;
          await deliverShareBinary(
            activeMeta.code,
            activeMeta.role,
            activeMeta.token,
            payloadBuf instanceof ArrayBuffer ? Buffer.from(payloadBuf) : payloadBuf
          );
          return;
        }

        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        } catch {
          sendJson(ws, { type: 'share:error', message: 'Malformed share packet.' });
          return;
        }

        const type = String(msg.type || '');

        if (type === 'share:ping') {
          sendJson(ws, { type: 'share:pong', serverNowMs: Date.now() });
          return;
        }

        if (type === 'share:create') {
          detachShareSocket(ws, true);
          const room = await createShareRoom();
          const sockets = getOrCreateRoomSockets(room.code);
          sockets.senderWs = ws;
          shareSocketMeta.set(ws, {
            code: room.code,
            role: 'sender',
            token: room.senderToken,
            alive: true,
            missedPongs: 0,
          });
          sendJson(ws, { type: 'share:created', code: room.code, token: room.senderToken });
          return;
        }

        if (type === 'share:join') {
          detachShareSocket(ws, true);
          const cleanCode = normalizeQrShareCode(String(msg.code || ''));
          const existingSockets = cleanCode ? shareSocketsByCode.get(cleanCode) : undefined;
          const allowReclaim = Boolean(
            !existingSockets?.receiverWs || existingSockets.receiverWs.readyState !== WebSocket.OPEN
          );
          const joined = await joinShareRoom(String(msg.code || ''), {
            allowReclaimIfReceiverSocketClosed: allowReclaim,
            previousToken: typeof msg.previousToken === 'string' ? msg.previousToken : null,
          });
          if (!joined.ok) {
            sendJson(ws, { type: 'share:error', message: joined.error });
            return;
          }
          const sockets = getOrCreateRoomSockets(joined.room.code);
          sockets.receiverWs = ws;
          clearShareGraceTimer(joined.room.code, 'receiver');
          shareSocketMeta.set(ws, {
            code: joined.room.code,
            role: 'receiver',
            token: joined.receiverToken,
            alive: true,
            missedPongs: 0,
          });
          sendJson(ws, {
            type: 'share:joined',
            code: joined.room.code,
            token: joined.receiverToken,
          });
          if (sockets.senderWs && sockets.senderWs.readyState === WebSocket.OPEN) {
            sendJson(sockets.senderWs, { type: 'share:peer_joined', code: joined.room.code });
          }
          return;
        }

        if (type === 'share:resume') {
          const code = normalizeQrShareCode(String(msg.code || ''));
          const role: SharePeerRole | null =
            msg.role === 'sender' ? 'sender' : msg.role === 'receiver' ? 'receiver' : null;
          const token = String(msg.token || '');
          const afterSeq = Math.max(0, Math.floor(Number(msg.after || 0) || 0));
          if (!code || !role) {
            sendJson(ws, {
              type: 'share:resume_failed',
              message: 'WebSocket resume unavailable; continuing over HTTP relay.',
            });
            return;
          }
          const drained = await drainShareInboxForPeer({ code, role, token, afterSeq });
          if (!drained.ok) {
            sendJson(ws, {
              type: 'share:resume_failed',
              message: 'WebSocket resume unavailable; continuing over HTTP relay.',
            });
            return;
          }
          const sockets = getOrCreateRoomSockets(drained.room.code);
          clearShareGraceTimer(drained.room.code, role);
          if (role === 'sender') sockets.senderWs = ws;
          else sockets.receiverWs = ws;
          shareSocketMeta.set(ws, {
            code: drained.room.code,
            role,
            token,
            alive: true,
            missedPongs: 0,
          });

          sendJson(ws, { type: 'share:resumed', code: drained.room.code, role });
          for (const item of drained.items) {
            if (item.kind === 'json') {
              sendJson(ws, item.data);
            } else if (item.kind === 'bin' && typeof item.data === 'string') {
              const bytes = base64ToUint8(item.data);
              ws.send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
                binary: true,
              });
            }
          }
          return;
        }

        if (!activeMeta) return;

        if (
          type === 'share:signal' ||
          type === 'share:meta' ||
          type === 'share:ack' ||
          type === 'share:complete' ||
          type === 'share:error'
        ) {
          const activeRoom = await getShareRoom(activeMeta.code);
          if (!activeRoom) return;
          const guard = canRelaySharePayload(activeRoom, activeMeta.role, 'json', type);
          if (!guard.ok) {
            sendJson(ws, { type: 'share:error', message: guard.error });
            return;
          }
          await deliverShareJson(activeMeta.code, activeMeta.role, activeMeta.token, msg);
          return;
        }

        if (type === 'share:leave') {
          detachShareSocket(ws, true);
        }
      })().catch(() => {
        sendJson(ws, { type: 'share:error', message: 'Share relay error.' });
      });
    });

    ws.on('close', () => {
      detachShareSocket(ws, false);
    });
  });

  wss.on('connection', (ws) => {
    const fallbackClientId = `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    socketMeta.set(ws, { clientId: fallbackClientId, roomCode: null });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        sendJson(ws, { type: 'party:error', message: 'Malformed watch party packet.' });
        return;
      }

      const type = String(msg.type || '');
      const clientId = String(msg.clientId || socketMeta.get(ws)?.clientId || fallbackClientId).slice(
        0,
        80
      );

      if (type === 'party:create') {
        detachClientFromCurrentRoom(ws);

        const roomCode = createUniqueCode();
        const displayName = sanitizeDisplayName(
          typeof msg.displayName === 'string' ? msg.displayName : undefined
        );
        const photoURL = typeof msg.photoURL === 'string' ? msg.photoURL.slice(0, 60000) : '';
        const uid = typeof msg.uid === 'string' ? msg.uid.slice(0, 128) : undefined;
        const animeSlug = String(msg.animeSlug || '').slice(0, 128);
        const episodeId = String(msg.episodeId || '').slice(0, 128);

        if (!animeSlug || !episodeId) {
          sendJson(ws, { type: 'party:error', message: 'Select an episode before hosting a party.' });
          return;
        }

        const participant: PartyParticipant = {
          clientId,
          uid,
          displayName,
          photoURL,
          isHost: true,
          joinedAt: Date.now(),
        };

        const room: ServerRoom = {
          roomCode,
          animeSlug,
          episodeId,
          hostClientId: clientId,
          hostOnlyControls: true,
          isPlaying: Boolean(msg.isPlaying),
          positionSeconds: Math.max(0, Number(msg.positionSeconds) || 0),
          playbackRate: Math.min(4, Math.max(0.25, Number(msg.playbackRate) || 1)),
          updatedAt: Date.now(),
          participants: new Map([[clientId, participant]]),
          sockets: new Map([[clientId, ws]]),
          messages: [],
          cleanupTimer: null,
        };

        addSystemMessage(room, `${displayName} started the watch party`);
        rooms.set(roomCode, room);
        socketMeta.set(ws, { clientId, roomCode });

        sendJson(ws, { type: 'party:state', state: serializeRoom(room) });
        return;
      }

      if (type === 'party:join') {
        const normalized = normalizePartyCode(String(msg.roomCode || ''));
        if (!normalized) {
          sendJson(ws, {
            type: 'party:error',
            message: 'Enter a valid 4–16 character party code.',
          });
          return;
        }

        const room = rooms.get(normalized);
        if (!room) {
          sendJson(ws, {
            type: 'party:error',
            message: `Watch party "${normalized}" was not found or has ended.`,
          });
          return;
        }

        const currentMeta = socketMeta.get(ws);
        if (currentMeta?.roomCode && currentMeta.roomCode !== normalized) {
          detachClientFromCurrentRoom(ws);
        }

        if (room.cleanupTimer) {
          clearTimeout(room.cleanupTimer);
          room.cleanupTimer = null;
        }

        const displayName = sanitizeDisplayName(
          typeof msg.displayName === 'string' ? msg.displayName : undefined
        );
        const photoURL = typeof msg.photoURL === 'string' ? msg.photoURL.slice(0, 60000) : '';
        const uid = typeof msg.uid === 'string' ? msg.uid.slice(0, 128) : undefined;
        const alreadyInRoom = room.participants.has(clientId);

        if (room.participants.size === 0) {
          room.hostClientId = clientId;
        }

        const participant: PartyParticipant = {
          clientId,
          uid,
          displayName,
          photoURL,
          isHost: room.hostClientId === clientId,
          joinedAt: room.participants.get(clientId)?.joinedAt || Date.now(),
        };

        room.participants.set(clientId, participant);
        room.sockets.set(clientId, ws);
        socketMeta.set(ws, { clientId, roomCode: normalized });

        if (!alreadyInRoom) {
          addSystemMessage(room, `${displayName} joined the watch party`);
        }

        broadcastToRoom(room, { type: 'party:state', state: serializeRoom(room) });
        return;
      }

      if (type === 'party:playback') {
        const meta = socketMeta.get(ws);
        const normalized = normalizePartyCode(String(msg.roomCode || meta?.roomCode || ''));
        const room = normalized ? rooms.get(normalized) : undefined;
        if (!room) return;

        const isHost = room.hostClientId === clientId;
        if (room.hostOnlyControls && !isHost) {
          sendJson(ws, {
            type: 'party:error',
            message: 'Host-only playback mode is active.',
          });
          return;
        }

        const action = String(msg.action || 'sync');
        const nextPos = Math.max(0, Math.min(86400, Number(msg.positionSeconds) || 0));
        const nextPlaying = Boolean(msg.isPlaying);
        const nextRate = Math.min(4, Math.max(0.25, Number(msg.playbackRate) || 1));
        const nextAnimeSlug =
          typeof msg.animeSlug === 'string' && msg.animeSlug
            ? msg.animeSlug.slice(0, 128)
            : room.animeSlug;
        const nextEpisodeId =
          typeof msg.episodeId === 'string' && msg.episodeId
            ? msg.episodeId.slice(0, 128)
            : room.episodeId;

        const episodeChanged =
          nextAnimeSlug !== room.animeSlug || nextEpisodeId !== room.episodeId;

        room.positionSeconds = nextPos;
        room.isPlaying = nextPlaying;
        room.playbackRate = nextRate;
        room.animeSlug = nextAnimeSlug;
        room.episodeId = nextEpisodeId;
        room.updatedAt = Date.now();

        const sender = room.participants.get(clientId);
        const senderName = sender?.displayName || 'Viewer';
        let sysMsg: PartyChatMessage | null = null;

        if (episodeChanged) {
          const epTitle =
            typeof msg.episodeTitle === 'string' ? msg.episodeTitle.slice(0, 80) : nextEpisodeId;
          sysMsg = addSystemMessage(room, `${senderName} switched playback to ${epTitle}`);
        } else if (action === 'play') {
          sysMsg = addSystemMessage(room, `${senderName} resumed playback`);
        } else if (action === 'pause') {
          sysMsg = addSystemMessage(room, `${senderName} paused playback`);
        } else if (action === 'seek') {
          const mins = Math.floor(nextPos / 60);
          const secs = String(Math.floor(nextPos % 60)).padStart(2, '0');
          sysMsg = addSystemMessage(room, `${senderName} jumped to ${mins}:${secs}`);
        }

        if (sysMsg) {
          broadcastToRoom(room, { type: 'party:chat', message: sysMsg });
        }

        broadcastToRoom(
          room,
          {
            type: 'party:playback',
            action,
            actorClientId: clientId,
            state: serializeRoom(room),
          },
          action === 'heartbeat' ? clientId : undefined
        );
        return;
      }

      if (type === 'party:settings') {
        const meta = socketMeta.get(ws);
        const normalized = normalizePartyCode(String(msg.roomCode || meta?.roomCode || ''));
        const room = normalized ? rooms.get(normalized) : undefined;
        if (!room || room.hostClientId !== clientId) return;

        room.hostOnlyControls = Boolean(msg.hostOnlyControls);
        const sysMsg = addSystemMessage(
          room,
          room.hostOnlyControls
            ? 'Playback locked to host controls'
            : 'All participants can now control playback'
        );
        broadcastToRoom(room, { type: 'party:chat', message: sysMsg });
        broadcastToRoom(room, { type: 'party:state', state: serializeRoom(room) });
        return;
      }

      if (type === 'party:chat') {
        const meta = socketMeta.get(ws);
        const normalized = normalizePartyCode(String(msg.roomCode || meta?.roomCode || ''));
        const room = normalized ? rooms.get(normalized) : undefined;
        if (!room) {
          sendJson(ws, { type: 'party:error', message: 'Join a watch party to send messages.' });
          return;
        }

        const cleanText = sanitizeChatText(typeof msg.text === 'string' ? msg.text : '');
        if (!cleanText) return;

        const participant = room.participants.get(clientId);
        const msgId =
          typeof msg.id === 'string' && msg.id
            ? msg.id.slice(0, 80)
            : `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const chatMsg: PartyChatMessage = {
          id: msgId,
          clientId,
          uid: participant?.uid,
          senderName: participant?.displayName || 'Viewer',
          senderPhoto: participant?.photoURL || '',
          text: cleanText,
          kind: 'chat',
          createdAt: Date.now(),
        };

        const prevLen = room.messages.length;
        room.messages = appendMessageIdempotent(room.messages, chatMsg);
        if (room.messages.length > prevLen || prevLen === 150) {
          broadcastToRoom(room, { type: 'party:chat', message: chatMsg });
        }
        return;
      }

      if (type === 'party:leave') {
        detachClientFromCurrentRoom(ws);
        sendJson(ws, { type: 'party:left' });
      }
    });

    ws.on('close', () => {
      detachClientFromCurrentRoom(ws);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    app.use((req, res, next) => {
      if (/^\/(?:manifest\.webmanifest|manifest\.json|sw\.js|dev-sw\.js)$/i.test(req.path)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
      next();
    });
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: !hmrDisabled,
        ws: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const manifestFile = path.join(distDir, 'manifest.webmanifest');
    const swFile = path.join(distDir, 'sw.js');

    app.get(['/manifest.webmanifest', '/manifest.json'], (req, res) => {
      if (!fs.existsSync(manifestFile)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      if (reqOrigin) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
      } else {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(manifestFile);
    });

    app.get('/sw.js', (_req, res) => {
      if (!fs.existsSync(swFile)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
      res.sendFile(swFile);
    });

    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (/\.(?:png|svg|ico)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      })
    );

    app.get('*', (req, res) => {
      if (/\.(?:png|jpg|jpeg|webp|svg|ico|webmanifest|json|js|css|map|woff2?)$/i.test(req.path)) {
        res.status(404).end();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        const origin = resolveRequestOrigin({
          forwardedHost: String(req.headers['x-forwarded-host'] || ''),
          host: String(req.headers.host || ''),
          forwardedProto: String(req.headers['x-forwarded-proto'] || req.protocol || 'https'),
          envOrigin: process.env.APP_URL,
        });

        if (origin) {
          const html = injectAbsoluteOgMetadata(
            fs.readFileSync(indexHtml, 'utf8'),
            origin,
            req.path || '/'
          );
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.send(html);
          return;
        }
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Production bundle not found. Run npm run build first.');
      }
    });
  }

  const port = Number(process.env.PORT) || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`Sora server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Sora server:', err);
  process.exit(1);
});
