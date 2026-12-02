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

const BASE_URL = 'https://www.novels.pl';
const ALLOWED_HOSTS = ['novels.pl', 'www.novels.pl'];
const MAX_PARALLEL_PAGES = 8;

function parseNovelsPlChapterPage(html: string): {
  chapters: Array<{ title: string; url: string; parsedNo: number; domIndex: number }>;
  maxPage: number;
} {
  const $ = cheerio.load(html);
  const chapters: Array<{ title: string; url: string; parsedNo: number; domIndex: number }> = [];
  const seenUrls = new Set<string>();

  $('table a[href*="/novel/"]').each((idx, el) => {
    const href = $(el).attr('href');
    if (!href || !href.toLowerCase().endsWith('.html')) return;

    let absUrl: string;
    try {
      absUrl = new URL(href, BASE_URL).toString();
    } catch {
      return;
    }
    if (seenUrls.has(absUrl)) return;
    seenUrls.add(absUrl);

    const title = cleanParagraphText($(el).attr('title') || '') || cleanParagraphText($(el).text());
    if (!title) return;

    chapters.push({
      title,
      url: absUrl,
      parsedNo: extractChapterNumber(title, idx + 1),
      domIndex: idx,
    });
  });

  let maxPage = 1;
  $('.pagination a[href*="p="]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    try {
      const parsed = new URL(href, BASE_URL);
      const pNum = Number(parsed.searchParams.get('p') || '1');
      if (Number.isInteger(pNum) && pNum > maxPage && pNum <= 200) {
        maxPage = pNum;
      }
    } catch {
      // ignore invalid pagination link
    }
  });

  return { chapters, maxPage };
}

export const novelsPlProvider: NovelProvider = {
  id: 'novelspl',
  name: 'Novels.pl',
  baseUrl: BASE_URL,
  allowedHosts: ALLOWED_HOSTS,

  async search(query: string): Promise<NovelSearchResult[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const searchUrl = `${BASE_URL}/?search=${encodeURIComponent(cleanQuery)}`;
    const { ok, status, html } = await fetchHtmlFromAllowedHost(searchUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!ok) {
      if (isBlockedHttpStatus(status)) {
        throw new Error(`HTTP ${status}`);
      }
      return [];
    }
    if (!html) return [];

    const $ = cheerio.load(html);
    const results: NovelSearchResult[] = [];
    const seen = new Set<string>();

    $('table.table-striped tr').each((_, row) => {
      const $titleLink = $(row).find('div.xxxx a[href*="/novel/"]').first();
      const $fallbackLink = $titleLink.length > 0
        ? $titleLink
        : $(row)
            .find('a[href*="/novel/"]')
            .filter((__, a) => {
              const h = $(a).attr('href') || '';
              return !h.toLowerCase().endsWith('.html') && $(a).text().trim().length > 0;
            })
            .first();

      const href = $fallbackLink.attr('href');
      if (!href || href.toLowerCase().endsWith('.html')) return;

      let absUrl: string;
      try {
        absUrl = new URL(href, BASE_URL).toString();
      } catch {
        return;
      }
      if (seen.has(absUrl)) return;
      seen.add(absUrl);

      const title =
        cleanParagraphText($fallbackLink.attr('title') || '') ||
        cleanParagraphText($fallbackLink.text());
      if (!title) return;

      const img = $(row).find('img').first();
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
        sourceId: 'novelspl',
      });
    });

    return results.slice(0, 15);
  },

  async getChapters(novelUrl: string): Promise<NovelChapterMeta[]> {
    const cleanBase = novelUrl.split('?')[0].replace(/\/+$/, '');
    const page1Res = await fetchHtmlFromAllowedHost(cleanBase, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!page1Res.ok || !page1Res.html) return [];

    const firstPage = parseNovelsPlChapterPage(page1Res.html);
    const pageBuckets: Array<{
      pageNum: number;
      chapters: Array<{ title: string; url: string; parsedNo: number; domIndex: number }>;
    }> = [{ pageNum: 1, chapters: firstPage.chapters }];

    const maxPage = firstPage.maxPage;
    if (maxPage > 1) {
      const pagesToFetch: number[] = [];
      if (maxPage <= MAX_PARALLEL_PAGES + 1) {
        for (let p = 2; p <= maxPage; p += 1) {
          pagesToFetch.push(p);
        }
      } else {
        // Fetch earliest chapters from the last pages (descending site order) plus page 2
        const startTail = Math.max(3, maxPage - (MAX_PARALLEL_PAGES - 2));
        for (let p = startTail; p <= maxPage; p += 1) {
          pagesToFetch.push(p);
        }
        pagesToFetch.push(2);
      }

      const fetchedPages = await Promise.all(
        pagesToFetch.map(async (p) => {
          try {
            const pUrl = `${cleanBase}?p=${p}`;
            const res = await fetchHtmlFromAllowedHost(pUrl, ALLOWED_HOSTS, {
              referer: cleanBase,
            });
            if (!res.ok || !res.html) return null;
            return { pageNum: p, chapters: parseNovelsPlChapterPage(res.html).chapters };
          } catch {
            return null;
          }
        })
      );

      for (const item of fetchedPages) {
        if (item && item.chapters.length > 0) {
          pageBuckets.push(item);
        }
      }
    }

    // Reverse page order (higher page = earlier chapters) and reverse items within each page
    pageBuckets.sort((a, b) => b.pageNum - a.pageNum);

    const seenUrls = new Set<string>();
    const combined: Array<{ title: string; url: string; parsedNo: number }> = [];
    for (const bucket of pageBuckets) {
      const ascendingSlice = [...bucket.chapters].reverse();
      for (const ch of ascendingSlice) {
        if (seenUrls.has(ch.url)) continue;
        seenUrls.add(ch.url);
        combined.push({ title: ch.title, url: ch.url, parsedNo: ch.parsedNo });
      }
    }

    combined.sort((a, b) => a.parsedNo - b.parsedNo);

    const hasAllPages = maxPage <= MAX_PARALLEL_PAGES + 1;
    return combined.map((ch, idx) => {
      const chapterNo = hasAllPages ? idx + 1 : ch.parsedNo || idx + 1;
      return {
        id: `novelspl-ch-${chapterNo}-${idx + 1}`,
        number: chapterNo,
        title: ch.title,
        url: ch.url,
        sourceId: 'novelspl',
      };
    });
  },

  async getChapterContent(chapterUrl: string): Promise<ScrapedNovelChapterBody> {
    const res = await fetchHtmlFromAllowedHost(chapterUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!res.ok || !res.html) {
      throw new Error(`Novels.pl returned HTTP ${res.status}`);
    }

    const $ = cheerio.load(res.html);
    const title =
      cleanParagraphText($('#chapter-content h4').first().text()) ||
      cleanParagraphText($('#chapter-content h1, #chapter-content h2, #chapter-content h3').first().text()) ||
      cleanParagraphText($('.chapter-title').first().text()) ||
      'Chapter';

    const paragraphs = extractCleanParagraphs($, [
      '#chapter-content',
      '.chapter-content',
      '.panel-body',
    ]);

    if (paragraphs.length === 0) {
      throw new Error('Novels.pl chapter body was empty.');
    }

    const stats = computeWordAndReadingStats(paragraphs);
    return {
      title,
      paragraphs,
      ...stats,
    };
  },
};
