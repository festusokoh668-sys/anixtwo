export const OG_SITE_NAME = 'Sora Two';
export const OG_DEFAULT_TITLE = 'Sora Two — Anime & Manga Streaming';
export const OG_DEFAULT_DESCRIPTION =
  'Stream anime, read manga, and explore novels on Sora Two.';
export const OG_IMAGE_PATH = '/og-image.png';
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const OG_IMAGE_ALT = 'Sora Two logo';

/**
 * Normalizes a host or URL string (such as APP_URL or VERCEL_PROJECT_PRODUCTION_URL)
 * into a clean HTTPS origin without a trailing slash.
 */
export function normalizeSiteOrigin(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

/**
 * Resolves the canonical origin during Vite build time from standard env vars
 * (APP_URL, SITE_URL, VITE_SITE_URL, VERCEL_PROJECT_PRODUCTION_URL, VERCEL_URL).
 */
export function resolveBuildSiteOrigin(
  env: Record<string, string | undefined>
): string {
  const candidates = [
    env.APP_URL,
    env.SITE_URL,
    env.VITE_SITE_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
    env.VERCEL_URL,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeSiteOrigin(candidate);
    if (normalized) return normalized;
  }
  return '';
}

/**
 * Resolves the absolute HTTPS origin from an incoming HTTP request's headers/URL.
 */
export function resolveRequestOrigin(params: {
  forwardedHost?: string | null;
  host?: string | null;
  forwardedProto?: string | null;
  requestUrl?: string | null;
  envOrigin?: string | null;
}): string {
  const rawHost = String(params.forwardedHost || params.host || '')
    .split(',')[0]
    .trim();
  const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : '';
  const rawProto = String(params.forwardedProto || 'https')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const safeProto = rawProto === 'http' && /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(safeHost)
    ? 'http'
    : 'https';

  if (safeHost) {
    return `${safeProto}://${safeHost}`;
  }

  const fromEnv = normalizeSiteOrigin(params.envOrigin);
  if (fromEnv) return fromEnv;

  if (params.requestUrl) {
    try {
      const parsed = new URL(params.requestUrl);
      return `${parsed.protocol}//${parsed.host}`;
    } catch {
      // fall through
    }
  }

  return '';
}

/**
 * Rewrites relative OpenGraph / Twitter / Schema image and URL tags in index.html
 * into absolute URLs required by WhatsApp, Facebook, LinkedIn, and X crawlers.
 */
export function injectAbsoluteOgMetadata(
  html: string,
  origin: string,
  pathname = '/'
): string {
  const cleanOrigin = normalizeSiteOrigin(origin);
  if (!cleanOrigin) return html;

  const safePath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const canonicalUrl = `${cleanOrigin}${safePath}`;
  const absoluteOgImage = `${cleanOrigin}${OG_IMAGE_PATH}`;

  let updated = html
    .replace(/content="\/og-image\.png"/g, `content="${absoluteOgImage}"`)
    .replace(/href="\/og-image\.png"/g, `href="${absoluteOgImage}"`)
    .replace(/"image":\s*"\/og-image\.png"/g, `"image": "${absoluteOgImage}"`)
    .replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/>/g,
      `<meta property="og:url" content="${canonicalUrl}" />`
    );

  if (/<link\s+rel="canonical"\s+href="[^"]*"\s*\/>/.test(updated)) {
    updated = updated.replace(
      /<link\s+rel="canonical"\s+href="[^"]*"\s*\/>/g,
      `<link rel="canonical" href="${canonicalUrl}" />`
    );
  } else {
    updated = updated.replace(
      /<meta\s+property="og:url"\s+content="[^"]*"\s*\/>/,
      (match) => `${match}\n    <link rel="canonical" href="${canonicalUrl}" />`
    );
  }

  return updated;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Generates a lightweight, crawler-optimized HTML document containing complete
 * absolute OpenGraph, WhatsApp, Twitter, and Schema.org preview tags.
 */
export function buildSocialPreviewHtml(params: {
  origin: string;
  pathname?: string;
  title?: string;
  description?: string;
}): string {
  const cleanOrigin = normalizeSiteOrigin(params.origin);
  const rawPath = String(params.pathname || '/').trim();
  const safePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const canonicalUrl = cleanOrigin ? `${cleanOrigin}${safePath}` : safePath;
  const imageUrl = cleanOrigin ? `${cleanOrigin}${OG_IMAGE_PATH}` : OG_IMAGE_PATH;
  const favicon32 = cleanOrigin ? `${cleanOrigin}/favicon-32x32.png` : '/favicon-32x32.png';
  const appleIcon = cleanOrigin ? `${cleanOrigin}/apple-touch-icon.png` : '/apple-touch-icon.png';

  const title = escapeHtmlAttr(params.title || OG_DEFAULT_TITLE);
  const description = escapeHtmlAttr(params.description || OG_DEFAULT_DESCRIPTION);
  const siteName = escapeHtmlAttr(OG_SITE_NAME);
  const safeCanonical = escapeHtmlAttr(canonicalUrl);
  const safeImage = escapeHtmlAttr(imageUrl);
  const safeAlt = escapeHtmlAttr(OG_IMAGE_ALT);

  return `<!doctype html>
<html lang="en" prefix="og: https://ogp.me/ns#">
  <head>
    <meta charset="UTF-8" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <meta name="theme-color" content="#2563EB" />
    <link rel="canonical" href="${safeCanonical}" />
    <link rel="icon" type="image/png" sizes="32x32" href="${escapeHtmlAttr(favicon32)}" />
    <link rel="apple-touch-icon" sizes="180x180" href="${escapeHtmlAttr(appleIcon)}" />
    <link rel="image_src" href="${safeImage}" />

    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="${siteName}" />
    <meta property="og:url" content="${safeCanonical}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:image" content="${safeImage}" />
    <meta property="og:image:url" content="${safeImage}" />
    <meta property="og:image:secure_url" content="${safeImage}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="${OG_IMAGE_WIDTH}" />
    <meta property="og:image:height" content="${OG_IMAGE_HEIGHT}" />
    <meta property="og:image:alt" content="${safeAlt}" />

    <meta itemprop="name" content="${title}" />
    <meta itemprop="description" content="${description}" />
    <meta itemprop="image" content="${safeImage}" />
    <link itemprop="thumbnailUrl" href="${safeImage}" />

    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${safeImage}" />
    <meta name="twitter:image:alt" content="${safeAlt}" />
  </head>
  <body>
    <span itemprop="thumbnail" itemscope itemtype="http://schema.org/ImageObject">
      <link itemprop="url" href="${safeImage}" />
    </span>
    <h1>${title}</h1>
    <p>${description}</p>
  </body>
</html>`;
}
