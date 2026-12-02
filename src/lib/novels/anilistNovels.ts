import type { LightNovel } from '../../types/novel.ts';

const ANILIST_API_URL = 'https://graphql.anilist.co';
const ANILIST_TIMEOUT_MS = 9_000;
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const anilistCache = new Map<string, CacheEntry<unknown>>();
const anilistInFlight = new Map<string, Promise<unknown>>();

function readCache<T>(key: string, allowStale = false): T | null {
  const hit = anilistCache.get(key);
  if (!hit) return null;
  if (!allowStale && Date.now() > hit.expiresAt) {
    return null;
  }
  return hit.data as T;
}

function writeCache<T>(key: string, data: T): void {
  if (anilistCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = anilistCache.keys().next().value;
    if (oldest) anilistCache.delete(oldest);
  }
  anilistCache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

function coalesceRequest<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = anilistInFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fn().finally(() => {
    if (anilistInFlight.get(key) === promise) {
      anilistInFlight.delete(key);
    }
  });
  anilistInFlight.set(key, promise);
  return promise;
}

interface AniListNovelNode {
  id: number;
  type?: string;
  format?: string;
  title?: {
    english?: string | null;
    romaji?: string | null;
    native?: string | null;
  };
  synonyms?: string[] | null;
  description?: string | null;
  coverImage?: {
    extraLarge?: string | null;
    large?: string | null;
  };
  bannerImage?: string | null;
  genres?: string[] | null;
  averageScore?: number | null;
  popularity?: number | null;
  status?: string | null;
  volumes?: number | null;
  chapters?: number | null;
  startDate?: { year?: number | null } | null;
  staff?: {
    edges?: Array<{
      role?: string | null;
      node?: { name?: { full?: string | null } | null } | null;
    }>;
  } | null;
  relations?: {
    edges?: Array<{
      relationType?: string | null;
      node?: AniListNovelNode | null;
    }>;
  } | null;
}

const NOVEL_FIELDS_FRAGMENT = `
  id
  type
  format
  title {
    english
    romaji
    native
  }
  synonyms
  description(asHtml: false)
  coverImage {
    extraLarge
    large
  }
  bannerImage
  genres
  averageScore
  popularity
  status
  volumes
  chapters
  startDate {
    year
  }
  staff(perPage: 6) {
    edges {
      role
      node {
        name {
          full
        }
      }
    }
  }
`;

function stripAniListHtml(raw: string | null | undefined): string {
  if (!raw) return 'Official synopsis is currently unavailable on AniList.';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function mapAniListStatus(status: string | null | undefined): LightNovel['status'] {
  switch ((status || '').toUpperCase()) {
    case 'FINISHED':
      return 'Completed';
    case 'HIATUS':
    case 'CANCELLED':
      return 'Hiatus';
    default:
      return 'Ongoing';
  }
}

export function mapAniListNodeToNovel(node: AniListNovelNode): LightNovel {
  const title =
    node.title?.english?.trim() ||
    node.title?.romaji?.trim() ||
    node.title?.native?.trim() ||
    `Novel #${node.id}`;
  const japaneseTitle =
    node.title?.native?.trim() ||
    node.title?.romaji?.trim() ||
    title;

  const altTitlesSet = new Set<string>();
  for (const candidate of [
    node.title?.english,
    node.title?.romaji,
    ...(node.synonyms || []),
  ]) {
    const clean = (candidate || '').trim();
    if (clean && clean.toLowerCase() !== title.toLowerCase()) {
      altTitlesSet.add(clean);
    }
  }

  const staffEdges = node.staff?.edges || [];
  const authorEdge =
    staffEdges.find((e) => /story|original creator|author/i.test(e.role || '')) ||
    staffEdges[0];
  const illustratorEdge = staffEdges.find((e) => /art|illustrat/i.test(e.role || ''));

  const coverUrl = node.coverImage?.extraLarge || node.coverImage?.large || '';
  const bannerUrl = node.bannerImage || coverUrl;
  const rating =
    typeof node.averageScore === 'number' && node.averageScore > 0
      ? Math.round((node.averageScore / 10) * 10) / 10
      : 8.0;

  let linkedAnimeSlug: string | undefined;
  let linkedMangaSlug: string | undefined;
  for (const rel of node.relations?.edges || []) {
    const target = rel.node;
    if (!target || !target.id) continue;
    if (!linkedAnimeSlug && target.type === 'ANIME') {
      linkedAnimeSlug = `anilist-${target.id}`;
    } else if (
      !linkedMangaSlug &&
      target.type === 'MANGA' &&
      target.format !== 'NOVEL'
    ) {
      linkedMangaSlug = `anilist-manga-${target.id}`;
    }
  }

  return {
    id: `anilist-novel-${node.id}`,
    anilistId: node.id,
    slug: `anilist-novel-${node.id}`,
    title,
    japaneseTitle,
    altTitles: Array.from(altTitlesSet).slice(0, 8),
    synopsis: stripAniListHtml(node.description),
    author: authorEdge?.node?.name?.full?.trim() || 'Unknown Author',
    illustrator: illustratorEdge?.node?.name?.full?.trim() || undefined,
    publisher: 'AniList Verified Novel',
    releaseYear: node.startDate?.year || 2020,
    status: mapAniListStatus(node.status),
    volumesCount: node.volumes || 0,
    chaptersCount: node.chapters || 0,
    rating,
    viewsCount: node.popularity || 0,
    genres: (node.genres || []).filter(Boolean),
    coverUrl,
    bannerUrl,
    isFeatured: (node.popularity || 0) >= 25000,
    isTrending: (node.popularity || 0) >= 15000,
    linkedAnimeSlug,
    linkedMangaSlug,
    chapters: [], // Chapters are NEVER mocked; always fetched live via /api/novels/chapters
  };
}

async function queryAniList<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch(ANILIST_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(ANILIST_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`AniList API returned HTTP ${res.status}`);
  }
  const payload = (await res.json()) as { data?: T; errors?: Array<{ message?: string }> };
  if (payload.errors?.length && !payload.data) {
    throw new Error(payload.errors[0]?.message || 'AniList GraphQL error');
  }
  if (!payload.data) {
    throw new Error('AniList returned an empty response.');
  }
  return payload.data;
}

