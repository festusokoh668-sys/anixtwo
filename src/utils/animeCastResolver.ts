const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const CAST_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 250;

export type CharacterRole = 'MAIN' | 'SUPPORTING' | 'BACKGROUND';

export interface VoiceActorPerson {
  id: number;
  name: string;
  nativeName?: string;
  language: string;
  image: string;
  siteUrl?: string;
}

export interface AnimeCharacterPerson {
  id: number;
  name: string;
  nativeName?: string;
  image: string;
  siteUrl?: string;
}

export interface AnimeCastEntry {
  character: AnimeCharacterPerson;
  role: CharacterRole;
  roleLabel: string;
  japaneseActor: VoiceActorPerson | null;
  englishActor: VoiceActorPerson | null;
}

export interface AnimeCastResponse {
  anilistId: number;
  animeTitle: string;
  source: 'anilist';
  cast: AnimeCastEntry[];
}

export interface RawAniListStaffNode {
  id: number;
  languageV2?: string | null;
  name?: {
    full?: string | null;
    native?: string | null;
    userPreferred?: string | null;
  } | null;
  image?: {
    large?: string | null;
    medium?: string | null;
  } | null;
  siteUrl?: string | null;
}

export interface RawAniListCharacterEdge {
  role?: string | null;
  node?: {
    id: number;
    name?: {
      full?: string | null;
      native?: string | null;
      userPreferred?: string | null;
    } | null;
    image?: {
      large?: string | null;
      medium?: string | null;
    } | null;
    siteUrl?: string | null;
  } | null;
  japaneseVA?: RawAniListStaffNode[] | null;
  englishVA?: RawAniListStaffNode[] | null;
  voiceActors?: RawAniListStaffNode[] | null;
}

export interface RawAniListCastMedia {
  id: number;
  format?: string | null;
  status?: string | null;
  title?: {
    english?: string | null;
    romaji?: string | null;
    native?: string | null;
  } | null;
  characters?: {
    edges?: RawAniListCharacterEdge[] | null;
  } | null;
}

const CHARACTER_FIELDS = `
  id
  format
  status
  title { english romaji native }
  characters(page: 1, perPage: 20, sort: [ROLE, RELEVANCE, ID]) {
    edges {
      role
      node {
        id
        name { full native userPreferred }
        image { large medium }
        siteUrl
      }
      japaneseVA: voiceActors(language: JAPANESE, sort: [RELEVANCE, ID]) {
        id
        languageV2
        name { full native userPreferred }
        image { large medium }
        siteUrl
      }
      englishVA: voiceActors(language: ENGLISH, sort: [RELEVANCE, ID]) {
        id
        languageV2
        name { full native userPreferred }
        image { large medium }
        siteUrl
      }
    }
  }
`;

const CAST_BY_ID_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    ${CHARACTER_FIELDS}
  }
}
`;

const CAST_BY_SEARCH_QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 6) {
    media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
      ${CHARACTER_FIELDS}
    }
  }
}
`;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const castCache = new Map<string, CacheEntry<AnimeCastResponse>>();
const castInFlight = new Map<string, Promise<{ status: number; body: AnimeCastResponse | { error: string } }>>();

function setBoundedCache(key: string, value: AnimeCastResponse): void {
  if (castCache.has(key)) {
    castCache.delete(key);
  }
  while (castCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = castCache.keys().next().value;
    if (oldestKey !== undefined) {
      castCache.delete(oldestKey);
    } else {
      break;
    }
  }
  castCache.set(key, { expiresAt: Date.now() + CAST_CACHE_TTL_MS, value });
}

function getCached(key: string): AnimeCastResponse | null {
  const hit = castCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    castCache.delete(key);
    return null;
  }
  return hit.value;
}

export function clearAnimeCastCache(): void {
  castCache.clear();
}

export function normalizeRole(rawRole?: string | null): CharacterRole {
  const upper = String(rawRole || '').trim().toUpperCase();
  if (upper === 'MAIN') return 'MAIN';
  if (upper === 'BACKGROUND') return 'BACKGROUND';
  return 'SUPPORTING';
}

export function formatRoleLabel(role: CharacterRole): string {
  if (role === 'MAIN') return 'Main Role';
  if (role === 'BACKGROUND') return 'Featured';
  return 'Supporting Role';
}

