import type { AiringStatus, Anime, AnimeType, Episode, EpisodeStreamSources } from '../types/anime';
import type { Manga, MangaChapter, MangaDemographic, MangaPublicationStatus } from '../types/manga';

export interface AniListRelationEdge {
  relationType?: string;
  node?: {
    id: number;
    type: 'ANIME' | 'MANGA';
    countryOfOrigin?: string;
    title?: {
      english?: string;
      romaji?: string;
      native?: string;
    };
  };
}

export interface AniListMediaResult {
  id: number;
  type: 'ANIME' | 'MANGA';
  format?: string;
  countryOfOrigin?: string;
  title: {
    english?: string;
    romaji?: string;
    native?: string;
  };
  coverImage?: {
    extraLarge?: string;
    large?: string;
  };
  bannerImage?: string;
  trailer?: {
    id?: string;
    site?: string;
  } | null;
  description?: string;
  genres?: string[];
  seasonYear?: number;
  startDate?: { year?: number; month?: number; day?: number };
  episodes?: number;
  nextAiringEpisode?: { episode?: number | null } | null;
  chapters?: number;
  duration?: number;
  averageScore?: number;
  popularity?: number;
  status?: string;
  studios?: { nodes?: Array<{ name: string }> };
  staff?: {
    edges?: Array<{
      role?: string;
      node?: { name?: { full?: string } };
    }>;
  };
  relations?: {
    edges?: AniListRelationEdge[];
  };
}

