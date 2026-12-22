import dns from 'node:dns/promises';
import net from 'node:net';
import { isSubtitleContent, normalizeSubtitleToWebVtt } from './subtitleLogic';

const DEFAULT_BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_REDIRECT_HOPS = 5;
const UPSTREAM_FETCH_TIMEOUT_MS = 18_000;

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();

  // IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (clean.startsWith('::ffff:')) {
    const mapped = clean.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // link-local & cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && parts[2] === 0) return true; // IETF protocol
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true; // unspecified / loopback
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (
      clean.startsWith('fe8') ||
      clean.startsWith('fe9') ||
      clean.startsWith('fea') ||
      clean.startsWith('feb')
    ) {
      return true; // link-local fe80::/10
    }
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

const SAFE_DNS_CACHE_TTL_MS = 60_000;
const MAX_DNS_CACHE_ENTRIES = 256;
const safeDnsCache = new Map<string, { addresses: string[]; expiresAt: number }>();

const MANIFEST_CACHE_TTL_MS = 30_000;
const MAX_MANIFEST_CACHE_ENTRIES = 80;
const manifestProxyCache = new Map<string, { expiresAt: number; body: string }>();

function getCachedManifest(key: string): string | null {
  const entry = manifestProxyCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    manifestProxyCache.delete(key);
    return null;
  }
  manifestProxyCache.delete(key);
  manifestProxyCache.set(key, entry);
  return entry.body;
}

function setCachedManifest(key: string, body: string): void {
  if (!body || body.length > 512 * 1024) return;
  if (manifestProxyCache.has(key)) {
    manifestProxyCache.delete(key);
  }
  while (manifestProxyCache.size >= MAX_MANIFEST_CACHE_ENTRIES) {
    const oldest = manifestProxyCache.keys().next().value;
    if (oldest !== undefined) manifestProxyCache.delete(oldest);
    else break;
  }
  manifestProxyCache.set(key, { expiresAt: Date.now() + MANIFEST_CACHE_TTL_MS, body });
}

export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid target URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS protocols are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Embedded URL credentials are not permitted.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Blocked internal hostname.');
  }

  if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Blocked private or reserved IP address.');
    }
    return parsed;
  }

  const now = Date.now();
  const cached = safeDnsCache.get(hostname);
  if (cached && cached.expiresAt > now) {
    for (const address of cached.addresses) {
      if (isPrivateOrReservedIp(address)) {
        safeDnsCache.delete(hostname);
        throw new Error('Blocked private or internal DNS resolution target.');
      }
    }
    return parsed;
  }

  // Resolve DNS records to guard against domains pointing at private/metadata IPs
  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Unable to resolve target host.');
  }
  const addresses: string[] = [];
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Blocked private or internal DNS resolution target.');
    }
    addresses.push(record.address);
  }

  if (safeDnsCache.size >= MAX_DNS_CACHE_ENTRIES) {
    const oldestKey = safeDnsCache.keys().next().value;
    if (oldestKey) safeDnsCache.delete(oldestKey);
  }
  safeDnsCache.set(hostname, {
    addresses,
    expiresAt: now + SAFE_DNS_CACHE_TTL_MS,
  });

  return parsed;
}

