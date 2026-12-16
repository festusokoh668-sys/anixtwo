import { resolveAnimeCast } from '../src/utils/animeCastResolver.ts';
import { resolveAnimeSeasons } from '../src/utils/animeSeasonsResolver.ts';
import { resolveLicensedStreamQuery } from '../src/utils/serverApiLogic.ts';
import { extractAnimeStream } from '../src/utils/streamExtractor.ts';

const STREAM_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
};

export function OPTIONS() {
  return new Response(null, { status: 204, headers: STREAM_CORS_HEADERS });
}

export async function GET(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'provider-status' || pathname.endsWith('/provider-status')) {
    return Response.json(
      {
        licensedStreamProviderConfigured: Boolean(process.env.LICENSED_STREAM_PROVIDER_URL),
      },
      { headers: STREAM_CORS_HEADERS }
    );
  }

  if (route === 'resolve' || pathname.endsWith('/resolve')) {
    const result = await resolveLicensedStreamQuery({
      animeId: searchParams.get('animeId') || undefined,
      slug: searchParams.get('slug') || undefined,
      anilistId: searchParams.get('anilistId') || undefined,
      season: searchParams.get('season') || undefined,
      episode: searchParams.get('episode') || undefined,
      audio: searchParams.get('audio') || undefined,
    });
    return Response.json(result.body, {
      status: result.status,
      headers: STREAM_CORS_HEADERS,
    });
  }

  if (route === 'download' || pathname.endsWith('/download')) {
    // Serverless environments without ffmpeg signal the client to assemble segments locally
    return Response.json(
      {
        error: 'Direct server remuxing is unavailable in serverless mode.',
        fallbackAvailable: true,
      },
      { status: 501, headers: { ...STREAM_CORS_HEADERS, 'Cache-Control': 'no-store' } }
    );
  }

  if (route === 'cast' || pathname.endsWith('/anime/cast')) {
    const result = await resolveAnimeCast({
      title: searchParams.get('title') || undefined,
      anilistId: searchParams.get('anilistId') || undefined,
    });
    return Response.json(result.body, {
      status: result.status,
      headers: {
        ...STREAM_CORS_HEADERS,
        'Cache-Control':
          result.status === 200
            ? 'public, max-age=1800, stale-while-revalidate=3600'
            : 'no-store',
      },
    });
  }

  if (route === 'seasons' || pathname.endsWith('/anime/seasons')) {
    const result = await resolveAnimeSeasons({
      title: searchParams.get('title') || undefined,
      anilistId: searchParams.get('anilistId') || undefined,
    });
    return Response.json(result.body, {
      status: result.status,
      headers: {
        ...STREAM_CORS_HEADERS,
        'Cache-Control':
          result.status === 200
            ? 'public, max-age=1800, stale-while-revalidate=3600'
            : 'no-store',
      },
    });
  }

  const result = await extractAnimeStream({
    title: searchParams.get('title') || undefined,
    anilistId: searchParams.get('anilistId') || undefined,
    season: searchParams.get('season') || undefined,
    episode: searchParams.get('episode') || undefined,
    provider: searchParams.get('provider') || undefined,
    exclude: searchParams.get('exclude') || undefined,
    audio: searchParams.get('audio') || undefined,
  });

  return Response.json(result.body, {
    status: result.status,
    headers: {
      ...STREAM_CORS_HEADERS,
      'Cache-Control':
        result.status === 200 ? 'public, max-age=180, stale-while-revalidate=300' : 'no-store',
    },
  });
}
