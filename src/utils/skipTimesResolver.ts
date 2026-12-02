import fs from 'fs';
import path from 'path';
import {
  EMPTY_SKIP_TIMES,
  validateSkipSegment,
  type EpisodeSkipTimes,
  type SkipSegment,
} from './skipTimesLogic.ts';

interface StoredOverrideRecord {
  intro: SkipSegment | null;
  outro: SkipSegment | null;
  updatedAt: number;
  updatedBy?: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const EPISODE_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAL_ID_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const OVERRIDES_FILE =
  process.env.VERCEL === '1'
    ? path.join('/tmp', '.twintails-skip-overrides.json')
    : path.resolve(process.cwd(), '.twintails-skip-overrides.json');

const episodeCache = new Map<string, CacheEntry<EpisodeSkipTimes>>();
const seasonOpCache = new Map<string, CacheEntry<{ intro: SkipSegment | null; outro: SkipSegment | null }>>();
const malIdCache = new Map<string, CacheEntry<number | null>>();
let overridesStore: Record<string, StoredOverrideRecord> | null = null;

function loadOverridesStore(): Record<string, StoredOverrideRecord> {
  if (overridesStore !== null) return overridesStore;
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8')) as Record<
        string,
        StoredOverrideRecord
      >;
      if (parsed && typeof parsed === 'object') {
        overridesStore = parsed;
        return overridesStore;
      }
    }
  } catch {
    // Start with empty map if file cannot be read
  }
  overridesStore = {};
  return overridesStore;
}

function persistOverridesStore(store: Record<string, StoredOverrideRecord>): void {
  try {
    fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch {
    // Non-fatal in read-only filesystems; in-memory overrides remain active
  }
}

export function buildSkipEpisodeKey(animeSlug: string, episodeId: string): string {
  const cleanSlug = animeSlug.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const cleanEp = episodeId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  return `${cleanSlug}__${cleanEp}`;
}

export function saveAdminSkipOverride(params: {
  animeSlug: string;
  episodeId: string;
  introStart?: number | null;
  introEnd?: number | null;
  outroStart?: number | null;
  outroEnd?: number | null;
  durationSeconds?: number;
  updatedBy?: string;
}): EpisodeSkipTimes {
  const key = buildSkipEpisodeKey(params.animeSlug, params.episodeId);
  const store = loadOverridesStore();

  const intro =
    params.introStart !== null &&
    params.introStart !== undefined &&
    params.introEnd !== null &&
    params.introEnd !== undefined
      ? validateSkipSegment(params.introStart, params.introEnd, params.durationSeconds, true)
      : null;

  const outro =
    params.outroStart !== null &&
    params.outroStart !== undefined &&
    params.outroEnd !== null &&
    params.outroEnd !== undefined
      ? validateSkipSegment(params.outroStart, params.outroEnd, params.durationSeconds, true)
      : null;

  store[key] = {
    intro,
    outro,
    updatedAt: Date.now(),
    updatedBy: params.updatedBy,
  };
  persistOverridesStore(store);

  const result: EpisodeSkipTimes = {
    intro,
    outro,
    confidence: intro || outro ? 'verified' : 'none',
    source: 'admin',
    episodeKey: key,
  };

  // Clear cached auto-detection entries for this episode key
  for (const cacheKey of episodeCache.keys()) {
    if (cacheKey.startsWith(`${key}|`)) {
      episodeCache.delete(cacheKey);
    }
  }

  return result;
}

export function clearAdminSkipOverride(animeSlug: string, episodeId: string): void {
  const key = buildSkipEpisodeKey(animeSlug, episodeId);
  const store = loadOverridesStore();
  if (key in store) {
    delete store[key];
    persistOverridesStore(store);
  }
  for (const cacheKey of episodeCache.keys()) {
    if (cacheKey.startsWith(`${key}|`)) {
      episodeCache.delete(cacheKey);
    }
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 3500
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMalId(params: {
  anilistId?: number;
  title?: string;
}): Promise<number | null> {
  const cacheKey = params.anilistId
    ? `al:${params.anilistId}`
    : `t:${(params.title || '').trim().toLowerCase()}`;
  const cached = malIdCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  let malId: number | null = null;

  if (params.anilistId && Number.isInteger(params.anilistId) && params.anilistId > 0) {
    const query = `query ($id: Int) { Media(id: $id, type: ANIME) { idMal format } }`;
    const res = await fetchJsonWithTimeout<{
      data?: { Media?: { idMal?: number | null; format?: string } };
    }>(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { id: params.anilistId } }),
      },
      3500
    );
    const idVal = res.data?.data?.Media?.idMal;
    if (typeof idVal === 'number' && idVal > 0) {
      malId = idVal;
    }
  }

  if (!malId && params.title && params.title.trim().length > 1) {
    const query = `query ($search: String) { Media(search: $search, type: ANIME) { idMal } }`;
    const res = await fetchJsonWithTimeout<{
      data?: { Media?: { idMal?: number | null } };
    }>(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { search: params.title.trim() } }),
      },
      3500
    );
    const idVal = res.data?.data?.Media?.idMal;
    if (typeof idVal === 'number' && idVal > 0) {
      malId = idVal;
    }
  }

  malIdCache.set(cacheKey, {
    value: malId,
    expiresAt: Date.now() + MAL_ID_CACHE_TTL_MS,
  });
  return malId;
}

