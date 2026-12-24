const DEFAULT_ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const ANILIST_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_ANILIST_CACHE_ENTRIES = 200;
const anilistCache = new Map<string, { expiresAt: number; payload: unknown }>();
const anilistInFlight = new Map<string, Promise<{ status: number; body: Record<string, unknown> }>>();

function setBoundedAniListCache(key: string, payload: unknown): void {
  if (anilistCache.has(key)) {
    anilistCache.delete(key);
  }
  while (anilistCache.size >= MAX_ANILIST_CACHE_ENTRIES) {
    const oldestKey = anilistCache.keys().next().value;
    if (oldestKey !== undefined) {
      anilistCache.delete(oldestKey);
    } else {
      break;
    }
  }
  anilistCache.set(key, { expiresAt: Date.now() + ANILIST_CACHE_TTL_MS, payload });
}

function getAniListEndpoint(): string {
  return (process.env.ANILIST_GRAPHQL_URL || DEFAULT_ANILIST_ENDPOINT).trim() || DEFAULT_ANILIST_ENDPOINT;
}

export function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatSlugTitle(slug: string): string {
  return slug
    .split('-')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

export function buildMangaSpreadSvg(slug: string, chapterNum: number, pageNum: number): string {
  const safeSlug = slug.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 80) || 'twintails-manga';
  const title = escapeXml(formatSlugTitle(safeSlug).toUpperCase());
  const ch = Math.max(1, Math.min(9999, Math.floor(chapterNum) || 1));
  const pg = Math.max(1, Math.min(99, Math.floor(pageNum) || 1));

  const sfxList = ['ドン!!', 'ゴゴゴゴ…', 'ズバッ!!', 'バキィ!!', 'シーン…', 'バン!!'];
  const bubbles = [
    ['Every step forward draws us deeper into destiny.', 'Don’t look away — this is where everything changes!'],
    ['Did you feel that tremor? Something awakened ahead!', 'Stay sharp. Cover the left flank now!'],
    ['Even if the whole world stands in our way…', 'I already made my vow back at the start!'],
    ['That aura… it’s completely different from before!', 'No retreat. Unleash everything in one strike!'],
    ['So the truth behind this chapter begins here.', 'Follow the trail before the storm closes in.'],
    ['Until the next page turns—', 'The legend only grows stronger.'],
  ];

  const pair = bubbles[(pg + ch) % bubbles.length];
  const sfx = sfxList[(pg * 3 + ch) % sfxList.length];
  const seedHash = (safeSlug.length * 37 + ch * 13 + pg * 19) % 360;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1440" width="1000" height="1440">
  <defs>
    <pattern id="screentone-light" width="8" height="8" patternUnits="userSpaceOnUse">
      <circle cx="4" cy="4" r="1.4" fill="#1e293b" fill-opacity="0.22"/>
    </pattern>
    <pattern id="screentone-dark" width="6" height="6" patternUnits="userSpaceOnUse">
      <circle cx="3" cy="3" r="1.7" fill="#090d16" fill-opacity="0.45"/>
    </pattern>
    <linearGradient id="skyInk" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#334155"/>
      <stop offset="100%" stop-color="#e2e8f0"/>
    </linearGradient>
    <linearGradient id="slashGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#020617"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
  </defs>

  <rect width="1000" height="1440" fill="#f8fafc"/>
  <rect x="28" y="24" width="944" height="1392" fill="none" stroke="#0f172a" stroke-width="5"/>

  <text x="52" y="54" font-family="system-ui, -apple-system, sans-serif" font-size="18" font-weight="800" letter-spacing="3" fill="#0f172a">${title} · CHAPTER ${ch}</text>
  <text x="948" y="54" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="17" font-weight="700" fill="#475569">SORA READER EDITION</text>

  <g>
    <polygon points="48,74 952,74 952,440 48,472" fill="url(#skyInk)" stroke="#0f172a" stroke-width="6"/>
    <polygon points="48,74 952,74 952,440 48,472" fill="url(#screentone-light)"/>
    <polygon points="${180 + (seedHash % 140)},460 490,140 ${720 - (seedHash % 90)},445" fill="#020617" fill-opacity="0.88"/>
    <line x1="80" y1="110" x2="460" y2="290" stroke="#ffffff" stroke-width="3" stroke-opacity="0.45"/>
    <line x1="920" y1="100" x2="520" y2="300" stroke="#ffffff" stroke-width="4" stroke-opacity="0.5"/>
    <circle cx="${260 + (seedHash % 420)}" cy="215" r="56" fill="#ffffff" fill-opacity="0.92" stroke="#0f172a" stroke-width="4"/>
    <ellipse cx="265" cy="182" rx="195" ry="62" fill="#ffffff" stroke="#0f172a" stroke-width="4"/>
    <polygon points="340,236 390,285 368,225" fill="#ffffff" stroke="#0f172a" stroke-width="4"/>
    <text x="265" y="176" text-anchor="middle" font-family="system-ui, sans-serif" font-size="19" font-weight="700" fill="#0f172a">${escapeXml(pair[0].slice(0, 34))}</text>
    <text x="265" y="203" text-anchor="middle" font-family="system-ui, sans-serif" font-size="17" font-weight="600" fill="#334155">${escapeXml(pair[0].slice(34) || `Scene ${ch}.${pg}`)}</text>
    <text x="895" y="210" text-anchor="end" font-family="sans-serif" font-size="58" font-weight="900" fill="#ffffff" stroke="#020617" stroke-width="4" transform="rotate(-7 820 200)">${escapeXml(sfx)}</text>
  </g>

  <g>
    <polygon points="48,494 560,468 505,940 48,940" fill="#e2e8f0" stroke="#0f172a" stroke-width="6"/>
    <polygon points="48,494 560,468 505,940 48,940" fill="url(#screentone-dark)"/>
    <circle cx="290" cy="705" r="165" fill="none" stroke="#020617" stroke-width="5" stroke-dasharray="14 8"/>
    <circle cx="290" cy="705" r="95" fill="#ffffff" stroke="#020617" stroke-width="6"/>
    <path d="M235 765 Q290 615 355 765 Z" fill="#0f172a"/>
    <line x1="70" y1="530" x2="500" y2="890" stroke="#0f172a" stroke-width="5" stroke-opacity="0.7"/>
    <line x1="90" y1="880" x2="510" y2="520" stroke="#0f172a" stroke-width="3" stroke-opacity="0.5"/>
    <rect x="70" y="838" width="215" height="64" rx="10" fill="#ffffff" stroke="#0f172a" stroke-width="4"/>
    <text x="177" y="877" text-anchor="middle" font-family="system-ui, sans-serif" font-size="20" font-weight="800" fill="#0f172a">CLASH · ACT ${pg}</text>
  </g>

  <g>
    <polygon points="582,467 952,458 952,940 528,940" fill="url(#slashGrad)" stroke="#0f172a" stroke-width="6"/>
    <line x1="620" y1="470" x2="590" y2="935" stroke="#ffffff" stroke-width="3" stroke-opacity="0.35"/>
    <line x1="680" y1="470" x2="650" y2="935" stroke="#ffffff" stroke-width="2" stroke-opacity="0.25"/>
    <line x1="870" y1="470" x2="845" y2="935" stroke="#ffffff" stroke-width="4" stroke-opacity="0.4"/>
    <polygon points="620,680 735,648 710,705" fill="#ffffff"/>
    <polygon points="785,648 905,675 805,705" fill="#ffffff"/>
    <circle cx="690" cy="677" r="14" fill="#020617"/>
    <circle cx="826" cy="677" r="14" fill="#020617"/>
    <ellipse cx="755" cy="835" rx="170" ry="68" fill="#ffffff" stroke="#0f172a" stroke-width="4"/>
    <text x="755" y="828" text-anchor="middle" font-family="system-ui, sans-serif" font-size="18" font-weight="700" fill="#0f172a">${escapeXml(pair[1].slice(0, 30))}</text>
    <text x="755" y="854" text-anchor="middle" font-family="system-ui, sans-serif" font-size="17" font-weight="600" fill="#334155">${escapeXml(pair[1].slice(30) || 'Turn the page →')}</text>
  </g>

  <g>
    <rect x="48" y="962" width="904" height="392" fill="#ffffff" stroke="#0f172a" stroke-width="6"/>
    <rect x="48" y="962" width="904" height="392" fill="url(#screentone-light)"/>
    <polygon points="48,1354 310,1080 540,1220 790,1020 952,1180 952,1354" fill="#0f172a"/>
    <polygon points="340,1180 515,1035 640,1225" fill="#334155"/>
    <rect x="74" y="990" width="380" height="86" fill="#ffffff" stroke="#0f172a" stroke-width="4"/>
    <text x="96" y="1026" font-family="system-ui, sans-serif" font-size="20" font-weight="800" fill="#0f172a">${title} — CH. ${ch}</text>
    <text x="96" y="1055" font-family="system-ui, sans-serif" font-size="17" font-weight="600" fill="#475569">Page ${pg} of 6 · High-Contrast Print Layout</text>
    <text x="920" y="1320" text-anchor="end" font-family="sans-serif" font-size="44" font-weight="900" fill="#ffffff" stroke="#0f172a" stroke-width="2">TO BE CONTINUED</text>
  </g>

  <rect x="454" y="1370" width="92" height="34" rx="17" fill="#0f172a"/>
  <text x="500" y="1393" text-anchor="middle" font-family="system-ui, sans-serif" font-size="18" font-weight="800" fill="#ffffff">${pg} / 6</text>
</svg>`;
}

export async function resolveLicensedStreamQuery(params: {
  animeId?: string;
  slug?: string;
  anilistId?: string;
  season?: string;
  episode?: string;
  audio?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const providerUrl = (process.env.LICENSED_STREAM_PROVIDER_URL || '').trim();
  if (!providerUrl) {
    return {
      status: 200,
      body: {
        configured: false,
        available: false,
        reason: 'No external licensed stream provider is configured in environment variables.',
      },
    };
  }

  const animeId = String(params.animeId || '').trim().slice(0, 128);
  const slug = String(params.slug || '').trim().slice(0, 128);
  const anilistId = String(params.anilistId || '').trim().slice(0, 32);
  const season = String(params.season || '1').trim().slice(0, 16);
  const episode = String(params.episode || '1').trim().slice(0, 16);
  const audio = String(params.audio || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub';

  try {
    const target = new URL(providerUrl);
    if (animeId) target.searchParams.set('animeId', animeId);
    if (slug) target.searchParams.set('slug', slug);
    if (anilistId) target.searchParams.set('anilistId', anilistId);
    target.searchParams.set('season', season);
    target.searchParams.set('episode', episode);
    target.searchParams.set('audio', audio);

    const headers: Record<string, string> = { Accept: 'application/json' };
    const apiKey = (process.env.LICENSED_STREAM_API_KEY || '').trim();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const upstream = await fetch(target.toString(), {
      headers,
      signal: AbortSignal.timeout(7000),
    });
    if (!upstream.ok) {
      return {
        status: 502,
        body: {
          configured: true,
          available: false,
          reason: `Licensed stream provider returned HTTP ${upstream.status}.`,
        },
      };
    }

    const payload = (await upstream.json()) as {
      available?: boolean;
      sourceType?: 'mp4' | 'embed';
      url1080p?: string;
      url720p?: string;
      url480p?: string;
      embedUrl?: string;
      dubUrl1080p?: string;
      dubUrl720p?: string;
      dubUrl480p?: string;
      dubEmbedUrl?: string;
      licenseNote?: string;
      reason?: string;
    };

    const hasMediaUrl = Boolean(
      payload.url1080p || payload.url720p || payload.url480p || payload.embedUrl
    );
    if (!hasMediaUrl || payload.available === false) {
      return {
        status: 200,
        body: {
          configured: true,
          available: false,
          reason:
            payload.reason ||
            'The licensed stream provider does not have an authorized stream for this episode.',
        },
      };
    }

    return {
      status: 200,
      body: {
        configured: true,
        available: true,
        source: {
          sourceType:
            payload.sourceType === 'embed' ||
            (!payload.url1080p && !payload.url720p && !payload.url480p && payload.embedUrl)
              ? 'embed'
              : 'mp4',
          url1080p: payload.url1080p || '',
          url720p: payload.url720p || '',
          url480p: payload.url480p || '',
          embedUrl: payload.embedUrl || '',
          dubUrl1080p: payload.dubUrl1080p || '',
          dubUrl720p: payload.dubUrl720p || '',
          dubUrl480p: payload.dubUrl480p || '',
          dubEmbedUrl: payload.dubEmbedUrl || '',
          licenseNote: payload.licenseNote || 'Authorized Licensed Stream Provider',
        },
      },
    };
  } catch {
    return {
      status: 502,
      body: {
        configured: true,
        available: false,
        reason: 'Unable to reach configured licensed stream provider.',
      },
    };
  }
}

export async function searchAniListCatalog(params: {
  q?: string;
  type?: string;
  genre?: string;
  format?: string;
  status?: string;
  sort?: string;
  year?: string;
  page?: string;
  perPage?: string;
  discover?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const q = String(params.q || '')
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const type = String(params.type || 'ANIME').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME';
  const genreRaw = String(params.genre || '').trim().slice(0, 40);
  const genre = genreRaw && genreRaw.toLowerCase() !== 'all' ? genreRaw : undefined;
  const formatRaw = String(params.format || '').trim().toUpperCase();
  const allowedFormats = ['TV', 'MOVIE', 'OVA', 'ONA', 'SPECIAL', 'MANGA', 'ONE_SHOT'];
  const format = allowedFormats.includes(formatRaw) ? formatRaw : undefined;
  const statusRaw = String(params.status || '').trim().toUpperCase();
  const allowedStatuses = ['RELEASING', 'FINISHED', 'NOT_YET_RELEASED', 'HIATUS', 'CANCELLED'];
  const status = allowedStatuses.includes(statusRaw) ? statusRaw : undefined;
  const rawSortParam = String(params.sort || '').trim().toUpperCase();
  const allowedSorts = [
    'SEARCH_MATCH',
    'POPULARITY_DESC',
    'SCORE_DESC',
    'TRENDING_DESC',
    'START_DATE_DESC',
    'FAVOURITES_DESC',
  ];
  const explicitSort = allowedSorts.includes(rawSortParam) ? rawSortParam : '';
  const sortList =
    q && (!explicitSort || explicitSort === 'POPULARITY_DESC')
      ? ['SEARCH_MATCH', 'POPULARITY_DESC']
      : [explicitSort || 'POPULARITY_DESC'];
  const sort = sortList[0];
  const yearNum = Number(params.year || 0);
  const seasonYear =
    type === 'ANIME' && Number.isInteger(yearNum) && yearNum >= 1960 && yearNum <= 2030
      ? yearNum
      : undefined;
  const page = Math.max(1, Math.min(20, Number(params.page || 1) || 1));
  const perPage = Math.max(1, Math.min(24, Number(params.perPage || 18) || 18));

  if (!q && !genre && !format && !status && !seasonYear && sort === 'POPULARITY_DESC' && !params.discover) {
    return {
      status: 200,
      body: { results: [], pageInfo: { currentPage: page, hasNextPage: false, total: 0 } },
    };
  }

  const cacheKey = `search:${type}:${q.toLowerCase()}:${genre || ''}:${format || ''}:${status || ''}:${sortList.join(',')}:${seasonYear || ''}:${page}:${perPage}`;
  const cached = anilistCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { status: 200, body: cached.payload as Record<string, unknown> };
  }

  const countryFilterClause = q ? '' : 'countryOfOrigin: JP,';
  const excludeNovelClause = type === 'MANGA' && !format ? 'format_not: NOVEL,' : '';
  const query = `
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
          ${excludeNovelClause}
          status: $status,
          seasonYear: $seasonYear,
          sort: $sort,
          ${countryFilterClause}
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

  const variables: Record<string, unknown> = {
    page,
    perPage,
    type,
    sort: sortList,
  };
  if (q) variables.search = q;
  if (genre) variables.genre = genre;
  if (format) variables.format = format;
  if (status) variables.status = status;
  if (seasonYear) variables.seasonYear = seasonYear;

  const existingInFlight = anilistInFlight.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const pending = (async (): Promise<{ status: number; body: Record<string, unknown> }> => {
    try {
      const response = await fetch(getAniListEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(9000),
      });
      if (!response.ok) {
        return {
          status: response.status === 429 ? 429 : 502,
          body: {
            error:
              response.status === 429
                ? 'Search is temporarily busy. Please try again shortly.'
                : 'Catalog search is temporarily unavailable.',
            results: [],
          },
        };
      }
      const data = (await response.json()) as {
        data?: { Page?: { pageInfo?: unknown; media?: unknown[] } };
      };
      const payload = {
        results: data?.data?.Page?.media || [],
        pageInfo: data?.data?.Page?.pageInfo || { currentPage: page, hasNextPage: false, total: 0 },
      };
      setBoundedAniListCache(cacheKey, payload);
      return { status: 200, body: payload };
    } catch {
      return {
        status: 502,
        body: { error: 'Unable to reach the catalog service right now.', results: [] },
      };
    } finally {
      anilistInFlight.delete(cacheKey);
    }
  })();

  anilistInFlight.set(cacheKey, pending);
  return pending;
}

