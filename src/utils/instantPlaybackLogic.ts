export interface NetworkConnectionHint {
  downlink?: number;
  effectiveType?: string;
  rtt?: number;
  saveData?: boolean;
}

export interface StartLevelOption {
  label: string;
  levelIndex: number;
  height: number;
}

export interface InstantStartDecision {
  levelIndex: number;
  locked: boolean;
  estimatedBandwidthBps: number;
}

export interface ClientStreamCacheParams {
  title: string;
  anilistId?: number;
  seasonNumber: number;
  episodeNumber: number;
  audioTrack: 'sub' | 'dub';
  excludedProviders?: readonly string[];
}

interface CachedStreamRecord<T> {
  expiresAt: number;
  apiOrigin: string;
  data: T;
}

const CLIENT_STREAM_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CLIENT_STREAM_CACHE_ENTRIES = 60;

const clientStreamCache = new Map<string, CachedStreamRecord<unknown>>();
const clientStreamInFlight = new Map<string, Promise<unknown>>();

export function readNetworkConnectionHint(): NetworkConnectionHint {
  if (typeof navigator === 'undefined') return {};
  const nav = navigator as unknown as {
    connection?: {
      downlink?: unknown;
      effectiveType?: unknown;
      rtt?: unknown;
      saveData?: unknown;
    };
  };
  const conn = nav.connection;
  if (!conn) return {};
  return {
    downlink:
      typeof conn.downlink === 'number' && Number.isFinite(conn.downlink)
        ? conn.downlink
        : undefined,
    effectiveType:
      typeof conn.effectiveType === 'string' ? conn.effectiveType.toLowerCase() : undefined,
    rtt:
      typeof conn.rtt === 'number' && Number.isFinite(conn.rtt)
        ? conn.rtt
        : undefined,
    saveData: typeof conn.saveData === 'boolean' ? conn.saveData : undefined,
  };
}

export function isConstrainedNetwork(connection?: NetworkConnectionHint): boolean {
  if (!connection) return false;
  if (connection.saveData === true) return true;
  const eff = (connection.effectiveType || '').toLowerCase();
  if (eff === 'slow-2g' || eff === '2g' || eff === '3g') return true;
  if (typeof connection.downlink === 'number' && connection.downlink > 0 && connection.downlink < 2) {
    return true;
  }
  if (typeof connection.rtt === 'number' && connection.rtt >= 450) {
    return true;
  }
  return false;
}

export function isFastNetwork(connection?: NetworkConnectionHint): boolean {
  if (!connection || isConstrainedNetwork(connection)) return false;
  if (typeof connection.downlink === 'number' && connection.downlink >= 6) return true;
  const eff = (connection.effectiveType || '').toLowerCase();
  if (
    eff === '4g' &&
    (connection.downlink === undefined || connection.downlink >= 3.5) &&
    (connection.rtt === undefined || connection.rtt <= 180)
  ) {
    return true;
  }
  return false;
}

/**
 * Picks the fastest reliable starting HLS level so video begins playing almost immediately,
 * scaling up to 720p on fast internet and stepping down to 480p/360p/lowest on moderate or slow networks.
 */
export function chooseInstantStartLevel(
  levels: StartLevelOption[],
  preferredQuality: string | undefined,
  connection?: NetworkConnectionHint
): InstantStartDecision {
  const pref = String(preferredQuality || 'auto').trim().toLowerCase();
  const fast = isFastNetwork(connection);
  const constrained = isConstrainedNetwork(connection);
  const estimatedBandwidthBps = constrained ? 900_000 : fast ? 5_000_000 : 2_000_000;

  if (!Array.isArray(levels) || levels.length === 0) {
    return {
      levelIndex: -1,
      locked: false,
      estimatedBandwidthBps,
    };
  }

  if (pref && pref !== 'auto') {
    const exactMatch =
      levels.find((opt) => opt.label.toLowerCase() === pref) || levels[0];
    return {
      levelIndex: exactMatch ? exactMatch.levelIndex : -1,
      locked: true,
      estimatedBandwidthBps,
    };
  }

  // Sort ascending by height so we pick reliably without relying on upstream manifest order
  const sortedAsc = [...levels].sort((a, b) => a.height - b.height);
  const pickAtOrBelow = (maxHeight: number): StartLevelOption => {
    let candidate = sortedAsc[0];
    for (let i = 0; i < sortedAsc.length; i += 1) {
      if (sortedAsc[i].height <= maxHeight) {
        candidate = sortedAsc[i];
      }
    }
    return candidate;
  };

  if (constrained) {
    const low = pickAtOrBelow(360);
    return {
      levelIndex: low.levelIndex,
      locked: false,
      estimatedBandwidthBps,
    };
  }

  if (fast) {
    const hd = levels.find((opt) => opt.height === 720) || pickAtOrBelow(720);
    return {
      levelIndex: hd.levelIndex,
      locked: false,
      estimatedBandwidthBps,
    };
  }

  // Moderate or unknown connection: start quickly around 480p and let ABR climb to 720p/1080p smoothly
  const quick = levels.find((opt) => opt.height === 480) || pickAtOrBelow(480);
  return {
    levelIndex: quick.levelIndex,
    locked: false,
    estimatedBandwidthBps,
  };
}

