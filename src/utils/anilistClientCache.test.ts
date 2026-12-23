import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AniListResponseCache,
  normalizeSearchQueryForApi,
  searchAniListWithFallback,
  sharedAniListCache,
} from './anilistClientCache';

test('AniListResponseCache caches successful responses and avoids duplicate fetches', async () => {
  const cache = new AniListResponseCache({ maxEntries: 3, defaultTtlMs: 5000 });
  let calls = 0;
  let clock = 1000;

  const fetcher = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ results: [{ id: 20 }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const first = await cache.fetchJson<{ results: Array<{ id: number }> }>('/api/anilist/search?q=naruto', {
    fetcher,
    now: () => clock,
  });
  assert.equal(first.ok, true);
  assert.equal(first.fromCache, false);
  assert.equal(first.data?.results[0].id, 20);

  clock += 1000;
  const second = await cache.fetchJson<{ results: Array<{ id: number }> }>('/api/anilist/search?q=naruto', {
    fetcher,
    now: () => clock,
  });
  assert.equal(second.ok, true);
  assert.equal(second.fromCache, true);
  assert.equal(calls, 1);

  // Advance past TTL -> re-fetches
  clock += 5000;
  const third = await cache.fetchJson<{ results: Array<{ id: number }> }>('/api/anilist/search?q=naruto', {
    fetcher,
    now: () => clock,
  });
  assert.equal(third.ok, true);
  assert.equal(third.fromCache, false);
  assert.equal(calls, 2);
});

test('AniListResponseCache deduplicates concurrent in-flight requests and respects LRU eviction', async () => {
  const cache = new AniListResponseCache({ maxEntries: 2, defaultTtlMs: 5000 });
  let calls = 0;

  const slowFetcher = (async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ media: { id: calls } }), { status: 200 });
  }) as typeof fetch;

  const [a, b] = await Promise.all([
    cache.fetchJson('/api/anilist/media?id=1', { fetcher: slowFetcher }),
    cache.fetchJson('/api/anilist/media?id=1', { fetcher: slowFetcher }),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a.data, b.data);

  await cache.fetchJson('/api/anilist/media?id=2', { fetcher: slowFetcher });
  await cache.fetchJson('/api/anilist/media?id=3', { fetcher: slowFetcher });
  assert.equal(cache.getSize(), 2);
  assert.equal(cache.getCached('/api/anilist/media?id=1'), null);
});

test('AniListResponseCache enters temporary cooldown on HTTP 429 rate limits', async () => {
  const cache = new AniListResponseCache();
  let calls = 0;
  let clock = 10000;

  const rateLimitedFetcher = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: 'Rate limit' }), { status: 429 });
  }) as typeof fetch;

  const r1 = await cache.fetchJson('/api/anilist/search?q=bleach', {
    fetcher: rateLimitedFetcher,
    now: () => clock,
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.rateLimited, true);
  assert.equal(calls, 1);

  clock += 2000;
  const r2 = await cache.fetchJson('/api/anilist/search?q=bleach', {
    fetcher: rateLimitedFetcher,
    now: () => clock,
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.rateLimited, true);
  assert.equal(calls, 1);
});

test('searchAniListWithFallback normalizes mobile queries and falls back to direct AniList GraphQL on API failure or empty results', async () => {
  sharedAniListCache.clear();
  assert.equal(normalizeSearchQueryForApi('  Hell\u2019s\u00A0\u00A0Paradise  '), "Hell's Paradise");

  const seenUrls: string[] = [];
  const captured: { body: { variables?: { search?: string; sort?: string[] } } | null } = {
    body: null,
  };

  const fallbackFetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.startsWith('/api/anilist/search')) {
      return new Response(JSON.stringify({ results: [], pageInfo: { total: 0 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === 'https://graphql.anilist.co') {
      captured.body = JSON.parse(String(init?.body || '{}')) as {
        variables?: { search?: string; sort?: string[] };
      };
      return new Response(
        JSON.stringify({
          data: {
            Page: {
              pageInfo: { currentPage: 1, hasNextPage: false, total: 1 },
              media: [{ id: 126403, title: { english: 'Link Click' } }],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const res = await searchAniListWithFallback<{ id: number; title?: { english?: string } }>(
    { q: 'Link\u00A0Click', type: 'ANIME', perPage: 24 },
    { fetcher: fallbackFetcher }
  );

  assert.equal(res.ok, true);
  assert.equal(res.data?.results?.[0]?.id, 126403);
  assert.equal(seenUrls.length, 2);
  assert.equal(seenUrls[1], 'https://graphql.anilist.co');
  assert.equal(captured.body?.variables?.search, 'Link Click');
  assert.deepEqual(captured.body?.variables?.sort, ['SEARCH_MATCH', 'POPULARITY_DESC']);
  sharedAniListCache.clear();
});

