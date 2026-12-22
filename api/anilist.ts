import {
  fetchAniListMediaById,
  fetchAniListRecommendations,
  searchAniListCatalog,
} from '../src/utils/serverApiLogic.ts';

const ANILIST_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
};

export function OPTIONS() {
  return new Response(null, { status: 204, headers: ANILIST_CORS_HEADERS });
}

export async function GET(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'recommendations' || pathname.endsWith('/recommendations')) {
    const result = await fetchAniListRecommendations({
      id: searchParams.get('id') || undefined,
      type: searchParams.get('type') || undefined,
    });
    return Response.json(result.body, {
      status: result.status,
      headers: {
        ...ANILIST_CORS_HEADERS,
        ...(result.status === 200
          ? { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' }
          : {}),
      },
    });
  }

  if (route === 'media' || pathname.endsWith('/media')) {
    const result = await fetchAniListMediaById({
      id: searchParams.get('id') || undefined,
      type: searchParams.get('type') || undefined,
    });
    return Response.json(result.body, {
      status: result.status,
      headers: {
        ...ANILIST_CORS_HEADERS,
        ...(result.status === 200
          ? { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' }
          : {}),
      },
    });
  }

  const result = await searchAniListCatalog({
    q: searchParams.get('q') || undefined,
    type: searchParams.get('type') || undefined,
    genre: searchParams.get('genre') || undefined,
    format: searchParams.get('format') || undefined,
    status: searchParams.get('status') || undefined,
    sort: searchParams.get('sort') || undefined,
    year: searchParams.get('year') || undefined,
    page: searchParams.get('page') || undefined,
    perPage: searchParams.get('perPage') || undefined,
    discover: searchParams.get('discover') || undefined,
  });

  return Response.json(result.body, {
    status: result.status,
    headers: {
      ...ANILIST_CORS_HEADERS,
      ...(result.status === 200
        ? { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' }
        : {}),
    },
  });
}
