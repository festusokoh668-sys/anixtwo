import * as cheerio from 'cheerio';
import type {
  NovelChapterMeta,
  NovelProvider,
  NovelSearchResult,
  ScrapedNovelChapterBody,
} from '../types.ts';
import {
  cleanParagraphText,
  computeWordAndReadingStats,
  extractChapterNumber,
  extractCleanParagraphs,
  fetchHtmlFromAllowedHost,
  isBlockedHttpStatus,
} from './shared.ts';

const BASE_URL = 'https://wuxiaworld.eu';
const ALLOWED_HOSTS = ['wuxiaworld.eu', 'www.wuxiaworld.eu'];
const MAX_EXTRA_PAGES = process.env.VERCEL === '1' ? 8 : 14;

function parseChapterListSection(
  html: string,
  novelPath: string
): {
  chapters: Array<{ title: string; url: string; parsedNo: number; releaseDate?: string }>;
  extraPages: number[];
} {
  const $ = cheerio.load(html);
  const chapters: Array<{ title: string; url: string; parsedNo: number; releaseDate?: string }> =
    [];
  const seenUrls = new Set<string>();

  const $sec = $('section[aria-labelledby="chapters-heading"]');
  const $links =
    $sec.length > 0
      ? $sec.find('li a[href^="/chapter/"]')
      : $('ul li a[href^="/chapter/"]');

  $links.each((idx, el) => {
    const href = $(el).attr('href');
    if (!href) return;

    let absUrl: string;
    try {
      absUrl = new URL(href, BASE_URL).toString();
    } catch {
      return;
    }
    if (seenUrls.has(absUrl)) return;
    seenUrls.add(absUrl);

    const labelText = cleanParagraphText($(el).find('span').eq(0).text());
    const rawDetailText = cleanParagraphText(
      $(el).find('span.flex-1').first().text().replace(/^\s*,\s*/, '')
    );

    let title = rawDetailText || labelText;
    if (
      labelText &&
      rawDetailText &&
      !rawDetailText.toLowerCase().startsWith(labelText.toLowerCase()) &&
      !/^chapter\s+\d+/i.test(rawDetailText)
    ) {
      title = `${labelText}: ${rawDetailText}`;
    }
    title = cleanParagraphText(title);
    if (!title) return;

    const releaseDate = cleanParagraphText($(el).find('time').first().text()) || undefined;
    const parsedNo = extractChapterNumber(labelText || title, idx + 1);

    chapters.push({
      title,
      url: absUrl,
      parsedNo,
      releaseDate,
    });
  });

  const pageNumbers = new Set<number>();
  const normalizedNovelPath = novelPath.replace(/\/+$/, '');
  $('a[href*="?page="]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    try {
      const parsed = new URL(href, BASE_URL);
      if (parsed.pathname.replace(/\/+$/, '') !== normalizedNovelPath) return;
      const pNum = Number(parsed.searchParams.get('page') || '1');
      if (Number.isInteger(pNum) && pNum >= 2 && pNum <= 100) {
        pageNumbers.add(pNum);
      }
    } catch {
      // ignore invalid pagination URL
    }
  });

  const extraPages = Array.from(pageNumbers).sort((a, b) => a - b);
  return { chapters, extraPages };
}

