import { load } from 'cheerio';

export interface TitleVariantInput {
  english?: string | null;
  userPreferred?: string | null;
  romaji?: string | null;
  native?: string | null;
}

interface ConsumetAnimeResultLike {
  id: string;
  title?: string | TitleVariantInput;
}

interface ConsumetEpisodeLike {
  id: string;
  number: number;
  isDubbed?: boolean;
  isSubbed?: boolean;
}

interface ConsumetSourceLike {
  sources?: Array<{ url: string; quality?: string; isM3U8?: boolean }>;
  subtitles?: Array<{ url: string; lang?: string }>;
  headers?: Record<string, string>;
  intro?: unknown;
  outro?: unknown;
}

export type StreamProviderId =
  | 'megaplay'
  | 'vidtube'
  | 'anikoto'
  | 'animekaitv'
  | 'hianime'
  | 'animepahe';

export const PROVIDER_PRIORITY: readonly StreamProviderId[] = [
  'vidtube',
  'megaplay',
  'anikoto',
  'animekaitv',
  'hianime',
  'animepahe',
];

export function isValidM3u8ManifestResponse(status: number, bodyText: string): boolean {
  if (status < 200 || status >= 400) return false;
  return String(bodyText || '').trimStart().startsWith('#EXTM3U');
}

export function orderEmbedCandidatesByReliability<T extends { url: string }>(
  candidates: T[]
): T[] {
  const rankHost = (url: string): number => {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (host.includes('vidtube.')) return 0;
      if (host.includes('megaplay.')) return 2;
      return 1;
    } catch {
      return 1;
    }
  };
  return candidates
    .map((item, idx) => ({ item, idx, rank: rankHost(item.url) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
    .map((entry) => entry.item);
}

export interface ExtractedVideoSource {
  url: string;
  quality: string;
  isM3U8: boolean;
}

export interface ExtractedSubtitleTrack {
  url: string;
  lang: string;
}

export interface StreamSkipWindow {
  start: number;
  end: number;
}

export interface StreamExtractionPayload {
  sources: ExtractedVideoSource[];
  subtitles: ExtractedSubtitleTrack[];
  headers: {
    Referer: string;
    'User-Agent': string;
  };
  providerUsed: StreamProviderId;
  availableProviders: StreamProviderId[];
  matchedTitle?: string;
  episodeId?: string;
  episodeNumber?: number;
  audioUsed?: 'sub' | 'dub';
  intro?: StreamSkipWindow;
  outro?: StreamSkipWindow;
}

interface AniListResolvedIds {
  anilistId?: number;
  malId?: number;
  titles: string[];
}

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

const ENC_DEC_API = 'https://enc-dec.app/api';
const ANILIST_GRAPHQL = 'https://graphql.anilist.co';

const STREAM_CACHE_TTL_MS = 6 * 60 * 1000;
const ANILIST_IDS_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_STREAM_CACHE_ENTRIES = 120;
const PROVIDER_STEP_TIMEOUT_MS = 5_500;
const ANILIST_LOOKUP_TIMEOUT_MS = 2_500;

const streamCache = new Map<string, { expiresAt: number; payload: StreamExtractionPayload }>();
const anilistIdsCache = new Map<string, { expiresAt: number; value: AniListResolvedIds }>();
const streamInFlight = new Map<
  string,
  Promise<{ status: number; body: Record<string, unknown> }>
>();

function setBoundedStreamCache(key: string, payload: StreamExtractionPayload): void {
  if (streamCache.has(key)) {
    streamCache.delete(key);
  }
  while (streamCache.size >= MAX_STREAM_CACHE_ENTRIES) {
    const oldest = streamCache.keys().next().value;
    if (oldest !== undefined) streamCache.delete(oldest);
    else break;
  }
  streamCache.set(key, { expiresAt: Date.now() + STREAM_CACHE_TTL_MS, payload });
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = PROVIDER_STEP_TIMEOUT_MS
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return (await res.json()) as T;
}

async function fetchText(
  url: string,
  init: RequestInit = {},
  timeoutMs = PROVIDER_STEP_TIMEOUT_MS
): Promise<string> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return res.text();
}

export function normalizeTitleForMatch(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/\((tv|ona|ova|movie|special|uncensored)\)/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTitleVariants(title: string | TitleVariantInput | undefined): string[] {
  if (!title) return [];
  if (typeof title === 'string') return [title];
  return [title.english, title.userPreferred, title.romaji, title.native].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0
  );
}

export function scoreTitleMatch(query: string, candidate: string | TitleVariantInput | undefined): number {
  const normQuery = normalizeTitleForMatch(query);
  if (!normQuery) return 0;
  const queryTokens = new Set(normQuery.split(' ').filter(Boolean));

  let best = 0;
  for (const variant of extractTitleVariants(candidate)) {
    const normCand = normalizeTitleForMatch(variant);
    if (!normCand) continue;
    if (normCand === normQuery) return 1.0;
    if (normCand.startsWith(normQuery) || normQuery.startsWith(normCand)) {
      best = Math.max(best, 0.9);
      continue;
    }
    const candTokens = new Set(normCand.split(' ').filter(Boolean));
    let overlap = 0;
    for (const tok of queryTokens) {
      if (candTokens.has(tok)) overlap += 1;
    }
    const unionSize = new Set([...queryTokens, ...candTokens]).size;
    if (unionSize > 0) {
      const jaccard = overlap / unionSize;
      best = Math.max(best, jaccard * 0.85);
    }
  }
  return best;
}

function buildTitleSearchVariants(title: string, seasonNum?: number): string[] {
  const clean = title.trim().slice(0, 200);
  if (!clean) return [];
  const simplified = clean
    .replace(/\s*\((tv|movie|ova|ona|special)\)\s*/gi, ' ')
    .replace(/\s*(season|part|cour)\s+\d+/gi, '')
    .replace(/[:\-–—].*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  const variants: string[] = [];
  const alreadyHasSeason = /\b(season\s*\d+|\d+(?:st|nd|rd|th)\s*season)\b/i.test(clean);
  if (seasonNum && seasonNum > 1 && !alreadyHasSeason) {
    variants.push(`${clean} Season ${seasonNum}`);
    if (simplified && simplified !== clean) {
      variants.push(`${simplified} Season ${seasonNum}`);
    }
  }
  variants.push(clean);
  if (simplified.length >= 2) {
    variants.push(simplified);
  }
  return Array.from(new Set(variants.filter((s) => s.length >= 2)));
}

async function resolveIdsFromAniList(
  title: string,
  anilistId?: number,
  seasonNum?: number
): Promise<AniListResolvedIds> {
  const aniCacheKey = `${normalizeTitleForMatch(title)}::al=${anilistId || 0}::s=${seasonNum || 1}`;
  const cachedAni = anilistIdsCache.get(aniCacheKey);
  if (cachedAni && cachedAni.expiresAt > Date.now()) {
    return cachedAni.value;
  }

  const saveAniCache = (value: AniListResolvedIds): AniListResolvedIds => {
    if (anilistIdsCache.size >= MAX_STREAM_CACHE_ENTRIES) {
      const oldest = anilistIdsCache.keys().next().value;
      if (oldest !== undefined) anilistIdsCache.delete(oldest);
    }
    anilistIdsCache.set(aniCacheKey, {
      expiresAt: Date.now() + ANILIST_IDS_CACHE_TTL_MS,
      value,
    });
    return value;
  };

  const titles: string[] = title ? [title] : [];

  // 1. Direct AniList ID lookup when season === 1 (or unspecified)
  if (anilistId && anilistId > 0 && (!seasonNum || seasonNum <= 1)) {
    try {
      const query = `query ($id: Int) { Media(id: $id, type: ANIME) { id idMal title { english romaji native userPreferred } } }`;
      const data = await fetchJson<{
        data?: { Media?: { id?: number; idMal?: number | null; title?: TitleVariantInput } | null };
      }>(
        ANILIST_GRAPHQL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query, variables: { id: anilistId } }),
        },
        ANILIST_LOOKUP_TIMEOUT_MS
      );
      const media = data?.data?.Media;
      if (media) {
        const extraTitles = extractTitleVariants(media.title);
        return saveAniCache({
          anilistId: media.id || anilistId,
          malId: media.idMal || undefined,
          titles: Array.from(new Set([...titles, ...extraTitles])),
        });
      }
    } catch {
      // fall through to title search
    }
  }

  // 2. Search AniList by title (filtering to released/airing shows so we don't hit un-aired sequels)
  const searchCandidates = buildTitleSearchVariants(title, seasonNum);
  for (const q of searchCandidates.slice(0, 2)) {
    try {
      const query = `query ($s: String) {
        Page(perPage: 6) {
          media(search: $s, type: ANIME, status_in: [FINISHED, RELEASING]) {
            id
            idMal
            episodes
            title { english romaji native userPreferred }
          }
        }
      }`;
      const data = await fetchJson<{
        data?: {
          Page?: {
            media?: Array<{
              id?: number;
              idMal?: number | null;
              episodes?: number | null;
              title?: TitleVariantInput;
            }>;
          };
        };
      }>(
        ANILIST_GRAPHQL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query, variables: { s: q } }),
        },
        ANILIST_LOOKUP_TIMEOUT_MS
      );

      const list = data?.data?.Page?.media || [];
      if (list.length > 0) {
        let best = list[0];
        let bestScore = -1;
        for (let i = 0; i < list.length; i += 1) {
          const m = list[i];
          const s = scoreTitleMatch(q, m.title) + (m.idMal ? 0.05 : 0) - i * 0.01;
          if (s > bestScore) {
            bestScore = s;
            best = m;
          }
        }
        const extraTitles = extractTitleVariants(best.title);
        return saveAniCache({
          anilistId: best.id || anilistId,
          malId: best.idMal || undefined,
          titles: Array.from(new Set([...titles, ...extraTitles])),
        });
      }
    } catch {
      // try next search variant
    }
  }

  return {
    anilistId: anilistId && anilistId > 0 ? anilistId : undefined,
    titles,
  };
}

