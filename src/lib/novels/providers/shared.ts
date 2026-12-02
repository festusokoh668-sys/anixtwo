import * as cheerio from 'cheerio';
import { assertSafeRemoteUrl } from '../../../utils/hlsProxyLogic.ts';

export const NOVEL_SCRAPER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const NOVEL_FETCH_TIMEOUT_MS = process.env.VERCEL === '1' ? 3_800 : 8_000;
const MAX_REDIRECT_HOPS = 4;

export function isBlockedHttpStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status === 503;
}

export function isHostAllowed(hostname: string, allowedHosts: string[]): boolean {
  const cleanHost = hostname.toLowerCase().replace(/\.$/, '');
  return allowedHosts.some((allowed) => {
    const cleanAllowed = allowed.toLowerCase().replace(/\.$/, '');
    return cleanHost === cleanAllowed || cleanHost.endsWith(`.${cleanAllowed}`);
  });
}

export async function assertAllowedNovelUrl(
  rawUrl: string,
  allowedHosts: string[]
): Promise<URL> {
  const parsed = await assertSafeRemoteUrl(rawUrl);
  if (!isHostAllowed(parsed.hostname, allowedHosts)) {
    throw new Error(`Host "${parsed.hostname}" is not permitted for this novel provider.`);
  }
  return parsed;
}

export async function fetchHtmlFromAllowedHost(
  rawUrl: string,
  allowedHosts: string[],
  init: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    referer?: string;
  } = {}
): Promise<{ status: number; ok: boolean; finalUrl: string; html: string }> {
  let currentUrl = (await assertAllowedNovelUrl(rawUrl, allowedHosts)).toString();
  const headers: Record<string, string> = {
    'User-Agent': NOVEL_SCRAPER_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    ...(init.referer ? { Referer: init.referer } : {}),
    ...(init.headers || {}),
  };

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const response = await fetch(currentUrl, {
      method: hop === 0 ? init.method || 'GET' : 'GET',
      headers,
      body: hop === 0 ? init.body : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(NOVEL_FETCH_TIMEOUT_MS),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return {
          status: response.status,
          ok: false,
          finalUrl: currentUrl,
          html: await response.text(),
        };
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = (await assertAllowedNovelUrl(nextUrl, allowedHosts)).toString();
      continue;
    }

    return {
      status: response.status,
      ok: response.ok,
      finalUrl: currentUrl,
      html: await response.text(),
    };
  }

  throw new Error('Too many redirects while fetching novel source.');
}

const WATERMARK_LINE_PATTERNS: RegExp[] = [
  /read\s+(?:latest|more|full)\s+chapters?\s+(?:at|on)\b/i,
  /\b(?:novelfire\.net|allnovelfull\.net|readnovelfull\.com|novelfull\.com|novels\.pl|wuxiaworld\.eu|novelbin|lightnovelpub|freewebnovel|boxnovel)\b/i,
  /if\s+you\s+find\s+any\s+errors?\s*\(broken\s+links/i,
  /please\s+let\s+us\s+know\s+so\s+we\s+can\s+fix\s+it/i,
  /you\s+can\s+use\s+(?:left|right)\s+arrow\s+keys/i,
  /support\s+us\s+by\s+disabling\s+adblock/i,
  /this\s+chapter\s+is\s+updated\s+by/i,
  /visit\s+.*?\s+for\s+(?:the\s+best|extra|latest)\s+chapters/i,
  /^[-_=*~•·\s]{3,}$/,
];

function isWatermarkOrNoiseParagraph(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.length === 1 && !/[a-zA-Z0-9]/.test(trimmed)) return true;
  return WATERMARK_LINE_PATTERNS.some((re) => re.test(trimmed));
}

