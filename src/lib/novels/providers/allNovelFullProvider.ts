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

const BASE_URL = 'https://allnovelfull.net';
const ALLOWED_HOSTS = [
  'allnovelfull.net',
  'www.allnovelfull.net',
  'novgo.net',
  'www.novgo.net',
];

export const allNovelFullProvider: NovelProvider = {
  id: 'allnovelfull',
  name: 'AllNovelFull',
  baseUrl: BASE_URL,
  allowedHosts: ALLOWED_HOSTS,

  async search(query: string): Promise<NovelSearchResult[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    let response: { ok: boolean; html: string; finalUrl: string } | null = null;
    let lastStatus = 0;
    let lastError: unknown = null;
    for (const baseCandidate of [BASE_URL, 'https://novgo.net']) {
      try {
        const res = await fetchHtmlFromAllowedHost(
          `${baseCandidate}/search?keyword=${encodeURIComponent(cleanQuery)}`,
          ALLOWED_HOSTS,
          { referer: `${baseCandidate}/` }
        );
        lastStatus = res.status;
        if (res.ok && res.html) {
          response = res;
          break;
        }
      } catch (err) {
        lastError = err;
      }
    }
    if (!response) {
      if (isBlockedHttpStatus(lastStatus)) {
        throw new Error(`HTTP ${lastStatus}`);
      }
      if (lastError instanceof Error) {
        throw lastError;
      }
      return [];
    }
    const { html, finalUrl } = response;

    const originBase = new URL(finalUrl).origin;
    const $ = cheerio.load(html);
    const results: NovelSearchResult[] = [];
    const seen = new Set<string>();

    const parseCard = ($el: cheerio.Cheerio<any>) => {
      const $titleLink = $el.find('h3 a, .tit a, .truyen-title a').first();
      const $link = $titleLink.length > 0 ? $titleLink : $el.find('.pic a, a[title]').first();
      const href = $link.attr('href');
      if (!href || href.includes('/search')) return;

      let absUrl: string;
      try {
        absUrl = new URL(href, originBase).toString();
      } catch {
        return;
      }
      if (seen.has(absUrl)) return;
      seen.add(absUrl);

      const title =
        cleanParagraphText($titleLink.attr('title') || '') ||
        cleanParagraphText($titleLink.text()) ||
        cleanParagraphText($link.attr('title') || '') ||
        cleanParagraphText($el.find('img').first().attr('alt') || '') ||
        cleanParagraphText($link.text());
      if (!title) return;

      const img = $el.find('img').first();
      const rawCover = img.attr('data-src') || img.attr('src') || '';
      let coverUrl: string | undefined;
      if (rawCover && !rawCover.startsWith('data:')) {
        try {
          coverUrl = new URL(rawCover, originBase).toString();
        } catch {
          coverUrl = undefined;
        }
      }

      results.push({
        title,
        url: absUrl,
        coverUrl,
        sourceId: 'allnovelfull',
      });
    };

    const $conCards = $('.con');
    if ($conCards.length > 0) {
      $conCards.each((_, el) => parseCard($(el)));
    } else {
      $('.list-truyen .row').each((_, el) => parseCard($(el)));
    }

    return results.slice(0, 15);
  },

  async getChapters(novelUrl: string): Promise<NovelChapterMeta[]> {
    const detailRes = await fetchHtmlFromAllowedHost(novelUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!detailRes.ok || !detailRes.html) return [];

    const originBase = new URL(detailRes.finalUrl).origin;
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
        absUrl = new URL(trimmedHref, originBase).toString();
      } catch {
        return;
      }
      if (seenUrls.has(absUrl)) return;
      seenUrls.add(absUrl);

      const title = cleanParagraphText(rawTitle);
      if (!title) return;
      const idx = chapters.length + 1;
      chapters.push({
        id: `allnovelfull-ch-${idx}`,
        number: extractChapterNumber(title, idx),
        title,
        url: absUrl,
        sourceId: 'allnovelfull',
      });
    };

    if (novelId && /^\d+$/.test(novelId)) {
      const ajaxEndpoints = [
        `${originBase}/ajax-chapter-option?novelId=${novelId}`,
        `${originBase}/ajax/chapter-archive?novelId=${novelId}`,
      ];
      for (const endpoint of ajaxEndpoints) {
        try {
          const ajaxRes = await fetchHtmlFromAllowedHost(endpoint, ALLOWED_HOSTS, {
            referer: detailRes.finalUrl,
          });
          if (!ajaxRes.ok || !ajaxRes.html) continue;
          const $ajax = cheerio.load(ajaxRes.html);
          $ajax('option').each((_, el) => {
            pushChapter($ajax(el).attr('value'), $ajax(el).text());
          });
          if (chapters.length === 0) {
            $ajax('a').each((_, el) => {
              pushChapter($ajax(el).attr('href'), $ajax(el).attr('title') || $ajax(el).text());
            });
          }
          if (chapters.length > 0) break;
        } catch {
          // try next ajax endpoint
        }
      }
    }

    // Fallback to inline chapter list on the novel page
    if (chapters.length === 0) {
      $detail('ul.list-chapter li a').each((_, el) => {
        pushChapter($detail(el).attr('href'), $detail(el).attr('title') || $detail(el).text());
      });
    }

    return chapters.map((ch, idx) => ({
      ...ch,
      id: `allnovelfull-ch-${idx + 1}`,
      number: idx + 1,
    }));
  },

  async getChapterContent(chapterUrl: string): Promise<ScrapedNovelChapterBody> {
    const res = await fetchHtmlFromAllowedHost(chapterUrl, ALLOWED_HOSTS, {
      referer: `${BASE_URL}/`,
    });
    if (!res.ok || !res.html) {
      throw new Error(`AllNovelFull returned HTTP ${res.status}`);
    }

    const $ = cheerio.load(res.html);
    const title =
      cleanParagraphText($('.chapter-title').first().text()) ||
      cleanParagraphText($('h2').first().text()) ||
      cleanParagraphText($('h1').first().text()) ||
      'Chapter';

    const paragraphs = extractCleanParagraphs($, [
      '#chapter-content',
      '.chapter-c',
      '#chr-content',
    ]);

    if (paragraphs.length === 0) {
      throw new Error('AllNovelFull chapter body was empty.');
    }

    const stats = computeWordAndReadingStats(paragraphs);
    return {
      title,
      paragraphs,
      ...stats,
    };
  },
};