export function buildClientStreamCacheKey(params: ClientStreamCacheParams): string {
  const normTitle = String(params.title || '').trim().toLowerCase();
  const al = params.anilistId && params.anilistId > 0 ? params.anilistId : 0;
  const s = Math.max(1, Math.floor(params.seasonNumber || 1));
  const ep = Math.max(1, Math.floor(params.episodeNumber || 1));
  const audio = params.audioTrack === 'dub' ? 'dub' : 'sub';
  const excluded =
    params.excludedProviders && params.excludedProviders.length > 0
      ? [...params.excludedProviders].map((p) => p.trim().toLowerCase()).sort().join(',')
      : '';
  return `${normTitle}::al=${al}::s=${s}::ep=${ep}::audio=${audio}::ex=${excluded}`;
}

export function getCachedClientStream<T>(
  key: string
): { apiOrigin: string; data: T } | null {
  const record = clientStreamCache.get(key);
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    clientStreamCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  clientStreamCache.delete(key);
  clientStreamCache.set(key, record);
  return { apiOrigin: record.apiOrigin, data: record.data as T };
}

export function setCachedClientStream<T>(
  key: string,
  apiOrigin: string,
  data: T,
  ttlMs = CLIENT_STREAM_CACHE_TTL_MS
): void {
  if (clientStreamCache.has(key)) {
    clientStreamCache.delete(key);
  }
  while (clientStreamCache.size >= MAX_CLIENT_STREAM_CACHE_ENTRIES) {
    const oldestKey = clientStreamCache.keys().next().value;
    if (oldestKey !== undefined) {
      clientStreamCache.delete(oldestKey);
    } else {
      break;
    }
  }
  clientStreamCache.set(key, {
    expiresAt: Date.now() + ttlMs,
    apiOrigin,
    data,
  });
}

export function invalidateClientStream(key: string): void {
  clientStreamCache.delete(key);
}

export function clearClientStreamCache(): void {
  clientStreamCache.clear();
  clientStreamInFlight.clear();
}

export async function prefetchStreamResponse(
  params: ClientStreamCacheParams,
  origins: string[],
  signal?: AbortSignal
): Promise<void> {
  if (!params.title && !params.anilistId) return;
  if (isConstrainedNetwork(readNetworkConnectionHint())) return;

  const key = buildClientStreamCacheKey(params);
  if (getCachedClientStream(key) || clientStreamInFlight.has(key)) return;

  const sp = new URLSearchParams({
    title: params.title,
    season: String(params.seasonNumber || 1),
    episode: String(params.episodeNumber || 1),
    audio: params.audioTrack,
  });
  if (params.anilistId) sp.set('anilistId', String(params.anilistId));

  const task = (async () => {
    for (let i = 0; i < origins.length; i += 1) {
      if (signal?.aborted) return;
      const origin = origins[i];
      try {
        const res = await fetch(`${origin}/api/stream?${sp.toString()}`, { signal });
        if (!res.ok) continue;
        const data = (await res.json()) as { sources?: unknown[]; audioUsed?: string };
        if (
          data &&
          Array.isArray(data.sources) &&
          data.sources.length > 0 &&
          !(params.audioTrack === 'dub' && data.audioUsed === 'sub') &&
          !(params.audioTrack === 'sub' && data.audioUsed === 'dub')
        ) {
          setCachedClientStream(key, origin, data);
          return;
        }
      } catch {
        // Ignore silent prefetch errors
      }
    }
  })().finally(() => {
    clientStreamInFlight.delete(key);
  });

  clientStreamInFlight.set(key, task);
  await task;
}
