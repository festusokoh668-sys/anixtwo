import { GET as handleAnilistGet, OPTIONS as handleAnilistOptions } from '../../api/anilist.ts';
import {
  DELETE as handleAppDelete,
  GET as handleAppGet,
  OPTIONS as handleAppOptions,
  POST as handleAppPost,
} from '../../api/app.ts';
import { GET as handleMangaGet } from '../../api/manga.ts';
import { GET as handleNovelsGet } from '../../api/novels.ts';
import { GET as handleProxyGet, OPTIONS as handleProxyOptions } from '../../api/proxy.ts';
import { GET as handleStreamGet, OPTIONS as handleStreamOptions } from '../../api/stream.ts';
import { fetchAndProxyStream } from '../../src/utils/hlsProxyLogic.ts';
import { resolveLicensedStreamQuery } from '../../src/utils/serverApiLogic.ts';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept, Authorization',
};

const MAX_LAMBDA_BUFFERED_BYTES = 5 * 1024 * 1024;

async function handleNetlifyProxyGet(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const kindParam = searchParams.get('kind');
  const audioParam = (searchParams.get('audio') || '').toLowerCase();
  const result = await fetchAndProxyStream({
    url: searchParams.get('url') || undefined,
    referer: searchParams.get('referer') || undefined,
    userAgent: searchParams.get('ua') || request.headers.get('user-agent') || undefined,
    rangeHeader: searchParams.get('range') || request.headers.get('range') || undefined,
    kind: kindParam === 'image' ? 'image' : 'stream',
    preferredAudio: audioParam === 'dub' ? 'dub' : audioParam === 'sub' ? 'sub' : undefined,
    abortSignal: request.signal,
  });

  if (result.errorBody) {
    return Response.json(result.errorBody, {
      status: result.status,
      headers: result.headers,
    });
  }

  if (result.manifestBody !== undefined) {
    return new Response(result.manifestBody, {
      status: result.status,
      headers: result.headers,
    });
  }

  if (result.binaryBody !== undefined) {
    return new Response(Buffer.from(result.binaryBody), {
      status: result.status,
      headers: result.headers,
    });
  }

  if (result.upstreamResponse) {
    const contentLength = Number(result.headers['Content-Length'] || 0);
    if (!contentLength || contentLength <= MAX_LAMBDA_BUFFERED_BYTES) {
      const arrayBuf = await result.upstreamResponse.arrayBuffer();
      return new Response(Buffer.from(arrayBuf), {
        status: result.status,
        headers: result.headers,
      });
    }
    return new Response(result.upstreamResponse.body || null, {
      status: result.status,
      headers: result.headers,
    });
  }

  return Response.json(
    { error: 'Empty response from upstream media host.' },
    { status: 502, headers: CORS_HEADERS }
  );
}

function resolveNormalizedApiPath(request: Request): string {
  const url = new URL(request.url);
  const rawOriginal = (
    request.headers.get('x-nf-original-path') ||
    request.headers.get('x-forwarded-uri') ||
    url.pathname
  ).split('?')[0];
  return rawOriginal.replace(/^\/\.netlify\/functions\/api/, '/api');
}

export default async function handler(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const pathname = resolveNormalizedApiPath(request);
  const rewrittenUrl = new URL(pathname + url.search, url.origin).toString();
  const normalizedRequest =
    rewrittenUrl === request.url
      ? request
      : new Request(rewrittenUrl, {
          method: request.method,
          headers: request.headers,
          body: method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : request.body,
          // @ts-expect-error Node 22 RequestInit requires duplex when forwarding a stream body
          duplex: method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : 'half',
        });

  if (pathname === '/api/proxy' || pathname.startsWith('/api/proxy/')) {
    if (method === 'OPTIONS') return handleProxyOptions();
    return handleNetlifyProxyGet(normalizedRequest).catch(() =>
      handleProxyGet(normalizedRequest)
    );
  }

  if (
    pathname === '/api/stream' ||
    pathname.startsWith('/api/stream/') ||
    pathname.startsWith('/api/anime/')
  ) {
    if (method === 'OPTIONS') return handleStreamOptions();
    if (pathname.endsWith('/size')) {
      const sp = new URL(rewrittenUrl).searchParams;
      const resolved = await resolveLicensedStreamQuery({
        animeId: sp.get('animeId') || undefined,
        slug: sp.get('slug') || undefined,
        anilistId: sp.get('anilistId') || undefined,
        season: sp.get('season') || undefined,
        episode: sp.get('episode') || undefined,
        audio: sp.get('audio') || undefined,
      });
      return Response.json(
        { bytes: null, note: 'Size probing via client HLS manifest.', hasDirect: resolved.status === 200 },
        { status: 200, headers: { ...CORS_HEADERS, 'Cache-Control': 'no-store' } }
      );
    }
    return handleStreamGet(normalizedRequest);
  }

  if (pathname === '/api/anilist' || pathname.startsWith('/api/anilist/')) {
    if (method === 'OPTIONS') return handleAnilistOptions();
    return handleAnilistGet(normalizedRequest);
  }

  if (pathname === '/api/manga' || pathname.startsWith('/api/manga/')) {
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    return handleMangaGet(normalizedRequest);
  }

  if (pathname === '/api/novels' || pathname.startsWith('/api/novels/')) {
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    return handleNovelsGet(normalizedRequest);
  }

  if (method === 'OPTIONS') return handleAppOptions();
  if (method === 'DELETE') return handleAppDelete(normalizedRequest);
  if (method === 'POST') return handleAppPost(normalizedRequest);
  return handleAppGet(normalizedRequest);
}