interface PlayerHostResult {
  sources: ExtractedVideoSource[];
  subtitles: ExtractedSubtitleTrack[];
  referer: string;
  intro?: StreamSkipWindow;
  outro?: StreamSkipWindow;
}

function parseStreamSkipWindow(raw: unknown): StreamSkipWindow | undefined {
  if (!raw) return undefined;
  let start = NaN;
  let end = NaN;
  if (Array.isArray(raw) && raw.length >= 2) {
    start = Number(raw[0]);
    end = Number(raw[1]);
  } else if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    start = Number(rec.start ?? rec.startTime);
    end = Number(rec.end ?? rec.endTime);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  if (start < 0 || end <= start) return undefined;
  const span = end - start;
  if (span < 3 || span > 300) return undefined;
  return {
    start: Math.round(start * 10) / 10,
    end: Math.round(end * 10) / 10,
  };
}

export function appendMasterAudioTypeParam(rawUrl: string, audio?: 'sub' | 'dub'): string {
  if (!rawUrl || !audio) return rawUrl;
  if (!/\/master\.m3u8(?:\?|$)/i.test(rawUrl)) return rawUrl;
  if (/[?&]t=(?:sub|dub|hsub)\b/i.test(rawUrl)) {
    return rawUrl.replace(/([?&])t=(?:sub|dub|hsub)\b/i, `$1t=${encodeURIComponent(audio)}`);
  }
  if (/[?&]t=/i.test(rawUrl)) return rawUrl;
  return `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}t=${encodeURIComponent(audio)}`;
}

export function isEnglishAudioMediaLine(line: string): boolean {
  return (
    /LANGUAGE="(?:en|eng|en-[a-z]+)"/i.test(line) ||
    /NAME="[^"]*(?:english|\beng\b|\bdub\b)[^"]*"/i.test(line) ||
    /URI="[^"]*\/audio\/(?:en|eng|english)\//i.test(line)
  );
}