export async function fetchAniListMediaById(params: {
  id?: string | number;
  type?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = Number(params.id || 0);
  const type = String(params.type || 'ANIME').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME';
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, body: { error: 'Valid media id is required.' } };
  }

  const cacheKey = `media:${type}:${id}`;
  const cached = anilistCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { status: 200, body: cached.payload as Record<string, unknown> };
  }

  const query = `
    query ($id: Int, $type: MediaType) {
      Media(id: $id, type: $type) {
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
  `;

  const existingInFlight = anilistInFlight.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const pending = (async (): Promise<{ status: number; body: Record<string, unknown> }> => {
    try {
      const response = await fetch(getAniListEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { id, type } }),
        signal: AbortSignal.timeout(9000),
      });
      if (!response.ok) {
        return {
          status: response.status === 429 ? 429 : 502,
          body: {
            error:
              response.status === 429
                ? 'Catalog lookup is temporarily busy. Please try again shortly.'
                : 'Catalog lookup failed.',
          },
        };
      }
      const data = (await response.json()) as { data?: { Media?: unknown } };
      const payload = { media: data?.data?.Media || null };
      setBoundedAniListCache(cacheKey, payload);
      return { status: 200, body: payload };
    } catch {
      return { status: 502, body: { error: 'Unable to reach catalog service.' } };
    } finally {
      anilistInFlight.delete(cacheKey);
    }
  })();

  anilistInFlight.set(cacheKey, pending);
  return pending;
}

