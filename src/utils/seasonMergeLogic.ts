import type { Anime, Episode, Season } from '../types/anime';
import type { ResolvedSeasonInfo } from './animeSeasonsResolver';
import { createUnavailableSources } from './anilistMapper';
import { isLocalAiAssetUrl, sanitizeRealImageUrl } from './animeImageLogic';

/**
 * Ensures every season in an anime contains a complete, contiguous 1..N episode list
 * sorted from lowest episode number to highest, with zero skipped episodes.
 */
export function fillContiguousEpisodesForSeason(
  anime: Anime,
  season: Season,
  targetCount: number,
  options?: {
    durationSeconds?: number;
    releaseYear?: number;
    defaultThumbnail?: string;
    episodeMeta?: Record<number, { title?: string; thumbnail?: string }>;
  }
): Episode[] {
  const existingByNumber = new Map<number, Episode>();
  let maxExistingNum = 0;
  for (const ep of season.episodes) {
    if (ep.episodeNumber > 0) {
      existingByNumber.set(ep.episodeNumber, ep);
      if (ep.episodeNumber > maxExistingNum) maxExistingNum = ep.episodeNumber;
    }
  }

  const finalCount = Math.max(1, targetCount, maxExistingNum);
  const fallbackDuration =
    options?.durationSeconds ||
    season.episodes[0]?.durationSeconds ||
    (anime.type === 'Movie' ? 6600 : 1440);
  const fallbackThumb =
    sanitizeRealImageUrl(options?.defaultThumbnail) ||
    sanitizeRealImageUrl(anime.coverImage) ||
    sanitizeRealImageUrl(anime.posterImage) ||
    '';
  const fallbackYear = options?.releaseYear || season.releaseYear || anime.releaseYear;
  const metaMap = options?.episodeMeta || {};

  const episodes: Episode[] = [];
  for (let epNum = 1; epNum <= finalCount; epNum += 1) {
    const existing = existingByNumber.get(epNum);
    const liveMeta = metaMap[epNum];
    const cleanLiveThumb = sanitizeRealImageUrl(liveMeta?.thumbnail);

    if (existing) {
      const hasGenericTitle = /^episode\s+\d+$/i.test(existing.title.trim());
      const cleanExistingThumb = isLocalAiAssetUrl(existing.thumbnail)
        ? ''
        : sanitizeRealImageUrl(existing.thumbnail);
      const isSeriesFallbackThumb =
        !cleanExistingThumb ||
        cleanExistingThumb === anime.coverImage ||
        cleanExistingThumb === anime.posterImage;
      episodes.push({
        ...existing,
        seasonNumber: season.seasonNumber,
        title: hasGenericTitle && liveMeta?.title ? liveMeta.title : existing.title,
        thumbnail:
          isSeriesFallbackThumb && cleanLiveThumb
            ? cleanLiveThumb
            : cleanExistingThumb || cleanLiveThumb || fallbackThumb,
      });
    } else {
      const epTitle =
        anime.type === 'Movie' && finalCount === 1
          ? `${anime.title} (Feature Film)`
          : liveMeta?.title || `Episode ${epNum}`;
      episodes.push({
        id: `${anime.id}-s${season.seasonNumber}e${epNum}`,
        seasonNumber: season.seasonNumber,
        episodeNumber: epNum,
        title: epTitle,
        description:
          anime.type === 'Movie' && finalCount === 1
            ? `Feature presentation of ${anime.title}.`
            : `${anime.title} — ${season.title}, Episode ${epNum}.`,
        durationSeconds: fallbackDuration,
        thumbnail: cleanLiveThumb || fallbackThumb,
        airedDate: `${fallbackYear}`,
        sources: createUnavailableSources(),
        subtitles: [],
      });
    }
  }

  return episodes;
}

/**
 * Combines curated season blueprints with live AniList season updates so
 * blueprint seasons keep their full episode floor while live fetches can
 * update titles, episode metadata, or append newly released seasons/episodes.
 */
export function mergeSeasonInfoLists(
  blueprint?: ResolvedSeasonInfo[] | null,
  live?: ResolvedSeasonInfo[] | null
): ResolvedSeasonInfo[] {
  const bpList = Array.isArray(blueprint) ? blueprint : [];
  const liveList = Array.isArray(live) ? live : [];

  if (bpList.length === 0 && liveList.length === 0) return [];
  if (bpList.length === 0) {
    return liveList.slice().sort((a, b) => a.seasonNumber - b.seasonNumber);
  }
  if (liveList.length === 0) {
    return bpList.slice().sort((a, b) => a.seasonNumber - b.seasonNumber);
  }

  const matchedLiveIndices = new Set<number>();
  const merged: ResolvedSeasonInfo[] = [];

  for (let i = 0; i < bpList.length; i += 1) {
    const bp = bpList[i];
    let matchIdx = liveList.findIndex(
      (lv, idx) =>
        !matchedLiveIndices.has(idx) &&
        ((bp.anilistId && lv.anilistId === bp.anilistId) ||
          lv.seasonNumber === bp.seasonNumber)
    );

    if (matchIdx >= 0) {
      matchedLiveIndices.add(matchIdx);
      const lv = liveList[matchIdx];
      merged.push({
        seasonNumber: bp.seasonNumber,
        title: lv.title || bp.title,
        streamTitle: lv.streamTitle || bp.streamTitle,
        anilistId: lv.anilistId || bp.anilistId,
        episodeCount: Math.max(bp.episodeCount, lv.episodeCount || 0),
        durationSeconds: lv.durationSeconds || bp.durationSeconds,
        releaseYear: lv.releaseYear || bp.releaseYear,
        coverImage: lv.coverImage || bp.coverImage,
        bannerImage: lv.bannerImage || bp.bannerImage,
        episodeMeta: {
          ...(bp.episodeMeta || {}),
          ...(lv.episodeMeta || {}),
        },
      });
    } else {
      merged.push(bp);
    }
  }

  for (let i = 0; i < liveList.length; i += 1) {
    if (matchedLiveIndices.has(i)) continue;
    merged.push(liveList[i]);
  }

  return merged.sort((a, b) => a.seasonNumber - b.seasonNumber);
}