export function isJapaneseAudioMediaLine(line: string): boolean {
  return (
    /LANGUAGE="(?:ja|jpn|jap|ja-[a-z]+)"/i.test(line) ||
    /NAME="[^"]*(?:japanese|\bjpn\b|\bjap\b|original)[^"]*"/i.test(line) ||
    /URI="[^"]*\/audio\/(?:ja|jpn|japanese)\//i.test(line)
  );
}

async function resolvePlayerEmbedUrl(
  embedUrl: string,
  refererOverride?: string,
  audio?: 'sub' | 'dub'
): Promise<PlayerHostResult> {
  const parsed = new URL(embedUrl);
  const baseOrigin = parsed.origin;
  const referer = refererOverride || `${baseOrigin}/`;

  const html = await fetchText(
    embedUrl,
    {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Referer: referer,
      },
    },
    PROVIDER_STEP_TIMEOUT_MS
  );

  // Detect embed page declared audio type (e.g. window.settings = { ..., type: 'dub' } or JSON "type":"sub")
  const pageDeclaredType =
    (
      html.match(/\btype\s*:\s*['"](sub|hsub|dub)['"]/i)?.[1] ||
      html.match(/["']type["']\s*:\s*["'](sub|hsub|dub)["']/i)?.[1] ||
      html.match(/data-type=["'](sub|hsub|dub)["']/i)?.[1]
    )?.toLowerCase();
  if (audio === 'dub' && (pageDeclaredType === 'sub' || pageDeclaredType === 'hsub')) {
    throw new Error(`Embed at ${baseOrigin} resolved to SUB instead of requested DUB`);
  }
  if (audio === 'sub' && pageDeclaredType === 'dub') {
    throw new Error(`Embed at ${baseOrigin} resolved to DUB instead of requested SUB`);
  }
  const effectiveAudio: 'sub' | 'dub' | undefined =
    audio || (pageDeclaredType === 'dub' ? 'dub' : pageDeclaredType ? 'sub' : undefined);

  // Some embeds include a direct master.m3u8 URL inline
  const inlineM3u8 = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i)?.[0];
  if (inlineM3u8) {
    return {
      sources: [
        {
          url: appendMasterAudioTypeParam(inlineM3u8, effectiveAudio),
          quality: 'auto',
          isM3U8: true,
        },
      ],
      subtitles: [],
      referer: `${baseOrigin}/`,
    };
  }

  const contentId =
    html.match(/<title>File\s+(\d+)\s*-/i)?.[1] ||
    html.match(/data-id="(\d+)"/i)?.[1];

  if (!contentId) {
    throw new Error(`No stream file found at ${baseOrigin}`);
  }

  const sourceJson = await fetchJson<{
    enc?: string;
    file?: string;
    intro?: unknown;
    outro?: unknown;
    sources?: Array<{ file?: string; url?: string; label?: string }>;
    tracks?: Array<{ file?: string; url?: string; label?: string; kind?: string }>;
  }>(
    `${baseOrigin}/stream/getSources?id=${encodeURIComponent(contentId)}&platform=OTHER`,
    {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Referer: `${baseOrigin}/`,
        Origin: baseOrigin,
        'X-Requested-With': 'XMLHttpRequest',
      },
    },
    PROVIDER_STEP_TIMEOUT_MS
  );

  let resolvedFileUrl = sourceJson.file || '';
  const extractedSources: ExtractedVideoSource[] = [];
  let extractedIntro = parseStreamSkipWindow(sourceJson.intro);
  let extractedOutro = parseStreamSkipWindow(sourceJson.outro);

  const rawTracks: Array<{ file?: string; url?: string; label?: string; lang?: string; kind?: string }> = [];
  if (Array.isArray(sourceJson.tracks)) {
    rawTracks.push(...sourceJson.tracks);
  }

  if (sourceJson.enc) {
    const dec = await fetchJson<{
      status?: number;
      result?: {
        file?: string;
        intro?: unknown;
        outro?: unknown;
        sources?: Array<{ file?: string; url?: string; label?: string }>;
        tracks?: Array<{ file?: string; url?: string; label?: string; lang?: string; kind?: string }>;
      };
    }>(
      `${ENC_DEC_API}/dec-megaplay`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sourceJson.enc }),
      },
      PROVIDER_STEP_TIMEOUT_MS
    );
    if (dec?.result?.file) {
      resolvedFileUrl = dec.result.file;
    }
    if (!extractedIntro && dec?.result?.intro) {
      extractedIntro = parseStreamSkipWindow(dec.result.intro);
    }
    if (!extractedOutro && dec?.result?.outro) {
      extractedOutro = parseStreamSkipWindow(dec.result.outro);
    }
    if (Array.isArray(dec?.result?.tracks)) {
      rawTracks.push(...dec.result.tracks);
    }
    if (Array.isArray(dec?.result?.sources)) {
      for (const s of dec.result.sources) {
        const rawU = s.file || s.url;
        if (rawU && /^https?:\/\//i.test(rawU)) {
          const u = appendMasterAudioTypeParam(rawU, effectiveAudio);
          extractedSources.push({
            url: u,
            quality: s.label || 'auto',
            isM3U8: u.includes('.m3u8'),
          });
        }
      }
    }
  }

  if (resolvedFileUrl && /^https?:\/\//i.test(resolvedFileUrl)) {
    const finalFileUrl = appendMasterAudioTypeParam(resolvedFileUrl, effectiveAudio);
    extractedSources.unshift({
      url: finalFileUrl,
      quality: 'auto',
      isM3U8: finalFileUrl.includes('.m3u8'),
    });
  }

  if (Array.isArray(sourceJson.sources)) {
    for (const s of sourceJson.sources) {
      const rawU = s.file || s.url;
      if (rawU && /^https?:\/\//i.test(rawU)) {
        const u = appendMasterAudioTypeParam(rawU, effectiveAudio);
        if (!extractedSources.some((x) => x.url === u)) {
          extractedSources.push({
            url: u,
            quality: s.label || 'auto',
            isM3U8: u.includes('.m3u8'),
          });
        }
      }
    }
  }

  if (extractedSources.length === 0) {
    throw new Error(`No decrypted stream URLs returned by ${baseOrigin}`);
  }

  const verifiedSources = await verifyExtractedM3u8Sources(
    extractedSources,
    `${baseOrigin}/`,
    baseOrigin,
    effectiveAudio
  );

  const seenSubUrls = new Set<string>();
  const subtitles: ExtractedSubtitleTrack[] = [];
  for (const t of rawTracks) {
    if (!t) continue;
    const rawKind = String(t.kind || '').toLowerCase();
    const rawLabel = String(t.label || t.lang || 'English').trim();
    if (
      rawKind === 'thumbnails' ||
      rawKind === 'metadata' ||
      /thumbnail|sprite/i.test(rawLabel)
    ) {
      continue;
    }
    const rawSubUrl = String(t.file || t.url || '').trim();
    if (!rawSubUrl) continue;
    let resolvedSubUrl = rawSubUrl;
    if (!/^https?:\/\//i.test(resolvedSubUrl)) {
      try {
        resolvedSubUrl = new URL(resolvedSubUrl, `${baseOrigin}/`).toString();
      } catch {
        continue;
      }
    }
    if (!/^https?:\/\//i.test(resolvedSubUrl) || seenSubUrls.has(resolvedSubUrl)) {
      continue;
    }
    seenSubUrls.add(resolvedSubUrl);
    subtitles.push({
      url: resolvedSubUrl,
      lang: rawLabel || 'English',
    });
  }

  return {
    sources: verifiedSources,
    subtitles,
    referer: `${baseOrigin}/`,
    intro: extractedIntro,
    outro: extractedOutro,
  };
}

