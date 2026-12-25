import { clientsClaim } from 'workbox-core';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import {
  getBgFetchJob,
  getDownloadQueueJob,
  getExistingEpisodeSegmentSummary,
  getExistingMangaPageSummary,
  listDownloadQueueJobs,
  putMangaPagesBatch,
  putVideoSegmentsBatch,
  removeBgFetchJob,
  removeDownloadQueueJob,
  saveBgFetchJob,
  saveEpisodeRecord,
  saveMangaChapterRecord,
  upsertDownloadQueueJob,
  type BackgroundFetchJobMeta,
  type BackgroundFetchRequestSlot,
  type OfflineEpisodeRecord,
  type OfflineMangaChapterRecord,
  type OfflineSubtitleTrack,
  type PersistedDownloadJob,
  type StoredMangaPage,
  type StoredVideoSegment,
} from './lib/offlineDbCore';
import {
  buildMangaPageStorageKey,
  buildOfflineChapterKey,
  buildOfflineEpisodeKey,
  buildSegmentStorageKey,
  ensureProxiedMediaUrl,
  isMasterHlsPlaylist,
  parseMasterHlsVariants,
  pickPreferredMasterVariant,
  rewriteMediaPlaylistForOffline,
  unwrapProxyTargetUrl,
} from './utils/offlineManifestLogic';
import {
  buildBgFetchId,
  computeResumedProgress,
  filterMissingIndices,
  getAutoRequeueDelayMs,
  hasBlockingSwTakeoverEpisode,
  hasEarlierPausedEpisode,
  isSoraBgFetchId,
  shouldServiceWorkerTakeOverDownloads,
  sortEpisodeQueueItems,
} from './utils/offlineDownloadResumeLogic';
import { estimateEpisodeDownloadBytes } from './utils/batchDownloadLogic';
import {
  computeEtaSeconds,
  readResponseBytesStreaming,
  resolveNetworkAdaptiveQuality,
  runAdaptiveSegmentPool,
} from './utils/adaptiveNetworkDownloader';
import { fetchWithTimeout, settleAll } from './lib/portableFetch';
import { normalizeSubtitleToWebVtt } from './utils/subtitleLogic';
import { shouldSkipWaitingOnSwInstall } from './utils/appSessionLifecycle';

interface PrecacheManifestItem {
  url: string;
  revision: string | null;
}

interface BackgroundFetchRecordLike {
  request: Request;
  responseReady: Promise<Response>;
}

interface BackgroundFetchRegistrationSwLike {
  id: string;
  downloaded: number;
  downloadTotal: number;
  result: '' | 'success' | 'failure';
  failureReason: string;
  matchAll: () => Promise<BackgroundFetchRecordLike[]>;
}

interface BackgroundFetchManagerSwLike {
  fetch: (
    id: string,
    requests: string[],
    options?: {
      title?: string;
      icons?: Array<{ src: string; sizes?: string; type?: string }>;
      downloadTotal?: number;
    }
  ) => Promise<BackgroundFetchRegistrationSwLike>;
  get: (id: string) => Promise<BackgroundFetchRegistrationSwLike | undefined>;
  getIds: () => Promise<string[]>;
}

interface BackgroundFetchEventLike extends Event {
  waitUntil: (promise: Promise<unknown>) => void;
  registration: BackgroundFetchRegistrationSwLike;
  updateUI?: (options: { title?: string; icons?: Array<{ src: string }> }) => Promise<void>;
}

interface ExtendableEventLike extends Event {
  waitUntil: (promise: Promise<unknown>) => void;
}

interface SyncEventLike extends ExtendableEventLike {
  tag: string;
}

interface ExtendableMessageEventLike extends ExtendableEventLike {
  data: unknown;
  source?: { id?: string } | null;
}

interface SwWindowClientLike {
  id?: string;
  url: string;
  visibilityState?: string;
  focus?: () => Promise<SwWindowClientLike>;
  navigate?: (url: string) => Promise<SwWindowClientLike | null>;
  postMessage: (message: unknown) => void;
}

interface SwRegistrationLike {
  backgroundFetch?: BackgroundFetchManagerSwLike;
  sync?: {
    register: (tag: string) => Promise<void>;
  };
}

interface SwGlobalScopeLike {
  __WB_MANIFEST: Array<string | PrecacheManifestItem>;
  skipWaiting: () => Promise<void>;
  registration?: SwRegistrationLike;
  clients: {
    matchAll: (options?: { type?: 'window' | 'all'; includeUncontrolled?: boolean }) => Promise<SwWindowClientLike[]>;
    openWindow?: (url: string) => Promise<SwWindowClientLike | null>;
  };
  addEventListener: (type: string, listener: (event: Event) => void) => void;
}

declare const self: SwGlobalScopeLike;

self.addEventListener('install', (rawEvent) => {
  const event = rawEvent as ExtendableEventLike;
  event.waitUntil(
    (async () => {
      try {
        const controlledClients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: false,
        });
        if (shouldSkipWaitingOnSwInstall(controlledClients.length)) {
          await self.skipWaiting();
        }
      } catch {
        // Non-fatal; allow natural waiting->activate lifecycle
      }
    })()
  );
});

clientsClaim();
cleanupOutdatedCaches();

const wbManifest = self.__WB_MANIFEST || [];
precacheAndRoute(wbManifest);

// Only bind NavigationRoute to precached /index.html when present (production builds)
const hasPrecachedIndex = wbManifest.some((entry) => {
  const url = typeof entry === 'string' ? entry : entry.url;
  return url === '/index.html' || url === 'index.html';
});

const navDenylist = [
  /^\/api\//,
  /^\/ws\//,
  /^\/__\//,
  /\.(?:png|jpg|jpeg|svg|ico|webp|webmanifest|json)$/i,
];

const offlineFallbackHtml =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sora — Offline</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#07130F;color:#F2FAF6;font-family:system-ui,-apple-system,sans-serif;text-align:center;padding:24px;}a{color:#34D399;}</style></head><body><div><h1>You are offline</h1><p>Check your connection and <a href="/">reload Sora</a>.</p></div></body></html>';

function buildOfflineFallbackResponse(): Response {
  return new Response(offlineFallbackHtml, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

if (hasPrecachedIndex) {
  const boundIndexHandler = createHandlerBoundToURL('/index.html');
  registerRoute(
    new NavigationRoute(
      async (context) => {
        try {
          return await boundIndexHandler(context);
        } catch {
          try {
            return await fetch(context.request);
          } catch {
            return buildOfflineFallbackResponse();
          }
        }
      },
      { denylist: navDenylist }
    )
  );
} else {
  // Ensure dev-mode SW still registers an active start_url navigation fetch handler for installability
  registerRoute(
    new NavigationRoute(
      async (context) => {
        try {
          return await fetch(context.request);
        } catch {
          return buildOfflineFallbackResponse();
        }
      },
      { denylist: navDenylist }
    )
  );
}

registerRoute(
  /^https:\/\/fonts\.googleapis\.com\/.*/i,
  new CacheFirst({
    cacheName: 'google-fonts-cache',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 10,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  })
);

registerRoute(
  /^https:\/\/fonts\.gstatic\.com\/.*/i,
  new CacheFirst({
    cacheName: 'gstatic-fonts-cache',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 15,
        maxAgeSeconds: 60 * 60 * 24 * 365,
      }),
      new CacheableResponsePlugin({
        statuses: [0, 200],
      }),
    ],
  })
);