export async function fetchAniListRecommendations(params: {
  id?: string | number;
  type?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = Number(params.id || 0);
  const type = String(params.type || 'ANIME').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME';
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, body: { error: 'Valid media id is required.', results: [], recommendedIds: [] } };
  }

  const cacheKey = `recs:${type}:${id}`;
  const cached = anilistCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { status: 200, body: cached.payload as Record<string, unknown> };
  }

  const query = `
    query ($id: Int, $type: MediaType) {
      Media(id: $id, type: $type) {
        recommendations(sort: RATING_DESC, perPage: 24) {
          nodes {
            rating
            mediaRecommendation {
              id
              type
              format
              countryOfOrigin
              isAdult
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
      }
    }
  `;

  const existingInFlight = anilistInFlight.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const pending = (async (): Promise<{ status: number; body: Record<string, unknown> }> => {
    try {
      const response = await fetch(getAniListEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { id, type } }),
        signal: AbortSignal.timeout(9000),
      });
      if (!response.ok) {
        return {
          status: response.status === 429 ? 429 : 502,
          body: {
            error:
              response.status === 429
                ? 'Recommendations are temporarily busy. Please try again shortly.'
                : 'Recommendations lookup failed.',
            results: [],
            recommendedIds: [],
          },
        };
      }
      const data = (await response.json()) as {
        data?: {
          Media?: {
            recommendations?: {
              nodes?: Array<{
                rating?: number | null;
                mediaRecommendation?: Record<string, unknown> | null;
              }>;
            };
          };
        };
      };

      const rawNodes = data?.data?.Media?.recommendations?.nodes || [];
      const results: Record<string, unknown>[] = [];
      const recommendedIds: number[] = [];

      for (let i = 0; i < rawNodes.length; i += 1) {
        const node = rawNodes[i];
        const media = node?.mediaRecommendation;
        if (!media) continue;
        if (typeof node.rating === 'number' && node.rating < 0) continue;
        if (media.isAdult === true) continue;
        if (media.countryOfOrigin && media.countryOfOrigin !== 'JP') continue;
        const genres = Array.isArray(media.genres) ? media.genres : [];
        const hasHentai = genres.some(
          (g) => typeof g === 'string' && g.trim().toLowerCase() === 'hentai'
        );
        if (hasHentai) continue;
        const recId = Number(media.id || 0);
        if (!Number.isInteger(recId) || recId <= 0) continue;
        results.push(media);
        recommendedIds.push(recId);
      }

      const payload = { results, recommendedIds };
      setBoundedAniListCache(cacheKey, payload);
      return { status: 200, body: payload };
    } catch {
      return {
        status: 502,
        body: { error: 'Unable to reach catalog service.', results: [], recommendedIds: [] },
      };
    } finally {
      anilistInFlight.delete(cacheKey);
    }
  })();

  anilistInFlight.set(cacheKey, pending);
  return pending;
}