async function verifyExtractedM3u8Sources(
  sources: ExtractedVideoSource[],
  referer: string,
  originLabel: string,
  effectiveAudio?: 'sub' | 'dub'
): Promise<ExtractedVideoSource[]> {
  const outcomes = await Promise.all(
    sources.map(async (source): Promise<{
      source: ExtractedVideoSource;
      ok: boolean;
      error?: Error;
      isAudioMismatch?: boolean;
    }> => {
      if (!source.isM3U8) {
        return { source, ok: true };
      }
      try {
        const headers: Record<string, string> = {
          'User-Agent': DEFAULT_USER_AGENT,
        };
        if (referer) {
          headers.Referer = referer;
        }
        const res = await fetch(source.url, {
          headers,
          signal: AbortSignal.timeout(4_000),
        });
        const bodyText = await res.text();
        if (!isValidM3u8ManifestResponse(res.status, bodyText)) {
          return {
            source,
            ok: false,
            error: new Error(
              `Blocked or invalid playlist (HTTP ${res.status}) from ${new URL(source.url).hostname}`
            ),
          };
        }
        if (effectiveAudio) {
          const audioLines = bodyText
            .split(/\r?\n/)
            .filter((l) => l.trim().startsWith('#EXT-X-MEDIA:') && l.includes('TYPE=AUDIO'));
          if (audioLines.length > 0) {
            if (effectiveAudio === 'dub' && !audioLines.some(isEnglishAudioMediaLine)) {
              return {
                source,
                ok: false,
                isAudioMismatch: true,
                error: new Error(
                  `Multi-audio playlist at ${originLabel} does not include an English dub track`
                ),
              };
            }
            if (effectiveAudio === 'sub' && !audioLines.some(isJapaneseAudioMediaLine)) {
              return {
                source,
                ok: false,
                isAudioMismatch: true,
                error: new Error(
                  `Multi-audio playlist at ${originLabel} does not include a Japanese sub track`
                ),
              };
            }
          }
        }
        return { source, ok: true };
      } catch (err) {
        return {
          source,
          ok: false,
          error: err instanceof Error ? err : new Error(String(err)),
        };
      }
    })
  );

  const verified = outcomes.filter((o) => o.ok).map((o) => o.source);
  if (verified.length > 0) {
    return verified;
  }

  const audioMismatch = outcomes.find((o) => o.isAudioMismatch && o.error)?.error;
  const firstError = outcomes.find((o) => o.error)?.error;
  throw audioMismatch || firstError || new Error(`No playable playlist verified at ${originLabel}`);
}