function broadcastDownloadEvent(payload: Record<string, unknown>): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('sora_download_channel');
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // ignore
  }
  void self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clients) => {
      for (const client of clients) {
        try {
          client.postMessage(payload);
        } catch {
          // ignore
        }
      }
    })
    .catch(() => {});
}

function buildProxiedMediaUrlInSw(url: string, referer?: string): string {
  if (url.startsWith('/api/proxy')) return url;
  const base = `/api/proxy?url=${encodeURIComponent(url)}`;
  return referer ? `${base}&referer=${encodeURIComponent(referer)}` : base;
}

interface SwEpisodePayload {
  animeId: string;
  animeSlug: string;
  animeTitle: string;
  anilistId?: number;
  posterImage: string;
  episodeId: string;
  seasonNumber: number;
  streamSeasonNumber?: number;
  episodeNumber: number;
  episodeTitle: string;
  durationSeconds?: number;
  estimatedTotalBytes?: number;
  audioTrack?: 'sub' | 'dub';
  quality?: string;
  pinnedPlan?: SwResolvedEpisodeStreamPlan;
}

interface SwMangaPayload {
  manga: {
    id: string;
    slug: string;
    title: string;
    alternativeTitle?: string;
    coverImage: string;
  };
  chapter: {
    id: string;
    chapterNumber: number;
    title: string;
    pages?: Array<{ pageNumber: number; imageUrl: string }>;
  };
  existingPages?: Array<{ pageNumber: number; imageUrl: string }>;
}

interface SwResolvedEpisodeStreamPlan {
  isHls: boolean;
  entryUrl: string;
  resolvedQuality: string;
  subtitles: Array<{ lang: string; url: string }>;
  manifestText?: string;
  keyUrls: string[];
  mapUrls: string[];
  segmentUrls: string[];
}

