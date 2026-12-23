import { fetchWithTimeout } from '../lib/portableFetch';

export interface AniListFetchResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  rateLimited?: boolean;
  fromCache?: boolean;
}

interface CacheEntry<T> {
  expiresAt: number;
  data: T;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 80;

export class AniListResponseCache {
  private cache = new Map<string, CacheEntry<unknown>>();
  private inFlight = new Map<string, Promise<AniListFetchResult<unknown>>>();
  private cooldownUntil = 0;
  private maxEntries: number;
  private defaultTtlMs: number;

  constructor(options?: { maxEntries?: number; defaultTtlMs?: number }) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.defaultTtlMs = options?.defaultTtlMs ?? DEFAULT_TTL_MS;
  }

  clear(): void {
    this.cache.clear();
    this.inFlight.clear();
    this.cooldownUntil = 0;
  }

  getSize(): number {
    return this.cache.size;
  }

  getCached<T>(key: string, now = Date.now()): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.cache.delete(key);
      return null;
    }
    // Refresh recency for LRU ordering
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.data as T;
  }

  setCached<T>(key: string, data: T, ttlMs = this.defaultTtlMs, now = Date.now()): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    while (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      } else {
        break;
      }
    }
    this.cache.set(key, { expiresAt: now + ttlMs, data });
  }

  async fetchJson<T>(
    url: string,
    options?: {
      signal?: AbortSignal;
      ttlMs?: number;
      fetcher?: typeof fetch;
      now?: () => number;
    }
  ): Promise<AniListFetchResult<T>> {
    const nowFn = options?.now ?? Date.now;
    const now = nowFn();

    if (options?.signal?.aborted) {
      return { ok: false, status: 0, data: null, error: 'Request aborted' };
    }

    const cached = this.getCached<T>(url, now);
    if (cached !== null) {
      return { ok: true, status: 200, data: cached, fromCache: true };
    }

    if (this.cooldownUntil > now) {
      return {
        ok: false,
        status: 429,
        data: null,
        rateLimited: true,
        error: 'Search is cooling down briefly. Please try again in a moment.',
      };
    }

    let pending = this.inFlight.get(url) as Promise<AniListFetchResult<T>> | undefined;
    if (!pending) {
      const doFetch = options?.fetcher ?? fetch;
      const ttlMs = options?.ttlMs ?? this.defaultTtlMs;

      pending = (async (): Promise<AniListFetchResult<T>> => {
        try {
          const res = await doFetch(url);
          if (res.status === 429) {
            this.cooldownUntil = nowFn() + 15000;
            return {
              ok: false,
              status: 429,
              data: null,
              rateLimited: true,
              error: 'Showing available library titles while search reconnects.',
            };
          }
          if (!res.ok) {
            return {
              ok: false,
              status: res.status,
              data: null,
              error: 'Showing available library titles while catalog sync reconnects.',
            };
          }
          const json = (await res.json()) as T;
          this.setCached(url, json, ttlMs, nowFn());
          return { ok: true, status: 200, data: json, fromCache: false };
        } catch {
          return {
            ok: false,
            status: 502,
            data: null,
            error: 'Showing available library titles while catalog reconnects.',
          };
        } finally {
          this.inFlight.delete(url);
        }
      })();

      this.inFlight.set(url, pending as Promise<AniListFetchResult<unknown>>);
    }

    if (!options?.signal) {
      return pending;
    }

    const signal = options.signal;
    return new Promise<AniListFetchResult<T>>((resolve) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        resolve({ ok: false, status: 0, data: null, error: 'Request aborted' });
      };
      if (signal.aborted) {
        resolve({ ok: false, status: 0, data: null, error: 'Request aborted' });
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      pending.then((result) => {
        signal.removeEventListener('abort', onAbort);
        if (!signal.aborted) {
          resolve(result);
        }
      });
    });
  }
}

export const sharedAniListCache = new AniListResponseCache();

export function fetchAniListJson<T>(
  url: string,
  options?: { signal?: AbortSignal; ttlMs?: number }
): Promise<AniListFetchResult<T>> {
  return sharedAniListCache.fetchJson<T>(url, options);
}

