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

const BASE_URL = 'https://readnovelfull.com';
const ALLOWED_HOSTS = ['readnovelfull.com', 'www.readnovelfull.com'];

export const readNovelFullProvider: NovelProvider = {
  id: 'readnovelfull',
  name: 'ReadNovelFull',
  baseUrl: BASE_URL,
  allowedHosts: ALLOWED_HOSTS,

  async search(query: string): Promise<NovelSearchResult[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const searchUrl = `${BASE_URL}/novel-list/search?keyword=${encodeURIComponent(cleanQuery)}`;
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

    $('.list-novel .row').each((_, el) => {
      const $link = $(el).find('h3.novel-title a, .novel-title a').first();
      const href = $link.attr('href');
      if (!href || href.includes('/search')) return;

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
        sourceId: 'readnovelfull',
      });
    });

    return results.slice(0, 15);
  },

  async getChapters(novelUrl: string): Promise<NovelChapterMeta[]> {
    const detailRes = await fetchHtmlFromAllowedHost(novelUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!detailRes.ok || !detailRes.html) return [];

    const $detail = cheerio.load(detailRes.html);
    const novelId =
      $detail('#rating').attr('data-novel-id') ||
      $detail('[data-novel-id]').first().attr('data-novel-id') ||
      '';

    const chapters: NovelChapterMeta[] = [];
    const seenUrls = new Set<string>();

    const pushChapter = (rawHref: string | undefined, rawTitle: string) => {
      if (!rawHref) return;
      const trimmedHref = rawHref.trim();
      if (!trimmedHref || trimmedHref === '#') return;
      let absUrl: string;
      try {
        absUrl = new URL(trimmedHref, BASE_URL).toString();
      } catch {
        return;
      }
      if (seenUrls.has(absUrl)) return;
      seenUrls.add(absUrl);

      const title = cleanParagraphText(rawTitle);
      if (!title) return;
      const idx = chapters.length + 1;
      chapters.push({
        id: `readnovelfull-ch-${idx}`,
        number: extractChapterNumber(title, idx),
        title,
        url: absUrl,
        sourceId: 'readnovelfull',
      });
    };

    if (novelId && /^\d+$/.test(novelId)) {
      try {
        const ajaxUrl = `${BASE_URL}/ajax/chapter-archive?novelId=${novelId}`;
        const ajaxRes = await fetchHtmlFromAllowedHost(ajaxUrl, ALLOWED_HOSTS, {
          referer: novelUrl,
        });
        if (ajaxRes.ok && ajaxRes.html) {
          const $ajax = cheerio.load(ajaxRes.html);
          $ajax('ul.list-chapter li a, a').each((_, el) => {
            pushChapter($ajax(el).attr('href'), $ajax(el).attr('title') || $ajax(el).text());
          });
        }
      } catch {
        // fall through to inline list
      }
    }

    if (chapters.length === 0) {
      $detail('ul.list-chapter li a').each((_, el) => {
        pushChapter($detail(el).attr('href'), $detail(el).attr('title') || $detail(el).text());
      });
    }

    return chapters.map((ch, idx) => ({
      ...ch,
      id: `readnovelfull-ch-${idx + 1}`,
      number: idx + 1,
    }));
  },

  async getChapterContent(chapterUrl: string): Promise<ScrapedNovelChapterBody> {
    const res = await fetchHtmlFromAllowedHost(chapterUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!res.ok || !res.html) {
      throw new Error(`ReadNovelFull returned HTTP ${res.status}`);
    }

    const $ = cheerio.load(res.html);
    const title =
      cleanParagraphText($('.chr-title').first().text()) ||
      cleanParagraphText($('h2').first().text()) ||
      cleanParagraphText($('h1').first().text()) ||
      'Chapter';

    const paragraphs = extractCleanParagraphs($, [
      '#chr-content',
      '.chr-c',
      '#chapter-content',
    ]);

    if (paragraphs.length === 0) {
      throw new Error('ReadNovelFull chapter body was empty.');
    }

    const stats = computeWordAndReadingStats(paragraphs);
    return {
      title,
      paragraphs,
      ...stats,
    };
  },
};
