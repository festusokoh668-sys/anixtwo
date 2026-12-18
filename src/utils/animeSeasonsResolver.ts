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

export interface SeriesIdentityNode {
  id?: number | null;
  title?: {
    english?: string | null;
    romaji?: string | null;
    native?: string | null;
  } | null;
}

/**
 * Identifies distinct sequel/spinoff/reboot entries inside major anime franchises
 * so AniList PREQUEL/SEQUEL links do not collapse separate shows into one series.
 */
export function getDisjointSeriesGroupKey(node: SeriesIdentityNode): string | null {
  const id = typeof node.id === 'number' ? node.id : 0;
  const titles = [node.title?.english, node.title?.romaji, node.title?.native]
    .filter((t): t is string => Boolean(t && t.trim()))
    .map((t) => t.toLowerCase());
  const joined = titles.join(' | ');

  // 1. Naruto / Naruto: Shippuden / Boruto / Rock Lee SD
  if (id === 97938 || /\bboruto\b/i.test(joined)) {
    return /\btwo\s+blue\s+vortex\b/i.test(joined)
      ? 'boruto-two-blue-vortex'
      : 'boruto-next-generations';
  }
  if (id === 12979 || /\brock\s*lee.*springtime\b|\bnaruto\s*sd\b/i.test(joined)) {
    return 'naruto-sd';
  }
  if (id === 1735 || /\bshippu+den\b/i.test(joined)) {
    return 'naruto-shippuden';
  }
  if (id === 20 || titles.some((t) => /^naruto$/i.test(t.trim()))) {
    return 'naruto-og';
  }

  // 2. Dragon Ball / DBZ / DBZ Kai / DB GT / DB Super / DB Daima / Super DB Heroes
  if (id === 170083 || /\bdragon\s*ball\s*daima\b/i.test(joined)) return 'db-daima';
  if (id === 21175 || /\bdragon\s*ball\s*super\b/i.test(joined)) return 'db-super';
  if (id === 225 || /\bdragon\s*ball\s*gt\b/i.test(joined)) return 'db-gt';
  if (id === 6033 || id === 20635 || /\bdragon\s*ball\s*(?:z\s*)?kai\b/i.test(joined)) {
    return 'db-kai';
  }
  if (id === 102352 || /\bsuper\s*dragon\s*ball\s*heroes\b/i.test(joined)) return 'db-heroes';
  if (id === 813 || titles.some((t) => /^dragon\s*ball\s*z$/i.test(t.trim()))) return 'db-z';
  if (id === 223 || titles.some((t) => /^dragon\s*ball$/i.test(t.trim()))) return 'db-og';

  // 3. Tokyo Ghoul vs Tokyo Ghoul:re
  if (id === 100240 || id === 102351 || /\btokyo\s*ghoul\s*:\s*re\b/i.test(joined)) {
    return 'tokyo-ghoul-re';
  }
  if (id === 20605 || id === 20787 || /\btokyo\s*ghoul\b/i.test(joined)) {
    return 'tokyo-ghoul';
  }

  // 4. InuYasha vs Yashahime
  if (
    id === 118399 ||
    id === 131264 ||
    /\b(?:yashahime|hanyou\s+no\s+yashahime)\b/i.test(joined)
  ) {
    return 'yashahime';
  }
  if (id === 249 || id === 6811 || /\binuyasha\b/i.test(joined)) {
    return 'inuyasha';
  }

  // 5. Fullmetal Alchemist (2003) vs Brotherhood (2009)
  if (
    id === 5114 ||
    /\bfullmetal\s*alchemist\s*:\s*brotherhood\b|\bfullmetal.*2009\b/i.test(joined)
  ) {
    return 'fma-brotherhood';
  }
  if (id === 121 || /\bfullmetal\s*alchemist\b/i.test(joined)) {
    return 'fma-2003';
  }

  // 6. Hunter x Hunter (1999) vs (2011)
  if (id === 11061) return 'hxh-2011';
  if (id === 136) return 'hxh-1999';

  // 7. Sword Art Online vs Alternative: Gun Gale Online
  if (
    id === 100183 ||
    id === 167141 ||
    /\balternative.*gun\s*gale\s*online\b/i.test(joined)
  ) {
    return 'sao-alt-ggo';
  }
  if (
    id === 11757 ||
    id === 20597 ||
    id === 100182 ||
    id === 108759 ||
    id === 114308 ||
    /\bsword\s*art\s*online\b/i.test(joined)
  ) {
    return 'sao-main';
  }

  // 8. Fairy Tail vs Fairy Tail: 100 Years Quest
  if (id === 149095 || /\b100\s*years?\s*quest\b|\b100-nen\s*quest\b/i.test(joined)) {
    return 'fairy-tail-100yq';
  }
  if (id === 6702 || id === 20626 || id === 101349 || /\bfairy\s*tail\b/i.test(joined)) {
    return 'fairy-tail-main';
  }

  // 9. Soul Eater vs Soul Eater NOT!
  if (id === 20547 || /\bsoul\s*eater\s*not\b/i.test(joined)) return 'soul-eater-not';
  if (id === 3588 || /\bsoul\s*eater\b/i.test(joined)) return 'soul-eater-main';

  // 10. Cardcaptor Sakura vs Clear Card
  if (id === 97881 || /\bclear\s*card\b/i.test(joined)) return 'ccs-clear-card';
  if (id === 232 || /\bcardcaptor\s*sakura\b/i.test(joined)) return 'ccs-main';

  // 11. Magi vs Adventure of Sinbad
  if (id === 21394 || /\bsinbad\b/i.test(joined)) return 'magi-sinbad';
  if (id === 14513 || id === 18115 || /\bmagi\b/i.test(joined)) return 'magi-main';

  // 12. Major vs Major 2nd
  if (id === 100306 || id === 112302 || /\bmajor\s*2nd\b/i.test(joined)) return 'major-2nd';
  if (id === 627 || titles.some((t) => /^major\b/i.test(t.trim()))) return 'major-main';

  // 13. Steins;Gate vs Steins;Gate 0
  if (id === 21127 || /\bsteins;\s*gate\s*0\b/i.test(joined)) return 'steins-gate-0';
  if (id === 9253 || /\bsteins;\s*gate\b/i.test(joined)) return 'steins-gate-main';

  // 14. Toaru (Index vs Railgun vs Accelerator)
  if (/\bscientific\s*accelerator\b|\bkagaku\s*no\s*accelerator\b/i.test(joined)) {
    return 'toaru-accelerator';
  }
  if (/\bscientific\s*railgun\b|\bkagaku\s*no\s*railgun\b/i.test(joined)) {
    return 'toaru-railgun';
  }
  if (/\bmagical\s*index\b|\bkinsho\s*mokuroku\b/i.test(joined)) {
    return 'toaru-index';
  }

  // 15. Seven Deadly Sins vs Four Knights of the Apocalypse
  if (/\bfour\s*knights\s*of\s*the\s*apocalypse\b|\bmokushiroku\s*no\s*yonkishi\b/i.test(joined)) {
    return '7ds-4koa';
  }
  if (/\bseven\s*deadly\s*sins\b|\bnanatsu\s*no\s*taizai\b/i.test(joined)) {
    return '7ds-main';
  }

  // 16. Remakes & Classic Splits (Rurouni Kenshin, Trigun, Spice & Wolf)
  if (id === 142877 || id === 171637 || /\btrigun\s*stampede\b|\btrigun\s*stargaze\b/i.test(joined)) {
    return 'trigun-stampede';
  }
  if (id === 6 || /\btrigun\b/i.test(joined)) return 'trigun-1998';
  if (id === 144297 || id === 173255) return 'kenshin-2023';
  if (id === 45) return 'kenshin-1996';
  if (id === 145728 || /\bmerchant\s*meets\s*the\s*wise\s*wolf\b/i.test(joined)) {
    return 'spice-wolf-2024';
  }
  if (id === 2966 || id === 5341) return 'spice-wolf-2008';

  // 17. Fate series
  if (/\bfate\s*\/\s*zero\b/i.test(joined)) return 'fate-zero';
  if (/\bunlimited\s*blade\s*works\b/i.test(joined)) return 'fate-ubw';
  if (/\bfate\s*\/\s*apocrypha\b/i.test(joined)) return 'fate-apocrypha';
  if (/\bfate\s*\/\s*grand\s*order\b/i.test(joined)) return 'fate-fgo';
  if (/\bfate\s*\/\s*kaleid\b/i.test(joined)) return 'fate-kaleid';
  if (/\bfate\s*\/\s*stay\s*night\b/i.test(joined)) return 'fate-fsn-2006';

  // 18. Yu-Gi-Oh! generations
  if (/\byu-?gi-?oh/i.test(joined)) {
    if (/\bgo\s*rush\b/i.test(joined)) return 'ygo-gorush';
    if (/\bsevens\b/i.test(joined)) return 'ygo-sevens';
    if (/\bvrains\b/i.test(joined)) return 'ygo-vrains';
    if (/\barc-?v\b/i.test(joined)) return 'ygo-arcv';
    if (/\bzexal\b/i.test(joined)) return 'ygo-zexal';
    if (/\b5d'?s\b/i.test(joined)) return 'ygo-5ds';
    if (/\bgx\b/i.test(joined)) return 'ygo-gx';
    return 'ygo-dm';
  }

  // 19. Digimon generations
  if (/\bdigimon\b/i.test(joined)) {
    if (/\bghost\s*game\b/i.test(joined)) return 'digimon-ghost-game';
    if (/\bxros\b|\bfusion\b/i.test(joined)) return 'digimon-xros';
    if (/\bsavers\b|\bdata\s*squad\b/i.test(joined)) return 'digimon-savers';
    if (/\bfrontier\b/i.test(joined)) return 'digimon-frontier';
    if (/\btamers\b/i.test(joined)) return 'digimon-tamers';
    if (/\badventure\s*02\b/i.test(joined)) return 'digimon-adventure-02';
    if (id === 114811 || /\badventure\s*:\s*\(2020\)|digimon\s*adventure:\b/i.test(joined)) {
      return 'digimon-adventure-2020';
    }
    if (/\badventure\b/i.test(joined)) return 'digimon-adventure';
  }

  // 20. Beyblade generations
  if (/\bbeyblade\b/i.test(joined)) {
    if (/\bbeyblade\s*x\b/i.test(joined)) return 'beyblade-x';
    if (/\bburst\b/i.test(joined)) return 'beyblade-burst';
    if (/\bmetal\b/i.test(joined)) return 'beyblade-metal';
    return 'beyblade-og';
  }

  return null;
}

const STOP_TITLE_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'no',
  'wa',
  'to',
  'and',
  'in',
  'on',
  'season',
  'part',
  'cour',
]);

