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