const SORT_MAP: Record<string, string[]> = {
  trending: ['TRENDING_DESC', 'POPULARITY_DESC'],
  popularity: ['POPULARITY_DESC'],
  rating: ['SCORE_DESC', 'POPULARITY_DESC'],
  newest: ['START_DATE_DESC', 'POPULARITY_DESC'],
  title: ['TITLE_ROMAJI'],
};

const STATUS_MAP: Record<string, string> = {
  ongoing: 'RELEASING',
  releasing: 'RELEASING',
  completed: 'FINISHED',
  finished: 'FINISHED',
  hiatus: 'HIATUS',
};

export async function fetchAniListNovelsCatalog(params: {
  q?: string;
  genre?: string;
  status?: string;
  sort?: string;
  page?: number;
  perPage?: number;
}): Promise<{ novels: LightNovel[]; hasNextPage: boolean; total: number }> {
  const q = String(params.q || '').trim().slice(0, 120);
  const genre = String(params.genre || '').trim();
  const statusKey = String(params.status || '').trim().toLowerCase();
  const sortKey = String(params.sort || 'popularity').trim().toLowerCase();
  const page = Math.max(1, Math.min(50, Number(params.page) || 1));
  const perPage = Math.max(1, Math.min(40, Number(params.perPage) || 24));

  const cacheKey = `catalog::${q}::${genre}::${statusKey}::${sortKey}::${page}::${perPage}`;
  const cached = readCache<{ novels: LightNovel[]; hasNextPage: boolean; total: number }>(cacheKey);
  if (cached) return cached;

  const variables: Record<string, unknown> = {
    page,
    perPage,
    sort: q ? ['SEARCH_MATCH', 'POPULARITY_DESC'] : SORT_MAP[sortKey] || ['POPULARITY_DESC'],
  };
  if (q) variables.search = q;
  if (genre && genre.toLowerCase() !== 'all') variables.genre = genre;
  if (statusKey && STATUS_MAP[statusKey]) variables.status = STATUS_MAP[statusKey];

  const gql = `
    query NovelsCatalog(
      $page: Int,
      $perPage: Int,
      $search: String,
      $genre: String,
      $status: MediaStatus,
      $sort: [MediaSort]
    ) {
      Page(page: $page, perPage: $perPage) {
        pageInfo {
          hasNextPage
          total
        }
        media(
          type: MANGA,
          format: NOVEL,
          isAdult: false,
          search: $search,
          genre: $genre,
          status: $status,
          sort: $sort
        ) {
          ${NOVEL_FIELDS_FRAGMENT}
        }
      }
    }
  `;

  const data = await coalesceRequest(cacheKey, async () => {
    try {
      const fresh = await queryAniList<{
        Page: {
          pageInfo?: { hasNextPage?: boolean; total?: number };
          media?: AniListNovelNode[];
        };
      }>(gql, variables);
      const novels = (fresh.Page?.media || []).map(mapAniListNodeToNovel);
      const result = {
        novels,
        hasNextPage: Boolean(fresh.Page?.pageInfo?.hasNextPage),
        total: Number(fresh.Page?.pageInfo?.total || novels.length),
      };
      writeCache(cacheKey, result);
      return result;
    } catch (err) {
      const stale = readCache<{ novels: LightNovel[]; hasNextPage: boolean; total: number }>(
        cacheKey,
        true
      );
      if (stale) return stale;
      throw err;
    }
  });

  return data;
}