function extractSignificantWords(node: SeriesIdentityNode): string[] {
  const raw = [node.title?.english, node.title?.romaji]
    .filter((t): t is string => Boolean(t && t.trim()))
    .join(' ')
    .toLowerCase();
  return raw
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_TITLE_WORDS.has(w) && !/^\d+$/.test(w));
}

export function isSameSeriesSeasonRelation(
  anchorNode: SeriesIdentityNode,
  candidateNode: SeriesIdentityNode
): boolean {
  const anchorGroup = getDisjointSeriesGroupKey(anchorNode);
  const candGroup = getDisjointSeriesGroupKey(candidateNode);

  if (anchorGroup !== null || candGroup !== null) {
    return anchorGroup === candGroup;
  }

  const anchorTitleStr = `${anchorNode.title?.english || ''} ${anchorNode.title?.romaji || ''}`.toLowerCase();
  const candTitleStr = `${candidateNode.title?.english || ''} ${candidateNode.title?.romaji || ''}`.toLowerCase();

  // Separate explicit next-gen / spinoff / alternate-title sequels not yet listed above
  const spinoffPatterns = [
    /\bnext\s+generations?\b/i,
    /\balternative\b/i,
    /\bspin[\s-]*off\b/i,
  ];
  for (const rx of spinoffPatterns) {
    if (rx.test(anchorTitleStr) !== rx.test(candTitleStr)) {
      return false;
    }
  }

  // If both English and Romaji titles share zero meaningful root words, treat as distinct spinoff/franchise entry
  const anchorWords = extractSignificantWords(anchorNode);
  const candWords = extractSignificantWords(candidateNode);
  if (anchorWords.length > 0 && candWords.length > 0) {
    const candSet = new Set(candWords);
    const sharesRootWord = anchorWords.some((w) => candSet.has(w));
    if (!sharesRootWord) {
      return false;
    }
  }

  return true;
}