interface AniSkipResultItem {
  skipType: string;
  interval?: {
    startTime?: number;
    endTime?: number;
  };
  episodeLength?: number;
}

interface AniSkipResponse {
  found?: boolean;
  results?: AniSkipResultItem[];
}

async function queryAniSkipEpisode(
  malId: number,
  episodeNumber: number,
  episodeLength?: number
): Promise<{ intro: SkipSegment | null; outro: SkipSegment | null }> {
  const lengthParam =
    episodeLength && Number.isFinite(episodeLength) && episodeLength > 60
      ? Math.round(episodeLength)
      : 0;
  const url = `https://api.aniskip.com/v2/skip-times/${malId}/${episodeNumber}?types[]=op&types[]=ed&episodeLength=${lengthParam}`;

  const res = await fetchJsonWithTimeout<AniSkipResponse>(
    url,
    { headers: { Accept: 'application/json' } },
    3500
  );

  if (!res.ok || !res.data?.found || !Array.isArray(res.data.results)) {
    return { intro: null, outro: null };
  }

  let intro: SkipSegment | null = null;
  let outro: SkipSegment | null = null;

  for (const item of res.data.results) {
    const start = Number(item.interval?.startTime);
    const end = Number(item.interval?.endTime);
    const seg = validateSkipSegment(start, end, episodeLength || item.episodeLength);
    if (!seg) continue;

    if (item.skipType === 'op' && !intro) {
      intro = seg;
    } else if (item.skipType === 'ed' && !outro) {
      outro = seg;
    }
  }

  return { intro, outro };
}

