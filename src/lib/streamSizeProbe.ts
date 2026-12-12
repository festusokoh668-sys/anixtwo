import { fetchWithTimeout } from './portableFetch';

export interface ProbedEpisodeSize {
  bytes: number;
  isExact: boolean;
  durationSeconds: number | null;
  segmentCount: number | null;
  resolvedQuality: string;
}

export interface StreamSizeProbeRequest {
  episodeId: string;
  animeId?: string;
  slug?: string;
  title?: string;
  anilistId?: number;
  seasonNumber: number;
  episodeNumber: number;
  audioTrack: 'sub' | 'dub';
  quality: string;
}

const probeCache = new Map<string, ProbedEpisodeSize>();
const failedProbeCache = new Map<string, number>();
const inflightProbes = new Map<string, Promise<ProbedEpisodeSize | null>>();
const FAILED_PROBE_COOLDOWN_MS = 60 * 1000;

export function buildSizeProbeCacheKey(
  episodeId: string,
  quality: string,
  audioTrack: 'sub' | 'dub'
): string {
  return `${episodeId}::${quality}::${audioTrack}`;
}

export function getCachedProbedEpisodeSize(
  episodeId: string,
  quality: string,
  audioTrack: 'sub' | 'dub'
): ProbedEpisodeSize | undefined {
  return probeCache.get(buildSizeProbeCacheKey(episodeId, quality, audioTrack));
}

export async function probeRealEpisodeSize(
  req: StreamSizeProbeRequest,
  signal?: AbortSignal
): Promise<ProbedEpisodeSize | null> {
  if (signal?.aborted) return null;
  const key = buildSizeProbeCacheKey(req.episodeId, req.quality, req.audioTrack);
  const cached = probeCache.get(key);
  if (cached) return cached;

  const failedAt = failedProbeCache.get(key);
  if (failedAt && Date.now() - failedAt < FAILED_PROBE_COOLDOWN_MS) {
    return null;
  }

  let task = inflightProbes.get(key);
  if (!task) {
    const sp = new URLSearchParams({
      season: String(Math.max(1, req.seasonNumber || 1)),
      episode: String(Math.max(1, req.episodeNumber || 1)),
      audio: req.audioTrack,
      quality: req.quality,
    });
    if (req.title) sp.set('title', req.title);
    if (req.slug) sp.set('slug', req.slug);
    if (req.animeId) sp.set('animeId', req.animeId);
    if (req.anilistId) sp.set('anilistId', String(req.anilistId));

    task = (async (): Promise<ProbedEpisodeSize | null> => {
      try {
        const res = await fetchWithTimeout(`/api/stream/size?${sp.toString()}`, {
          timeoutMs: 7000,
          signal,
        });
        if (!res.ok) {
          failedProbeCache.set(key, Date.now());
          return null;
        }
        const data = (await res.json()) as Partial<ProbedEpisodeSize>;
        if (!data.bytes || !Number.isFinite(data.bytes) || data.bytes <= 0) {
          failedProbeCache.set(key, Date.now());
          return null;
        }
        const normalized: ProbedEpisodeSize = {
          bytes: Math.round(data.bytes),
          isExact: Boolean(data.isExact),
          durationSeconds:
            typeof data.durationSeconds === 'number' ? data.durationSeconds : null,
          segmentCount: typeof data.segmentCount === 'number' ? data.segmentCount : null,
          resolvedQuality: data.resolvedQuality || req.quality,
        };
        failedProbeCache.delete(key);
        probeCache.set(key, normalized);
        return normalized;
      } catch {
        failedProbeCache.set(key, Date.now());
        return null;
      } finally {
        inflightProbes.delete(key);
      }
    })();

    inflightProbes.set(key, task);
  }

  const result = await task;
  return signal?.aborted ? null : result;
}