export function sanitizeRefererUrl(rawReferer: string | undefined): string {
  if (!rawReferer) return '';
  try {
    const parsed = new URL(rawReferer.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid referer
  }
  return '';
}

export function buildProxyPath(
  targetUrl: string,
  referer?: string,
  preferredAudio?: 'sub' | 'dub'
): string {
  let base = `/api/proxy?url=${encodeURIComponent(targetUrl)}`;
  if (referer) {
    base += `&referer=${encodeURIComponent(referer)}`;
  }
  if (preferredAudio === 'sub' || preferredAudio === 'dub') {
    base += `&audio=${preferredAudio}`;
  }
  return base;
}

export function isM3u8Manifest(targetUrl: string, contentType: string, bodySample?: string): boolean {
  const lowerUrl = targetUrl.split('?')[0].toLowerCase();
  const lowerType = contentType.toLowerCase();
  if (
    lowerUrl.endsWith('.m3u8') ||
    lowerUrl.endsWith('.m3u') ||
    lowerType.includes('mpegurl') ||
    lowerType.includes('apple.mpegurl')
  ) {
    return true;
  }
  if (bodySample && bodySample.trimStart().startsWith('#EXTM3U')) {
    return true;
  }
  return false;
}

export function inferContentType(targetUrl: string, upstreamContentType: string): string {
  const cleanUrl = targetUrl.split('?')[0].toLowerCase();
  if (cleanUrl.endsWith('.m3u8') || cleanUrl.endsWith('.m3u')) {
    return 'application/vnd.apple.mpegurl; charset=utf-8';
  }
  if (cleanUrl.endsWith('.ts')) return 'video/mp2t';
  if (cleanUrl.endsWith('.m4s') || cleanUrl.endsWith('.mp4')) return 'video/mp4';
  if (cleanUrl.endsWith('.vtt')) return 'text/vtt; charset=utf-8';
  if (cleanUrl.endsWith('.srt')) return 'text/vtt; charset=utf-8';
  if (cleanUrl.endsWith('.key')) return 'application/octet-stream';
  if (cleanUrl.endsWith('.aac')) return 'audio/aac';
  if (cleanUrl.endsWith('.webm')) return 'video/webm';
  // Disguised HLS segments (.jpg, .html, .js, .css, .png, .webp, .txt, .ico) must be served as raw binary
  if (/\.(jpg|jpeg|png|webp|gif|bmp|avif|ico|html|htm|js|css|txt|bin|dat)$/.test(cleanUrl)) {
    return 'application/octet-stream';
  }
  return upstreamContentType || 'application/octet-stream';
}

function matchesAudioTrackPreference(line: string, preferredAudio: 'sub' | 'dub'): boolean {
  if (preferredAudio === 'dub') {
    return (
      /LANGUAGE="(?:en|eng|en-[a-z]+)"/i.test(line) ||
      /NAME="[^"]*(?:english|\beng\b|\bdub\b)[^"]*"/i.test(line) ||
      /URI="[^"]*\/audio\/(?:en|eng|english)\//i.test(line)
    );
  }
  return (
    /LANGUAGE="(?:ja|jpn|jap|ja-[a-z]+)"/i.test(line) ||
    /NAME="[^"]*(?:japanese|\bjpn\b|\bjap\b|original)[^"]*"/i.test(line) ||
    /URI="[^"]*\/audio\/(?:ja|jpn|japanese)\//i.test(line)
  );
}

function extractAudioGroupId(line: string): string {
  return line.match(/GROUP-ID="([^"]+)"/i)?.[1] || '__default__';
}

function setAudioLineDefaultFlags(line: string, isDefault: boolean): string {
  const flag = isDefault ? 'YES' : 'NO';
  let updated = line;
  if (/\bDEFAULT=(?:YES|NO)/i.test(updated)) {
    updated = updated.replace(/\bDEFAULT=(?:YES|NO)/gi, `DEFAULT=${flag}`);
  } else {
    updated += `,DEFAULT=${flag}`;
  }
  if (/\bAUTOSELECT=(?:YES|NO)/i.test(updated)) {
    updated = updated.replace(/\bAUTOSELECT=(?:YES|NO)/gi, `AUTOSELECT=${flag}`);
  } else {
    updated += `,AUTOSELECT=${flag}`;
  }
  return updated;
}