export const wuxiaworldEuProvider: NovelProvider = {
  id: 'wuxiaworldeu',
  name: 'WuxiaWorldEU',
  baseUrl: BASE_URL,
  allowedHosts: ALLOWED_HOSTS,

  async search(query: string): Promise<NovelSearchResult[]> {
    const cleanQuery = query.replace(/\//g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanQuery) return [];

    const searchUrl = `${BASE_URL}/search/${encodeURIComponent(cleanQuery)}`;
    const res = await fetchHtmlFromAllowedHost(searchUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!res.ok) {
      if (isBlockedHttpStatus(res.status)) {
        throw new Error(`HTTP ${res.status}`);
      }
      return [];
    }
    if (!res.html) return [];

    const $ = cheerio.load(res.html);
    const results: NovelSearchResult[] = [];
    const seen = new Set<string>();

    $('a[href^="/novel/"]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href) return;

      let absUrl: string;
      try {
        absUrl = new URL(href, BASE_URL).toString();
      } catch {
        return;
      }
      if (seen.has(absUrl)) return;
      seen.add(absUrl);

      const title =
        cleanParagraphText($(el).find('h3, h2, .title').first().text()) ||
        cleanParagraphText($(el).attr('title') || '') ||
        cleanParagraphText($(el).find('img').first().attr('alt') || '');
      if (!title) return;

      const img = $(el).find('img').first();
      const rawCover = img.attr('data-src') || img.attr('src') || '';
      let coverUrl: string | undefined;
      if (rawCover && !rawCover.startsWith('data:')) {
        try {
          coverUrl = new URL(rawCover, BASE_URL).toString();
        } catch {
          coverUrl = undefined;
        }
      }

      results.push({
        title,
        url: absUrl,
        coverUrl,
        sourceId: 'wuxiaworldeu',
      });
    });

    return results.slice(0, 15);
  },

  async getChapters(novelUrl: string): Promise<NovelChapterMeta[]> {
    const cleanBase = novelUrl.split('#')[0].split('?')[0].replace(/\/+$/, '');
    const novelPath = new URL(cleanBase).pathname;
    const page1Res = await fetchHtmlFromAllowedHost(cleanBase, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!page1Res.ok || !page1Res.html) return [];

    const firstPage = parseChapterListSection(page1Res.html, novelPath);
    const pageBuckets: Array<{
      pageNum: number;
      chapters: Array<{ title: string; url: string; parsedNo: number; releaseDate?: string }>;
    }> = [{ pageNum: 1, chapters: firstPage.chapters }];

    if (firstPage.extraPages.length > 0) {
      const pagesToFetch = firstPage.extraPages.slice(0, MAX_EXTRA_PAGES);
      const fetchedPages = await Promise.all(
        pagesToFetch.map(async (p) => {
          try {
            const res = await fetchHtmlFromAllowedHost(`${cleanBase}?page=${p}`, ALLOWED_HOSTS, {
              referer: cleanBase,
            });
            if (!res.ok || !res.html) return null;
            return {
              pageNum: p,
              chapters: parseChapterListSection(res.html, novelPath).chapters,
            };
          } catch {
            return null;
          }
        })
      );

      for (const bucket of fetchedPages) {
        if (bucket && bucket.chapters.length > 0) {
          pageBuckets.push(bucket);
        }
      }
    }

    pageBuckets.sort((a, b) => a.pageNum - b.pageNum);

    const seenUrls = new Set<string>();
    const combined: NovelChapterMeta[] = [];

    for (const bucket of pageBuckets) {
      for (const ch of bucket.chapters) {
        if (seenUrls.has(ch.url)) continue;
        seenUrls.add(ch.url);
        const idx = combined.length + 1;
        combined.push({
          id: `wuxiaworldeu-ch-${idx}`,
          number: idx,
          title: ch.title,
          url: ch.url,
          releaseDate: ch.releaseDate,
          sourceId: 'wuxiaworldeu',
        });
      }
    }

    return combined;
  },

  async getChapterContent(chapterUrl: string): Promise<ScrapedNovelChapterBody> {
    const res = await fetchHtmlFromAllowedHost(chapterUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!res.ok || !res.html) {
      throw new Error(`WuxiaWorldEU returned HTTP ${res.status}`);
    }

    const $ = cheerio.load(res.html);
    const title =
      cleanParagraphText($('h1').first().text()) ||
      cleanParagraphText($('.chapter-title').first().text()) ||
      'Chapter';

    const paragraphs = extractCleanParagraphs($, [
      '#chapter-content',
      '.chapter-content',
      '#content',
    ]);

    if (paragraphs.length === 0) {
      throw new Error('WuxiaWorldEU chapter body was empty.');
    }

    const stats = computeWordAndReadingStats(paragraphs);
    return {
      title,
      paragraphs,
      ...stats,
    };
  },
};
