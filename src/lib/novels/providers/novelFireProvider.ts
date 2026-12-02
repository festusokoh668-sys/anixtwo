import * as cheerio from 'cheerio';
import type { NovelChapterMeta, NovelProvider, NovelSearchResult, ScrapedNovelChapterBody } from '../types.ts';
import {
  cleanParagraphText,
  computeWordAndReadingStats,
  extractChapterNumber,
  extractCleanParagraphs,
  fetchHtmlFromAllowedHost,
  isBlockedHttpStatus,
} from './shared.ts';

const BASE_URL = 'https://novelfire.net';
const ALLOWED_HOSTS = ['novelfire.net', 'www.novelfire.net'];
const MAX_CHAPTER_PAGES = 5;

function parseChapterListPage(html: string, sourceId: string): {
  chapters: NovelChapterMeta[];
  nextPages: string[];
} {
  const $ = cheerio.load(html);
  const chapters: NovelChapterMeta[] = [];
  const seenUrls = new Set<string>();

  $('ul.chapter-list li a').each((idx, el) => {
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

    const rawTitle =
      cleanParagraphText($(el).attr('title') || '') ||
      cleanParagraphText($(el).find('.chapter-title').text()) ||
      cleanParagraphText($(el).text());

    if (!rawTitle) return;
    const chapterNoText = cleanParagraphText($(el).find('.chapter-no').text());
    const parsedNo = chapterNoText && /^\d+$/.test(chapterNoText)
      ? Number(chapterNoText)
      : extractChapterNumber(rawTitle, idx + 1);
    const releaseDate = cleanParagraphText($(el).find('.chapter-update').text()) || undefined;

    chapters.push({
      id: `novelfire-ch-${parsedNo}-${chapters.length + 1}`,
      number: parsedNo,
      title: rawTitle,
      url: absUrl,
      releaseDate,
      sourceId,
    });
  });

  const nextPages: string[] = [];
  const seenPages = new Set<string>();
  $('.pagination a[href*="page="]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    try {
      const abs = new URL(href, BASE_URL).toString();
      const pageNum = Number(new URL(abs).searchParams.get('page') || '0');
      if (pageNum >= 2 && pageNum <= MAX_CHAPTER_PAGES && !seenPages.has(abs)) {
        seenPages.add(abs);
        nextPages.push(abs);
      }
    } catch {
      // ignore malformed pagination link
    }
  });

  nextPages.sort((a, b) => {
    const pa = Number(new URL(a).searchParams.get('page') || '0');
    const pb = Number(new URL(b).searchParams.get('page') || '0');
    return pa - pb;
  });

  return { chapters, nextPages };
}

export const novelFireProvider: NovelProvider = {
  id: 'novelfire',
  name: 'NovelFire',
  baseUrl: BASE_URL,
  allowedHosts: ALLOWED_HOSTS,

  async search(query: string): Promise<NovelSearchResult[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const searchUrl = `${BASE_URL}/search?keyword=${encodeURIComponent(cleanQuery)}`;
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

    // Scope specifically to the horizontal search result grid (excludes sidebar popular widgets)
    const $items = $('ul.novel-list.horizontal li.novel-item');
    const $targets = $items.length > 0 ? $items : $('main ul.novel-list li.novel-item');

    $targets.each((_, el) => {
      const $link = $(el).find('a[href*="/book/"]').first();
      const href = $link.attr('href');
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
        cleanParagraphText($link.attr('title') || '') ||
        cleanParagraphText($(el).find('.novel-title').text()) ||
        cleanParagraphText($link.text());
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
        sourceId: 'novelfire',
      });
    });

    return results.slice(0, 15);
  },

  async getChapters(novelUrl: string): Promise<NovelChapterMeta[]> {
    const cleanBase = novelUrl.replace(/\/+$/, '').replace(/\/chapters$/, '');
    const page1Url = `${cleanBase}/chapters`;
    const page1Res = await fetchHtmlFromAllowedHost(page1Url, ALLOWED_HOSTS, {
      referer: cleanBase,
    });
    if (!page1Res.ok || !page1Res.html) return [];

    const firstParsed = parseChapterListPage(page1Res.html, 'novelfire');
    const allChapters: NovelChapterMeta[] = [...firstParsed.chapters];

    // Fetch at most 1 extra pagination page politely to avoid upstream 429 rate limits
    if (firstParsed.nextPages.length > 0 && allChapters.length < 150) {
      const nextPageUrl = firstParsed.nextPages[0];
      try {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const res = await fetchHtmlFromAllowedHost(nextPageUrl, ALLOWED_HOSTS, {
          referer: page1Url,
        });
        if (res.ok && res.html) {
          const seenUrls = new Set(allChapters.map((c) => c.url));
          for (const ch of parseChapterListPage(res.html, 'novelfire').chapters) {
            if (!seenUrls.has(ch.url)) {
              seenUrls.add(ch.url);
              allChapters.push(ch);
            }
          }
        }
      } catch {
        // Page 1 chapters are already available
      }
    }

    // Re-index stable sequential chapter IDs
    return allChapters.map((ch, idx) => ({
      ...ch,
      id: `novelfire-ch-${idx + 1}`,
      number: idx + 1,
    }));
  },

  async getChapterContent(chapterUrl: string): Promise<ScrapedNovelChapterBody> {
    const res = await fetchHtmlFromAllowedHost(chapterUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!res.ok || !res.html) {
      throw new Error(`NovelFire returned HTTP ${res.status}`);
    }

    const $ = cheerio.load(res.html);
    const title =
      cleanParagraphText($('span.chapter-title').first().text()) ||
      cleanParagraphText($('h1').first().text()) ||
      cleanParagraphText($('title').first().text().split('|')[0] || '') ||
      'Chapter';

    const paragraphs = extractCleanParagraphs($, [
      '#content',
      '.chapter-content',
      'article .content',
    ]);

    if (paragraphs.length === 0) {
      throw new Error('NovelFire chapter body was empty.');
    }

    const stats = computeWordAndReadingStats(paragraphs);
    return {
      title,
      paragraphs,
      ...stats,
    };
  },
};
