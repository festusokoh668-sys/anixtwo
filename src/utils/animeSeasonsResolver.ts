const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const SEASONS_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 250;

export interface ResolvedEpisodeMeta {
  title?: string;
  thumbnail?: string;
}

export interface ResolvedSeasonInfo {
  seasonNumber: number;
  title: string;
  streamTitle: string;
  anilistId: number;
  episodeCount: number;
  durationSeconds: number;
  releaseYear: number;
  coverImage: string;
  bannerImage: string;
  episodeMeta: Record<number, ResolvedEpisodeMeta>;
}

export interface AnimeSeasonsResponse {
  seasons: ResolvedSeasonInfo[];
  totalEpisodes: number;
  rootAnilistId: number;
}

export interface AniListSeasonNode {
  id: number;
  type?: string;
  format?: string;
  status?: string;
  episodes?: number | null;
  duration?: number | null;
  seasonYear?: number | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  title?: {
    english?: string | null;
    romaji?: string | null;
    native?: string | null;
  } | null;
  coverImage?: {
    extraLarge?: string | null;
    large?: string | null;
  } | null;
  bannerImage?: string | null;
  nextAiringEpisode?: {
    episode?: number | null;
    airingAt?: number | null;
  } | null;
  streamingEpisodes?: Array<{
    title?: string | null;
    thumbnail?: string | null;
  }> | null;
  relations?: {
    edges?: Array<{
      relationType?: string | null;
      node?: {
        id: number;
        type?: string | null;
        format?: string | null;
        status?: string | null;
        episodes?: number | null;
        seasonYear?: number | null;
        startDate?: { year?: number | null } | null;
        title?: {
          english?: string | null;
          romaji?: string | null;
        } | null;
        nextAiringEpisode?: {
          episode?: number | null;
        } | null;
      } | null;
    }> | null;
  } | null;
}

const SEASON_FIELDS = `
  id
  type
  format
  status
  episodes
  duration
  seasonYear
  startDate { year month day }
  title { english romaji native }
  coverImage { extraLarge large }
  bannerImage
  nextAiringEpisode { episode airingAt }
  streamingEpisodes { title thumbnail }
  relations {
    edges {
      relationType
      node {
        id
        type
        format
        status
        episodes
        seasonYear
        startDate { year }
        title { english romaji }
        nextAiringEpisode { episode }
      }
    }
  }
`;

const MEDIA_BY_ID_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    ${SEASON_FIELDS}
  }
}
`;

const MEDIA_BY_SEARCH_QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 6) {
    media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
      ${SEASON_FIELDS}
    }
  }
}
`;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const seasonsCache = new Map<string, CacheEntry<AnimeSeasonsResponse>>();
const nodeCache = new Map<number, CacheEntry<AniListSeasonNode>>();

function setBoundedCache<K, V>(map: Map<K, CacheEntry<V>>, key: K, value: V, ttlMs: number): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { expiresAt: Date.now() + ttlMs, value });
}

function getCached<K, V>(map: Map<K, CacheEntry<V>>, key: K): V | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

export function computeSeasonEpisodeCount(media: {
  episodes?: number | null;
  nextAiringEpisode?: { episode?: number | null } | null;
  format?: string | null;
  status?: string | null;
  streamingEpisodes?: Array<{ title?: string | null }> | null;
}): number {
  if (typeof media.episodes === 'number' && media.episodes > 0) {
    return media.episodes;
  }
  const nextEp = media.nextAiringEpisode?.episode;
  if (typeof nextEp === 'number' && nextEp > 1) {
    return nextEp - 1;
  }
  if (Array.isArray(media.streamingEpisodes) && media.streamingEpisodes.length > 0) {
    let maxParsed = 0;
    for (const ep of media.streamingEpisodes) {
      const parsed = parseStreamingEpisodeNumber(ep.title);
      if (parsed && parsed > maxParsed) maxParsed = parsed;
    }
    return Math.max(media.streamingEpisodes.length, maxParsed);
  }
  if ((media.format || '').toUpperCase() === 'MOVIE') {
    return 1;
  }
  return 12;
}

