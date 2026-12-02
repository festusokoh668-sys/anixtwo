import type { Anime, Episode, Season } from '../types/anime';
import type { ResolvedSeasonInfo } from './animeSeasonsResolver';
import { createUnavailableSources } from './anilistMapper';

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
    options?.defaultThumbnail || anime.coverImage || anime.posterImage || '';
  const fallbackYear = options?.releaseYear || season.releaseYear || anime.releaseYear;
  const metaMap = options?.episodeMeta || {};

  const episodes: Episode[] = [];
  for (let epNum = 1; epNum <= finalCount; epNum += 1) {
    const existing = existingByNumber.get(epNum);
    const liveMeta = metaMap[epNum];

    if (existing) {
      const hasGenericTitle = /^episode\s+\d+$/i.test(existing.title.trim());
      episodes.push({
        ...existing,
        seasonNumber: season.seasonNumber,
        title: hasGenericTitle && liveMeta?.title ? liveMeta.title : existing.title,
        thumbnail: existing.thumbnail || liveMeta?.thumbnail || fallbackThumb,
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
        thumbnail: liveMeta?.thumbnail || fallbackThumb,
        airedDate: `${fallbackYear}`,
        sources: createUnavailableSources(),
        subtitles: [],
      });
    }
  }

  return episodes;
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

  return {
    ...anime,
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