export async function fetchAniListNovelById(anilistId: number): Promise<LightNovel | null> {
  if (!Number.isInteger(anilistId) || anilistId <= 0) return null;

  const cacheKey = `novel::${anilistId}`;
  const cached = readCache<LightNovel | null>(cacheKey);
  if (cached !== null) return cached;

  const gql = `
    query NovelById($id: Int!) {
      Media(id: $id, type: MANGA, format: NOVEL) {
        ${NOVEL_FIELDS_FRAGMENT}
        relations {
          edges {
            relationType
            node {
              id
              type
              format
              title {
                english
                romaji
                native
              }
            }
          }
        }
      }
    }
  `;

  try {
    return await coalesceRequest(cacheKey, async () => {
      const data = await queryAniList<{ Media?: AniListNovelNode | null }>(gql, { id: anilistId });
      if (!data.Media) return null;
      const novel = mapAniListNodeToNovel(data.Media);
      writeCache(cacheKey, novel);
      return novel;
    });
  } catch {
    return readCache<LightNovel | null>(cacheKey, true);
  }
}

export async function fetchRelatedNovelsForMedia(params: {
  anilistId?: number;
  title?: string;
  mediaType?: 'ANIME' | 'MANGA';
}): Promise<LightNovel[]> {
  const anilistId =
    typeof params.anilistId === 'number' && Number.isInteger(params.anilistId) && params.anilistId > 0
      ? params.anilistId
      : undefined;
  const cleanTitle = String(params.title || '').trim().slice(0, 120);
  const mediaType = params.mediaType === 'MANGA' ? 'MANGA' : 'ANIME';

  if (!anilistId && !cleanTitle) return [];

  const cacheKey = `related::${mediaType}::${anilistId || cleanTitle.toLowerCase()}`;
  const cached = readCache<LightNovel[]>(cacheKey);
  if (cached) return cached;

  const gqlById = `
    query RelatedNovelsById($id: Int!, $type: MediaType) {
      Media(id: $id, type: $type) {
        id
        relations {
          edges {
            relationType
            node {
              ${NOVEL_FIELDS_FRAGMENT}
              relations {
                edges {
                  relationType
                  node {
                    ${NOVEL_FIELDS_FRAGMENT}
                  }
                }
              }
            }
          }
        }
      }
    }
  `;

  const gqlBySearch = `
    query RelatedNovelsByTitle($search: String!, $type: MediaType) {
      Media(search: $search, type: $type, sort: SEARCH_MATCH) {
        id
        relations {
          edges {
            relationType
            node {
              ${NOVEL_FIELDS_FRAGMENT}
              relations {
                edges {
                  relationType
                  node {
                    ${NOVEL_FIELDS_FRAGMENT}
                  }
                }
              }
            }
          }
        }
      }
    }
  `;

  try {
    return await coalesceRequest(cacheKey, async () => {
      const data = anilistId
        ? await queryAniList<{ Media?: AniListNovelNode | null }>(gqlById, {
            id: anilistId,
            type: mediaType,
          })
        : await queryAniList<{ Media?: AniListNovelNode | null }>(gqlBySearch, {
            search: cleanTitle,
            type: mediaType,
          });

      const edges = data.Media?.relations?.edges || [];
      const seenIds = new Set<number>();
      const relatedNovels: LightNovel[] = [];

      const collectNovel = (node: AniListNovelNode | null | undefined) => {
        if (!node || !node.id || node.format !== 'NOVEL') return;
        if (seenIds.has(node.id)) return;
        seenIds.add(node.id);
        relatedNovels.push(mapAniListNodeToNovel(node));
      };

      // 1-hop direct NOVEL relations first
      for (const edge of edges) {
        collectNovel(edge.node);
      }
      // 2-hop relations (e.g. Anime -> Manga/Manhwa adaptation -> Source Novel)
      for (const edge of edges) {
        for (const nested of edge.node?.relations?.edges || []) {
          collectNovel(nested.node);
        }
      }

      writeCache(cacheKey, relatedNovels);
      return relatedNovels;
    });
  } catch {
    return readCache<LightNovel[]>(cacheKey, true) || [];
  }
}
