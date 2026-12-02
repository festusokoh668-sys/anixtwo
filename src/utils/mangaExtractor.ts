import * as cheerio from 'cheerio';
import { normalizeTitleForMatch, scoreTitleMatch } from './streamExtractor.ts';

export type MangaProviderId = 'weebcentral' | 'mangapill' | 'mangadex';

export const MANGA_PROVIDER_PRIORITY: MangaProviderId[] = [
  'weebcentral',
  'mangapill',
  'mangadex',
];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MANGADEX_UA = 'AniXTwoReader/1.0';
const PROVIDER_TIMEOUT_MS = 7500;
const CHAPTER_CACHE_TTL_MS = 15 * 60 * 1000;
const PAGE_CACHE_TTL_MS = 20 * 60 * 1000;

export interface LiveMangaChapterItem {
  id: string;
  chapterNumber: number;
  volume?: number;
  title: string;
  releaseDate: string;
  provider: MangaProviderId;
  providerChapterId: string;
}

export interface LiveMangaChaptersResponse {
  matchedTitle: string;
  providerUsed: MangaProviderId;
  chapters: LiveMangaChapterItem[];
}

export interface LiveMangaPageItem {
  pageNumber: number;
  imageUrl: string;
}

export interface LiveMangaPagesResponse {
  providerUsed: MangaProviderId;
  chapterId: string;
  pages: LiveMangaPageItem[];
}

const chapterCache = new Map<string, { expiresAt: number; data: LiveMangaChaptersResponse }>();
const pageCache = new Map<string, { expiresAt: number; data: LiveMangaPagesResponse }>();

const WEEBCENTRAL_CHAPTER_ID_RE = /^[A-Za-z0-9]{10,40}$/;
const MANGAPILL_CHAPTER_ID_RE = /^[0-9]+-[0-9]+\/[a-zA-Z0-9._-]+$/;
const MANGADEX_CHAPTER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeLiveChapterId(provider: MangaProviderId, providerChapterId: string): string {
  if (provider === 'weebcentral') {
    return `live-wc-${providerChapterId}`;
  }
  if (provider === 'mangapill') {
    return `live-mp-${providerChapterId.replace(/\//g, '__')}`;
  }
  return `live-md-${providerChapterId}`;
}

export function decodeLiveChapterId(
  chapterId: string
): { provider: MangaProviderId; providerChapterId: string } | null {
  const clean = String(chapterId || '').trim();
  if (clean.startsWith('live-wc-')) {
    const id = clean.slice('live-wc-'.length);
    if (WEEBCENTRAL_CHAPTER_ID_RE.test(id)) {
      return { provider: 'weebcentral', providerChapterId: id };
    }
  }
  if (clean.startsWith('live-mp-')) {
    const id = clean.slice('live-mp-'.length).replace(/__/g, '/');
    if (MANGAPILL_CHAPTER_ID_RE.test(id)) {
      return { provider: 'mangapill', providerChapterId: id };
    }
  }
  if (clean.startsWith('live-md-')) {
    const id = clean.slice('live-md-'.length);
    if (MANGADEX_CHAPTER_ID_RE.test(id)) {
      return { provider: 'mangadex', providerChapterId: id };
    }
  }
  return null;
}

export function isValidProviderChapterId(
  provider: MangaProviderId,
  providerChapterId: string
): boolean {
  if (provider === 'weebcentral') return WEEBCENTRAL_CHAPTER_ID_RE.test(providerChapterId);
  if (provider === 'mangapill') return MANGAPILL_CHAPTER_ID_RE.test(providerChapterId);
  if (provider === 'mangadex') return MANGADEX_CHAPTER_ID_RE.test(providerChapterId);
  return false;
}

function buildProxiedImageUrl(rawUrl: string, referer: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `/api/proxy?url=${encodeURIComponent(parsed.toString())}&referer=${encodeURIComponent(
      referer
    )}&kind=image`;
  } catch {
    return null;
  }
}