export function parseStreamingEpisodeNumber(rawTitle?: string | null): number | null {
  if (!rawTitle) return null;
  const trimmed = rawTitle.trim();
  const patterns = [
    /\b(?:episode|ep\.?)\s*#?\s*(\d{1,4})\b/i,
    /^#?(\d{1,4})\s*[-–—:.]/,
    /^#?(\d{1,4})\b/,
  ];
  for (const rx of patterns) {
    const m = trimmed.match(rx);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > 0 && n <= 5000) return n;
    }
  }
  return null;
}

export function cleanStreamingEpisodeTitle(
  rawTitle: string | null | undefined,
  episodeNumber: number
): string {
  if (!rawTitle) return `Episode ${episodeNumber}`;
  const cleaned = rawTitle
    .trim()
    .replace(/^(?:episode|ep\.?)\s*#?\s*\d{1,4}\s*[-–—:.\s]*/i, '')
    .replace(/^#?\d{1,4}\s*[-–—:.]\s*/, '')
    .trim();
  return cleaned || `Episode ${episodeNumber}`;
}

export function shouldFollowSeasonRelation(
  node: {
    type?: string | null;
    format?: string | null;
    status?: string | null;
    episodes?: number | null;
    nextAiringEpisode?: { episode?: number | null } | null;
  } | null | undefined,
  rootFormat?: string | null
): boolean {
  if (!node) return false;
  if (node.type && node.type.toUpperCase() !== 'ANIME') return false;
  const status = (node.status || '').toUpperCase();
  if (status === 'NOT_YET_RELEASED' || status === 'CANCELLED') return false;

  const rootFmt = (rootFormat || '').toUpperCase();
  const fmt = (node.format || '').toUpperCase();

  // Standalone movies stay single-entry unless chained to another movie
  if (rootFmt === 'MOVIE') {
    return false;
  }

  if (fmt === 'TV' || fmt === 'TV_SHORT') {
    return true;
  }

  // Allow multi-episode ONA main seasons (e.g. JoJo Stone Ocean, Cyberpunk, Pluto) while excluding 1-ep promo ONAs
  if (fmt === 'ONA') {
    const epCount =
      typeof node.episodes === 'number' && node.episodes > 0
        ? node.episodes
        : typeof node.nextAiringEpisode?.episode === 'number'
        ? node.nextAiringEpisode.episode - 1
        : 0;
    return epCount >= 4;
  }

  return false;
}

export function buildSeasonDisplayTitle(
  node: AniListSeasonNode,
  seasonNumber: number,
  totalSeasons: number,
  rootTitle: string
): string {
  const fmt = (node.format || '').toUpperCase();
  if (fmt === 'MOVIE' && totalSeasons === 1) {
    return 'Feature Film';
  }
  if (totalSeasons <= 1) {
    return `Season ${seasonNumber}`;
  }

  const rawTitle = (node.title?.english || node.title?.romaji || '').trim();
  if (!rawTitle) return `Season ${seasonNumber}`;

  // Strip the root series title prefix if present to extract an arc / subtitle
  const rootBase = rootTitle
    .replace(/\s*(?:season\s*\d+|part\s*\d+|2nd\s*season|3rd\s*season).*$/i, '')
    .trim();

  let subtitle = rawTitle;
  if (rootBase && subtitle.toLowerCase().startsWith(rootBase.toLowerCase())) {
    subtitle = subtitle.slice(rootBase.length).trim();
  }
  subtitle = subtitle
    .replace(/^[:\-–—\s]+/, '')
    .replace(/^(?:season\s*\d+|\d+(?:st|nd|rd|th)\s*season)\s*[:\-–—\s]*/i, '')
    .replace(/^[-–—:\s]+/, '')
    .replace(/[-–—:\s]+$/, '')
    .trim();

  if (
    !subtitle ||
    subtitle.length > 48 ||
    subtitle.toLowerCase() === rootTitle.toLowerCase() ||
    /^(?:part\s*1|season\s*\d+)$/i.test(subtitle)
  ) {
    return `Season ${seasonNumber}`;
  }

  return `Season ${seasonNumber}: ${subtitle}`;
}

async function queryAniList<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
  const res = await fetch(ANILIST_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'AniXTwoCatalog/1.0',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { data?: T };
  return json.data ?? null;
}

async function fetchMediaNodeById(id: number): Promise<AniListSeasonNode | null> {
  const cached = getCached(nodeCache, id);
  if (cached) return cached;

  const data = await queryAniList<{ Media?: AniListSeasonNode | null }>(MEDIA_BY_ID_QUERY, { id });
  const node = data?.Media ?? null;
  if (node) {
    setBoundedCache(nodeCache, id, node, SEASONS_CACHE_TTL_MS);
  }
  return node;
}

async function fetchMediaNodeByTitle(title: string): Promise<AniListSeasonNode | null> {
  const cleanTitle = title.trim();
  if (!cleanTitle) return null;
  const data = await queryAniList<{ Page?: { media?: AniListSeasonNode[] } }>(
    MEDIA_BY_SEARCH_QUERY,
    { search: cleanTitle }
  );
  const candidates = data?.Page?.media || [];
  if (candidates.length === 0) return null;

  // Prefer TV series over movies/specials when resolving by title
  const tvMatch = candidates.find(
    (c) => (c.format === 'TV' || c.format === 'TV_SHORT') && c.status !== 'NOT_YET_RELEASED'
  );
  const picked = tvMatch || candidates[0];
  if (picked) {
    setBoundedCache(nodeCache, picked.id, picked, SEASONS_CACHE_TTL_MS);
  }
  return picked;
}

function pickBestRelationCandidate(
  node: AniListSeasonNode,
  relationType: 'PREQUEL' | 'SEQUEL',
  rootFormat: string | undefined,
  visited: Set<number>
): number | null {
  const edges = node.relations?.edges || [];
  const matching = edges
    .filter((edge) => edge?.relationType === relationType && edge.node && !visited.has(edge.node.id))
    .map((edge) => edge!.node!)
    .filter((candidate) => shouldFollowSeasonRelation(candidate, rootFormat));

  if (matching.length === 0) return null;

  // Prefer TV format over TV_SHORT/ONA, and earliest startDate year for SEQUEL (latest for PREQUEL)
  matching.sort((a, b) => {
    const aTv = a.format === 'TV' ? 0 : 1;
    const bTv = b.format === 'TV' ? 0 : 1;
    if (aTv !== bTv) return aTv - bTv;
    const aYear = a.startDate?.year || a.seasonYear || 9999;
    const bYear = b.startDate?.year || b.seasonYear || 9999;
    return relationType === 'SEQUEL' ? aYear - bYear : bYear - aYear;
  });

  return matching[0].id;
}

function extractEpisodeMetaMap(node: AniListSeasonNode): Record<number, ResolvedEpisodeMeta> {
  const meta: Record<number, ResolvedEpisodeMeta> = {};
  const list = node.streamingEpisodes || [];
  list.forEach((item, idx) => {
    const parsedNum = parseStreamingEpisodeNumber(item.title) ?? idx + 1;
    if (!meta[parsedNum]) {
      meta[parsedNum] = {
        title: cleanStreamingEpisodeTitle(item.title, parsedNum),
        thumbnail: item.thumbnail || undefined,
      };
    }
  });
  return meta;
}

export async function resolveAnimeSeasons(params: {
  title?: string;
  anilistId?: string | number;
}): Promise<{ status: number; body: AnimeSeasonsResponse | { error: string } }> {
  const parsedId = params.anilistId ? Number(params.anilistId) : NaN;
  const title = (params.title || '').trim();
  const hasValidId = Number.isInteger(parsedId) && parsedId > 0;

  if (!hasValidId && !title) {
    return { status: 400, body: { error: 'Provide either "anilistId" or "title".' } };
  }

  const cacheKey = hasValidId ? `id:${parsedId}` : `title:${title.toLowerCase()}`;
  const cached = getCached(seasonsCache, cacheKey);
  if (cached) {
    return { status: 200, body: cached };
  }

  try {
    let startNode: AniListSeasonNode | null = null;
    if (hasValidId) {
      startNode = await fetchMediaNodeById(parsedId);
    }
    if (!startNode && title) {
      startNode = await fetchMediaNodeByTitle(title);
    }
    if (!startNode) {
      return { status: 404, body: { error: 'No matching anime metadata found.' } };
    }

    const rootFormat = startNode.format || 'TV';
    const visited = new Set<number>([startNode.id]);

    // Walk backwards through PREQUELs to locate Season 1
    let firstNode = startNode;
    for (let step = 0; step < 8; step += 1) {
      const prevId = pickBestRelationCandidate(firstNode, 'PREQUEL', rootFormat, visited);
      if (!prevId) break;
      visited.add(prevId);
      const prevNode = await fetchMediaNodeById(prevId);
      if (!prevNode) break;
      firstNode = prevNode;
    }

    // Walk forwards through SEQUELs from Season 1 to collect every released season
    const chain: AniListSeasonNode[] = [firstNode];
    const forwardVisited = new Set<number>([firstNode.id]);
    let cursor = firstNode;

    for (let step = 0; step < 15; step += 1) {
      const nextId = pickBestRelationCandidate(cursor, 'SEQUEL', rootFormat, forwardVisited);
      if (!nextId) break;
      forwardVisited.add(nextId);
      const nextNode = await fetchMediaNodeById(nextId);
      if (!nextNode) break;
      chain.push(nextNode);
      cursor = nextNode;
    }

    const rootDisplayTitle =
      firstNode.title?.english || firstNode.title?.romaji || title || 'Anime';

    const seasons: ResolvedSeasonInfo[] = chain.map((node, idx) => {
      const seasonNumber = idx + 1;
      const episodeCount = computeSeasonEpisodeCount(node);
      const streamTitle =
        (node.title?.english || node.title?.romaji || rootDisplayTitle).trim();
      const durationSeconds = (node.duration && node.duration > 0 ? node.duration : 24) * 60;
      const releaseYear = node.startDate?.year || node.seasonYear || 2024;
      const coverImage = node.coverImage?.extraLarge || node.coverImage?.large || '';
      const bannerImage = node.bannerImage || coverImage;

      return {
        seasonNumber,
        title: buildSeasonDisplayTitle(node, seasonNumber, chain.length, rootDisplayTitle),
        streamTitle,
        anilistId: node.id,
        episodeCount,
        durationSeconds,
        releaseYear,
        coverImage,
        bannerImage,
        episodeMeta: extractEpisodeMetaMap(node),
      };
    });

    const totalEpisodes = seasons.reduce((sum, s) => sum + s.episodeCount, 0);
    const payload: AnimeSeasonsResponse = {
      seasons,
      totalEpisodes,
      rootAnilistId: firstNode.id,
    };

    setBoundedCache(seasonsCache, cacheKey, payload, SEASONS_CACHE_TTL_MS);
    if (firstNode.id !== parsedId) {
      setBoundedCache(seasonsCache, `id:${firstNode.id}`, payload, SEASONS_CACHE_TTL_MS);
    }

    return { status: 200, body: payload };
  } catch (err) {
    return {
      status: 502,
      body: {
        error: err instanceof Error ? err.message : 'Unable to fetch season metadata.',
      },
    };
  }
}