async function resolveEpisodeStreamPlanInSw(
  payload: SwEpisodePayload
): Promise<SwResolvedEpisodeStreamPlan> {
  if (
    payload.pinnedPlan &&
    ((!payload.pinnedPlan.isHls && payload.pinnedPlan.entryUrl) ||
      (payload.pinnedPlan.isHls && payload.pinnedPlan.segmentUrls?.length > 0))
  ) {
    return payload.pinnedPlan;
  }

  const audioTrack = payload.audioTrack || 'sub';
  const quality = payload.quality || '720p';
  const apiSeason = payload.streamSeasonNumber ?? payload.seasonNumber;

  interface SwStreamResponse {
    headers?: { Referer?: string };
    sources?: Array<{ url: string; quality?: string; isM3U8?: boolean }>;
    subtitles?: Array<{ lang: string; url: string }>;
    providerUsed?: string;
  }

  const fetchStreamFromApi = async (excludeProviders: string[]): Promise<SwStreamResponse | null> => {
    const search = new URLSearchParams({
      title: payload.animeTitle,
      season: String(apiSeason),
      episode: String(payload.episodeNumber),
      audio: audioTrack,
    });
    if (payload.anilistId) search.set('anilistId', String(payload.anilistId));
    if (excludeProviders.length > 0) search.set('exclude', excludeProviders.join(','));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const streamRes = await fetchWithTimeout(`/api/stream?${search.toString()}`, {
          timeoutMs: 32_000,
        });
        const parsed = (await streamRes.json()) as SwStreamResponse;
        if (streamRes.ok && parsed.sources?.length) {
          return parsed;
        }
        if (streamRes.status === 400) {
          break;
        }
      } catch {
        // Retry once cleanly
      }
    }
    return null;
  };

  const buildPlanForSource = async (
    source: { url: string; quality?: string; isM3U8?: boolean },
    referer: string,
    subtitles: Array<{ lang: string; url: string }>
  ): Promise<SwResolvedEpisodeStreamPlan> => {
    const effectiveQuality = resolveNetworkAdaptiveQuality(quality);
    const entryUrl = buildProxiedMediaUrlInSw(source.url, referer);
    const isHls = Boolean(source.isM3U8 || source.url.includes('.m3u8'));

    if (!isHls) {
      return {
        isHls: false,
        entryUrl,
        resolvedQuality: source.quality || effectiveQuality,
        subtitles,
        keyUrls: [],
        mapUrls: [],
        segmentUrls: [],
      };
    }

    const entryRes = await fetchWithTimeout(entryUrl, { timeoutMs: 16_000 });
    if (!entryRes.ok) throw new Error('Unable to load episode playlist for background download.');
    let mediaManifestText = await entryRes.text();
    let mediaBaseUrl = unwrapProxyTargetUrl(source.url);
    let resolvedQuality = source.quality || effectiveQuality;

    if (isMasterHlsPlaylist(mediaManifestText)) {
      const variants = parseMasterHlsVariants(mediaManifestText, mediaBaseUrl);
      const picked = pickPreferredMasterVariant(variants, effectiveQuality);
      if (!picked) {
        throw new Error('No playable stream quality found for background download.');
      }
      if (picked.height > 0) {
        resolvedQuality = `${picked.height}p`;
      }
      mediaBaseUrl = unwrapProxyTargetUrl(picked.url);
      const variantProxyUrl = ensureProxiedMediaUrl(picked.url, referer);
      const variantRes = await fetchWithTimeout(variantProxyUrl, { timeoutMs: 16_000 });
      if (!variantRes.ok) throw new Error('Unable to load episode stream variant.');
      mediaManifestText = await variantRes.text();
    }

    const extracted = rewriteMediaPlaylistForOffline(mediaManifestText, mediaBaseUrl);
    if (extracted.segmentUrls.length === 0) {
      throw new Error('No video segments found in episode stream.');
    }

    return {
      isHls: true,
      entryUrl,
      resolvedQuality,
      subtitles,
      manifestText: extracted.offlineManifest,
      keyUrls: extracted.keyUrls.map((u) => ensureProxiedMediaUrl(u, referer)),
      mapUrls: extracted.mapUrls.map((u) => ensureProxiedMediaUrl(u, referer)),
      segmentUrls: extracted.segmentUrls.map((u) => ensureProxiedMediaUrl(u, referer)),
    };
  };

  const buildPlan = async (streamData: SwStreamResponse): Promise<SwResolvedEpisodeStreamPlan> => {
    const sources = streamData.sources || [];
    const referer = streamData.headers?.Referer || '';
    const subtitles = (streamData.subtitles || []).slice(0, 4).map((sub) => ({
      lang: sub.lang,
      url: buildProxiedMediaUrlInSw(sub.url, referer),
    }));

    let lastErr: unknown = null;
    for (const source of sources) {
      try {
        return await buildPlanForSource(source, referer, subtitles);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error('Unable to load episode playlist for background download.');
  };

  const excludedProviders: string[] = [];
  let lastPlaylistError: unknown = null;

  for (let providerTry = 0; providerTry < 6; providerTry += 1) {
    const streamData = await fetchStreamFromApi(excludedProviders);
    if (!streamData?.sources?.length) break;
    try {
      return await buildPlan(streamData);
    } catch (err) {
      lastPlaylistError = err;
      if (streamData.providerUsed && !excludedProviders.includes(streamData.providerUsed)) {
        excludedProviders.push(streamData.providerUsed);
      } else {
        break;
      }
    }
  }

  const resolveSearch = new URLSearchParams({
    slug: payload.animeSlug,
    season: String(apiSeason),
    episode: String(payload.episodeNumber),
    audio: audioTrack,
  });
  if (payload.anilistId) resolveSearch.set('anilistId', String(payload.anilistId));
  const fallbackRes = await fetchWithTimeout(`/api/stream/resolve?${resolveSearch.toString()}`, {
    timeoutMs: 14_000,
  });
  const fallbackParsed = (await fallbackRes.json()) as SwStreamResponse;
  if (fallbackRes.ok && fallbackParsed.sources?.length) {
    return buildPlan(fallbackParsed);
  }

  if (lastPlaylistError instanceof Error) {
    throw lastPlaylistError;
  }
  throw new Error('This episode is temporarily unavailable for offline download.');
}

async function tryStartEpisodeBgFetchInSw(
  job: PersistedDownloadJob,
  payload: SwEpisodePayload,
  plan: SwResolvedEpisodeStreamPlan
): Promise<boolean> {
  const manager = self.registration?.backgroundFetch;
  if (!manager) return false;

  const audioTrack = payload.audioTrack || 'sub';
  const episodeKey = buildOfflineEpisodeKey(payload.animeSlug, payload.episodeId, audioTrack);
  const bgFetchId = buildBgFetchId('episode', episodeKey);

  const existingReg = await manager.get(bgFetchId).catch(() => undefined);
  if (existingReg && existingReg.result === 'success') {
    await persistPartialOrFullBackgroundFetch(existingReg, true);
    return true;
  }
  if (existingReg && existingReg.result === '') {
    await upsertDownloadQueueJob({
      ...job,
      phase: 'background',
      bgFetchId,
      updatedAt: Date.now(),
    });
    return true;
  }

  const existingSummary = await getExistingEpisodeSegmentSummary(episodeKey);
  const slots: BackgroundFetchRequestSlot[] = [];
  plan.subtitles.forEach((sub, idx) => {
    slots.push({ url: sub.url, slotType: 'subtitle', index: idx, lang: sub.lang });
  });

  if (!plan.isHls) {
    slots.push({ url: plan.entryUrl, slotType: 'direct', index: 0 });
  } else {
    plan.keyUrls.forEach((url, idx) => {
      if (!existingSummary.keyIndices.has(idx)) {
        slots.push({ url, slotType: 'key', index: idx });
      }
    });
    plan.mapUrls.forEach((url, idx) => {
      if (!existingSummary.mapIndices.has(idx)) {
        slots.push({ url, slotType: 'map', index: idx });
      }
    });
    plan.segmentUrls.forEach((url, idx) => {
      if (!existingSummary.segIndices.has(idx)) {
        slots.push({ url, slotType: 'seg', index: idx });
      }
    });
  }

  if (slots.filter((s) => s.slotType !== 'subtitle').length === 0) {
    return false;
  }

  const meta: BackgroundFetchJobMeta = {
    bgFetchId,
    queueJobId: job.id,
    kind: 'episode',
    targetKey: episodeKey,
    isHls: plan.isHls,
    manifestText: plan.manifestText,
    resolvedQuality: plan.resolvedQuality,
    episodeBase: {
      animeId: payload.animeId,
      animeSlug: payload.animeSlug,
      animeTitle: payload.animeTitle,
      posterImage: payload.posterImage,
      episodeId: payload.episodeId,
      seasonNumber: payload.seasonNumber,
      episodeNumber: payload.episodeNumber,
      episodeTitle: payload.episodeTitle,
      audioTrack,
    },
    slots,
    createdAt: Date.now(),
  };

  await saveBgFetchJob(meta);

  const downloadTotal = Math.round(
    payload.estimatedTotalBytes ||
      job.estimatedTotalBytes ||
      estimateEpisodeDownloadBytes(
        { durationSeconds: payload.durationSeconds },
        payload.quality || '720p'
      )
  );
  const urls = slots.map((s) => s.url);

  try {
    // Omit downloadTotal so Chromium never aborts with download-total-exceeded when
    // actual HLS segment size is larger than the heuristic estimate.
    await manager.fetch(bgFetchId, urls, {
      title: `${payload.animeTitle} · Ep ${payload.episodeNumber}`,
      icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
    });
  } catch {
    try {
      await manager.fetch(bgFetchId, urls, {
        title: `${payload.animeTitle} · Ep ${payload.episodeNumber}`,
      });
    } catch {
      await removeBgFetchJob(bgFetchId).catch(() => {});
      return false;
    }
  }

  await upsertDownloadQueueJob({
    ...job,
    phase: 'background',
    bgFetchId,
    estimatedTotalBytes: downloadTotal,
    totalSegments: plan.isHls ? plan.segmentUrls.length : 1,
    errorMessage: undefined,
    updatedAt: Date.now(),
  });
  broadcastDownloadEvent({
    type: 'sw_download_progress',
    queueJobId: job.id,
    phase: 'background',
    bgFetchId,
    progress: job.progress || 0,
    estimatedTotalBytes: downloadTotal,
    totalSegments: plan.isHls ? plan.segmentUrls.length : 1,
  });
  return true;
}

async function downloadEpisodeDirectInSw(
  job: PersistedDownloadJob,
  payload: SwEpisodePayload,
  plan: SwResolvedEpisodeStreamPlan
): Promise<void> {
  const audioTrack = payload.audioTrack || 'sub';
  const episodeKey = buildOfflineEpisodeKey(payload.animeSlug, payload.episodeId, audioTrack);
  const fallbackEstimate =
    payload.estimatedTotalBytes ||
    job.estimatedTotalBytes ||
    estimateEpisodeDownloadBytes(
      { durationSeconds: payload.durationSeconds },
      payload.quality || '720p'
    );

  const subtitles: OfflineSubtitleTrack[] = [];
  if (plan.subtitles.length > 0) {
    const subResults = await settleAll(
      plan.subtitles.map(async (sub) => {
        const r = await fetchWithTimeout(sub.url, { timeoutMs: 10_000 });
        if (!r.ok) return null;
        const vttText = normalizeSubtitleToWebVtt(await r.text());
        if (!vttText.trim()) return null;
        return { lang: sub.lang, vttText };
      })
    );
    for (const item of subResults) {
      if (item.status === 'fulfilled' && item.value) {
        subtitles.push(item.value);
      }
    }
  }

  if (!plan.isHls) {
    const mediaRes = await fetchWithTimeout(plan.entryUrl, { timeoutMs: 60_000 });
    if (!mediaRes.ok) throw new Error('Unable to download episode video in background.');

    const contentLength = Number(mediaRes.headers.get('content-length') || 0);
    const mimeType = mediaRes.headers.get('content-type') || 'video/mp4';
    const estTotal = contentLength > 0 ? contentLength : fallbackEstimate;
    const directStartedAt = Date.now();
    let lastEmitAt = 0;

    const fullBuffer = await readResponseBytesStreaming(mediaRes, (_delta, totalLoaded, expected) => {
      const now = Date.now();
      if (now - lastEmitAt < 220 && (!expected || totalLoaded < expected)) return;
      lastEmitAt = now;
      const denom = expected && expected > 0 ? expected : estTotal;
      const ratio = denom > 0 ? Math.min(0.97, totalLoaded / denom) : 0;
      const pct = denom > 0 ? Math.min(97, Math.max(1, Math.round(ratio * 97))) : 1;
      const elapsedSec = Math.max(0.25, (now - directStartedAt) / 1000);
      const speedBps = totalLoaded / elapsedSec;
      const remainingBytes = denom > totalLoaded ? denom - totalLoaded : undefined;
      broadcastDownloadEvent({
        type: 'sw_download_progress',
        queueJobId: job.id,
        phase: 'downloading',
        progress: pct,
        smoothProgress: ratio * 97,
        receivedBytes: totalLoaded,
        estimatedTotalBytes: denom > 0 ? denom : undefined,
        speedBytesPerSec: speedBps,
        etaSeconds: computeEtaSeconds(remainingBytes, speedBps),
      });
    });

    await putVideoSegmentsBatch([
      {
        key: buildSegmentStorageKey(episodeKey, 'direct', 0),
        episodeKey,
        kind: 'direct',
        index: 0,
        data: fullBuffer,
        mimeType,
      },
    ]);

    const record: OfflineEpisodeRecord = {
      id: episodeKey,
      animeId: payload.animeId,
      animeSlug: payload.animeSlug,
      animeTitle: payload.animeTitle,
      posterImage: payload.posterImage,
      episodeId: payload.episodeId,
      seasonNumber: payload.seasonNumber,
      episodeNumber: payload.episodeNumber,
      episodeTitle: payload.episodeTitle,
      audioTrack,
      quality: plan.resolvedQuality,
      isHls: false,
      directMimeType: mimeType,
      segmentCount: 1,
      subtitles,
      totalBytes: fullBuffer.byteLength || contentLength,
      downloadedAt: Date.now(),
      status: 'complete',
    };

    await saveEpisodeRecord(record);
    await removeDownloadQueueJob(job.id);
    broadcastDownloadEvent({
      type: 'sw_download_complete',
      queueJobId: job.id,
      targetKey: episodeKey,
      kind: 'episode',
    });
    return;
  }

  let activePlan = plan;
  let usedPinnedPlan = Boolean(payload.pinnedPlan && payload.pinnedPlan === plan);

  const existingSummary = await getExistingEpisodeSegmentSummary(episodeKey);
  let totalBytes = existingSummary.totalBytes;

  const ensureKeysAndMaps = async (
    currentPlan: SwResolvedEpisodeStreamPlan,
    summary: Awaited<ReturnType<typeof getExistingEpisodeSegmentSummary>>
  ) => {
    const missingKeyIndices = filterMissingIndices(currentPlan.keyUrls.length, summary.keyIndices);
    if (missingKeyIndices.length > 0) {
      const keyRecords: StoredVideoSegment[] = [];
      for (const i of missingKeyIndices) {
        const keyRes = await fetchWithTimeout(currentPlan.keyUrls[i], { timeoutMs: 15_000 });
        if (!keyRes.ok) {
          const keyErr = new Error('Unable to download stream decryption key.') as Error & {
            statusCode?: number;
          };
          keyErr.statusCode = keyRes.status;
          throw keyErr;
        }
        const buf = await keyRes.arrayBuffer();
        totalBytes += buf.byteLength;
        keyRecords.push({
          key: buildSegmentStorageKey(episodeKey, 'key', i),
          episodeKey,
          kind: 'key',
          index: i,
          data: buf,
          mimeType: 'application/octet-stream',
        });
      }
      await putVideoSegmentsBatch(keyRecords);
    }

    const missingMapIndices = filterMissingIndices(currentPlan.mapUrls.length, summary.mapIndices);
    if (missingMapIndices.length > 0) {
      const mapRecords: StoredVideoSegment[] = [];
      for (const i of missingMapIndices) {
        const mapRes = await fetchWithTimeout(currentPlan.mapUrls[i], { timeoutMs: 15_000 });
        if (!mapRes.ok) {
          const mapErr = new Error('Unable to download stream initialization segment.') as Error & {
            statusCode?: number;
          };
          mapErr.statusCode = mapRes.status;
          throw mapErr;
        }
        const buf = await mapRes.arrayBuffer();
        totalBytes += buf.byteLength;
        mapRecords.push({
          key: buildSegmentStorageKey(episodeKey, 'map', i),
          episodeKey,
          kind: 'map',
          index: i,
          data: buf,
          mimeType: mapRes.headers.get('content-type') || 'video/mp4',
        });
      }
      await putVideoSegmentsBatch(mapRecords);
    }
  };

  let totalSegments = activePlan.segmentUrls.length;
  let missingSegIndices = filterMissingIndices(totalSegments, existingSummary.segIndices);
  let completedSegments = totalSegments - missingSegIndices.length;

  const controller = new AbortController();
  let stoppedForForegroundOrCancel = false;
  let lastProgressAt = 0;
  let progressUpdateInFlight = false;

  const runHlsSegmentPassInSw = async (
    currentPlan: SwResolvedEpisodeStreamPlan,
    indices: number[],
    startBytes: number,
    startCompleted: number
  ) => {
    const segTotal = currentPlan.segmentUrls.length;
    return runAdaptiveSegmentPool<StoredVideoSegment>({
      indices,
      signal: controller.signal,
      fetchItem: async (segIndex, segSignal, onChunkBytes) => {
        const segUrl = currentPlan.segmentUrls[segIndex];
        const segRes = await fetchWithTimeout(segUrl, { signal: segSignal, timeoutMs: 22_000 });
        if (!segRes.ok) {
          const segErr = new Error(`Segment ${segIndex} returned ${segRes.status}`) as Error & {
            statusCode?: number;
          };
          segErr.statusCode = segRes.status;
          throw segErr;
        }
        const buf = await readResponseBytesStreaming(segRes, onChunkBytes, segSignal);
        return {
          item: {
            key: buildSegmentStorageKey(episodeKey, 'seg', segIndex),
            episodeKey,
            kind: 'seg' as const,
            index: segIndex,
            data: buf,
            mimeType: segRes.headers.get('content-type') || 'video/mp2t',
          },
          byteLength: buf.byteLength,
        };
      },
      onFlushBatch: async (batchRecords) => {
        const [stillQueued, windowClients] = await Promise.all([
          getDownloadQueueJob(job.id),
          self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
        ]);
        if (
          !stillQueued ||
          stillQueued.pausedByUser ||
          !shouldServiceWorkerTakeOverDownloads(windowClients, getActiveExcludedClientIds())
        ) {
          stoppedForForegroundOrCancel = true;
          controller.abort();
          return;
        }
        await putVideoSegmentsBatch(batchRecords);
      },
      onProgress: (poolProg) => {
        const currentBytes = startBytes + poolProg.totalBytesAdded + poolProg.inFlightBytes;
        const completedBytesOnly = startBytes + poolProg.totalBytesAdded;
        const currentCompleted = startCompleted + poolProg.completedMissing;
        totalBytes = completedBytesOnly;
        completedSegments = currentCompleted;

        const now = Date.now();
        if (poolProg.completedMissing < poolProg.totalMissing && now - lastProgressAt < 180) {
          return;
        }
        lastProgressAt = now;

        const computed = computeResumedProgress(
          currentCompleted,
          segTotal,
          currentBytes,
          fallbackEstimate
        );
        const smoothCompleted = startCompleted + poolProg.fractionalCompleted;
        const smoothProgress =
          segTotal > 0
            ? Math.min(97, Math.max(computed.progress, (smoothCompleted / segTotal) * 97))
            : computed.progress;
        const estTotal = computed.estimatedTotalBytes || fallbackEstimate;
        const remainingBytes =
          estTotal && estTotal > currentBytes ? estTotal - currentBytes : undefined;
        const etaSeconds = computeEtaSeconds(remainingBytes, poolProg.speedBytesPerSec);

        broadcastDownloadEvent({
          type: 'sw_download_progress',
          queueJobId: job.id,
          phase: 'downloading',
          progress: computed.progress,
          smoothProgress,
          receivedBytes: currentBytes,
          estimatedTotalBytes: estTotal,
          completedSegments: currentCompleted,
          totalSegments: segTotal,
          speedBytesPerSec: poolProg.speedBytesPerSec,
          etaSeconds,
          networkLabel: poolProg.profile.label,
        });

        if (progressUpdateInFlight) return;
        progressUpdateInFlight = true;
        void getDownloadQueueJob(job.id)
          .then((stillQueued) => {
            if (!stillQueued || stillQueued.pausedByUser) {
              stoppedForForegroundOrCancel = true;
              controller.abort();
              return;
            }
            const updatedJob: PersistedDownloadJob = {
              ...stillQueued,
              phase: 'downloading',
              progress: computed.progress,
              receivedBytes: currentBytes,
              estimatedTotalBytes: estTotal,
              completedSegments: currentCompleted,
              totalSegments: segTotal,
              errorMessage: undefined,
              updatedAt: Date.now(),
            };
            return upsertDownloadQueueJob(updatedJob);
          })
          .catch(() => {})
          .finally(() => {
            progressUpdateInFlight = false;
          });
      },
    });
  };

  let poolResult: { totalBytesAdded: number } | null = null;
  try {
    await ensureKeysAndMaps(activePlan, existingSummary);
    poolResult = await runHlsSegmentPassInSw(
      activePlan,
      missingSegIndices,
      totalBytes,
      completedSegments
    );
  } catch (err) {
    if (stoppedForForegroundOrCancel || controller.signal.aborted) {
      return;
    }
    const statusCode = (err as { statusCode?: number } | null)?.statusCode;
    if (
      usedPinnedPlan &&
      (statusCode === 401 || statusCode === 403 || statusCode === 404 || statusCode === 410)
    ) {
      usedPinnedPlan = false;
      activePlan = await resolveEpisodeStreamPlanInSw({ ...payload, pinnedPlan: undefined });
      const refreshedSummary = await getExistingEpisodeSegmentSummary(episodeKey);
      totalBytes = refreshedSummary.totalBytes;
      totalSegments = activePlan.segmentUrls.length;
      missingSegIndices = filterMissingIndices(totalSegments, refreshedSummary.segIndices);
      completedSegments = totalSegments - missingSegIndices.length;
      await ensureKeysAndMaps(activePlan, refreshedSummary);
      poolResult = await runHlsSegmentPassInSw(
        activePlan,
        missingSegIndices,
        totalBytes,
        completedSegments
      ).catch((retryErr) => {
        if (stoppedForForegroundOrCancel || controller.signal.aborted) return null;
        throw retryErr;
      });
    } else {
      throw err;
    }
  }

  if (!poolResult || stoppedForForegroundOrCancel || controller.signal.aborted) {
    return;
  }
  const latestQueuedJob = await getDownloadQueueJob(job.id);
  if (!latestQueuedJob || latestQueuedJob.pausedByUser) {
    return;
  }
  const latestSummary = await getExistingEpisodeSegmentSummary(episodeKey).catch(() => null);
  totalBytes = latestSummary && latestSummary.totalBytes > 0
    ? Math.max(totalBytes, latestSummary.totalBytes)
    : totalBytes + poolResult.totalBytesAdded;

  const record: OfflineEpisodeRecord = {
    id: episodeKey,
    animeId: payload.animeId,
    animeSlug: payload.animeSlug,
    animeTitle: payload.animeTitle,
    posterImage: payload.posterImage,
    episodeId: payload.episodeId,
    seasonNumber: payload.seasonNumber,
    episodeNumber: payload.episodeNumber,
    episodeTitle: payload.episodeTitle,
    audioTrack,
    quality: activePlan.resolvedQuality,
    isHls: true,
    manifestText: activePlan.manifestText,
    segmentCount: totalSegments,
    subtitles,
    totalBytes,
    downloadedAt: Date.now(),
    status: 'complete',
  };

  await saveEpisodeRecord(record);
  await removeDownloadQueueJob(job.id);
  broadcastDownloadEvent({
    type: 'sw_download_complete',
    queueJobId: job.id,
    targetKey: episodeKey,
    kind: 'episode',
  });
}

async function downloadMangaDirectInSw(
  job: PersistedDownloadJob,
  payload: SwMangaPayload
): Promise<void> {
  const chapterKey = buildOfflineChapterKey(payload.manga.slug, payload.chapter.id);
  let pagesToFetch: Array<{ pageNumber: number; imageUrl: string }> = [];

  if (payload.existingPages && payload.existingPages.length > 0) {
    pagesToFetch = payload.existingPages;
  } else if (
    payload.chapter.pages?.length &&
    payload.chapter.pages.every((p) => p.imageUrl && !p.imageUrl.includes('/api/manga-sample-page'))
  ) {
    pagesToFetch = payload.chapter.pages;
  } else {
    const query = new URLSearchParams({
      chapterId: payload.chapter.id,
      title: payload.manga.title,
      chapterNumber: String(payload.chapter.chapterNumber),
    });
    if (payload.manga.alternativeTitle) query.set('altTitle', payload.manga.alternativeTitle);
    const res = await fetchWithTimeout(`/api/manga/pages?${query.toString()}`, { timeoutMs: 15_000 });
    const json = (await res.json()) as {
      pages?: Array<{ pageNumber: number; imageUrl: string }>;
      error?: string;
    };
    if (!res.ok || !json.pages || json.pages.length === 0) {
      throw new Error(json.error || 'Unable to load chapter pages in background.');
    }
    pagesToFetch = json.pages;
  }

  const existingSummary = await getExistingMangaPageSummary(chapterKey);
  let totalBytes = existingSummary.totalBytes;
  const total = pagesToFetch.length;
  const missingPages = pagesToFetch.filter((pg) => !existingSummary.pageNumbers.has(pg.pageNumber));
  let doneCount = total - missingPages.length;

  const batchSize = 4;
  for (let i = 0; i < missingPages.length; i += batchSize) {
    const stillQueued = await getDownloadQueueJob(job.id);
    if (!stillQueued) return;

    const slice = missingPages.slice(i, i + batchSize);
    const batchRecords = await Promise.all(
      slice.map(async (pg) => {
        const fetchUrl =
          pg.imageUrl.startsWith('/') || pg.imageUrl.startsWith('blob:')
            ? pg.imageUrl
            : `/api/proxy?kind=image&url=${encodeURIComponent(pg.imageUrl)}`;
        const r = await fetchWithTimeout(fetchUrl, { timeoutMs: 15_000 });
        if (!r.ok) throw new Error(`Page ${pg.pageNumber} failed (${r.status})`);
        const blob = await r.blob();
        return {
          key: buildMangaPageStorageKey(chapterKey, pg.pageNumber),
          chapterKey,
          pageNumber: pg.pageNumber,
          blob,
          mimeType: blob.type || 'image/jpeg',
        };
      })
    );

    for (const rec of batchRecords) totalBytes += rec.blob.size;
    await putMangaPagesBatch(batchRecords);

    doneCount += batchRecords.length;
    const pct = doneCount > 0 ? Math.min(97, Math.max(1, Math.round((doneCount / total) * 95))) : 0;
    await upsertDownloadQueueJob({
      ...stillQueued,
      phase: 'downloading',
      progress: pct,
      receivedBytes: totalBytes,
      updatedAt: Date.now(),
    });
    broadcastDownloadEvent({
      type: 'sw_download_progress',
      queueJobId: job.id,
      phase: 'downloading',
      progress: pct,
      receivedBytes: totalBytes,
    });
  }

  const record: OfflineMangaChapterRecord = {
    id: chapterKey,
    mangaId: payload.manga.id,
    mangaSlug: payload.manga.slug,
    mangaTitle: payload.manga.title,
    coverImage: payload.manga.coverImage,
    chapterId: payload.chapter.id,
    chapterNumber: payload.chapter.chapterNumber,
    chapterTitle: payload.chapter.title,
    pageCount: total,
    totalBytes,
    downloadedAt: Date.now(),
    status: 'complete',
  };
  await saveMangaChapterRecord(record);
  await removeDownloadQueueJob(job.id);
  broadcastDownloadEvent({
    type: 'sw_download_complete',
    queueJobId: job.id,
    targetKey: chapterKey,
    kind: 'manga',
  });
}

const recentlyClosingClients = new Map<string, number>();

function markClientAsClosing(clientId: string, ttlMs = 6000): void {
  if (!clientId) return;
  recentlyClosingClients.set(clientId, Date.now() + ttlMs);
}

function unmarkClientAsClosing(clientId: string): void {
  if (!clientId) return;
  recentlyClosingClients.delete(clientId);
}

function getActiveExcludedClientIds(): Set<string> {
  const now = Date.now();
  const active = new Set<string>();
  for (const [id, expiresAt] of recentlyClosingClients.entries()) {
    if (expiresAt > now) {
      active.add(id);
    } else {
      recentlyClosingClients.delete(id);
    }
  }
  return active;
}

async function mergeIncomingHandoffJobsToIdb(incoming: PersistedDownloadJob[]): Promise<void> {
  if (!incoming || incoming.length === 0) return;
  for (const job of incoming) {
    if (!job?.id || (job.kind !== 'episode' && job.kind !== 'manga')) continue;
    const existing = await getDownloadQueueJob(job.id).catch(() => null);
    if (existing?.pausedByUser && (existing.updatedAt || 0) >= (job.updatedAt || 0)) {
      continue;
    }
    const merged: PersistedDownloadJob = existing
      ? {
          ...job,
          payload: job.payload ?? existing.payload,
          progress: Math.max(job.progress || 0, existing.progress || 0),
          receivedBytes:
            Math.max(job.receivedBytes || 0, existing.receivedBytes || 0) ||
            job.receivedBytes ||
            existing.receivedBytes,
          completedSegments:
            Math.max(job.completedSegments || 0, existing.completedSegments || 0) ||
            job.completedSegments ||
            existing.completedSegments,
          pausedByUser: job.pausedByUser ?? existing.pausedByUser,
          updatedAt: Math.max(job.updatedAt || 0, Date.now()),
        }
      : { ...job, updatedAt: Math.max(job.updatedAt || 0, Date.now()) };
    await upsertDownloadQueueJob(merged).catch(() => {});
  }
}

let swPumpRunning = false;
let swPumpRequested = false;

async function pumpDownloadQueueInSw(retryOnceIfNotReady = false): Promise<void> {
  if (swPumpRunning) {
    swPumpRequested = true;
    return;
  }
  swPumpRunning = true;

  try {
    do {
      swPumpRequested = false;
      const rawJobs = await listDownloadQueueJobs();
      if (rawJobs.length === 0) break;
      const jobs = sortEpisodeQueueItems(rawJobs);

      const clients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      let canTakeOver = shouldServiceWorkerTakeOverDownloads(
        clients,
        getActiveExcludedClientIds()
      );
      if (!canTakeOver && retryOnceIfNotReady) {
        // Guard against a brief visibilityState flip race right after switching apps/tabs
        await new Promise((r) => setTimeout(r, 220));
        const recheckClients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        canTakeOver = shouldServiceWorkerTakeOverDownloads(
          recheckClients,
          getActiveExcludedClientIds()
        );
      }
      if (!canTakeOver) {
        break;
      }

      // If any job already owns an active OS BackgroundFetch, wait for its completion event
      // instead of launching extra parallel episodes out of order.
      if (jobs.some((j) => j.phase === 'background')) {
        break;
      }

      const episodeJobs = jobs.filter((j) => j.kind === 'episode');
      const episodeQueueBlocked = hasBlockingSwTakeoverEpisode(episodeJobs);

      for (const job of jobs) {
        if (job.pausedByUser) {
          continue;
        }
        if (job.kind === 'episode') {
          if (episodeQueueBlocked || job.phase === 'failed') {
            // Strict 1->10 sequential ordering: never skip past a failed or BackgroundFetch-active episode
            break;
          }
          if (hasEarlierPausedEpisode(job, episodeJobs)) {
            continue;
          }
        } else if (job.phase === 'failed') {
          continue;
        }

        const liveClients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        if (
          !shouldServiceWorkerTakeOverDownloads(liveClients, getActiveExcludedClientIds())
        ) {
          break;
        }

        if (job.kind === 'episode' && job.payload) {
          const payload = job.payload as SwEpisodePayload;
          let retryAttempt = 0;
          let handledCleanly = false;
          let handedOffToBgFetch = false;
          while (!handledCleanly) {
            try {
              const plan = await resolveEpisodeStreamPlanInSw(payload);
              // Hand both HLS and direct MP4 episodes to the OS native Background Fetch manager
              // so downloads continue at full speed even when the user switches apps, locks the
              // screen, or closes the browser completely. Falls back gracefully if unsupported.
              const handedOffToBg = await tryStartEpisodeBgFetchInSw(job, payload, plan);
              if (handedOffToBg) {
                handledCleanly = true;
                handedOffToBgFetch = true;
                break;
              }
              await downloadEpisodeDirectInSw(job, payload, plan);
              handledCleanly = true;
            } catch (err) {
              const [latestJob, clientsOnErr] = await Promise.all([
                getDownloadQueueJob(job.id),
                self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
              ]);
              if (!latestJob || latestJob.pausedByUser) {
                handledCleanly = true;
                break;
              }
              const stillOwnsBg = shouldServiceWorkerTakeOverDownloads(
                clientsOnErr,
                getActiveExcludedClientIds()
              );
              if (!stillOwnsBg) {
                handledCleanly = true;
                break;
              }
              const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
              const retryDelay = onlineNow ? getAutoRequeueDelayMs(retryAttempt) : null;
              if (retryDelay !== null) {
                retryAttempt += 1;
                await new Promise((r) => setTimeout(r, retryDelay));
                const [recheckJob, recheckClients] = await Promise.all([
                  getDownloadQueueJob(job.id),
                  self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
                ]);
                if (
                  !recheckJob ||
                  recheckJob.pausedByUser ||
                  !shouldServiceWorkerTakeOverDownloads(
                    recheckClients,
                    getActiveExcludedClientIds()
                  )
                ) {
                  handledCleanly = true;
                  break;
                }
                continue;
              }

              const msg =
                err instanceof Error ? err.message : 'Paused in background — waiting to resume.';
              await upsertDownloadQueueJob({
                ...latestJob,
                phase: 'paused',
                bgFetchId: undefined,
                errorMessage: msg,
                updatedAt: Date.now(),
              });
              broadcastDownloadEvent({
                type: 'sw_download_paused',
                queueJobId: job.id,
                errorMessage: msg,
              });
              await self.registration?.sync?.register('sora-resume-downloads').catch(() => {});
              // Strict 1->10 sequential ordering: stop here rather than skipping to Episode N+1
              break;
            }
          }
          if (!handledCleanly || handedOffToBgFetch) {
            break;
          }
        } else if (job.kind === 'manga' && job.payload && canTakeOver) {
          const payload = job.payload as SwMangaPayload;
          try {
            await downloadMangaDirectInSw(job, payload);
          } catch (err) {
            const msg =
              err instanceof Error ? err.message : 'Paused in background — waiting to resume.';
            const latestJob = await getDownloadQueueJob(job.id);
            if (latestJob && !latestJob.pausedByUser) {
              await upsertDownloadQueueJob({
                ...latestJob,
                phase: 'paused',
                bgFetchId: undefined,
                errorMessage: msg,
                updatedAt: Date.now(),
              });
              broadcastDownloadEvent({
                type: 'sw_download_paused',
                queueJobId: job.id,
                errorMessage: msg,
              });
            }
            await self.registration?.sync?.register('sora-resume-downloads').catch(() => {});
            break;
          }
        }
      }
    } while (swPumpRequested);
  } finally {
    swPumpRunning = false;
  }
}

async function persistPartialOrFullBackgroundFetch(
  reg: BackgroundFetchRegistrationSwLike,
  isSuccess: boolean
): Promise<void> {
  const meta = await getBgFetchJob(reg.id);
  if (!meta) return;

  const records = await reg.matchAll().catch(() => [] as BackgroundFetchRecordLike[]);

  if (meta.kind === 'episode' && meta.episodeBase) {
    const segBatch: StoredVideoSegment[] = [];
    const subtitles: OfflineSubtitleTrack[] = [];
    let directMimeType: string | undefined;
    let directByteLength = 0;
    let persistedAnyBytes = 0;

    for (let i = 0; i < records.length; i += 1) {
      const slot = meta.slots[i];
      if (!slot) continue;
      try {
        const response = await records[i].responseReady;
        if (!response || !response.ok) continue;

        if (slot.slotType === 'subtitle') {
          const vttText = normalizeSubtitleToWebVtt(await response.text());
          if (vttText.trim() && slot.lang) {
            subtitles.push({ lang: slot.lang, vttText });
          }
          continue;
        }

        const buf = await response.arrayBuffer();
        if (buf.byteLength <= 0) continue;

        const kind = slot.slotType as 'seg' | 'key' | 'map' | 'direct';
        const resolvedMime =
          response.headers.get('content-type') ||
          (kind === 'direct' || kind === 'map'
            ? 'video/mp4'
            : kind === 'key'
            ? 'application/octet-stream'
            : 'video/mp2t');
        if (kind === 'direct') {
          directMimeType = resolvedMime;
          directByteLength = buf.byteLength;
        }
        persistedAnyBytes += buf.byteLength;
        segBatch.push({
          key: buildSegmentStorageKey(meta.targetKey, kind, slot.index),
          episodeKey: meta.targetKey,
          kind,
          index: slot.index,
          data: buf,
          mimeType: resolvedMime,
        });

        // Flush incrementally in chunks of 8 to keep mobile Service Worker RAM flat
        if (segBatch.length >= 8) {
          const chunk = segBatch.splice(0, segBatch.length);
          await putVideoSegmentsBatch(chunk);
        }
      } catch {
        // Ignore failed individual slot when persisting partial progress
      }
    }

    if (segBatch.length > 0) {
      const remaining = segBatch.splice(0, segBatch.length);
      await putVideoSegmentsBatch(remaining);
    }

    if (isSuccess) {
      const summary = await getExistingEpisodeSegmentSummary(meta.targetKey);
      const totalBytes = meta.isHls
        ? Math.max(summary.totalBytes, persistedAnyBytes)
        : directByteLength || summary.totalBytes || persistedAnyBytes;

      const record: OfflineEpisodeRecord = {
        id: meta.targetKey,
        animeId: meta.episodeBase.animeId,
        animeSlug: meta.episodeBase.animeSlug,
        animeTitle: meta.episodeBase.animeTitle,
        posterImage: meta.episodeBase.posterImage,
        episodeId: meta.episodeBase.episodeId,
        seasonNumber: meta.episodeBase.seasonNumber,
        episodeNumber: meta.episodeBase.episodeNumber,
        episodeTitle: meta.episodeBase.episodeTitle,
        audioTrack: meta.episodeBase.audioTrack,
        quality: meta.resolvedQuality || '720p',
        isHls: Boolean(meta.isHls),
        manifestText: meta.manifestText,
        directMimeType,
        segmentCount: meta.isHls ? summary.segIndices.size : 1,
        subtitles,
        totalBytes,
        downloadedAt: Date.now(),
        status: 'complete',
      };

      await saveEpisodeRecord(record);
      await removeDownloadQueueJob(meta.queueJobId);
      await removeBgFetchJob(reg.id);
      broadcastDownloadEvent({
        type: 'bg_fetch_complete',
        queueJobId: meta.queueJobId,
        targetKey: meta.targetKey,
        kind: 'episode',
      });
    } else {
      const existingJob = await getDownloadQueueJob(meta.queueJobId);
      if (existingJob) {
        await upsertDownloadQueueJob({
          ...existingJob,
          phase: 'paused',
          bgFetchId: undefined,
          errorMessage: 'Paused in background — auto-resuming when ready.',
          updatedAt: Date.now(),
        });
      }
      await removeBgFetchJob(reg.id);
      broadcastDownloadEvent({
        type: 'bg_fetch_paused',
        queueJobId: meta.queueJobId,
        targetKey: meta.targetKey,
      });
    }
    return;
  }

  if (meta.kind === 'manga' && meta.mangaBase) {
    const pageBatch: StoredMangaPage[] = [];

    for (let i = 0; i < records.length; i += 1) {
      const slot = meta.slots[i];
      if (!slot || slot.slotType !== 'manga_page' || !slot.pageNumber) continue;
      try {
        const response = await records[i].responseReady;
        if (!response || !response.ok) continue;
        const blob = await response.blob();
        if (!blob || blob.size <= 0) continue;
        pageBatch.push({
          key: buildMangaPageStorageKey(meta.targetKey, slot.pageNumber),
          chapterKey: meta.targetKey,
          pageNumber: slot.pageNumber,
          blob,
          mimeType: blob.type || 'image/jpeg',
        });
        if (pageBatch.length >= 8) {
          const chunk = pageBatch.splice(0, pageBatch.length);
          await putMangaPagesBatch(chunk);
        }
      } catch {
        // Ignore individual page failure when persisting partials
      }
    }

    if (pageBatch.length > 0) {
      const remaining = pageBatch.splice(0, pageBatch.length);
      await putMangaPagesBatch(remaining);
    }

    if (isSuccess) {
      const summary = await getExistingMangaPageSummary(meta.targetKey);
      const record: OfflineMangaChapterRecord = {
        id: meta.targetKey,
        mangaId: meta.mangaBase.mangaId,
        mangaSlug: meta.mangaBase.mangaSlug,
        mangaTitle: meta.mangaBase.mangaTitle,
        coverImage: meta.mangaBase.coverImage,
        chapterId: meta.mangaBase.chapterId,
        chapterNumber: meta.mangaBase.chapterNumber,
        chapterTitle: meta.mangaBase.chapterTitle,
        pageCount: meta.mangaBase.pageCount,
        totalBytes: summary.totalBytes,
        downloadedAt: Date.now(),
        status: 'complete',
      };
      await saveMangaChapterRecord(record);
      await removeDownloadQueueJob(meta.queueJobId);
      await removeBgFetchJob(reg.id);
      broadcastDownloadEvent({
        type: 'bg_fetch_complete',
        queueJobId: meta.queueJobId,
        targetKey: meta.targetKey,
        kind: 'manga',
      });
    } else {
      const existingJob = await getDownloadQueueJob(meta.queueJobId);
      if (existingJob) {
        await upsertDownloadQueueJob({
          ...existingJob,
          phase: 'paused',
          bgFetchId: undefined,
          errorMessage: 'Paused in background — auto-resuming when ready.',
          updatedAt: Date.now(),
        });
      }
      await removeBgFetchJob(reg.id);
      broadcastDownloadEvent({
        type: 'bg_fetch_paused',
        queueJobId: meta.queueJobId,
        targetKey: meta.targetKey,
      });
    }
  }
}

self.addEventListener('message', (rawEvent) => {
  const event = rawEvent as ExtendableMessageEventLike;
  const data = event.data as {
    type?: string;
    closing?: boolean;
    hidden?: boolean;
    jobs?: PersistedDownloadJob[];
  } | null;
  const sourceId = event.source?.id;
  if (data?.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (data?.type === 'SW_CLIENT_VISIBLE' && sourceId) {
    unmarkClientAsClosing(sourceId);
    return;
  }
  if (data?.type === 'SW_FINALIZE_BG_FETCH') {
    const bgFetchId = typeof (data as { bgFetchId?: unknown }).bgFetchId === 'string'
      ? (data as { bgFetchId: string }).bgFetchId
      : '';
    if (bgFetchId && self.registration?.backgroundFetch) {
      event.waitUntil(
        (async () => {
          const reg = await self.registration?.backgroundFetch?.get(bgFetchId).catch(() => undefined);
          if (reg && reg.result === 'success') {
            await persistPartialOrFullBackgroundFetch(reg, true);
            await pumpDownloadQueueInSw();
          }
        })()
      );
    }
    return;
  }
  if (data?.type === 'SW_PUMP_DOWNLOADS') {
    const leavingNow = Boolean(data.closing || data.hidden);
    if (sourceId && leavingNow) {
      // Closing tabs expire quickly; hidden/backgrounded tabs stay marked until SW_CLIENT_VISIBLE
      markClientAsClosing(sourceId, data.closing ? 6000 : 120_000);
    }
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    event.waitUntil(
      (async () => {
        if (jobs.length > 0) {
          await mergeIncomingHandoffJobsToIdb(jobs);
        }
        await pumpDownloadQueueInSw(leavingNow);
      })()
    );
  }
});

self.addEventListener('sync', (rawEvent) => {
  const event = rawEvent as SyncEventLike;
  if (event.tag === 'sora-resume-downloads') {
    event.waitUntil(pumpDownloadQueueInSw());
  }
});

self.addEventListener('backgroundfetchsuccess', (rawEvent) => {
  const event = rawEvent as BackgroundFetchEventLike;
  if (!isSoraBgFetchId(event.registration.id)) return;
  event.waitUntil(
    (async () => {
      await persistPartialOrFullBackgroundFetch(event.registration, true);
      await event
        .updateUI?.({ title: 'Sora — Download Complete (Available Offline)' })
        .catch(() => {});
      await pumpDownloadQueueInSw();
    })()
  );
});

self.addEventListener('backgroundfetchfail', (rawEvent) => {
  const event = rawEvent as BackgroundFetchEventLike;
  if (!isSoraBgFetchId(event.registration.id)) return;
  event.waitUntil(
    (async () => {
      await persistPartialOrFullBackgroundFetch(event.registration, false);
      await event
        .updateUI?.({ title: 'Sora — Download paused (will auto-resume)' })
        .catch(() => {});
      await self.registration?.sync?.register('sora-resume-downloads').catch(() => {});
    })()
  );
});

self.addEventListener('backgroundfetchabort', (rawEvent) => {
  const event = rawEvent as BackgroundFetchEventLike;
  if (!isSoraBgFetchId(event.registration.id)) return;
  event.waitUntil(
    (async () => {
      const meta = await getBgFetchJob(event.registration.id);
      if (meta) {
        await removeBgFetchJob(event.registration.id).catch(() => {});
        const existingJob = await getDownloadQueueJob(meta.queueJobId).catch(() => null);
        if (existingJob) {
          await upsertDownloadQueueJob({
            ...existingJob,
            phase: 'paused',
            bgFetchId: undefined,
            updatedAt: Date.now(),
          }).catch(() => {});
          broadcastDownloadEvent({
            type: 'bg_fetch_paused',
            queueJobId: meta.queueJobId,
            targetKey: meta.targetKey,
          });
        }
      }
    })()
  );
});

self.addEventListener('backgroundfetchclick', (rawEvent) => {
  const event = rawEvent as ExtendableEventLike;
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const matching = clients.find((c) => c.url.includes('/downloads')) || clients[0];
      if (matching?.focus) {
        await matching.focus();
        if (!matching.url.includes('/downloads') && matching.navigate) {
          await matching.navigate('/downloads').catch(() => {});
        }
        return;
      }
      await self.clients.openWindow?.('/downloads');
    })()
  );
});