export function normalizeSearchQueryForApi(raw: string): string {
  return String(raw || '')
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export interface AniListSearchPayload<TItem = unknown> {
  results?: TItem[];
  pageInfo?: {
    currentPage?: number;
    hasNextPage?: boolean;
    total?: number;
  };
  error?: string;
}

const DIRECT_ANILIST_SEARCH_QUERY = `
  query (
    $page: Int,
    $perPage: Int,
    $search: String,
    $type: MediaType,
    $genre: String,
    $format: MediaFormat,
    $status: MediaStatus,
    $seasonYear: Int,
    $sort: [MediaSort]
  ) {
    Page(page: $page, perPage: $perPage) {
      pageInfo {
        currentPage
        hasNextPage
        total
      }
      media(
        search: $search,
        type: $type,
        genre: $genre,
        format: $format,
        status: $status,
        seasonYear: $seasonYear,
        sort: $sort,
        isAdult: false,
        genre_not_in: ["Hentai"]
      ) {
        id
        type
        format
        countryOfOrigin
        title { english romaji native }
        coverImage { extraLarge large }
        bannerImage
        trailer { id site }
        description(asHtml: false)
        genres
        seasonYear
        startDate { year }
        episodes
        nextAiringEpisode { episode }
        chapters
        duration
        averageScore
        popularity
        status
        studios(isMain: true) { nodes { name } }
        staff(sort: RELEVANCE, perPage: 4) { edges { role node { name { full } } } }
        relations {
          edges {
            relationType
            node {
              id
              type
              countryOfOrigin
              title { english romaji }
            }
          }
        }
      }
    }
  }
`;

export interface AniListSearchParams {
  q?: string;
  type?: 'ANIME' | 'MANGA';
  genre?: string;
  format?: string;
  status?: string;
  sort?: string;
  year?: string;
  page?: number;
  perPage?: number;
  discover?: boolean;
}

export async function searchAniListWithFallback<TItem = unknown>(
  params: AniListSearchParams,
  options?: { signal?: AbortSignal; ttlMs?: number; fetcher?: typeof fetch }
): Promise<AniListFetchResult<AniListSearchPayload<TItem>>> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return { ok: false, status: 0, data: null, error: 'Request aborted' };
  }

  const normalizedQ = normalizeSearchQueryForApi(params.q || '');
  const type = params.type === 'MANGA' ? 'MANGA' : 'ANIME';
  const perPage = Math.max(1, Math.min(24, Number(params.perPage || 24) || 24));
  const page = Math.max(1, Math.min(20, Number(params.page || 1) || 1));

  const queryParams = new URLSearchParams();
  queryParams.set('type', type);
  queryParams.set('perPage', String(perPage));
  queryParams.set('page', String(page));
  if (normalizedQ) queryParams.set('q', normalizedQ);
  if (params.genre && params.genre !== 'All') queryParams.set('genre', params.genre);
  if (params.format && params.format !== 'all') queryParams.set('format', params.format);
  if (params.status && params.status !== 'all') queryParams.set('status', params.status);
  if (params.sort) queryParams.set('sort', params.sort);
  if (params.year && params.year !== 'All') queryParams.set('year', params.year);
  if (params.discover) queryParams.set('discover', '1');

  const apiUrl = `/api/anilist/search?${queryParams.toString()}`;
  const serverResult = await sharedAniListCache.fetchJson<AniListSearchPayload<TItem>>(apiUrl, {
    signal,
    ttlMs: options?.ttlMs,
    fetcher: options?.fetcher,
  });

  if (signal?.aborted) {
    return { ok: false, status: 0, data: null, error: 'Request aborted' };
  }

  const serverItems = Array.isArray(serverResult.data?.results) ? serverResult.data!.results! : [];
  const shouldFallback =
    !serverResult.ok ||
    !serverResult.data ||
    !Array.isArray(serverResult.data.results) ||
    (normalizedQ.length > 0 && serverItems.length === 0);

  if (!shouldFallback) {
    return serverResult;
  }

  const directCacheKey = `direct:${apiUrl}`;
  const cachedDirect = sharedAniListCache.getCached<AniListSearchPayload<TItem>>(directCacheKey);
  if (cachedDirect !== null) {
    return { ok: true, status: 200, data: cachedDirect, fromCache: true };
  }

  const rawSort = String(params.sort || '').trim().toUpperCase();
  const allowedSorts = [
    'SEARCH_MATCH',
    'POPULARITY_DESC',
    'SCORE_DESC',
    'TRENDING_DESC',
    'START_DATE_DESC',
    'FAVOURITES_DESC',
  ];
  const explicitSort = allowedSorts.includes(rawSort) ? rawSort : '';
  const sortList =
    normalizedQ && (!explicitSort || explicitSort === 'POPULARITY_DESC')
      ? ['SEARCH_MATCH', 'POPULARITY_DESC']
      : [explicitSort || 'POPULARITY_DESC'];

  const variables: Record<string, unknown> = {
    page,
    perPage,
    type,
    sort: sortList,
  };
  if (normalizedQ) variables.search = normalizedQ;
  if (params.genre && params.genre !== 'All') variables.genre = params.genre;
  if (params.format && params.format !== 'all') variables.format = params.format.toUpperCase();
  if (params.status && params.status !== 'all') variables.status = params.status.toUpperCase();
  const yearNum = Number(params.year || 0);
  if (type === 'ANIME' && Number.isInteger(yearNum) && yearNum >= 1960 && yearNum <= 2030) {
    variables.seasonYear = yearNum;
  }

  try {
    const doDirect = options?.fetcher
      ? options.fetcher('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: DIRECT_ANILIST_SEARCH_QUERY, variables }),
          signal,
        })
      : fetchWithTimeout('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: DIRECT_ANILIST_SEARCH_QUERY, variables }),
          signal,
          timeoutMs: 8000,
        });

    const response = await doDirect;
    if (signal?.aborted) {
      return { ok: false, status: 0, data: null, error: 'Request aborted' };
    }
    if (!response.ok) {
      return serverResult.ok ? serverResult : {
        ok: false,
        status: response.status,
        data: null,
        rateLimited: response.status === 429,
        error: response.status === 429 ? 'Too many searches. Wait a moment.' : 'Search unavailable right now.',
      };
    }

    const json = (await response.json()) as {
      data?: {
        Page?: {
          pageInfo?: { currentPage?: number; hasNextPage?: boolean; total?: number };
          media?: TItem[];
        };
      };
    };

    const media = json?.data?.Page?.media;
    if (!Array.isArray(media)) {
      return serverResult;
    }

    const payload: AniListSearchPayload<TItem> = {
      results: media,
      pageInfo: json?.data?.Page?.pageInfo || {
        currentPage: page,
        hasNextPage: false,
        total: media.length,
      },
    };
    sharedAniListCache.setCached(directCacheKey, payload, options?.ttlMs);
    return { ok: true, status: 200, data: payload, fromCache: false };
  } catch {
    if (signal?.aborted) {
      return { ok: false, status: 0, data: null, error: 'Request aborted' };
    }
    return serverResult;
  }
}