export function cleanParagraphText(raw: string): string {
  return raw
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractCleanParagraphs(
  $: cheerio.CheerioAPI,
  containerSelectors: string[]
): string[] {
  let $container: cheerio.Cheerio<any> | null = null;
  for (const selector of containerSelectors) {
    const found = $(selector).first();
    if (found.length > 0) {
      $container = found.clone();
      break;
    }
  }
  if (!$container || $container.length === 0) return [];

  // Strip executable, embedded, ad, navigation, and hidden watermark elements
  $container
    .find(
      [
        'script',
        'style',
        'iframe',
        'noscript',
        'svg',
        'button',
        'form',
        'input',
        'select',
        'ins',
        '.ads',
        '.ads-holder',
        '.ads-middle',
        '.chapter-nav',
        '.unlock-buttons',
        '.report-btn',
        '[class*="ads-"]',
        '[class*="advert"]',
        '[id*="ads-"]',
        '[style*="display:none"]',
        '[style*="display: none"]',
        '[style*="opacity:0"]',
        '[style*="opacity: 0"]',
        '[hidden]',
      ].join(', ')
    )
    .remove();

  const paragraphs: string[] = [];

  const $pNodes = $container.find('p');
  if ($pNodes.length >= 2) {
    $pNodes.each((_, el) => {
      const cleaned = cleanParagraphText($(el).text());
      if (cleaned && !isWatermarkOrNoiseParagraph(cleaned)) {
        paragraphs.push(cleaned);
      }
    });
  }

  // Fallback for chapters structured with <br> or <div> text blocks instead of <p>
  if (paragraphs.length < 3) {
    $container.find('br').replaceWith('\n');
    const rawText = $container.text();
    const lines = rawText
      .split(/\r?\n+/)
      .map((line) => cleanParagraphText(line))
      .filter((line) => line.length > 0 && !isWatermarkOrNoiseParagraph(line));
    if (lines.length > paragraphs.length) {
      return lines;
    }
  }

  return paragraphs;
}

export function computeWordAndReadingStats(paragraphs: string[]): {
  contentText: string;
  wordCount: number;
  readingTimeMinutes: number;
} {
  const contentText = paragraphs.join('\n\n');
  const wordCount = paragraphs.reduce((sum, p) => {
    const words = p.trim().split(/\s+/).filter(Boolean).length;
    return sum + words;
  }, 0);
  const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / 220));
  return { contentText, wordCount, readingTimeMinutes };
}

export function extractChapterNumber(title: string, fallbackIndex: number): number {
  const patterns = [
    /(?:chapter|ch\.?)\s*(\d+(?:\.\d+)?)/i,
    /^(?:v(?:ol(?:ume)?)?\.?\s*\d+\s*[-:.]?\s*)?(?:c(?:h(?:apter)?)?\.?\s*)?(\d+(?:\.\d+)?)\b/i,
    /#(\d+(?:\.\d+)?)/,
  ];
  for (const pattern of patterns) {
    const match = title.match(pattern);
    if (match?.[1]) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num >= 0 && num < 50000) {
        return num;
      }
    }
  }
  return fallbackIndex;
}

