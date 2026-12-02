import { extractMangaChapters, extractMangaPages } from '../src/utils/mangaExtractor.ts';
import { buildMangaSpreadSvg } from '../src/utils/serverApiLogic.ts';

export async function GET(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'sample-page' || pathname.includes('/sample-page/')) {
    const svg = buildMangaSpreadSvg(
      searchParams.get('mangaSlug') || 'manga',
      Number(searchParams.get('chapterNum')) || 1,
      Number(searchParams.get('pageNum')) || 1
    );
    return new Response(svg, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  }

  if (route === 'pages' || pathname.endsWith('/pages')) {
    const result = await extractMangaPages({
      chapterId: searchParams.get('chapterId') || undefined,
      title: searchParams.get('title') || undefined,
      altTitle: searchParams.get('altTitle') || undefined,
      chapterNumber: searchParams.get('chapterNumber') || undefined,
      exclude: searchParams.get('exclude') || undefined,
    });

    return Response.json(result.body, {
      status: result.status,
      headers:
        result.status === 200
          ? { 'Cache-Control': 'public, max-age=900, stale-while-revalidate=1800' }
          : { 'Cache-Control': 'no-store' },
    });
  }

  const result = await extractMangaChapters({
    title: searchParams.get('title') || undefined,
    altTitle: searchParams.get('altTitle') || undefined,
    exclude: searchParams.get('exclude') || undefined,
  });

  return Response.json(result.body, {
    status: result.status,
    headers:
      result.status === 200
        ? { 'Cache-Control': 'public, max-age=600, stale-while-revalidate=1200' }
        : { 'Cache-Control': 'no-store' },
  });
}