async function resolveDirectPlayerHost(
  providerId: 'megaplay' | 'vidtube',
  baseOrigin: string,
  ids: AniListResolvedIds,
  episodeNumber: number,
  audio: 'sub' | 'dub'
): Promise<StreamExtractionPayload> {
  const candidateUrls: string[] = [];
  if (ids.malId) {
    candidateUrls.push(`${baseOrigin}/stream/mal/${ids.malId}/${episodeNumber}/${audio}`);
  }
  if (ids.anilistId) {
    candidateUrls.push(`${baseOrigin}/stream/ani/${ids.anilistId}/${episodeNumber}/${audio}`);
  }

  if (candidateUrls.length === 0) {
    throw new Error(`No AniList/MAL ID available for ${providerId}`);
  }

  let lastErr: Error | null = null;
  for (const url of candidateUrls) {
    try {
      const resolved = await resolvePlayerEmbedUrl(url, `${baseOrigin}/`, audio);
      return {
        sources: resolved.sources,
        subtitles: resolved.subtitles,
        headers: {
          Referer: resolved.referer,
          'User-Agent': DEFAULT_USER_AGENT,
        },
        providerUsed: providerId,
        availableProviders: [...PROVIDER_PRIORITY],
        matchedTitle: ids.titles[0],
        episodeNumber,
        audioUsed: audio,
        intro: resolved.intro,
        outro: resolved.outro,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastErr || new Error(`Failed on ${providerId}`);
}

export function matchesExcludedEmbedOrigin(
  embedUrl: string,
  excludedSet?: ReadonlySet<StreamProviderId>
): boolean {
  if (!excludedSet || excludedSet.size === 0) return false;
  try {
    const host = new URL(embedUrl).hostname.toLowerCase();
    if (excludedSet.has('megaplay') && host.includes('megaplay.')) return true;
    if (excludedSet.has('vidtube') && host.includes('vidtube.')) return true;
    return false;
  } catch {
    return false;
  }
}

async function resolveFromAnikotoTemplateSite(
  providerId: 'anikoto' | 'animekaitv',
  siteOrigin: string,
  titleVariants: string[],
  episodeNumber: number,
  audio: 'sub' | 'dub',
  excludedSet?: ReadonlySet<StreamProviderId>
): Promise<StreamExtractionPayload> {
  let matchedWatchPath = '';
  let matchedTitle = titleVariants[0] || '';

  for (const query of titleVariants) {
    const searchUrl = `${siteOrigin}/filter?keyword=${encodeURIComponent(query)}`;
    const html = await fetchText(searchUrl, {
      headers: { 'User-Agent': DEFAULT_USER_AGENT, Referer: `${siteOrigin}/` },
    });
    const $ = load(html);
    const candidates: Array<{ href: string; title: string }> = [];

    $('a[href*="/watch/"]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href) return;
      const text =
        $(el).attr('title')?.trim() ||
        $(el).find('.d-title, .title, h3, h4').first().text().trim() ||
        $(el).text().trim();
      if (!text || /^\d+(?:\s+\d+)*\s*(?:TV|Movie|ONA|OVA|Special)?$/i.test(text)) {
        return;
      }
      candidates.push({ href, title: text });
    });

    if (candidates.length === 0) {
      $('a[href*="/watch/"]').each((_, el) => {
        const href = $(el).attr('href');
        if (!href) return;
        const text =
          $(el).attr('title')?.trim() ||
          $(el).find('.d-title, .title').first().text().trim() ||
          $(el).text().trim();
        if (text) candidates.push({ href, title: text });
      });
    }

    if (candidates.length === 0) continue;

    let best = candidates[0];
    let bestScore = -1;
    for (let i = 0; i < Math.min(candidates.length, 20); i += 1) {
      const c = candidates[i];
      const sc = scoreTitleMatch(query, c.title) - i * 0.01;
      if (sc > bestScore) {
        bestScore = sc;
        best = c;
      }
    }

    matchedWatchPath = best.href.startsWith('http')
      ? best.href
      : `${siteOrigin}${best.href.startsWith('/') ? '' : '/'}${best.href}`;
    matchedTitle = best.title || query;
    break;
  }

  if (!matchedWatchPath) {
    throw new Error(`No title match found on ${providerId}`);
  }

  const watchHtml = await fetchText(matchedWatchPath, {
    headers: { 'User-Agent': DEFAULT_USER_AGENT, Referer: `${siteOrigin}/` },
  });
  const showId =
    watchHtml.match(/class="[^"]*watch-wrap[^"]*"[^>]*data-id="(\d+)"/i)?.[1] ||
    watchHtml.match(/data-id="(\d+)"/i)?.[1];

  if (!showId) {
    throw new Error(`Could not resolve show ID on ${providerId}`);
  }

  const epListRes = await fetchJson<{ status?: number; result?: string }>(
    `${siteOrigin}/ajax/episode/list/${showId}`,
    {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        'X-Requested-With': 'XMLHttpRequest',
        Referer: matchedWatchPath,
      },
    }
  );

  const $ep = load(epListRes.result || '');
  let targetEpId = '';
  let targetDataIds = '';
  let matchedElSupportsAudio = true;

  const epAnchors = $ep('a[data-id], a[data-num], a[data-slug]');
  epAnchors.each((_, el) => {
    const rawNum = $ep(el).attr('data-num') || $ep(el).attr('data-slug') || '0';
    const num = Number(rawNum);
    if (num === episodeNumber && !targetEpId) {
      targetEpId =
        $ep(el).attr('data-id') ||
        $ep(el).attr('data-slug') ||
        $ep(el).attr('data-num') ||
        String(episodeNumber);
      targetDataIds = $ep(el).attr('data-ids') || '';
      if (audio === 'dub' && $ep(el).attr('data-dub') === '0') {
        matchedElSupportsAudio = false;
      } else if (audio === 'sub' && $ep(el).attr('data-sub') === '0') {
        matchedElSupportsAudio = false;
      }
    }
  });

  // Fallback to first episode for single-episode movies
  if (!targetEpId && episodeNumber === 1 && epAnchors.length === 1) {
    const first = epAnchors.first();
    targetEpId =
      first.attr('data-id') ||
      first.attr('data-slug') ||
      first.attr('data-num') ||
      '1';
    targetDataIds = first.attr('data-ids') || '';
    if (audio === 'dub' && first.attr('data-dub') === '0') {
      matchedElSupportsAudio = false;
    } else if (audio === 'sub' && first.attr('data-sub') === '0') {
      matchedElSupportsAudio = false;
    }
  }

  if (!targetEpId) {
    throw new Error(`Episode ${episodeNumber} not found on ${providerId}`);
  }
  if (!matchedElSupportsAudio) {
    throw new Error(`Episode ${episodeNumber} does not offer ${audio.toUpperCase()} on ${providerId}`);
  }

  const embedCandidates: Array<{
    url: string;
    intro?: StreamSkipWindow;
    outro?: StreamSkipWindow;
  }> = [];
  let explicitlyLacksRequestedAudio = false;

  if (targetDataIds) {
    try {
      const srvList = await fetchJson<{ status?: number; result?: string }>(
        `${siteOrigin}/ajax/server/list?servers=${encodeURIComponent(targetDataIds)}`,
        {
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            'X-Requested-With': 'XMLHttpRequest',
            Referer: matchedWatchPath,
          },
        }
      );
      const $srv = load(srvList.result || '');
      const allListedServers = $srv('li[data-link-id]');
      const matchingType = $srv(
        `.type[data-type="${audio}"] li[data-link-id], [data-type="${audio}"] li[data-link-id]`
      );
      if (audio === 'dub' && allListedServers.length > 0 && matchingType.length === 0) {
        explicitlyLacksRequestedAudio = true;
      }
      // Never fall back to SUB servers when DUB is requested
      const list =
        matchingType.length > 0
          ? matchingType
          : audio === 'sub'
            ? allListedServers
            : matchingType;
      const linkIds = list
        .map((_, el) => $srv(el).attr('data-link-id'))
        .get()
        .filter(Boolean)
        .slice(0, 4);

      const serverResponses = await Promise.allSettled(
        linkIds.map((lid) =>
          fetchJson<{
            status?: number;
            result?: {
              url?: string;
              skip_data?: { intro?: unknown; outro?: unknown };
            };
          }>(`${siteOrigin}/ajax/server?get=${encodeURIComponent(lid)}`, {
            headers: {
              'User-Agent': DEFAULT_USER_AGENT,
              'X-Requested-With': 'XMLHttpRequest',
              Referer: matchedWatchPath,
            },
          })
        )
      );
      for (const settled of serverResponses) {
        if (settled.status !== 'fulfilled') continue;
        const srvRes = settled.value;
        const url = srvRes?.result?.url;
        if (url && /^https?:\/\//i.test(url)) {
          embedCandidates.push({
            url,
            intro: parseStreamSkipWindow(srvRes?.result?.skip_data?.intro),
            outro: parseStreamSkipWindow(srvRes?.result?.skip_data?.outro),
          });
        }
      }
    } catch {
      // fall back to direct s-2 links below
    }
  }

  if (explicitlyLacksRequestedAudio) {
    throw new Error(`No English Dub servers available on ${providerId}`);
  }

  // Always include numeric s-2 fallback endpoints only when targetEpId is numeric (anikoto)
  if (/^\d+$/.test(targetEpId)) {
    embedCandidates.push(
      { url: `https://vidtube.site/stream/s-2/${targetEpId}/${audio}` },
      { url: `https://megaplay.buzz/stream/s-2/${targetEpId}/${audio}` }
    );
  }

  // Prioritize embed hosts that were NOT excluded during failover and prefer reliable hosts first
  const nonExcluded = embedCandidates.filter(
    (c) => !matchesExcludedEmbedOrigin(c.url, excludedSet)
  );
  const orderedCandidates = orderEmbedCandidatesByReliability(
    nonExcluded.length > 0 ? nonExcluded : embedCandidates
  );

  for (const candidate of orderedCandidates) {
    try {
      const resolved = await resolvePlayerEmbedUrl(candidate.url, `${siteOrigin}/`, audio);
      return {
        sources: resolved.sources,
        subtitles: resolved.subtitles,
        headers: {
          Referer: resolved.referer,
          'User-Agent': DEFAULT_USER_AGENT,
        },
        providerUsed: providerId,
        availableProviders: [...PROVIDER_PRIORITY],
        matchedTitle,
        episodeId: targetEpId,
        episodeNumber,
        audioUsed: audio,
        intro: resolved.intro || candidate.intro,
        outro: resolved.outro || candidate.outro,
      };
    } catch {
      // try next embed candidate
    }
  }

  throw new Error(`No playable sources from ${providerId}`);
}

