import fs from 'fs';
import path from 'path';
import {
  EMPTY_SKIP_TIMES,
  selectBestAniSkipSegments,
  validateSkipSegment,
  type AniSkipCandidate,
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
  process.env.VERCEL === '1' ||
  process.env.NETLIFY === 'true' ||
  Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)
    ? path.join('/tmp', '.twintails-skip-overrides.json')
    : path.resolve(process.cwd(), '.twintails-skip-overrides.json');

const episodeCache = new Map<string, CacheEntry<EpisodeSkipTimes>>();
const seasonOpCache = new Map<
  string,
  CacheEntry<{ intro: SkipSegment | null; outro: SkipSegment | null; durationSeconds?: number }>
>();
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
  seasonNumber?: number;
}): Promise<number | null> {
  const seasonNum =
    params.seasonNumber && Number.isInteger(params.seasonNumber) && params.seasonNumber > 1
      ? params.seasonNumber
      : 1;
  const cacheKey = params.anilistId
    ? `al:${params.anilistId}:s${seasonNum}`
    : `t:${(params.title || '').trim().toLowerCase()}:s${seasonNum}`;
  const cached = malIdCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  let malId: number | null = null;

  // When watching Season 2+, resolve that season's own MAL entry first (Season 1's anilistId has Season 1's OP/ED!)
  if (seasonNum > 1 && params.title && params.title.trim().length > 1) {
    const cleanTitle = params.title
      .trim()
      .replace(/\s*(season|part|cour)\s+\d+/gi, '')
      .trim();
    const seasonSearch = `${cleanTitle || params.title.trim()} Season ${seasonNum}`;
    const query = `query ($search: String) {
      Page(perPage: 5) {
        media(search: $search, type: ANIME, status_in: [FINISHED, RELEASING]) {
          idMal
          format
          title { english romaji userPreferred }
        }
      }
    }`;
    const res = await fetchJsonWithTimeout<{
      data?: {
        Page?: {
          media?: Array<{
            idMal?: number | null;
            format?: string;
            title?: { english?: string; romaji?: string; userPreferred?: string };
          }>;
        };
      };
    }>(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { search: seasonSearch } }),
      },
      3500
    );
    const list = res.data?.data?.Page?.media || [];
    const seasonMatch =
      list.find((m) => {
        if (!m.idMal || m.idMal <= 0) return false;
        const combined = `${m.title?.english || ''} ${m.title?.romaji || ''} ${m.title?.userPreferred || ''}`.toLowerCase();
        return (
          combined.includes(`season ${seasonNum}`) ||
          combined.includes(`${seasonNum}nd season`) ||
          combined.includes(`${seasonNum}rd season`) ||
          combined.includes(`${seasonNum}th season`)
        );
      }) || list.find((m) => m.idMal && m.idMal > 0 && m.format === 'TV');

    if (seasonMatch?.idMal && seasonMatch.idMal > 0) {
      malId = seasonMatch.idMal;
    }
  }

  if (!malId && params.anilistId && Number.isInteger(params.anilistId) && params.anilistId > 0) {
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

interface AniSkipResponse {
  found?: boolean;
  results?: AniSkipCandidate[];
}

async function queryAniSkipEpisode(
  malId: number,
  episodeNumber: number,
  episodeLength?: number
): Promise<{ intro: SkipSegment | null; outro: SkipSegment | null; matchedLength?: number }> {
  const lengthParam =
    episodeLength && Number.isFinite(episodeLength) && episodeLength > 60
      ? Math.round(episodeLength)
      : 0;
  const fetchCandidates = async (len: number): Promise<AniSkipCandidate[]> => {
    const url = `https://api.aniskip.com/v2/skip-times/${malId}/${episodeNumber}?types[]=op&types[]=ed&episodeLength=${len}`;
    const res = await fetchJsonWithTimeout<AniSkipResponse>(
      url,
      { headers: { Accept: 'application/json' } },
      3500
    );
    if (!res.ok || !res.data?.found || !Array.isArray(res.data.results)) {
      return [];
    }
    return res.data.results;
  };

  let candidates = await fetchCandidates(lengthParam);
  let selected = selectBestAniSkipSegments(candidates, episodeLength);

  // If strict episodeLength query missed due to >5s sub/dub encode variance, retry un-filtered and match closest length (<=25s diff)
  if (!selected.intro && !selected.outro && lengthParam > 0) {
    candidates = await fetchCandidates(0);
    selected = selectBestAniSkipSegments(candidates, episodeLength);
  }

  const matchedLength = candidates.find(
    (c) => typeof c.episodeLength === 'number' && c.episodeLength > 60
  )?.episodeLength;

  return {
    intro: selected.intro,
    outro: selected.outro,
    matchedLength: matchedLength || (lengthParam > 0 ? lengthParam : undefined),
  };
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
  const durBucket = params.durationSeconds ? Math.round(params.durationSeconds / 4) * 4 : 0;
  const cacheKey = `${episodeKey}|${params.anilistId || 0}|s${params.seasonNumber || 1}|${epNum}|${durBucket}`;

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
          seasonNumber: params.seasonNumber,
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
    // Store verified OP/ED timing + reference duration for safe season reuse
    const existingSeason = seasonOpCache.get(seasonCacheKey)?.value;
    seasonOpCache.set(seasonCacheKey, {
      value: {
        intro: direct.intro || existingSeason?.intro || null,
        outro: direct.outro || existingSeason?.outro || null,
        durationSeconds: direct.matchedLength || params.durationSeconds || existingSeason?.durationSeconds,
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

  const validateReusedForTarget = (sourceData: {
    intro: SkipSegment | null;
    outro: SkipSegment | null;
    durationSeconds?: number;
  }) => {
    const targetDur = params.durationSeconds;
    const sourceDur = sourceData.durationSeconds;
    const durationDelta =
      targetDur && sourceDur && targetDur > 60 && sourceDur > 60
        ? Math.abs(targetDur - sourceDur)
        : 0;

    // Never reuse intro/outro across episodes whose lengths differ > 20s (specials, recaps, post-credits cuts)
    if (durationDelta > 20) {
      return { intro: null, outro: null };
    }

    const reusedIntro = sourceData.intro
      ? validateSkipSegment(sourceData.intro.start, sourceData.intro.end, targetDur)
      : null;

    // For outro reuse, keep timing aligned relative to episode end when source & target lengths match closely (<=12s)
    let reusedOutro: SkipSegment | null = null;
    if (sourceData.outro && durationDelta <= 12) {
      const shift =
        targetDur && sourceDur && targetDur > 60 && sourceDur > 60 ? targetDur - sourceDur : 0;
      reusedOutro = validateSkipSegment(
        sourceData.outro.start + shift,
        sourceData.outro.end + shift,
        targetDur
      );
    }

    return { intro: reusedIntro, outro: reusedOutro };
  };

  // 5) Intelligent season reuse: if this episode isn't indexed yet, check cached or neighboring verified episodes
  const cachedSeason = seasonOpCache.get(seasonCacheKey);
  if (
    cachedSeason &&
    cachedSeason.expiresAt > Date.now() &&
    (cachedSeason.value.intro || cachedSeason.value.outro)
  ) {
    const reused = validateReusedForTarget(cachedSeason.value);
    if (reused.intro || reused.outro) {
      const reusedResult: EpisodeSkipTimes = {
        intro: reused.intro,
        outro: reused.outro,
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
      const seasonEntry = {
        intro: neighbor.intro,
        outro: neighbor.outro,
        durationSeconds: neighbor.matchedLength || params.durationSeconds,
      };
      seasonOpCache.set(seasonCacheKey, {
        value: seasonEntry,
        expiresAt: Date.now() + EPISODE_CACHE_TTL_MS,
      });
      const reused = validateReusedForTarget(seasonEntry);
      if (reused.intro || reused.outro) {
        const reusedResult: EpisodeSkipTimes = {
          intro: reused.intro,
          outro: reused.outro,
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
