const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const CAST_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 250;
const CHARACTERS_PER_PAGE = 25;
const PAGES_PER_BATCH = 5;
const MAX_CHARACTER_PAGES = 40; // Up to 1,000 characters per anime (covers One Piece & long-running series)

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
  japaneseActors: VoiceActorPerson[];
  englishActors: VoiceActorPerson[];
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

export interface RawAniListCharactersConnection {
  pageInfo?: {
    total?: number | null;
    perPage?: number | null;
    currentPage?: number | null;
    lastPage?: number | null;
    hasNextPage?: boolean | null;
  } | null;
  edges?: RawAniListCharacterEdge[] | null;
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
  characters?: RawAniListCharactersConnection | null;
  [pageAlias: string]: unknown;
}

const CHARACTER_EDGE_FIELDS = `
  pageInfo { total perPage currentPage lastPage hasNextPage }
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
`;

function buildBatchedCastByIdQuery(pages: number[]): string {
  const pageBlocks = pages
    .map(
      (page) =>
        `p${page}: characters(page: ${page}, perPage: ${CHARACTERS_PER_PAGE}, sort: [ROLE, RELEVANCE, ID]) {
          ${CHARACTER_EDGE_FIELDS}
        }`
    )
    .join('\n');

  return `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        id
        format
        status
        title { english romaji native }
        ${pageBlocks}
      }
    }
  `;
}