export function shouldFollowSeasonRelation(
  node: {
    id?: number;
    type?: string | null;
    format?: string | null;
    status?: string | null;
    episodes?: number | null;
    title?: {
      english?: string | null;
      romaji?: string | null;
      native?: string | null;
    } | null;
    nextAiringEpisode?: { episode?: number | null } | null;
  } | null | undefined,
  rootFormat?: string | null,
  anchorNode?: SeriesIdentityNode | null
): boolean {
  if (!node) return false;
  if (node.type && node.type.toUpperCase() !== 'ANIME') return false;
  const status = (node.status || '').toUpperCase();
  if (status === 'NOT_YET_RELEASED' || status === 'CANCELLED') return false;

  if (anchorNode && !isSameSeriesSeasonRelation(anchorNode, node)) {
    return false;
  }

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

async function queryAniList<T>(
  query: string,
  variables: Record<string, unknown>
): Promise<T | null> {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'SoraCatalog/1.0',
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(9000),
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: T };
      return json.data ?? null;
    }
    lastStatus = res.status;
    if (res.status === 429 || res.status >= 500) {
      if (attempt === 0) {
        const retryAfterSec = Number(res.headers.get('retry-after') || 0);
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(2500, retryAfterSec * 1000)
            : 800;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw new Error(`AniList metadata temporarily busy (HTTP ${res.status}).`);
    }
    return null;
  }
  throw new Error(`AniList metadata temporarily unavailable (HTTP ${lastStatus}).`);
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
  visited: Set<number>,
  anchorNode?: AniListSeasonNode
): number | null {
  const edges = node.relations?.edges || [];
  const matching = edges
    .filter((edge) => edge?.relationType === relationType && edge.node && !visited.has(edge.node.id))
    .map((edge) => edge!.node!)
    .filter((candidate) => shouldFollowSeasonRelation(candidate, rootFormat, anchorNode || node));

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

    // Walk backwards through PREQUELs to locate Season 1 of the SAME series
    let firstNode = startNode;
    for (let step = 0; step < 8; step += 1) {
      const prevId = pickBestRelationCandidate(firstNode, 'PREQUEL', rootFormat, visited, startNode);
      if (!prevId) break;
      visited.add(prevId);
      const prevNode = await fetchMediaNodeById(prevId);
      if (!prevNode) break;
      firstNode = prevNode;
    }

    // Walk forwards through SEQUELs from Season 1 to collect every released season of the SAME series
    const chain: AniListSeasonNode[] = [firstNode];
    const forwardVisited = new Set<number>([firstNode.id]);
    let cursor = firstNode;

    for (let step = 0; step < 15; step += 1) {
      const nextId = pickBestRelationCandidate(cursor, 'SEQUEL', rootFormat, forwardVisited, startNode);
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