export function rewriteM3u8Manifest(
  manifestText: string,
  manifestBaseUrl: string,
  referer?: string,
  preferredAudio?: 'sub' | 'dub'
): string {
  const lines = manifestText.split(/\r?\n/);

  // Track which AUDIO GROUP-IDs have an explicit match for preferredAudio so we can isolate ONLY the requested language
  const matchedGroups = new Set<string>();
  if (preferredAudio) {
    for (const l of lines) {
      const t = l.trim();
      if (
        t.startsWith('#EXT-X-MEDIA:') &&
        t.includes('TYPE=AUDIO') &&
        matchesAudioTrackPreference(t, preferredAudio)
      ) {
        matchedGroups.add(extractAudioGroupId(t));
      }
    }
  }

  const toProxied = (rawUri: string): string => {
    const trimmed = rawUri.trim();
    if (!trimmed) return trimmed;
    try {
      const resolved = new URL(trimmed, manifestBaseUrl).toString();
      return buildProxyPath(resolved, referer, preferredAudio);
    } catch {
      return trimmed;
    }
  };

  const outputLines: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      outputLines.push(line);
      continue;
    }

    // Rewrite URI="..." inside tags such as #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, #EXT-X-I-FRAME-STREAM-INF
    if (trimmed.startsWith('#')) {
      let processedLine = line;
      if (
        preferredAudio &&
        trimmed.startsWith('#EXT-X-MEDIA:') &&
        trimmed.includes('TYPE=AUDIO')
      ) {
        const groupId = extractAudioGroupId(trimmed);
        if (matchedGroups.has(groupId)) {
          const isTarget = matchesAudioTrackPreference(trimmed, preferredAudio);
          if (!isTarget) {
            // Strip non-matching audio tracks from the rewritten master manifest so neither hls.js nor native mobile <video> can pick Japanese when Dub is chosen (or vice versa)
            continue;
          }
          processedLine = setAudioLineDefaultFlags(processedLine, true);
        }
      }
      if (!processedLine.includes('URI=')) {
        outputLines.push(processedLine);
        continue;
      }
      outputLines.push(
        processedLine.replace(/URI="([^"]+)"/g, (_match, uriValue: string) => {
          return `URI="${toProxied(uriValue)}"`;
        })
      );
      continue;
    }

    // Segment or nested playlist URL (relative or absolute)
    outputLines.push(toProxied(trimmed));
  }

  return outputLines.join('\n');
}

export interface ProxyFetchResult {
  status: number;
  headers: Record<string, string>;
  manifestBody?: string;
  binaryBody?: Uint8Array;
  errorBody?: { error: string };
  upstreamResponse?: Response;
}

const KNOWN_NON_MANIFEST_EXT_RE =
  /\.(ts|m4s|mp4|webm|aac|mp3|vtt|srt|key|jpg|jpeg|png|webp|gif|bmp|avif|html|htm|js|css|txt|bin|dat|woff2?|ico)$/;

function startsWithExtM3uBytes(bytes: Uint8Array): boolean {
  let i = 0;
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0d || bytes[i] === 0x0a)
  ) {
    i += 1;
  }
  // ASCII "#EXTM3U" = [0x23, 0x45, 0x58, 0x54, 0x4d, 0x33, 0x55]
  return (
    i + 7 <= bytes.length &&
    bytes[i] === 0x23 &&
    bytes[i + 1] === 0x45 &&
    bytes[i + 2] === 0x58 &&
    bytes[i + 3] === 0x54 &&
    bytes[i + 4] === 0x4d &&
    bytes[i + 5] === 0x33 &&
    bytes[i + 6] === 0x55
  );
}

const SAFE_RASTER_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