const CAST_BY_SEARCH_QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 6) {
    media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
      id
      format
      status
      title { english romaji native }
      characters(page: 1, perPage: ${CHARACTERS_PER_PAGE}, sort: [ROLE, RELEVANCE, ID]) {
        ${CHARACTER_EDGE_FIELDS}
      }
    }
  }
}
`;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const castCache = new Map<string, CacheEntry<AnimeCastResponse>>();
const castInFlight = new Map<
  string,
  Promise<{ status: number; body: AnimeCastResponse | { error: string } }>
>();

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

function mapUniqueActors(
  nodes: RawAniListStaffNode[],
  fallbackLanguage: string
): VoiceActorPerson[] {
  const seenIds = new Set<number>();
  const mapped: VoiceActorPerson[] = [];
  for (const node of nodes) {
    const actor = mapStaffNode(node, fallbackLanguage);
    if (!actor || seenIds.has(actor.id)) continue;
    seenIds.add(actor.id);
    mapped.push(actor);
  }
  return mapped;
}

function mergeActors(
  existing: VoiceActorPerson[],
  incoming: VoiceActorPerson[]
): VoiceActorPerson[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((a) => a.id));
  const merged = [...existing];
  for (const actor of incoming) {
    if (!seen.has(actor.id)) {
      seen.add(actor.id);
      merged.push(actor);
    }
  }
  return merged;
}

/**
 * Normalizes character edges across all pages, keeping ALL old and new voice actors
 * credited per character (Japanese & English) while deduplicating repeated edges.
 */
export function normalizeAnimeCastEdges(
  edges: RawAniListCharacterEdge[] | null | undefined
): AnimeCastEntry[] {
  if (!Array.isArray(edges) || edges.length === 0) return [];

  const entryByCharId = new Map<number, AnimeCastEntry>();
  const entries: AnimeCastEntry[] = [];

  for (const edge of edges) {
    const charNode = edge?.node;
    if (!charNode || !Number.isInteger(charNode.id) || charNode.id <= 0) continue;

    const charName = (charNode.name?.full || charNode.name?.userPreferred || '').trim();
    if (!charName) continue;

    const jpList =
      edge.japaneseVA && edge.japaneseVA.length > 0
        ? edge.japaneseVA
        : (edge.voiceActors || []).filter((v) =>
            (v?.languageV2 || '').toUpperCase().includes('JAPAN')
          );
    const enList =
      edge.englishVA && edge.englishVA.length > 0
        ? edge.englishVA
        : (edge.voiceActors || []).filter((v) =>
            (v?.languageV2 || '').toUpperCase().includes('ENGLISH')
          );

    const japaneseActors = mapUniqueActors(jpList, 'Japanese');
    const englishActors = mapUniqueActors(enList, 'English');

    // Only keep characters that actually have a real credited voice actor
    if (japaneseActors.length === 0 && englishActors.length === 0) continue;

    const existing = entryByCharId.get(charNode.id);
    if (existing) {
      existing.japaneseActors = mergeActors(existing.japaneseActors, japaneseActors);
      existing.englishActors = mergeActors(existing.englishActors, englishActors);
      existing.japaneseActor = existing.japaneseActors[0] ?? null;
      existing.englishActor = existing.englishActors[0] ?? null;
      continue;
    }

    const role = normalizeRole(edge.role);
    const nativeName = (charNode.name?.native || '').trim();
    const image =
      isUsableImageUrl(charNode.image?.large) || isUsableImageUrl(charNode.image?.medium);

    const entry: AnimeCastEntry = {
      character: {
        id: charNode.id,
        name: charName,
        ...(nativeName && nativeName !== charName ? { nativeName } : {}),
        image,
        ...(charNode.siteUrl ? { siteUrl: charNode.siteUrl } : {}),
      },
      role,
      roleLabel: formatRoleLabel(role),
      japaneseActor: japaneseActors[0] ?? null,
      englishActor: englishActors[0] ?? null,
      japaneseActors,
      englishActors,
    };

    entryByCharId.set(charNode.id, entry);
    entries.push(entry);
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
      const timeoutId = setTimeout(() => controller.abort(), 11000);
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

function collectBatchedEdges(
  media: RawAniListCastMedia,
  pages: number[]
): RawAniListCharacterEdge[] {
  const out: RawAniListCharacterEdge[] = [];
  for (const p of pages) {
    const conn = media[`p${p}`] as RawAniListCharactersConnection | undefined;
    if (conn?.edges?.length) {
      out.push(...conn.edges);
    }
  }
  return out;
}

async function fetchRemainingCharacterPages(
  mediaId: number,
  startPage: number,
  lastPage: number,
  endpoint: string
): Promise<RawAniListCharacterEdge[]> {
  const cappedLastPage = Math.min(lastPage, MAX_CHARACTER_PAGES);
  if (startPage > cappedLastPage) return [];

  const pageChunks: number[][] = [];
  for (let p = startPage; p <= cappedLastPage; p += PAGES_PER_BATCH) {
    const chunk: number[] = [];
    for (let k = p; k < p + PAGES_PER_BATCH && k <= cappedLastPage; k += 1) {
      chunk.push(k);
    }
    pageChunks.push(chunk);
  }

  // Fetch up to 3 batched page requests concurrently to avoid AniList 429 limits
  const orderedChunkEdges: RawAniListCharacterEdge[][] = new Array(pageChunks.length).fill([]);
  let cursor = 0;
  const workerCount = Math.min(3, pageChunks.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < pageChunks.length) {
        const idx = cursor;
        cursor += 1;
        const pages = pageChunks[idx];
        const batchData = await queryAniListCast<{ Media?: RawAniListCastMedia | null }>(
          buildBatchedCastByIdQuery(pages),
          { id: mediaId },
          endpoint
        );
        if (batchData?.Media) {
          orderedChunkEdges[idx] = collectBatchedEdges(batchData.Media, pages);
        }
      }
    })
  );

  return orderedChunkEdges.flat();
}

async function fetchAllCastEdgesById(
  mediaId: number,
  endpoint: string
): Promise<{ media: RawAniListCastMedia | null; edges: RawAniListCharacterEdge[] }> {
  const firstPages = [1, 2, 3, 4, 5];
  const data = await queryAniListCast<{ Media?: RawAniListCastMedia | null }>(
    buildBatchedCastByIdQuery(firstPages),
    { id: mediaId },
    endpoint
  );
  const media = data?.Media ?? null;
  if (!media) return { media: null, edges: [] };

  const firstEdges = collectBatchedEdges(media, firstPages);
  const p1Conn = media.p1 as RawAniListCharactersConnection | undefined;
  const lastPage = p1Conn?.pageInfo?.lastPage || 1;
  if (lastPage <= 5) {
    return { media, edges: firstEdges };
  }

  const extraEdges = await fetchRemainingCharacterPages(media.id, 6, lastPage, endpoint);
  return { media, edges: [...firstEdges, ...extraEdges] };
}

/**
 * Direct browser/client AniList GraphQL lookup (CORS-enabled) so all Voice Cast
 * credits render reliably on mobile phones even if a CDN/PWA cache skips /api/anime/cast.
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
    const { edges } = await fetchAllCastEdgesById(parsedId, ANILIST_ENDPOINT);
    entries = normalizeAnimeCastEdges(edges);
  }

  if (entries.length === 0 && title) {
    const data = await queryAniListCast<{ Page?: { media?: RawAniListCastMedia[] } }>(
      CAST_BY_SEARCH_QUERY,
      { search: title },
      ANILIST_ENDPOINT
    );
    const best = pickBestCastSearchCandidate(data?.Page?.media || [], title);
    if (best) {
      const p1Edges = best.characters?.edges || [];
      const lastPage = best.characters?.pageInfo?.lastPage || 1;
      const moreEdges =
        lastPage > 1
          ? await fetchRemainingCharacterPages(best.id, 2, lastPage, ANILIST_ENDPOINT)
          : [];
      entries = normalizeAnimeCastEdges([...p1Edges, ...moreEdges]);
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
        const res = await fetchAllCastEdgesById(parsedId, endpoint);
        media = res.media;
        if (res.edges.length > 0) {
          cast = normalizeAnimeCastEdges(res.edges);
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
          const p1Edges = searched.characters?.edges || [];
          const lastPage = searched.characters?.pageInfo?.lastPage || 1;
          const moreEdges =
            lastPage > 1
              ? await fetchRemainingCharacterPages(searched.id, 2, lastPage, endpoint)
              : [];
          const searchedCast = normalizeAnimeCastEdges([...p1Edges, ...moreEdges]);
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