function isUsableImageUrl(url?: string | null): string {
  const trimmed = String(url || '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return '';
  if (/default\.jpg$/i.test(trimmed)) return '';
  return trimmed;
}

function mapStaffNode(
  node: RawAniListStaffNode | null | undefined,
  fallbackLanguage: string
): VoiceActorPerson | null {
  if (!node || !Number.isInteger(node.id) || node.id <= 0) return null;
  const fullName = (node.name?.full || node.name?.userPreferred || '').trim();
  if (!fullName) return null;
  const nativeName = (node.name?.native || '').trim();
  const image = isUsableImageUrl(node.image?.large) || isUsableImageUrl(node.image?.medium);
  return {
    id: node.id,
    name: fullName,
    ...(nativeName && nativeName !== fullName ? { nativeName } : {}),
    language: (node.languageV2 || fallbackLanguage).trim() || fallbackLanguage,
    image,
    ...(node.siteUrl ? { siteUrl: node.siteUrl } : {}),
  };
}

export function normalizeAnimeCastEdges(
  edges: RawAniListCharacterEdge[] | null | undefined
): AnimeCastEntry[] {
  if (!Array.isArray(edges) || edges.length === 0) return [];

  const seenCharacterIds = new Set<number>();
  const entries: AnimeCastEntry[] = [];

  for (const edge of edges) {
    const charNode = edge?.node;
    if (!charNode || !Number.isInteger(charNode.id) || charNode.id <= 0) continue;
    if (seenCharacterIds.has(charNode.id)) continue;

    const charName = (charNode.name?.full || charNode.name?.userPreferred || '').trim();
    if (!charName) continue;

    const jpList =
      edge.japaneseVA && edge.japaneseVA.length > 0
        ? edge.japaneseVA
        : (edge.voiceActors || []).filter(
            (v) => (v?.languageV2 || '').toUpperCase().includes('JAPAN')
          );
    const enList =
      edge.englishVA && edge.englishVA.length > 0
        ? edge.englishVA
        : (edge.voiceActors || []).filter(
            (v) => (v?.languageV2 || '').toUpperCase().includes('ENGLISH')
          );

    const japaneseActor = mapStaffNode(jpList[0], 'Japanese');
    const englishActor = mapStaffNode(enList[0], 'English');

    // Only keep characters that actually have a real credited voice actor
    if (!japaneseActor && !englishActor) continue;

    seenCharacterIds.add(charNode.id);
    const role = normalizeRole(edge.role);
    const nativeName = (charNode.name?.native || '').trim();
    const image =
      isUsableImageUrl(charNode.image?.large) || isUsableImageUrl(charNode.image?.medium);

    entries.push({
      character: {
        id: charNode.id,
        name: charName,
        ...(nativeName && nativeName !== charName ? { nativeName } : {}),
        image,
        ...(charNode.siteUrl ? { siteUrl: charNode.siteUrl } : {}),
      },
      role,
      roleLabel: formatRoleLabel(role),
      japaneseActor,
      englishActor,
    });
  }

  return entries;
}

export function pickBestCastSearchCandidate(
  mediaList: RawAniListCastMedia[],
  requestedTitle: string
): RawAniListCastMedia | null {
  if (!Array.isArray(mediaList) || mediaList.length === 0) return null;
  const cleanReq = requestedTitle.trim().toLowerCase();

  const withCast = mediaList.filter((m) => (m.characters?.edges?.length || 0) > 0);
  const pool = withCast.length > 0 ? withCast : mediaList;

  const exactMatch = pool.find((m) => {
    const en = (m.title?.english || '').trim().toLowerCase();
    const ro = (m.title?.romaji || '').trim().toLowerCase();
    return en === cleanReq || ro === cleanReq;
  });
  if (exactMatch) return exactMatch;

  const tvMatch = pool.find(
    (m) => (m.format === 'TV' || m.format === 'TV_SHORT') && m.status !== 'NOT_YET_RELEASED'
  );
  return tvMatch || pool[0];
}

async function queryAniListCast<T>(
  query: string,
  variables: Record<string, unknown>,
  endpointOverride?: string
): Promise<T | null> {
  const endpoint = endpointOverride || ANILIST_ENDPOINT;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 9000);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ query, variables }),
          signal: controller.signal,
        });
        if (res.ok) {
          const json = (await res.json()) as { data?: T };
          return json.data ?? null;
        }
        if (res.status !== 429 && res.status < 500) {
          return null;
        }
      } finally {
        clearTimeout(timeoutId);
      }
    } catch {
      // retry once on transient network glitch
    }
    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  return null;
}