export function parseAniListRouteId(slugOrId: string): number | null {
  const match = slugOrId.trim().match(/^anilist-(\d+)$/i);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function stripHtmlTags(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&hellip;/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function mapAniListStatusToAnime(status?: string): AiringStatus {
  switch ((status || '').toUpperCase()) {
    case 'RELEASING':
      return 'Currently Airing';
    case 'NOT_YET_RELEASED':
      return 'Upcoming';
    case 'FINISHED':
    case 'CANCELLED':
    default:
      return 'Finished Airing';
  }
}

export function mapAniListFormatToAnimeType(format?: string): AnimeType {
  const f = (format || '').toUpperCase();
  if (f === 'MOVIE') return 'Movie';
  if (f === 'OVA' || f === 'ONA' || f === 'SPECIAL') return 'OVA';
  return 'TV Series';
}

export function mapAniListStatusToManga(status?: string): MangaPublicationStatus {
  switch ((status || '').toUpperCase()) {
    case 'RELEASING':
      return 'Ongoing';
    case 'HIATUS':
      return 'Hiatus';
    case 'FINISHED':
    case 'CANCELLED':
    default:
      return 'Completed';
  }
}

export function extractLinkedSlugFromRelations(
  relations: AniListMediaResult['relations'],
  targetType: 'ANIME' | 'MANGA'
): string | undefined {
  const edges = relations?.edges || [];
  const candidates = edges.filter(
    (e) =>
      e.node?.type === targetType &&
      (!e.node.countryOfOrigin || e.node.countryOfOrigin === 'JP')
  );
  if (candidates.length === 0) return undefined;

  const priority = ['SOURCE', 'ADAPTATION', 'PREQUEL', 'SEQUEL'];
  candidates.sort((a, b) => {
    const aIdx = priority.indexOf(a.relationType || '');
    const bIdx = priority.indexOf(b.relationType || '');
    const aScore = aIdx === -1 ? 99 : aIdx;
    const bScore = bIdx === -1 ? 99 : bIdx;
    return aScore - bScore;
  });

  const bestId = candidates[0]?.node?.id;
  return bestId ? `anilist-${bestId}` : undefined;
}

export function createUnavailableSources(note?: string): EpisodeStreamSources {
  return {
    sourceType: 'unavailable',
    url1080p: '',
    url720p: '',
    url480p: '',
    embedUrl: '',
    dubUrl1080p: '',
    dubUrl720p: '',
    dubUrl480p: '',
    dubEmbedUrl: '',
    licenseNote:
      note ||
      'Official AniList metadata loaded. Attach an authorized stream source in Admin or configure LICENSED_STREAM_PROVIDER_URL to stream.',
  };
}

export function mapAniListMediaToAnime(media: AniListMediaResult): Anime {
  const title = media.title.english || media.title.romaji || media.title.native || 'Untitled Anime';
  const alternativeTitle =
    media.title.romaji && media.title.romaji !== title
      ? media.title.romaji
      : media.title.native || '';
  const posterImage = media.coverImage?.extraLarge || media.coverImage?.large || '';
  const coverImage = media.bannerImage || posterImage;
  const releaseYear = media.startDate?.year || media.seasonYear || 2024;
  const animeType = mapAniListFormatToAnimeType(media.format);
  const airingStatus = mapAniListStatusToAnime(media.status);
  const studio = media.studios?.nodes?.[0]?.name || 'Japanese Animation Studio';
  const directorEdge = media.staff?.edges?.find((e) =>
    (e.role || '').toLowerCase().includes('director')
  );
  const director = directorEdge?.node?.name?.full || 'Production Committee';
  const nextAiredCount =
    media.nextAiringEpisode?.episode && media.nextAiringEpisode.episode > 1
      ? media.nextAiringEpisode.episode - 1
      : 0;
  const episodeTotal =
    media.episodes && media.episodes > 0
      ? media.episodes
      : nextAiredCount > 0
      ? nextAiredCount
      : animeType === 'Movie'
      ? 1
      : 12;
  const displayedCount = animeType === 'Movie' ? 1 : Math.min(episodeTotal, 2500);
  const durationSeconds = (media.duration && media.duration > 0 ? media.duration : 24) * 60;
  const id = `anilist-${media.id}`;

  const episodes: Episode[] = Array.from({ length: displayedCount }, (_, idx) => {
    const epNum = idx + 1;
    return {
      id: `${id}-s1e${epNum}`,
      seasonNumber: 1,
      episodeNumber: epNum,
      title: animeType === 'Movie' ? `${title} (Feature Film)` : `Episode ${epNum}`,
      description:
        animeType === 'Movie'
          ? `Feature presentation entry for ${title}.`
          : `Episode ${epNum} entry for ${title} (${releaseYear}).`,
      durationSeconds,
      thumbnail: coverImage || posterImage,
      airedDate: `${releaseYear}`,
      sources: createUnavailableSources(
        `No authorized playback stream is currently attached for ${title} Ep. ${epNum}. Configure LICENSED_STREAM_PROVIDER_URL or attach a licensed source in Admin.`
      ),
      subtitles: [],
    };
  });

  const rating = media.averageScore ? Number((media.averageScore / 10).toFixed(1)) : 8.0;
  const popularityScore = media.popularity
    ? Math.min(99, Math.max(55, Math.round(Math.log10(media.popularity + 10) * 18)))
    : 80;

  return {
    id,
    slug: id,
    anilistId: media.id,
    trailerYoutubeId:
      media.trailer?.site?.toLowerCase() === 'youtube' &&
      typeof media.trailer.id === 'string' &&
      /^[a-zA-Z0-9_-]{11}$/.test(media.trailer.id.trim())
        ? media.trailer.id.trim()
        : undefined,
    title,
    alternativeTitle,
    synopsis:
      stripHtmlTags(media.description) ||
      `Official Japanese anime entry from AniList (${releaseYear}).`,
    genres: media.genres && media.genres.length > 0 ? media.genres : ['Action', 'Anime'],
    releaseYear,
    studio,
    director,
    communityRating: rating,
    ratingCount: Math.max(120, Math.round((media.popularity || 5000) / 120)),
    popularityScore,
    totalSeasons: 1,
    episodeCount: episodeTotal,
    type: animeType,
    airingStatus,
    contentRating: 'TV-14',
    posterImage,
    coverImage,
    fallbackPosterImage: media.coverImage?.large || posterImage,
    fallbackCoverImage: posterImage,
    linkedMangaSlug: extractLinkedSlugFromRelations(media.relations, 'MANGA'),
    collections: airingStatus === 'Currently Airing' ? ['popular', 'airing'] : ['popular'],
    seasons: [
      {
        seasonNumber: 1,
        title: animeType === 'Movie' ? 'Feature Film' : 'Season 1',
        episodes,
      },
    ],
    similarIds: [],
    hasSub: true,
    hasDub: false,
    isHD: false,
    isTrending: airingStatus === 'Currently Airing',
    isNewRelease: releaseYear >= 2025,
    watchCount: media.popularity || 10000,
  };
}

export function mapAniListMediaToManga(media: AniListMediaResult): Manga {
  const title = media.title.english || media.title.romaji || media.title.native || 'Untitled Manga';
  const alternativeTitle =
    media.title.romaji && media.title.romaji !== title
      ? media.title.romaji
      : media.title.native || '';
  const coverImage = media.coverImage?.extraLarge || media.coverImage?.large || '';
  const bannerImage = media.bannerImage || coverImage;
  const releaseYear = media.startDate?.year || media.seasonYear || 2024;
  const pubStatus = mapAniListStatusToManga(media.status);

  const storyStaff = media.staff?.edges?.find((e) =>
    (e.role || '').toLowerCase().includes('story')
  );
  const artStaff = media.staff?.edges?.find((e) =>
    (e.role || '').toLowerCase().includes('art')
  );
  const author = storyStaff?.node?.name?.full || media.staff?.edges?.[0]?.node?.name?.full || 'Japanese Mangaka';
  const artist = artStaff?.node?.name?.full || author;

  const genres = media.genres && media.genres.length > 0 ? media.genres : ['Action', 'Manga'];
  const demographic: MangaDemographic = genres.some((g) =>
    ['Drama', 'Psychological', 'Thriller'].includes(g)
  )
    ? 'Seinen'
    : genres.some((g) => g === 'Romance')
    ? 'Shojo'
    : 'Shonen';

  const totalChapters = media.chapters && media.chapters > 0 ? media.chapters : pubStatus === 'Ongoing' ? 24 : 12;
  const previewCount = Math.min(totalChapters, 6);
  const id = `anilist-${media.id}`;

  const chapters: MangaChapter[] = Array.from({ length: previewCount }, (_, idx) => {
    const num = idx + 1;
    return {
      id: `${id}__ch-${num}`,
      mangaId: id,
      chapterNumber: num,
      title: `Chapter ${num}`,
      releaseDate: `${releaseYear}`,
      pageCount: 0,
      sourceType: 'unavailable',
      licenseNote:
        'Official AniList manga metadata. Administrators can upload authorized chapter pages in Admin → Manga Library.',
      isPublished: true,
      pages: [],
    };
  });

  const rating = media.averageScore ? Number((media.averageScore / 10).toFixed(1)) : 8.2;
  const popularityScore = media.popularity
    ? Math.min(99, Math.max(55, Math.round(Math.log10(media.popularity + 10) * 18)))
    : 80;

  return {
    id,
    slug: id,
    anilistId: media.id,
    title,
    alternativeTitle,
    author,
    artist,
    synopsis:
      stripHtmlTags(media.description) ||
      `Official Japanese manga entry from AniList (${releaseYear}).`,
    genres,
    releaseYear,
    publicationStatus: pubStatus,
    demographic,
    totalChapters,
    latestChapterNumber: totalChapters,
    latestChapterTitle: `Chapter ${totalChapters}`,
    communityRating: rating,
    ratingCount: Math.max(100, Math.round((media.popularity || 4000) / 100)),
    popularityScore,
    readCount: (media.popularity || 10000) * 12,
    coverImage,
    bannerImage,
    fallbackCoverImage: media.coverImage?.large || coverImage,
    fallbackBannerImage: coverImage,
    collections: pubStatus === 'Ongoing' ? ['popular', 'ongoing'] : ['popular', 'completed'],
    chapters,
    similarMangaIds: [],
    linkedAnimeSlug: extractLinkedSlugFromRelations(media.relations, 'ANIME'),
    isTrending: pubStatus === 'Ongoing',
    isNewRelease: releaseYear >= 2025,
  };
}

export function mergeAnimeSearchResults(curated: Anime[], external: Anime[]): Anime[] {
  const seenAnilistIds = new Set<number>();
  const seenTitles = new Set<string>();
  const seenIds = new Set<string>();
  const result: Anime[] = [];

  for (const item of curated) {
    seenIds.add(item.id);
    if (item.anilistId) seenAnilistIds.add(item.anilistId);
    seenTitles.add(normalizeTitleKey(item.title));
    result.push(item);
  }

  for (const ext of external) {
    if (seenIds.has(ext.id)) continue;
    if (ext.anilistId && seenAnilistIds.has(ext.anilistId)) continue;
    if (seenTitles.has(normalizeTitleKey(ext.title))) continue;
    seenIds.add(ext.id);
    if (ext.anilistId) seenAnilistIds.add(ext.anilistId);
    seenTitles.add(normalizeTitleKey(ext.title));
    result.push(ext);
  }

  return result;
}

export function mergeMangaSearchResults(curated: Manga[], external: Manga[]): Manga[] {
  const seenAnilistIds = new Set<number>();
  const seenTitles = new Set<string>();
  const seenIds = new Set<string>();
  const result: Manga[] = [];

  for (const item of curated) {
    seenIds.add(item.id);
    if (item.anilistId) seenAnilistIds.add(item.anilistId);
    seenTitles.add(normalizeTitleKey(item.title));
    result.push(item);
  }

  for (const ext of external) {
    if (seenIds.has(ext.id)) continue;
    if (ext.anilistId && seenAnilistIds.has(ext.anilistId)) continue;
    if (seenTitles.has(normalizeTitleKey(ext.title))) continue;
    seenIds.add(ext.id);
    if (ext.anilistId) seenAnilistIds.add(ext.anilistId);
    seenTitles.add(normalizeTitleKey(ext.title));
    result.push(ext);
  }

  return result;
}