function pickBestConsumetMatch(
  query: string,
  results: ConsumetAnimeResultLike[]
): ConsumetAnimeResultLike | null {
  if (!Array.isArray(results) || results.length === 0) return null;
  let bestItem: ConsumetAnimeResultLike = results[0];
  let bestScore = -1;
  for (let i = 0; i < Math.min(results.length, 15); i += 1) {
    const item = results[i];
    const score = scoreTitleMatch(query, item.title) - i * 0.01;
    if (score > bestScore) {
      bestScore = score;
      bestItem = item;
    }
  }
  return bestItem;
}

function matchConsumetEpisode(
  episodes: ConsumetEpisodeLike[],
  targetEpisode: number
): ConsumetEpisodeLike | null {
  if (!Array.isArray(episodes) || episodes.length === 0) return null;
  return (
    episodes.find((ep) => Number(ep.number) === targetEpisode) ||
    episodes.find((ep) => Math.floor(Number(ep.number)) === targetEpisode) ||
    (targetEpisode === 1 && episodes.length === 1 ? episodes[0] : null)
  );
}

async function resolveFromConsumetProvider(
  providerId: 'hianime' | 'animepahe',
  titleQueries: string[],
  episodeNumber: number,
  audio: 'sub' | 'dub'
): Promise<StreamExtractionPayload> {
  if (providerId === 'animepahe' && audio === 'dub') {
    throw new Error('AnimePahe does not provide dedicated English dub streams');
  }
  const consumetModuleName = ['@consumet', 'extensions'].join('/');
  const consumetMod = (await import(/* @vite-ignore */ consumetModuleName)) as {
    ANIME?: {
      Hianime?: new () => {
        search: (q: string) => Promise<{ results?: ConsumetAnimeResultLike[] }>;
        fetchAnimeInfo: (id: string) => Promise<{
          title?: string | TitleVariantInput;
          episodes?: ConsumetEpisodeLike[];
        }>;
        fetchEpisodeSources: (
          epId: string,
          server?: unknown,
          subOrDub?: unknown
        ) => Promise<ConsumetSourceLike>;
      };
      AnimePahe?: new () => {
        search: (q: string) => Promise<{ results?: ConsumetAnimeResultLike[] }>;
        fetchAnimeInfo: (id: string) => Promise<{
          title?: string | TitleVariantInput;
          episodes?: ConsumetEpisodeLike[];
        }>;
        fetchEpisodeSources: (epId: string) => Promise<ConsumetSourceLike>;
      };
    };
    SubOrSub?: { SUB: unknown; DUB: unknown };
  };
  const ANIME_NS = consumetMod?.ANIME;
  const SubOrSubEnum = consumetMod?.SubOrSub;
  const provider =
    providerId === 'hianime'
      ? ANIME_NS?.Hianime
        ? new ANIME_NS.Hianime()
        : null
      : ANIME_NS?.AnimePahe
        ? new ANIME_NS.AnimePahe()
        : null;
  if (!provider) {
    throw new Error(`Provider ${providerId} runtime is unavailable`);
  }

  let searchResults: ConsumetAnimeResultLike[] = [];
  let activeQuery = titleQueries[0] || '';
  for (const q of titleQueries) {
    const res = await withTimeout(
      provider.search(q),
      PROVIDER_STEP_TIMEOUT_MS,
      `${providerId}:search`
    );
    if (res?.results?.length) {
      searchResults = res.results;
      activeQuery = q;
      break;
    }
  }

  const bestMatch = pickBestConsumetMatch(activeQuery, searchResults);
  if (!bestMatch) throw new Error(`No search matches on ${providerId}`);

  const info = await withTimeout(
    provider.fetchAnimeInfo(bestMatch.id),
    PROVIDER_STEP_TIMEOUT_MS,
    `${providerId}:info`
  );
  const matchedEp = matchConsumetEpisode(info?.episodes || [], episodeNumber);
  if (!matchedEp) throw new Error(`Episode ${episodeNumber} not found on ${providerId}`);

  if (providerId === 'hianime') {
    if (audio === 'dub' && matchedEp.isDubbed === false) {
      throw new Error(`Episode ${episodeNumber} is not available in English Dub on ${providerId}`);
    }
    if (audio === 'sub' && matchedEp.isSubbed === false) {
      throw new Error(`Episode ${episodeNumber} is not available in Japanese Sub on ${providerId}`);
    }
  }

  const rawSource: ConsumetSourceLike =
    providerId === 'hianime'
      ? await withTimeout(
          provider.fetchEpisodeSources(
            matchedEp.id,
            undefined,
            audio === 'dub' ? SubOrSubEnum?.DUB ?? 'dub' : SubOrSubEnum?.SUB ?? 'sub'
          ),
          PROVIDER_STEP_TIMEOUT_MS,
          `${providerId}:sources`
        )
      : await withTimeout(
          provider.fetchEpisodeSources(matchedEp.id),
          PROVIDER_STEP_TIMEOUT_MS,
          `${providerId}:sources`
        );

  const validSources: ExtractedVideoSource[] = (rawSource.sources || [])
    .filter((s) => typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
    .map((s) => ({
      url: s.url,
      quality: String(s.quality || (s.isM3U8 ? 'auto' : 'default')),
      isM3U8: Boolean(s.isM3U8 || s.url.includes('.m3u8')),
    }));

  if (validSources.length === 0) {
    throw new Error(`No source URLs returned by ${providerId}`);
  }

  const validSubtitles: ExtractedSubtitleTrack[] = (rawSource.subtitles || [])
    .filter((sub) => {
      const lbl = String(sub.lang || '').toLowerCase();
      return (
        typeof sub.url === 'string' &&
        /^https?:\/\//i.test(sub.url) &&
        !lbl.includes('thumbnail') &&
        !lbl.includes('sprite')
      );
    })
    .map((sub) => ({
      url: sub.url,
      lang: String(sub.lang || 'English'),
    }));

  const rawHeaders = rawSource.headers || {};
  const referer =
    typeof rawHeaders.Referer === 'string' && /^https?:\/\//i.test(rawHeaders.Referer)
      ? rawHeaders.Referer
      : typeof rawHeaders.referer === 'string' && /^https?:\/\//i.test(rawHeaders.referer)
        ? rawHeaders.referer
        : '';

  const verifiedSources = await verifyExtractedM3u8Sources(
    validSources,
    referer,
    providerId
  );

  return {
    sources: verifiedSources,
    subtitles: validSubtitles,
    headers: {
      Referer: referer,
      'User-Agent': DEFAULT_USER_AGENT,
    },
    providerUsed: providerId,
    availableProviders: [...PROVIDER_PRIORITY],
    matchedTitle: extractTitleVariants(info.title || bestMatch.title)[0] || activeQuery,
    episodeId: matchedEp.id,
    episodeNumber: Number(matchedEp.number) || episodeNumber,
    audioUsed: audio,
    intro: parseStreamSkipWindow(rawSource.intro),
    outro: parseStreamSkipWindow(rawSource.outro),
  };
}

async function resolveSingleProvider(
  providerId: StreamProviderId,
  ids: AniListResolvedIds,
  titleVariants: string[],
  episodeNumber: number,
  audio: 'sub' | 'dub',
  excludedSet?: ReadonlySet<StreamProviderId>
): Promise<StreamExtractionPayload> {
  switch (providerId) {
    case 'megaplay':
      return resolveDirectPlayerHost('megaplay', 'https://megaplay.buzz', ids, episodeNumber, audio);
    case 'vidtube':
      return resolveDirectPlayerHost('vidtube', 'https://vidtube.site', ids, episodeNumber, audio);
    case 'anikoto':
      return resolveFromAnikotoTemplateSite(
        'anikoto',
        'https://anikoto.cz',
        titleVariants,
        episodeNumber,
        audio,
        excludedSet
      );
    case 'animekaitv':
      return resolveFromAnikotoTemplateSite(
        'animekaitv',
        'https://animekaitv.to',
        titleVariants,
        episodeNumber,
        audio,
        excludedSet
      );
    case 'hianime':
    case 'animepahe':
      return resolveFromConsumetProvider(providerId, titleVariants, episodeNumber, audio);
  }
}

export async function extractAnimeStream(params: {
  title?: string;
  anilistId?: string | number;
  season?: string | number;
  episode?: string | number;
  provider?: string;
  exclude?: string;
  audio?: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const rawTitle = String(params.title || '').trim().slice(0, 200);
  const anilistIdNum = Number(params.anilistId || 0);
  const seasonNum = Math.max(1, Math.min(50, Math.floor(Number(params.season || 1)) || 1));
  const episodeNum = Math.max(1, Math.min(5000, Math.floor(Number(params.episode || 1)) || 1));
  const requestedAudio: 'sub' | 'dub' =
    String(params.audio || 'sub').toLowerCase() === 'dub' ? 'dub' : 'sub';

  const excludedSet = new Set(
    String(params.exclude || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is StreamProviderId =>
        PROVIDER_PRIORITY.includes(s as StreamProviderId)
      )
  );

  const requestedProviderRaw = String(params.provider || '').trim().toLowerCase();
  const requestedProvider = PROVIDER_PRIORITY.includes(requestedProviderRaw as StreamProviderId)
    ? (requestedProviderRaw as StreamProviderId)
    : undefined;

  if (!rawTitle && (!Number.isInteger(anilistIdNum) || anilistIdNum <= 0)) {
    return {
      status: 400,
      body: {
        error: 'Provide an anime "title" or valid "anilistId" query parameter.',
        availableProviders: [...PROVIDER_PRIORITY],
      },
    };
  }

  const excludeKey = Array.from(excludedSet).sort().join(',');
  const cacheKey = `${normalizeTitleForMatch(rawTitle)}::al=${anilistIdNum}::s=${seasonNum}::ep=${episodeNum}::audio=${requestedAudio}::pref=${requestedProvider || 'auto'}::ex=${excludeKey}`;

  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { status: 200, body: cached.payload as unknown as Record<string, unknown> };
  }

  const existingInFlight = streamInFlight.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  let attemptOrder: StreamProviderId[] = requestedProvider
    ? [requestedProvider, ...PROVIDER_PRIORITY.filter((p) => p !== requestedProvider)]
    : [...PROVIDER_PRIORITY];

  if (excludedSet.size > 0) {
    const filtered = attemptOrder.filter((p) => !excludedSet.has(p));
    if (filtered.length > 0) attemptOrder = filtered;
  }

  const pending = (async (): Promise<{ status: number; body: Record<string, unknown> }> => {
    const hasDirectAniListSeason1 =
      Number.isInteger(anilistIdNum) && anilistIdNum > 0 && (!seasonNum || seasonNum <= 1);
    const aniIdsPromise = resolveIdsFromAniList(
      rawTitle,
      Number.isInteger(anilistIdNum) && anilistIdNum > 0 ? anilistIdNum : undefined,
      seasonNum
    );

    const errors: Array<{ provider: StreamProviderId; reason: string }> = [];
    // Strictly resolve the requested audio track — never silently fall back to Japanese Sub when English Dub is requested
    const audioOrder: Array<'sub' | 'dub'> = [requestedAudio];

    // Fast path: when we already have an AniList ID for season 1, start direct player hosts immediately
    // without blocking 2.5s–4s on AniList GraphQL first.
    if (hasDirectAniListSeason1) {
      const fastDirectWave = attemptOrder.filter(
        (p): p is 'megaplay' | 'vidtube' => p === 'megaplay' || p === 'vidtube'
      );
      if (fastDirectWave.length > 0) {
        const fastIds: AniListResolvedIds = {
          anilistId: anilistIdNum,
          titles: rawTitle ? [rawTitle] : [],
        };
        const fastWaveToRun =
          requestedProvider && attemptOrder[0] === requestedProvider
            ? fastDirectWave.slice(0, 1)
            : fastDirectWave;
        try {
          const fastResult = await Promise.any(
            fastWaveToRun.map((providerId) =>
              resolveSingleProvider(
                providerId,
                fastIds,
                fastIds.titles,
                episodeNum,
                requestedAudio,
                excludedSet
              )
            )
          );
          setBoundedStreamCache(cacheKey, fastResult);
          return {
            status: 200,
            body: fastResult as unknown as Record<string, unknown>,
          };
        } catch {
          // Fall through cleanly to AniList-enriched multi-wave extraction below
        }
      }
    }

    const resolvedIds = await aniIdsPromise;
    const titleVariants = Array.from(
      new Set(
        [...resolvedIds.titles, rawTitle]
          .filter(Boolean)
          .flatMap((t) => buildTitleSearchVariants(t, seasonNum))
      )
    );

    for (const audioTry of audioOrder) {
      const waves: StreamProviderId[][] = [];
      if (requestedProvider && attemptOrder[0] === requestedProvider) {
        waves.push([attemptOrder[0]]);
        for (let i = 1; i < attemptOrder.length; i += 2) {
          waves.push(attemptOrder.slice(i, i + 2));
        }
      } else {
        for (let i = 0; i < attemptOrder.length; i += 2) {
          waves.push(attemptOrder.slice(i, i + 2));
        }
      }

      for (const wave of waves) {
        if (wave.length === 1) {
          const providerId = wave[0];
          try {
            const result = await resolveSingleProvider(
              providerId,
              resolvedIds,
              titleVariants,
              episodeNum,
              audioTry,
              excludedSet
            );
            setBoundedStreamCache(cacheKey, result);
            return {
              status: 200,
              body: result as unknown as Record<string, unknown>,
            };
          } catch (err) {
            errors.push({
              provider: providerId,
              reason: err instanceof Error ? err.message : 'Extraction failed',
            });
          }
          continue;
        }

        try {
          const result = await Promise.any(
            wave.map((providerId) =>
              resolveSingleProvider(
                providerId,
                resolvedIds,
                titleVariants,
                episodeNum,
                audioTry,
                excludedSet
              ).catch((err) => {
                errors.push({
                  provider: providerId,
                  reason: err instanceof Error ? err.message : 'Extraction failed',
                });
                throw err;
              })
            )
          );
          setBoundedStreamCache(cacheKey, result);
          return {
            status: 200,
            body: result as unknown as Record<string, unknown>,
          };
        } catch {
          // All providers in this wave failed — advance immediately to next wave
        }
      }
    }

    return {
      status: 404,
      body: {
        error:
          requestedAudio === 'dub'
            ? `English Dub is not available for "${rawTitle || anilistIdNum}" Episode ${episodeNum} yet.`
            : `No playable stream found for "${rawTitle || anilistIdNum}" Episode ${episodeNum}.`,
        dubUnavailable: requestedAudio === 'dub',
        requestedAudio,
        availableProviders: [...PROVIDER_PRIORITY],
        attemptedProviders: errors,
      },
    };
  })().finally(() => {
    streamInFlight.delete(cacheKey);
  });

  streamInFlight.set(cacheKey, pending);
  return pending;
}
