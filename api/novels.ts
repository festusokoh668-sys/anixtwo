import {
  fetchAniListNovelById,
  fetchAniListNovelsCatalog,
  fetchRelatedNovelsForMedia,
} from '../src/lib/novels/anilistNovels.ts';
import {
  listNovelSources,
  readScrapedNovelChapter,
  resolveNovelChapters,
} from '../src/lib/novels/providers/index.ts';

async function handleNovelsChapters(searchParams: URLSearchParams): Promise<Response> {
  const title = (searchParams.get('title') || '').trim().slice(0, 180);
  const sourceRaw = searchParams.get('source');
  const source = sourceRaw ? sourceRaw.trim().slice(0, 40) : undefined;
  const altTitlesRaw = (searchParams.get('altTitles') || '').slice(0, 600);
  const altTitles = altTitlesRaw
    ? altTitlesRaw
        .split('||')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 6)
    : [];

  if (!title) {
    return Response.json(
      {
        error: 'Missing required "title" query parameter.',
        availableSources: listNovelSources(),
        chapters: [],
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const result = await resolveNovelChapters({ title, altTitles, source });
    return Response.json(result, {
      status: 200,
      headers: {
        'Cache-Control':
          result.chapters.length > 0
            ? 'public, max-age=300, stale-while-revalidate=600'
            : 'no-store',
      },
    });
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : 'Unable to fetch chapters from external sources.',
        sourceUsed: null,
        sourceName: null,
        availableSources: listNovelSources(),
        novelTitleMatched: null,
        novelUrl: null,
        chapters: [],
        attemptedSources: [],
      },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

async function handleNovelsRead(searchParams: URLSearchParams): Promise<Response> {
  const url = (searchParams.get('url') || '').trim();
  const sourceRaw = searchParams.get('source');
  const source = sourceRaw ? sourceRaw.trim().slice(0, 40) : undefined;

  if (!url) {
    return Response.json(
      { error: 'Missing required "url" query parameter.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const chapter = await readScrapedNovelChapter({ url, source });
    return Response.json(
      {
        title: chapter.title,
        paragraphs: chapter.paragraphs,
        contentText: chapter.contentText,
        wordCount: chapter.wordCount,
        readingTimeMinutes: chapter.readingTimeMinutes,
        sourceUsed: chapter.sourceId,
        sourceName: chapter.sourceName,
        chapterUrl: chapter.chapterUrl,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'public, max-age=600, stale-while-revalidate=1200' },
      }
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Chapter currently unavailable from external sources';
    const isValidationError =
      /not permitted|invalid target url|blocked|unsupported|missing required|protocol|credentials/i.test(
        msg
      );
    return Response.json(
      {
        error: isValidationError
          ? msg
          : 'Chapter currently unavailable from external sources',
        availableSources: listNovelSources(),
      },
      {
        status: isValidationError ? 400 : 502,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }
}

async function handleNovelsCatalog(searchParams: URLSearchParams): Promise<Response> {
  const sources = listNovelSources();

  try {
    const idRaw = searchParams.get('id');
    const idParam = idRaw ? Number(idRaw) : undefined;
    if (idParam && Number.isInteger(idParam) && idParam > 0) {
      const novel = await fetchAniListNovelById(idParam);
      if (!novel) {
        return Response.json(
          { error: 'Novel not found on AniList.', sources },
          { status: 404, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return Response.json(
        { novel, sources },
        {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' },
        }
      );
    }

    const relatedAnilistRaw = searchParams.get('relatedToAnilistId');
    const relatedAnilistId = relatedAnilistRaw ? Number(relatedAnilistRaw) : undefined;
    const relatedTitle = (searchParams.get('relatedTitle') || '').trim();
    const relatedMediaType =
      (searchParams.get('mediaType') || 'ANIME').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME';

    if (
      (relatedAnilistId && Number.isInteger(relatedAnilistId) && relatedAnilistId > 0) ||
      relatedTitle
    ) {
      const novels = await fetchRelatedNovelsForMedia({
        anilistId:
          relatedAnilistId && Number.isInteger(relatedAnilistId) && relatedAnilistId > 0
            ? relatedAnilistId
            : undefined,
        title: relatedTitle || undefined,
        mediaType: relatedMediaType,
      });
      return Response.json(
        { novels, sources },
        {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' },
        }
      );
    }

    const pageParam = searchParams.get('page');
    const perPageParam = searchParams.get('perPage');
    const catalog = await fetchAniListNovelsCatalog({
      q: searchParams.get('q') || undefined,
      genre: searchParams.get('genre') || undefined,
      status: searchParams.get('status') || undefined,
      sort: searchParams.get('sort') || undefined,
      page: pageParam ? Number(pageParam) : 1,
      perPage: perPageParam ? Number(perPageParam) : 24,
    });

    return Response.json(
      { ...catalog, sources },
      {
        status: 200,
        headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' },
      }
    );
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : 'Unable to fetch novels metadata from AniList.',
        novels: [],
        sources,
      },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function GET(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'chapters' || pathname.endsWith('/chapters')) {
    return handleNovelsChapters(searchParams);
  }
  if (route === 'read' || pathname.endsWith('/read')) {
    return handleNovelsRead(searchParams);
  }
  return handleNovelsCatalog(searchParams);
}
