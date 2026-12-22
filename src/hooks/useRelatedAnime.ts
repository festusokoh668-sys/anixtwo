import { useEffect, useMemo, useState } from 'react';
import type { Anime } from '../types/anime';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import {
  pickPrimaryRelatedGenres,
  rankRelatedAnime,
} from '../utils/catalogLogic';
import {
  fetchAniListJson,
} from '../utils/anilistClientCache';
import {
  mapAniListMediaToAnime,
  parseAniListRouteId,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import {
  isPausedDeploymentResponse,
  resolveStreamApiOrigins,
} from '../utils/streamFallbackLogic';

const EMPTY_LIST: Anime[] = [];
const EMPTY_ID_SET: ReadonlySet<number> = new Set<number>();

/**
 * Returns accurately genre-matched related anime for the given title.
 * Immediately ranks known local/cached anime by strict defining genre specificity, then
 * enriches online with both AniList community recommendations for the exact title and
 * cached AniList titles from the exact primary defining genre (e.g. Ecchi, Sci-Fi, Mecha,
 * Sports, Horror) so the rail stays accurate and never mixes unrelated themes.
 */
export function useRelatedAnime(
  anime: Anime | undefined,
  limit = 12
): { items: Anime[]; primaryGenre: string } {
  const { allKnownAnime, cacheExternalAnime, liveSyncState } = useLibrary();
  const { isOnline } = useOffline();
  const [liveCandidates, setLiveCandidates] = useState<Anime[]>(EMPTY_LIST);
  const [recommendedIds, setRecommendedIds] = useState<ReadonlySet<number>>(EMPTY_ID_SET);

  const primaryGenre = useMemo(
    () => (anime ? pickPrimaryRelatedGenres(anime, 1)[0] || '' : ''),
    [anime]
  );

  const targetAnilistId = useMemo(() => {
    if (!anime) return null;
    if (anime.anilistId && Number.isInteger(anime.anilistId) && anime.anilistId > 0) {
      return anime.anilistId;
    }
    return parseAniListRouteId(anime.slug || '') || parseAniListRouteId(anime.id || '');
  }, [anime]);

  useEffect(() => {
    setLiveCandidates(EMPTY_LIST);
    setRecommendedIds(EMPTY_ID_SET);

    if (!anime || !isOnline || (!primaryGenre && !targetAnilistId)) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const fetchFromOrigins = async <T,>(queryPath: string): Promise<T | null> => {
      const origins = resolveStreamApiOrigins(
        typeof window !== 'undefined' ? window.location.origin : '',
        liveSyncState.mainWebUrl
      );

      for (let i = 0; i < origins.length; i += 1) {
        if (cancelled || controller.signal.aborted) return null;
        const origin = origins[i];
        const url = origin ? `${origin}${queryPath}` : queryPath;
        try {
          if (!origin) {
            const result = await fetchAniListJson<T>(url, {
              signal: controller.signal,
            });
            if (result.ok && result.data) {
              return result.data;
            }
          } else {
            const res = await fetch(url, { signal: controller.signal });
            const rawText = await res.text();
            if (!isPausedDeploymentResponse(res.status, rawText) && res.ok) {
              return JSON.parse(rawText) as T;
            }
          }
        } catch {
          // Try next origin or fall back to remaining data
        }
      }
      return null;
    };

    const loadRelated = async () => {
      const genrePromise = primaryGenre
        ? fetchFromOrigins<{ results?: AniListMediaResult[] }>(
            `/api/anilist/search?type=ANIME&genre=${encodeURIComponent(
              primaryGenre
            )}&sort=POPULARITY_DESC&perPage=24`
          )
        : Promise.resolve(null);

      const recsPromise = targetAnilistId
        ? fetchFromOrigins<{ results?: AniListMediaResult[]; recommendedIds?: number[] }>(
            `/api/anilist/recommendations?type=ANIME&id=${encodeURIComponent(
              String(targetAnilistId)
            )}`
          )
        : Promise.resolve(null);

      const [genrePayload, recsPayload] = await Promise.all([genrePromise, recsPromise]);
      if (cancelled || controller.signal.aborted) return;

      const mergedRaw: AniListMediaResult[] = [];
      const nextRecIds = new Set<number>();

      if (recsPayload && Array.isArray(recsPayload.results)) {
        for (let i = 0; i < recsPayload.results.length; i += 1) {
          const item = recsPayload.results[i];
          mergedRaw.push(item);
          if (item && Number.isInteger(item.id) && item.id > 0) {
            nextRecIds.add(item.id);
          }
        }
      }
      if (recsPayload && Array.isArray(recsPayload.recommendedIds)) {
        for (let i = 0; i < recsPayload.recommendedIds.length; i += 1) {
          const recId = Number(recsPayload.recommendedIds[i]);
          if (Number.isInteger(recId) && recId > 0) {
            nextRecIds.add(recId);
          }
        }
      }
      if (genrePayload && Array.isArray(genrePayload.results)) {
        for (let i = 0; i < genrePayload.results.length; i += 1) {
          mergedRaw.push(genrePayload.results[i]);
        }
      }

      if (mergedRaw.length > 0) {
        const mapped = mergedRaw.map((m) => mapAniListMediaToAnime(m));
        for (let j = 0; j < mapped.length; j += 1) {
          cacheExternalAnime(mapped[j]);
        }
        setLiveCandidates(mapped);
      }
      if (nextRecIds.size > 0) {
        setRecommendedIds(nextRecIds);
      }
    };

    void loadRelated();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [anime?.id, primaryGenre, targetAnilistId, isOnline, liveSyncState.mainWebUrl, cacheExternalAnime]);

  const items = useMemo(() => {
    if (!anime) return EMPTY_LIST;
    const pool =
      liveCandidates.length > 0
        ? [...allKnownAnime, ...liveCandidates]
        : allKnownAnime;
    return rankRelatedAnime(anime, pool, limit, {
      recommendedIds,
      strictDefining: true,
    });
  }, [anime, allKnownAnime, liveCandidates, recommendedIds, limit]);

  return { items, primaryGenre };
}