/**
 * Direct browser/client AniList GraphQL lookup (CORS-enabled) so Voice Cast stays
 * visible on mobile phones even if a CDN/PWA cache or proxy skips /api/anime/cast.
 */
export async function fetchAniListCastDirectly(params: {
  title?: string;
  anilistId?: number;
}): Promise<AnimeCastEntry[]> {
  const parsedId = params.anilistId ? Number(params.anilistId) : NaN;
  const title = (params.title || '').trim().slice(0, 160);
  const hasValidId = Number.isInteger(parsedId) && parsedId > 0;
  if (!hasValidId && !title) return [];

  let entries: AnimeCastEntry[] = [];
  if (hasValidId) {
    const data = await queryAniListCast<{ Media?: RawAniListCastMedia | null }>(
      CAST_BY_ID_QUERY,
      { id: parsedId }
    );
    if (data?.Media) {
      entries = normalizeAnimeCastEdges(data.Media.characters?.edges);
    }
  }

  if (entries.length === 0 && title) {
    const data = await queryAniListCast<{ Page?: { media?: RawAniListCastMedia[] } }>(
      CAST_BY_SEARCH_QUERY,
      { search: title }
    );
    const best = pickBestCastSearchCandidate(data?.Page?.media || [], title);
    if (best) {
      entries = normalizeAnimeCastEdges(best.characters?.edges);
    }
  }

  return entries;
}

export async function resolveAnimeCast(params: {
  title?: string;
  anilistId?: string | number;
}): Promise<{ status: number; body: AnimeCastResponse | { error: string } }> {
  const parsedId = params.anilistId ? Number(params.anilistId) : NaN;
  const title = (params.title || '').trim().slice(0, 160);
  const hasValidId = Number.isInteger(parsedId) && parsedId > 0;

  if (!hasValidId && !title) {
    return { status: 400, body: { error: 'Provide either "anilistId" or "title".' } };
  }

  const cacheKey = hasValidId ? `id:${parsedId}` : `title:${title.toLowerCase()}`;
  const cached = getCached(cacheKey);
  if (cached) {
    return { status: 200, body: cached };
  }

  const existing = castInFlight.get(cacheKey);
  if (existing) return existing;

  const pending = (async (): Promise<{
    status: number;
    body: AnimeCastResponse | { error: string };
  }> => {
    try {
      const endpoint =
        (typeof process !== 'undefined' && process.env?.ANILIST_GRAPHQL_URL
          ? process.env.ANILIST_GRAPHQL_URL
          : ANILIST_ENDPOINT
        ).trim() || ANILIST_ENDPOINT;

      let media: RawAniListCastMedia | null = null;
      let cast: AnimeCastEntry[] = [];
      if (hasValidId) {
        const data = await queryAniListCast<{ Media?: RawAniListCastMedia | null }>(
          CAST_BY_ID_QUERY,
          { id: parsedId },
          endpoint
        );
        media = data?.Media ?? null;
        if (media) {
          cast = normalizeAnimeCastEdges(media.characters?.edges);
        }
      }

      if ((!media || cast.length === 0) && title) {
        const data = await queryAniListCast<{ Page?: { media?: RawAniListCastMedia[] } }>(
          CAST_BY_SEARCH_QUERY,
          { search: title },
          endpoint
        );
        const searched = pickBestCastSearchCandidate(data?.Page?.media || [], title);
        if (searched) {
          const searchedCast = normalizeAnimeCastEdges(searched.characters?.edges);
          if (searchedCast.length > 0 || !media) {
            media = searched;
            cast = searchedCast;
          }
        }
      }

      if (!media) {
        return { status: 404, body: { error: 'No anime cast metadata found.' } };
      }

      const animeTitle =
        (media.title?.english || media.title?.romaji || title || 'Anime').trim();

      const payload: AnimeCastResponse = {
        anilistId: media.id,
        animeTitle,
        source: 'anilist',
        cast,
      };

      setBoundedCache(cacheKey, payload);
      if (media.id !== parsedId) {
        setBoundedCache(`id:${media.id}`, payload);
      }

      return { status: 200, body: payload };
    } catch (err) {
      return {
        status: 502,
        body: {
          error: err instanceof Error ? err.message : 'Unable to fetch anime cast metadata.',
        },
      };
    } finally {
      castInFlight.delete(cacheKey);
    }
  })();

  castInFlight.set(cacheKey, pending);
  return pending;
}