export function resolveSafeImageContentType(targetUrl: string, upstreamContentType: string): string | null {
  const normalized = upstreamContentType.split(';')[0].trim().toLowerCase();
  if (normalized === 'image/jpg') return 'image/jpeg';
  if (SAFE_RASTER_IMAGE_TYPES.has(normalized)) return normalized;

  // Reject explicit non-raster / active content types like image/svg+xml or text/html
  if (normalized && normalized !== 'application/octet-stream' && normalized !== 'binary/octet-stream') {
    return null;
  }

  const cleanUrl = targetUrl.split('?')[0].toLowerCase();
  if (cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg')) return 'image/jpeg';
  if (cleanUrl.endsWith('.png')) return 'image/png';
  if (cleanUrl.endsWith('.webp')) return 'image/webp';
  if (cleanUrl.endsWith('.gif')) return 'image/gif';
  if (cleanUrl.endsWith('.avif')) return 'image/avif';
  return null;
}

function createUpstreamFetchSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('Upstream request timed out.'));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export async function fetchAndProxyStream(params: {
  url?: string;
  referer?: string;
  userAgent?: string;
  rangeHeader?: string;
  kind?: 'stream' | 'image';
  preferredAudio?: 'sub' | 'dub';
  abortSignal?: AbortSignal;
}): Promise<ProxyFetchResult> {
  if (params.abortSignal?.aborted) {
    return {
      status: 499,
      headers: { 'Access-Control-Allow-Origin': '*' },
      errorBody: { error: 'Client aborted request.' },
    };
  }
  const rawUrl = String(params.url || '').trim();
  if (!rawUrl) {
    return {
      status: 400,
      headers: { 'Access-Control-Allow-Origin': '*' },
      errorBody: { error: 'Missing required "url" query parameter.' },
    };
  }

  const referer = sanitizeRefererUrl(params.referer);
  const userAgent =
    String(params.userAgent || '').trim().slice(0, 300) || DEFAULT_BROWSER_USER_AGENT;

  let currentUrl: URL;
  try {
    currentUrl = await assertSafeRemoteUrl(rawUrl);
  } catch (err) {
    return {
      status: 400,
      headers: { 'Access-Control-Allow-Origin': '*' },
      errorBody: { error: err instanceof Error ? err.message : 'Invalid target URL.' },
    };
  }

  const manifestCacheKey =
    params.kind !== 'image' && !params.rangeHeader
      ? `${currentUrl.toString()}::ref=${referer}::audio=${params.preferredAudio || ''}`
      : '';
  if (manifestCacheKey) {
    const cachedManifest = getCachedManifest(manifestCacheKey);
    if (cachedManifest) {
      return {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
          'Cache-Control': 'private, max-age=30',
        },
        manifestBody: cachedManifest,
      };
    }
  }

  const requestHeaders: Record<string, string> = {
    'User-Agent': userAgent,
    Accept: params.kind === 'image' ? 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' : '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
  };

  if (referer) {
    requestHeaders.Referer = referer;
    try {
      requestHeaders.Origin = new URL(referer).origin;
    } catch {
      // ignore
    }
  }

  if (params.rangeHeader && params.kind !== 'image') {
    requestHeaders.Range = params.rangeHeader;
  }

  let response: Response | null = null;
  let finalUrl = currentUrl.toString();

  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      if (params.abortSignal?.aborted) {
        return {
          status: 499,
          headers: { 'Access-Control-Allow-Origin': '*' },
          errorBody: { error: 'Client aborted request.' },
        };
      }
      const fetchSig = createUpstreamFetchSignal(UPSTREAM_FETCH_TIMEOUT_MS, params.abortSignal);
      let res: Response;
      try {
        res = await fetch(finalUrl, {
          method: 'GET',
          headers: requestHeaders,
          redirect: 'manual',
          signal: fetchSig.signal,
        });
      } finally {
        fetchSig.cleanup();
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          response = res;
          break;
        }
        const nextUrl = new URL(location, finalUrl).toString();
        const validatedNext = await assertSafeRemoteUrl(nextUrl);
        finalUrl = validatedNext.toString();
        continue;
      }

      response = res;
      break;
    }
  } catch (err) {
    if (params.abortSignal?.aborted) {
      return {
        status: 499,
        headers: { 'Access-Control-Allow-Origin': '*' },
        errorBody: { error: 'Client aborted request.' },
      };
    }
    return {
      status: 502,
      headers: { 'Access-Control-Allow-Origin': '*' },
      errorBody: {
        error: err instanceof Error ? err.message : 'Failed to fetch upstream resource.',
      },
    };
  }

  if (!response) {
    return {
      status: 502,
      headers: { 'Access-Control-Allow-Origin': '*' },
      errorBody: { error: 'Too many upstream redirects.' },
    };
  }

  if (!response.ok && response.status !== 206) {
    return {
      status: response.status,
      headers: { 'Access-Control-Allow-Origin': '*' },
      errorBody: { error: `Upstream media host returned HTTP ${response.status}.` },
    };
  }

  const upstreamContentType = response.headers.get('content-type') || '';

  // Safe raster image proxy mode for manga pages (blocks SVG/HTML while preserving native image Content-Type)
  if (params.kind === 'image') {
    const safeImageType = resolveSafeImageContentType(finalUrl, upstreamContentType);
    if (!safeImageType) {
      return {
        status: 415,
        headers: { 'Access-Control-Allow-Origin': '*' },
        errorBody: { error: 'Upstream response is not a supported raster image.' },
      };
    }

    const imgHeaders: Record<string, string> = {
      'Content-Type': safeImageType,
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400',
    };
    const contentLength = response.headers.get('content-length');
    if (contentLength) imgHeaders['Content-Length'] = contentLength;

    return {
      status: response.status,
      headers: imgHeaders,
      upstreamResponse: response,
    };
  }

  const cleanPath = finalUrl.split('?')[0].toLowerCase();
  const lowerUpstreamType = upstreamContentType.toLowerCase();
  const urlIndicatesManifest =
    cleanPath.endsWith('.m3u8') ||
    cleanPath.endsWith('.m3u') ||
    lowerUpstreamType.includes('mpegurl');

  if (urlIndicatesManifest) {
    const manifestText = await response.text();
    const rewritten = rewriteM3u8Manifest(
      manifestText,
      finalUrl,
      referer || undefined,
      params.preferredAudio
    );
    if (manifestCacheKey) {
      setCachedManifest(manifestCacheKey, rewritten);
    }
    return {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
        'Cache-Control': 'private, max-age=30',
      },
      manifestBody: rewritten,
    };
  }

  const urlIndicatesSubtitle =
    cleanPath.endsWith('.vtt') ||
    cleanPath.endsWith('.srt') ||
    lowerUpstreamType.includes('text/vtt') ||
    lowerUpstreamType.includes('subrip') ||
    lowerUpstreamType.includes('application/x-subrip');

  if (urlIndicatesSubtitle && response.status !== 206 && !params.rangeHeader) {
    const rawSubText = await response.text();
    const normalizedVtt = normalizeSubtitleToWebVtt(rawSubText);
    return {
      status: 200,
      headers: {
        'Content-Type': 'text/vtt; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
        'Cache-Control': 'public, max-age=300',
      },
      manifestBody: normalizedVtt,
    };
  }

  // Inspect extensionless or non-media responses (including Transfer-Encoding: chunked where content-length is 0)
  // via raw leading bytes so disguised #EXTM3U manifests and subtitles are rewritten without buffering large binary files.
  const contentLengthHeader = Number(response.headers.get('content-length') || 0);
  const isPartialRangeResponse = response.status === 206 || Boolean(params.rangeHeader);
  const explicitlyVideoOrAudio =
    lowerUpstreamType.startsWith('video/') || lowerUpstreamType.startsWith('audio/');
  const mightBeDisguisedManifest =
    !isPartialRangeResponse &&
    !KNOWN_NON_MANIFEST_EXT_RE.test(cleanPath) &&
    !explicitlyVideoOrAudio &&
    (contentLengthHeader === 0 || contentLengthHeader < 1024 * 1024);

  if (mightBeDisguisedManifest) {
    const MAX_MANIFEST_BYTES = 1536 * 1024;
    if (!response.body) {
      const rawBytes = new Uint8Array(await response.arrayBuffer());
      if (startsWithExtM3uBytes(rawBytes)) {
        const textCandidate = new TextDecoder('utf-8').decode(rawBytes);
        const rewritten = rewriteM3u8Manifest(
          textCandidate,
          finalUrl,
          referer || undefined,
          params.preferredAudio
        );
        return {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
            'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
            'Cache-Control': 'private, max-age=30',
          },
          manifestBody: rewritten,
        };
      }
      if (
        !lowerUpstreamType ||
        lowerUpstreamType.startsWith('text/') ||
        lowerUpstreamType === 'application/octet-stream'
      ) {
        const textCandidate = new TextDecoder('utf-8').decode(rawBytes);
        if (isSubtitleContent(textCandidate)) {
          return {
            status: 200,
            headers: {
              'Content-Type': 'text/vtt; charset=utf-8',
              'X-Content-Type-Options': 'nosniff',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
              'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
              'Cache-Control': 'public, max-age=300',
            },
            manifestBody: normalizeSubtitleToWebVtt(textCandidate),
          };
        }
      }
      return {
        status: response.status,
        headers: {
          'Content-Type': inferContentType(finalUrl, upstreamContentType),
          'X-Content-Type-Options': 'nosniff',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
          'Cache-Control': 'public, max-age=300',
        },
        binaryBody: rawBytes,
      };
    }

    const reader = response.body.getReader();
    const headChunks: Uint8Array[] = [];
    let headTotal = 0;
    let streamDone = false;

    while (headTotal < 128) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (value && value.byteLength > 0) {
        headChunks.push(value);
        headTotal += value.byteLength;
      }
    }

    const headBytes = new Uint8Array(headTotal);
    let headOffset = 0;
    for (const chunk of headChunks) {
      headBytes.set(chunk, headOffset);
      headOffset += chunk.byteLength;
    }

    if (startsWithExtM3uBytes(headBytes)) {
      const allChunks: Uint8Array[] = [headBytes];
      let totalBytes = headBytes.byteLength;
      while (!streamDone && totalBytes < MAX_MANIFEST_BYTES) {
        const { done, value } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
        if (value && value.byteLength > 0) {
          allChunks.push(value);
          totalBytes += value.byteLength;
        }
      }
      if (!streamDone) {
        await reader.cancel().catch(() => {});
      }
      const fullBytes = new Uint8Array(totalBytes);
      let fullOffset = 0;
      for (const chunk of allChunks) {
        fullBytes.set(chunk, fullOffset);
        fullOffset += chunk.byteLength;
      }
      const textCandidate = new TextDecoder('utf-8').decode(fullBytes);
      const rewritten = rewriteM3u8Manifest(
        textCandidate,
        finalUrl,
        referer || undefined,
        params.preferredAudio
      );
      return {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
          'Cache-Control': 'private, max-age=30',
        },
        manifestBody: rewritten,
      };
    }

    if (streamDone) {
      if (
        !lowerUpstreamType ||
        lowerUpstreamType.startsWith('text/') ||
        lowerUpstreamType === 'application/octet-stream'
      ) {
        const textCandidate = new TextDecoder('utf-8').decode(headBytes);
        if (isSubtitleContent(textCandidate)) {
          return {
            status: 200,
            headers: {
              'Content-Type': 'text/vtt; charset=utf-8',
              'X-Content-Type-Options': 'nosniff',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
              'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
              'Cache-Control': 'public, max-age=300',
            },
            manifestBody: normalizeSubtitleToWebVtt(textCandidate),
          };
        }
      }
      return {
        status: response.status,
        headers: {
          'Content-Type': inferContentType(finalUrl, upstreamContentType),
          'X-Content-Type-Options': 'nosniff',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
          'Cache-Control': 'public, max-age=300',
        },
        binaryBody: headBytes,
      };
    }

    let headSent = false;
    const replayStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!headSent) {
          headSent = true;
          if (headBytes.byteLength > 0) {
            controller.enqueue(headBytes);
            return;
          }
        }
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value && value.byteLength > 0) {
          controller.enqueue(value);
        }
      },
      cancel() {
        return reader.cancel().catch(() => {});
      },
    });

    const passthroughHeaders: Record<string, string> = {
      'Content-Type': inferContentType(finalUrl, upstreamContentType),
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
      'Cache-Control': 'public, max-age=300',
    };
    const contentLength = response.headers.get('content-length');
    if (contentLength) passthroughHeaders['Content-Length'] = contentLength;
    const acceptRanges = response.headers.get('accept-ranges');
    if (acceptRanges) passthroughHeaders['Accept-Ranges'] = acceptRanges;

    return {
      status: response.status,
      headers: passthroughHeaders,
      upstreamResponse: new Response(replayStream, { status: response.status }),
    };
  }

  const outHeaders: Record<string, string> = {
    'Content-Type': inferContentType(finalUrl, upstreamContentType),
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    'Cache-Control': 'public, max-age=300',
  };

  const contentLength = response.headers.get('content-length');
  if (contentLength) outHeaders['Content-Length'] = contentLength;
  const contentRange = response.headers.get('content-range');
  if (contentRange) outHeaders['Content-Range'] = contentRange;
  const acceptRanges = response.headers.get('accept-ranges');
  if (acceptRanges) outHeaders['Accept-Ranges'] = acceptRanges;

  return {
    status: response.status,
    headers: outHeaders,
    upstreamResponse: response,
  };
}