export async function resolveEpisodeSkipTimes(params: {
  animeSlug: string;
  animeTitle: string;
  anilistId?: number;
  malId?: number;
  seasonNumber?: number;
  episodeNumber: number;
  episodeId: string;
  durationSeconds?: number;
  mediaType?: string;
}): Promise<EpisodeSkipTimes> {
  const episodeKey = buildSkipEpisodeKey(params.animeSlug, params.episodeId);

  // 1) Admin manual override takes top priority
  const overrides = loadOverridesStore();
  if (episodeKey in overrides) {
    const rec = overrides[episodeKey];
    return {
      intro: rec.intro,
      outro: rec.outro,
      confidence: rec.intro || rec.outro ? 'verified' : 'none',
      source: 'admin',
      episodeKey,
    };
  }

  // Movies typically do not have TV intro/outro sequences unless admin-specified
  if (params.mediaType === 'Movie') {
    return { ...EMPTY_SKIP_TIMES, episodeKey };
  }

  const epNum = Math.max(1, Math.floor(params.episodeNumber || 1));
  const durBucket = params.durationSeconds ? Math.round(params.durationSeconds / 30) : 0;
  const cacheKey = `${episodeKey}|${params.anilistId || 0}|${epNum}|${durBucket}`;

  // 2) Return cached episode result when fresh
  const cached = episodeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  // 3) Resolve MAL ID cleanly behind the scenes
  const malId =
    params.malId && params.malId > 0
      ? params.malId
      : await resolveMalId({
          anilistId: params.anilistId,
          title: params.animeTitle,
        });

  if (!malId) {
    const emptyRes: EpisodeSkipTimes = { ...EMPTY_SKIP_TIMES, episodeKey };
    episodeCache.set(cacheKey, { value: emptyRes, expiresAt: Date.now() + 15 * 60 * 1000 });
    return emptyRes;
  }

  const seasonCacheKey = `mal:${malId}`;

  // 4) Direct episode lookup from timestamp database
  const direct = await queryAniSkipEpisode(malId, epNum, params.durationSeconds);

  if (direct.intro || direct.outro) {
    // Store verified OP/ED timing for intelligent season reuse across sibling episodes
    const existingSeason = seasonOpCache.get(seasonCacheKey)?.value;
    seasonOpCache.set(seasonCacheKey, {
      value: {
        intro: direct.intro || existingSeason?.intro || null,
        outro: direct.outro || existingSeason?.outro || null,
      },
      expiresAt: Date.now() + EPISODE_CACHE_TTL_MS,
    });

    const result: EpisodeSkipTimes = {
      intro: direct.intro,
      outro: direct.outro,
      confidence: 'high',
      source: 'detected',
      episodeKey,
    };
    episodeCache.set(cacheKey, { value: result, expiresAt: Date.now() + EPISODE_CACHE_TTL_MS });
    return result;
  }

  // 5) Intelligent season reuse: if this episode isn't indexed yet, check cached or neighboring verified episodes
  const cachedSeason = seasonOpCache.get(seasonCacheKey);
  if (cachedSeason && cachedSeason.expiresAt > Date.now() && (cachedSeason.value.intro || cachedSeason.value.outro)) {
    const reusedIntro = cachedSeason.value.intro
      ? validateSkipSegment(
          cachedSeason.value.intro.start,
          cachedSeason.value.intro.end,
          params.durationSeconds
        )
      : null;
    const reusedOutro = cachedSeason.value.outro
      ? validateSkipSegment(
          cachedSeason.value.outro.start,
          cachedSeason.value.outro.end,
          params.durationSeconds
        )
      : null;

    if (reusedIntro || reusedOutro) {
      const reusedResult: EpisodeSkipTimes = {
        intro: reusedIntro,
        outro: reusedOutro,
        confidence: 'medium',
        source: 'season-reused',
        episodeKey,
      };
      episodeCache.set(cacheKey, {
        value: reusedResult,
        expiresAt: Date.now() + EPISODE_CACHE_TTL_MS,
      });
      return reusedResult;
    }
  }

  // Probe up to 2 neighboring episodes in the same season to see if a shared OP/ED exists
  const neighborCandidates = [epNum > 1 ? epNum - 1 : 2, epNum === 1 ? 3 : 1].filter(
    (n, idx, arr) => n > 0 && n !== epNum && arr.indexOf(n) === idx
  );

  for (const neighborEp of neighborCandidates) {
    const neighbor = await queryAniSkipEpisode(malId, neighborEp, params.durationSeconds);
    if (neighbor.intro || neighbor.outro) {
      seasonOpCache.set(seasonCacheKey, {
        value: neighbor,
        expiresAt: Date.now() + EPISODE_CACHE_TTL_MS,
      });
      const reusedIntro = neighbor.intro
        ? validateSkipSegment(neighbor.intro.start, neighbor.intro.end, params.durationSeconds)
        : null;
      const reusedOutro = neighbor.outro
        ? validateSkipSegment(neighbor.outro.start, neighbor.outro.end, params.durationSeconds)
        : null;

      if (reusedIntro || reusedOutro) {
        const reusedResult: EpisodeSkipTimes = {
          intro: reusedIntro,
          outro: reusedOutro,
          confidence: 'medium',
          source: 'season-reused',
          episodeKey,
        };
        episodeCache.set(cacheKey, {
          value: reusedResult,
          expiresAt: Date.now() + EPISODE_CACHE_TTL_MS,
        });
        return reusedResult;
      }
    }
  }

  const noneResult: EpisodeSkipTimes = { ...EMPTY_SKIP_TIMES, episodeKey };
  episodeCache.set(cacheKey, { value: noneResult, expiresAt: Date.now() + 60 * 60 * 1000 });
  return noneResult;
}