export function normalizeComparableTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/\((?:light novel|web novel|novel|ln|wn)\)/gi, ' ')
    .replace(/['’`".,!?:/\\\-–—_()[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const KNOWN_NOVEL_SEARCH_ALIASES: Array<{ match: RegExp; queries: string[] }> = [
  {
    match: /solo\s*leveling|only\s*i\s*level\s*up|na\s*honjaman\s*rebereop/i,
    queries: ['Only I Level Up', 'I Alone Level-Up', 'Solo Leveling'],
  },
  {
    match: /mushoku\s*tensei|jobless\s*reincarnation/i,
    queries: ['Mushoku Tensei', 'Mushoku Tensei (WN)'],
  },
  {
    match: /classroom\s*of\s*the\s*elite|youkoso\s*jitsuryoku/i,
    queries: [
      'Classroom Of The Elite Year 1',
      'Classroom of the Elite',
      'Youkoso Jitsuryoku Shijou Shugi no Kyoushitsu e',
    ],
  },
  {
    match: /re\s*:?\s*zero|starting\s*life\s*in\s*another\s*world/i,
    queries: ['Re:Zero Kara Hajimeru Isekai Seikatsu', 'Re:Zero'],
  },
  {
    match: /reincarnated\s*as\s*a\s*slime|tensei\s*shitara\s*slime/i,
    queries: ['Tensei Shitara Slime Datta Ken', 'Tensei Shitara Slime Datta Ken (LN)'],
  },
  {
    match: /omniscient\s*reader/i,
    queries: ["Omniscient Reader's Viewpoint", 'Omniscient Reader'],
  },
  {
    match: /lord\s*of\s*(?:the\s*)?mysteries/i,
    queries: ['Lord of the Mysteries', 'Lord of Mysteries'],
  },
  {
    match: /beginning\s*after\s*the\s*end/i,
    queries: ['The Beginning After The End'],
  },
  {
    match: /shadow\s*slave/i,
    queries: ['Shadow Slave'],
  },
  {
    match: /sword\s*art\s*online/i,
    queries: ['Sword Art Online'],
  },
  {
    match: /overlord/i,
    queries: ['Overlord', 'Overlord (LN)'],
  },
  {
    match: /apothecary\s*diaries|kusuriya\s*no\s*hitorigoto/i,
    queries: ['Kusuriya no Hitorigoto', 'The Apothecary Diaries'],
  },
  {
    match: /86|eighty[\s-]*six/i,
    queries: ['86 - Eighty Six', 'Eighty Six'],
  },
  {
    match: /eminence\s*in\s*shadow|kage\s*no\s*jitsuryokusha/i,
    queries: ['The Eminence in Shadow', 'Kage no Jitsuryokusha', 'To Be a Power in the Shadows'],
  },
];

export function buildSearchTitleCandidates(title: string, altTitles: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const push = (val: string | undefined) => {
    const clean = String(val || '')
      .replace(/\((?:light novel|web novel|novel|ln|wn)\)/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || clean.length < 2) return;
    // Skip purely non-Latin Japanese/Korean/Chinese scripts for English scraper search
    if (!/[a-zA-Z0-9]/.test(clean)) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  };

  const combinedText = [title, ...altTitles].join(' ');
  for (const entry of KNOWN_NOVEL_SEARCH_ALIASES) {
    if (entry.match.test(combinedText)) {
      entry.queries.forEach(push);
    }
  }

  push(title);
  if (title.includes(':')) {
    push(title.split(':')[0]);
  }
  if (title.includes(' - ')) {
    push(title.split(' - ')[0]);
  }
  for (const alt of altTitles) {
    push(alt);
    if (alt.includes(':')) {
      push(alt.split(':')[0]);
    }
  }

  return out.slice(0, 6);
}

const FANFIC_PENALTY_RE =
  /\b(?:fanfic|fan-fic|system|harem|yandere|skeleton|beast race|digispirit|ragnarok|supreme|cheating|shoveling|rogue lord|apocalypse|multiverse|reincarnated as a|watches the|monarch of knowledge|life and strife)\b/i;

export function scoreNovelTitleMatch(queryTitles: string[], candidateTitle: string): number {
  const candNorm = normalizeComparableTitle(candidateTitle);
  if (!candNorm) return 0;

  let bestScore = 0;
  const candTokens = candNorm.split(' ').filter((t) => t.length > 1);
  const candHasColon = candidateTitle.includes(':');

  for (const q of queryTitles) {
    const qNorm = normalizeComparableTitle(q);
    if (!qNorm) continue;

    if (candNorm === qNorm) {
      return 100;
    }

    let score = 0;
    if (
      candNorm === `${qNorm} wn` ||
      candNorm === `${qNorm} ln` ||
      candNorm === `${qNorm} year 1`
    ) {
      score = 94;
    } else if (candNorm.startsWith(`${qNorm} `)) {
      const lenRatio = qNorm.length / candNorm.length;
      score = Math.round(62 + lenRatio * 28);
      // Extra penalty when candidate adds an unrelated ": Subtitle" that isn't in query
      if (candHasColon && !q.includes(':')) {
        score -= 22;
      }
    } else if (candNorm.includes(qNorm) || qNorm.includes(candNorm)) {
      const lenRatio = Math.min(candNorm.length, qNorm.length) / Math.max(candNorm.length, qNorm.length);
      score = Math.round(48 + lenRatio * 28);
      if (candHasColon && !q.includes(':') && !candNorm.startsWith(qNorm)) {
        score -= 26;
      }
    } else {
      const qTokens = qNorm.split(' ').filter((t) => t.length > 1);
      if (qTokens.length > 0 && candTokens.length > 0) {
        const candSet = new Set(candTokens);
        const matched = qTokens.filter((t) => candSet.has(t)).length;
        const recall = matched / qTokens.length;
        const precision = matched / candTokens.length;
        if (recall >= 0.5) {
          score = Math.round((recall * 0.65 + precision * 0.35) * 74);
        }
      }
    }

    // Penalize fanfictions/spinoffs unless the query itself contains those words
    if (score > 0 && FANFIC_PENALTY_RE.test(candidateTitle) && !FANFIC_PENALTY_RE.test(q)) {
      score -= 36;
    }

    if (score > bestScore) {
      bestScore = score;
    }
  }

  return Math.max(0, bestScore);
}