/**
 * Merges live multi-season metadata from /api/anime/seasons into an Anime object
 * while preserving any curated titles, descriptions, thumbnails, or custom stream sources.
 */
export function mergeAnimeWithLiveSeasons(
  anime: Anime,
  liveSeasons: ResolvedSeasonInfo[]
): Anime {
  if (!liveSeasons || liveSeasons.length === 0) {
    return normalizeAnimeContiguousSeasons(anime);
  }

  const existingBySeasonNum = new Map<number, Season>();
  for (const s of anime.seasons) {
    existingBySeasonNum.set(s.seasonNumber, s);
  }

  const mergedSeasons: Season[] = liveSeasons.map((live) => {
    const existingSeason = existingBySeasonNum.get(live.seasonNumber);
    const baseSeason: Season = existingSeason
      ? {
          ...existingSeason,
          seasonNumber: live.seasonNumber,
          title: live.title || existingSeason.title,
          anilistId: live.anilistId,
          streamTitle: live.streamTitle,
          releaseYear: live.releaseYear,
        }
      : {
          seasonNumber: live.seasonNumber,
          title: live.title,
          anilistId: live.anilistId,
          streamTitle: live.streamTitle,
          releaseYear: live.releaseYear,
          episodes: [],
        };

    const episodes = fillContiguousEpisodesForSeason(anime, baseSeason, live.episodeCount, {
      durationSeconds: live.durationSeconds,
      releaseYear: live.releaseYear,
      defaultThumbnail: live.bannerImage || live.coverImage || anime.coverImage || anime.posterImage,
      episodeMeta: live.episodeMeta,
    });

    return {
      ...baseSeason,
      episodes,
    };
  });

  const totalEpisodes = mergedSeasons.reduce((sum, s) => sum + s.episodes.length, 0);
  const needsWideBanner = !anime.coverImage || anime.coverImage === anime.posterImage;
  const resolvedWideBanner = needsWideBanner
    ? liveSeasons.find(
        (s) => Boolean(s.bannerImage) && s.bannerImage !== s.coverImage && s.bannerImage !== anime.posterImage
      )?.bannerImage
    : undefined;

  return {
    ...anime,
    ...(resolvedWideBanner ? { coverImage: resolvedWideBanner } : {}),
    totalSeasons: mergedSeasons.length,
    episodeCount: totalEpisodes,
    seasons: mergedSeasons,
  };
}

/**
 * Guarantees even before live seasons finish loading that curated/cached anime
 * never have skipped episode numbers inside a season (e.g., 1, 2, 12 -> 1..12).
 */
export function normalizeAnimeContiguousSeasons(anime: Anime): Anime {
  if (!anime.seasons || anime.seasons.length === 0) return anime;

  const normalizedSeasons = anime.seasons
    .slice()
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .map((season) => {
      const highestEp = season.episodes.reduce((max, ep) => Math.max(max, ep.episodeNumber), 0);
      const target =
        anime.seasons.length === 1
          ? Math.max(highestEp, anime.episodeCount || 1, season.episodes.length)
          : Math.max(highestEp, season.episodes.length);

      const episodes = fillContiguousEpisodesForSeason(anime, season, target);
      return {
        ...season,
        episodes,
      };
    });

  const totalEpisodes = normalizedSeasons.reduce((sum, s) => sum + s.episodes.length, 0);
  return {
    ...anime,
    totalSeasons: normalizedSeasons.length,
    episodeCount: totalEpisodes,
    seasons: normalizedSeasons,
  };
}

/**
 * Resolves an episode by exact ID, or falls back to matching s{season}e{ep} pattern
 * so bookmarks/links remain valid when live season lists expand.
 */
export function findEpisodeByIdWithFallback(anime: Anime, episodeId: string): Episode | undefined {
  for (const season of anime.seasons) {
    const exact = season.episodes.find((ep) => ep.id === episodeId);
    if (exact) return exact;
  }

  const seMatch = episodeId.match(/s(\d+)e(\d+)$/i);
  if (seMatch) {
    const targetSeason = Number(seMatch[1]);
    const targetEp = Number(seMatch[2]);
    const season = anime.seasons.find((s) => s.seasonNumber === targetSeason);
    const byNum = season?.episodes.find((ep) => ep.episodeNumber === targetEp);
    if (byNum) return byNum;
  }

  return undefined;
}