export function buildSearchQueries(title: string, altTitle?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (q: string | undefined) => {
    const cleaned = String(q || '')
      .replace(/['’`]/g, '')
      .replace(/[:;!?()[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 2) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };

  push(title);
  if (title.includes(':')) {
    push(title.split(':')[0]);
  }
  if (title.includes(' - ')) {
    push(title.split(' - ')[0]);
  }
  if (altTitle && !/[\u3040-\u30ff\u4e00-\u9faf]/.test(altTitle)) {
    push(altTitle);
    if (altTitle.includes(':')) {
      push(altTitle.split(':')[0]);
    }
  }

  return out;
}

function scoreMangaMatch(queryTitles: string[], candidateTitle: string): number {
  let best = 0;
  for (const q of queryTitles) {
    best = Math.max(best, scoreTitleMatch(q, candidateTitle));
  }

  const lowerCand = candidateTitle.toLowerCase();
  const lowerQueryJoined = queryTitles.join(' ').toLowerCase();

  // Gently penalize alternate editions (Color, Volume, Anthology, Official Colored) unless asked for
  const editionTokens = ['(color)', '(colored)', '(volume)', 'anthology', 'doujinshi', 'fan colored'];
  for (const tok of editionTokens) {
    if (lowerCand.includes(tok) && !lowerQueryJoined.includes(tok.replace(/[()]/g, ''))) {
      best -= 0.14;
    }
  }

  // Exact normalized equality boost
  const normCand = normalizeTitleForMatch(candidateTitle);
  if (queryTitles.some((q) => normalizeTitleForMatch(q) === normCand)) {
    best += 0.2;
  }

  return best;
}

export function parseChapterNumber(rawLabel: string): number | null {
  const cleaned = String(rawLabel || '').trim();
  if (!cleaned) return null;

  // Prefer numbers right after "Chapter", "Ch.", "Episode", "Ep."
  const explicitMatch = cleaned.match(/(?:chapter|ch\.?|episode|ep\.?)\s*#?\s*(\d+(?:\.\d+)?)/i);
  if (explicitMatch) {
    const n = Number(explicitMatch[1]);
    if (Number.isFinite(n)) return n;
  }

  const fallbackMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (fallbackMatch) {
    const n = Number(fallbackMatch[1]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function formatDateIso(raw: string | undefined): string {
  if (!raw) return new Date().toISOString().slice(0, 10);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return new Date().toISOString().slice(0, 10);
  return parsed.toISOString().slice(0, 10);
}

function deduplicateAndSortChapters(items: LiveMangaChapterItem[]): LiveMangaChapterItem[] {
  const byNumber = new Map<number, LiveMangaChapterItem>();
  for (const item of items) {
    if (!Number.isFinite(item.chapterNumber) || item.chapterNumber < 0) continue;
    const existing = byNumber.get(item.chapterNumber);
    if (!existing) {
      byNumber.set(item.chapterNumber, item);
    } else if (existing.title.length < item.title.length && !existing.title.includes(':')) {
      byNumber.set(item.chapterNumber, item);
    }
  }
  return Array.from(byNumber.values()).sort((a, b) => a.chapterNumber - b.chapterNumber);
}

async function fetchWeebCentralChapters(
  queryTitles: string[]
): Promise<LiveMangaChaptersResponse | null> {
  const candidates: Array<{ title: string; seriesId: string; href: string; score: number }> = [];

  for (const q of queryTitles.slice(0, 3)) {
    const searchUrl = `https://weebcentral.com/search/data?text=${encodeURIComponent(
      q
    )}&display_mode=Minimal+Display`;
    const res = await fetch(searchUrl, {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://weebcentral.com/' },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) continue;

    const html = await res.text();
    const $ = cheerio.load(html);
    $('a[href*="/series/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const idMatch = href.match(/\/series\/([A-Za-z0-9]+)/);
      const title = $(el).text().trim().replace(/\s+/g, ' ');
      if (!idMatch || !title) return;
      const seriesId = idMatch[1];
      const fullHref = href.startsWith('http') ? href : `https://weebcentral.com${href}`;
      const score = scoreMangaMatch(queryTitles, title);
      candidates.push({ title, seriesId, href: fullHref, score });
    });

    if (candidates.some((c) => c.score >= 0.85)) break;
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best || best.score < 0.4) return null;

  const chUrl = `https://weebcentral.com/series/${best.seriesId}/full-chapter-list`;
  const chRes = await fetch(chUrl, {
    headers: { 'User-Agent': BROWSER_UA, Referer: best.href },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!chRes.ok) return null;

  const chHtml = await chRes.text();
  const $c = cheerio.load(chHtml);
  const rawChapters: LiveMangaChapterItem[] = [];

  $c('a[href*="/chapters/"]').each((_, el) => {
    const href = $c(el).attr('href') || '';
    const match = href.match(/\/chapters\/([A-Za-z0-9]+)/);
    if (!match) return;
    const providerChapterId = match[1];
    if (!WEEBCENTRAL_CHAPTER_ID_RE.test(providerChapterId)) return;

    const label =
      $c(el).find('span.grow span').first().text().trim() ||
      $c(el).text().trim().replace(/\s+/g, ' ');
    const chapterNumber = parseChapterNumber(label);
    if (chapterNumber === null) return;

    const timeIso = $c(el).find('time').attr('datetime') || '';
    rawChapters.push({
      id: encodeLiveChapterId('weebcentral', providerChapterId),
      chapterNumber,
      title: label || `Chapter ${chapterNumber}`,
      releaseDate: formatDateIso(timeIso),
      provider: 'weebcentral',
      providerChapterId,
    });
  });

  const chapters = deduplicateAndSortChapters(rawChapters);
  if (chapters.length === 0) return null;

  return {
    matchedTitle: best.title,
    providerUsed: 'weebcentral',
    chapters,
  };
}

async function fetchWeebCentralPages(providerChapterId: string): Promise<LiveMangaPageItem[]> {
  if (!WEEBCENTRAL_CHAPTER_ID_RE.test(providerChapterId)) {
    throw new Error('Invalid chapter identifier.');
  }
  const referer = `https://weebcentral.com/chapters/${providerChapterId}`;
  const url = `${referer}/images?is_prev=False&current_page=1&reading_style=long_strip`;
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA, Referer: referer },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!res.ok) return [];

  const html = await res.text();
  const $ = cheerio.load(html);
  const pages: LiveMangaPageItem[] = [];
  const seen = new Set<string>();

  $('img').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src') || '';
    if (!src || !src.startsWith('http') || seen.has(src)) return;
    seen.add(src);
    const proxied = buildProxiedImageUrl(src, 'https://weebcentral.com/');
    if (proxied) {
      pages.push({ pageNumber: pages.length + 1, imageUrl: proxied });
    }
  });

  return pages;
}

async function fetchMangaPillChapters(
  queryTitles: string[]
): Promise<LiveMangaChaptersResponse | null> {
  const candidates: Array<{ title: string; href: string; score: number }> = [];

  for (const q of queryTitles.slice(0, 3)) {
    const searchUrl = `https://mangapill.com/search?q=${encodeURIComponent(q)}`;
    const res = await fetch(searchUrl, {
      headers: { 'User-Agent': BROWSER_UA, Referer: 'https://mangapill.com/' },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) continue;

    const html = await res.text();
    const $ = cheerio.load(html);
    $('a[href^="/manga/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const primaryTitle = $(el).find('div.font-black, div.leading-tight').first().text().trim();
      const secondaryTitle = $(el).find('div.text-xs.text-secondary').first().text().trim();
      const title = primaryTitle || $(el).text().trim().replace(/\s+/g, ' ');
      if (!href || !title) return;
      const score = Math.max(
        scoreMangaMatch(queryTitles, title),
        secondaryTitle ? scoreMangaMatch(queryTitles, secondaryTitle) : 0
      );
      candidates.push({ title, href, score });
    });

    if (candidates.some((c) => c.score >= 0.85)) break;
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best || best.score < 0.4) return null;

  const seriesRes = await fetch(`https://mangapill.com${best.href}`, {
    headers: { 'User-Agent': BROWSER_UA, Referer: 'https://mangapill.com/' },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!seriesRes.ok) return null;

  const seriesHtml = await seriesRes.text();
  const $m = cheerio.load(seriesHtml);
  const rawChapters: LiveMangaChapterItem[] = [];

  $m('#chapters a[href^="/chapters/"]').each((_, el) => {
    const href = $m(el).attr('href') || '';
    const providerChapterId = href.replace(/^\/chapters\//, '').trim();
    if (!MANGAPILL_CHAPTER_ID_RE.test(providerChapterId)) return;

    const label = $m(el).text().trim().replace(/\s+/g, ' ');
    const chapterNumber = parseChapterNumber(label);
    if (chapterNumber === null) return;

    rawChapters.push({
      id: encodeLiveChapterId('mangapill', providerChapterId),
      chapterNumber,
      title: label || `Chapter ${chapterNumber}`,
      releaseDate: new Date().toISOString().slice(0, 10),
      provider: 'mangapill',
      providerChapterId,
    });
  });

  const chapters = deduplicateAndSortChapters(rawChapters);
  if (chapters.length === 0) return null;

  return {
    matchedTitle: best.title,
    providerUsed: 'mangapill',
    chapters,
  };
}

async function fetchMangaPillPages(providerChapterId: string): Promise<LiveMangaPageItem[]> {
  if (!MANGAPILL_CHAPTER_ID_RE.test(providerChapterId)) {
    throw new Error('Invalid chapter identifier.');
  }
  const url = `https://mangapill.com/chapters/${providerChapterId}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': BROWSER_UA, Referer: 'https://mangapill.com/' },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!res.ok) return [];

  const html = await res.text();
  const $ = cheerio.load(html);
  const pages: LiveMangaPageItem[] = [];
  const seen = new Set<string>();

  $('img.js-page, chapter-page img').each((_, el) => {
    const src = $(el).attr('data-src') || $(el).attr('src') || '';
    if (!src || !src.startsWith('http') || seen.has(src)) return;
    seen.add(src);
    const proxied = buildProxiedImageUrl(src, 'https://mangapill.com/');
    if (proxied) {
      pages.push({ pageNumber: pages.length + 1, imageUrl: proxied });
    }
  });

  return pages;
}

async function fetchMangaDexChapters(
  queryTitles: string[]
): Promise<LiveMangaChaptersResponse | null> {
  let bestManga: { id: string; title: string; score: number } | null = null;

  for (const q of queryTitles.slice(0, 2)) {
    const url = `https://api.mangadex.org/manga?title=${encodeURIComponent(
      q
    )}&limit=5&contentRating[]=safe&contentRating[]=suggestive&order[relevance]=desc`;
    const res = await fetch(url, {
      headers: { 'User-Agent': MANGADEX_UA },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) continue;

    const json = (await res.json()) as {
      data?: Array<{
        id: string;
        attributes?: {
          title?: Record<string, string>;
          altTitles?: Array<Record<string, string>>;
        };
      }>;
    };

    for (const item of json.data || []) {
      const titles: string[] = [];
      if (item.attributes?.title) titles.push(...Object.values(item.attributes.title));
      for (const alt of item.attributes?.altTitles || []) {
        titles.push(...Object.values(alt));
      }
      let score = 0;
      for (const t of titles) {
        score = Math.max(score, scoreMangaMatch(queryTitles, t));
      }
      const displayTitle =
        item.attributes?.title?.en ||
        item.attributes?.title?.['ja-ro'] ||
        titles[0] ||
        q;
      if (!bestManga || score > bestManga.score) {
        bestManga = { id: item.id, title: displayTitle, score };
      }
    }

    if (bestManga && bestManga.score >= 0.85) break;
  }

  if (!bestManga || bestManga.score < 0.4) return null;

  const feedUrl = `https://api.mangadex.org/manga/${bestManga.id}/feed?translatedLanguage[]=en&order[chapter]=asc&limit=500&contentRating[]=safe&contentRating[]=suggestive`;
  const feedRes = await fetch(feedUrl, {
    headers: { 'User-Agent': MANGADEX_UA },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!feedRes.ok) return null;

  const feedJson = (await feedRes.json()) as {
    data?: Array<{
      id: string;
      attributes?: {
        chapter?: string | null;
        volume?: string | null;
        title?: string | null;
        pages?: number;
        externalUrl?: string | null;
        publishAt?: string;
      };
    }>;
  };

  const rawChapters: LiveMangaChapterItem[] = [];
  for (const ch of feedJson.data || []) {
    if (!MANGADEX_CHAPTER_ID_RE.test(ch.id)) continue;
    const attrs = ch.attributes;
    if (!attrs || attrs.externalUrl || !attrs.pages || attrs.pages <= 0) continue;
    const chNum = attrs.chapter ? Number(attrs.chapter) : null;
    if (chNum === null || !Number.isFinite(chNum)) continue;
    const volNum = attrs.volume ? Number(attrs.volume) : undefined;
    rawChapters.push({
      id: encodeLiveChapterId('mangadex', ch.id),
      chapterNumber: chNum,
      volume: volNum && Number.isFinite(volNum) ? volNum : undefined,
      title: attrs.title?.trim() || `Chapter ${chNum}`,
      releaseDate: formatDateIso(attrs.publishAt),
      provider: 'mangadex',
      providerChapterId: ch.id,
    });
  }

  const chapters = deduplicateAndSortChapters(rawChapters);
  if (chapters.length === 0) return null;

  return {
    matchedTitle: bestManga.title,
    providerUsed: 'mangadex',
    chapters,
  };
}

async function fetchMangaDexPages(providerChapterId: string): Promise<LiveMangaPageItem[]> {
  if (!MANGADEX_CHAPTER_ID_RE.test(providerChapterId)) {
    throw new Error('Invalid chapter identifier.');
  }
  const res = await fetch(`https://api.mangadex.org/at-home/server/${providerChapterId}`, {
    headers: { 'User-Agent': MANGADEX_UA },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!res.ok) return [];

  const json = (await res.json()) as {
    baseUrl?: string;
    chapter?: { hash?: string; data?: string[]; dataSaver?: string[] };
  };
  if (!json.baseUrl || !json.chapter?.hash) return [];
  const files = json.chapter.data?.length ? json.chapter.data : json.chapter.dataSaver || [];
  const mode = json.chapter.data?.length ? 'data' : 'data-saver';

  const pages: LiveMangaPageItem[] = [];
  for (const filename of files) {
    const rawUrl = `${json.baseUrl}/${mode}/${json.chapter.hash}/${filename}`;
    const proxied = buildProxiedImageUrl(rawUrl, 'https://mangadex.org/');
    if (proxied) {
      pages.push({ pageNumber: pages.length + 1, imageUrl: proxied });
    }
  }
  return pages;
}

async function runChapterProvider(
  provider: MangaProviderId,
  queryTitles: string[]
): Promise<LiveMangaChaptersResponse | null> {
  if (provider === 'weebcentral') return fetchWeebCentralChapters(queryTitles);
  if (provider === 'mangapill') return fetchMangaPillChapters(queryTitles);
  return fetchMangaDexChapters(queryTitles);
}

async function runPageProvider(
  provider: MangaProviderId,
  providerChapterId: string
): Promise<LiveMangaPageItem[]> {
  if (provider === 'weebcentral') return fetchWeebCentralPages(providerChapterId);
  if (provider === 'mangapill') return fetchMangaPillPages(providerChapterId);
  return fetchMangaDexPages(providerChapterId);
}

export async function extractMangaChapters(params: {
  title?: string;
  altTitle?: string;
  exclude?: string;
}): Promise<{ status: number; body: LiveMangaChaptersResponse | { error: string } }> {
  const title = String(params.title || '').trim();
  const altTitle = String(params.altTitle || '').trim();
  if (!title && !altTitle) {
    return { status: 400, body: { error: 'Missing manga title.' } };
  }

  const excluded = new Set(
    String(params.exclude || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  const queryTitles = buildSearchQueries(title, altTitle);
  const cacheKey = `${queryTitles.join('|').toLowerCase()}::${Array.from(excluded).sort().join(',')}`;
  const cached = chapterCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { status: 200, body: cached.data };
  }

  const order = MANGA_PROVIDER_PRIORITY.filter((p) => !excluded.has(p));

  for (const provider of order) {
    try {
      const result = await runChapterProvider(provider, queryTitles);
      if (result && result.chapters.length > 0) {
        chapterCache.set(cacheKey, { expiresAt: Date.now() + CHAPTER_CACHE_TTL_MS, data: result });
        return { status: 200, body: result };
      }
    } catch {
      // Silently fail over to the next manga source
    }
  }

  return { status: 404, body: { error: 'Chapters are temporarily unavailable for this title.' } };
}

export async function extractMangaPages(params: {
  chapterId?: string;
  title?: string;
  altTitle?: string;
  chapterNumber?: string | number;
  exclude?: string;
}): Promise<{ status: number; body: LiveMangaPagesResponse | { error: string } }> {
  const chapterId = String(params.chapterId || '').trim();
  const title = String(params.title || '').trim();
  const altTitle = String(params.altTitle || '').trim();
  const parsedChapterNum =
    params.chapterNumber !== undefined && params.chapterNumber !== ''
      ? Number(params.chapterNumber)
      : NaN;

  const excluded = new Set(
    String(params.exclude || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  // 1. Direct lookup if chapterId encodes a validated provider chapter ID
  const decoded = decodeLiveChapterId(chapterId);
  if (decoded && !excluded.has(decoded.provider)) {
    const directKey = `${decoded.provider}:${decoded.providerChapterId}`;
    const cached = pageCache.get(directKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { status: 200, body: cached.data };
    }

    try {
      const pages = await runPageProvider(decoded.provider, decoded.providerChapterId);
      if (pages.length > 0) {
        const data: LiveMangaPagesResponse = {
          providerUsed: decoded.provider,
          chapterId,
          pages,
        };
        pageCache.set(directKey, { expiresAt: Date.now() + PAGE_CACHE_TTL_MS, data });
        return { status: 200, body: data };
      }
    } catch {
      // Fall through to silent multi-provider resolution by title + chapterNumber
    }
    excluded.add(decoded.provider);
  }

  // 2. Resolve by title + chapter number across fallback providers
  if ((title || altTitle) && Number.isFinite(parsedChapterNum)) {
    const queryTitles = buildSearchQueries(title, altTitle);
    const order = MANGA_PROVIDER_PRIORITY.filter((p) => !excluded.has(p));

    for (const provider of order) {
      try {
        const chResult = await runChapterProvider(provider, queryTitles);
        if (!chResult || chResult.chapters.length === 0) continue;

        const target =
          chResult.chapters.find((c) => Math.abs(c.chapterNumber - parsedChapterNum) < 0.001) ||
          chResult.chapters.find((c) => Math.floor(c.chapterNumber) === Math.floor(parsedChapterNum));
        if (!target) continue;

        const cacheKey = `${provider}:${target.providerChapterId}`;
        const cached = pageCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return { status: 200, body: cached.data };
        }

        const pages = await runPageProvider(provider, target.providerChapterId);
        if (pages.length > 0) {
          const data: LiveMangaPagesResponse = {
            providerUsed: provider,
            chapterId: target.id,
            pages,
          };
          pageCache.set(cacheKey, { expiresAt: Date.now() + PAGE_CACHE_TTL_MS, data });
          return { status: 200, body: data };
        }
      } catch {
        // Silently try next provider
      }
    }
  }

  return { status: 404, body: { error: 'Chapter pages are temporarily unavailable.' } };
}
