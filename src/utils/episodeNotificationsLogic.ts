import type { Anime, AppNotification, Episode, EpisodeStreamSources } from '../types/anime';
import type { ResolvedSeasonInfo } from './animeSeasonsResolver';

export const EPISODE_NOTIF_BASELINE_KEY = 'sora_episode_notif_baseline_v1';
export const EPISODE_NOTIFICATIONS_KEY = 'sora_episode_notifications_v1';
export const MAX_STORED_NOTIFICATIONS = 30;

export interface EpisodeSourceBaselineEntry {
  sourceType: EpisodeStreamSources['sourceType'];
  tokens: string[];
  subtitleCount: number;
}

export interface EpisodeNotificationBaseline {
  version: 1;
  liveHydratedAnimeIds: string[];
  episodesByAnime: Record<string, string[]>;
  sourcesByEpisode: Record<string, EpisodeSourceBaselineEntry>;
}

function hashShort(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function buildEpisodeKey(ep: Pick<Episode, 'id' | 'seasonNumber' | 'episodeNumber'>): string {
  const id = (ep.id || '').trim();
  if (id) return id;
  return `s${ep.seasonNumber}e${ep.episodeNumber}`;
}

export function buildEpisodeCompositeKey(animeId: string, episodeId: string): string {
  return `${animeId}__${episodeId}`;
}

export function resolveEffectiveEpisodeSource(
  baseSource: EpisodeStreamSources | undefined,
  overrideSource: EpisodeStreamSources | undefined
): EpisodeStreamSources | undefined {
  if (overrideSource && overrideSource.sourceType !== 'unavailable') {
    return overrideSource;
  }
  if (baseSource && baseSource.sourceType !== 'unavailable') {
    return baseSource;
  }
  return overrideSource || baseSource;
}

export function buildEpisodeSourceBaselineEntry(
  source: EpisodeStreamSources | undefined,
  subtitleCount = 0
): EpisodeSourceBaselineEntry | null {
  const cleanSubCount = Math.max(0, Math.floor(subtitleCount || 0));
  if (!source || source.sourceType === 'unavailable') {
    if (cleanSubCount === 0) return null;
    return {
      sourceType: 'unavailable',
      tokens: [],
      subtitleCount: cleanSubCount,
    };
  }

  const tokens: string[] = [];
  const addToken = (track: 'sub' | 'dub', label: string, rawUrl: string | undefined) => {
    const clean = (rawUrl || '').trim();
    if (!clean) return;
    tokens.push(`${track}:${label}:${hashShort(clean)}`);
  };

  if (source.sourceType === 'mp4') {
    addToken('sub', '1080p', source.url1080p);
    addToken('sub', '720p', source.url720p);
    addToken('sub', '480p', source.url480p);
    addToken('sub', '360p', source.url360p);
    addToken('sub', '240p', source.url240p);
    addToken('dub', '1080p', source.dubUrl1080p);
    addToken('dub', '720p', source.dubUrl720p);
    addToken('dub', '480p', source.dubUrl480p);
    addToken('dub', '360p', source.dubUrl360p);
    addToken('dub', '240p', source.dubUrl240p);
  }
  addToken('sub', 'embed', source.embedUrl);
  addToken('dub', 'embed', source.dubEmbedUrl);

  tokens.sort();
  if (tokens.length === 0 && cleanSubCount === 0) {
    return null;
  }

  return {
    sourceType: source.sourceType,
    tokens,
    subtitleCount: cleanSubCount,
  };
}

export function formatNotificationRelativeTime(createdAtMs: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  const date = new Date(createdAtMs);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[date.getMonth()]} ${date.getDate()}`;
}

export function createEpisodeNotificationBaseline(
  catalog: Anime[],
  liveSeasonsMap: Record<string, ResolvedSeasonInfo[]>,
  videoSourcesMap: Record<string, EpisodeStreamSources>
): EpisodeNotificationBaseline {
  const episodesByAnime: Record<string, string[]> = {};
  const sourcesByEpisode: Record<string, EpisodeSourceBaselineEntry> = {};
  const liveHydratedSet = new Set<string>();

  const liveKeys = Object.keys(liveSeasonsMap || {});
  for (let i = 0; i < liveKeys.length; i += 1) {
    const key = liveKeys[i];
    const seasons = liveSeasonsMap[key];
    if (Array.isArray(seasons) && seasons.length > 0) {
      liveHydratedSet.add(key);
    }
  }

  const visitedSourceKeys = new Set<string>();

  for (let i = 0; i < catalog.length; i += 1) {
    const anime = catalog[i];
    if (!anime || anime.deleted) continue;

    const epKeys: string[] = [];
    const seenEpKeys = new Set<string>();

    for (let sIdx = 0; sIdx < anime.seasons.length; sIdx += 1) {
      const season = anime.seasons[sIdx];
      for (let eIdx = 0; eIdx < season.episodes.length; eIdx += 1) {
        const ep = season.episodes[eIdx];
        const epKey = buildEpisodeKey(ep);
        if (!seenEpKeys.has(epKey)) {
          seenEpKeys.add(epKey);
          epKeys.push(epKey);
        }

        const compositeKey = buildEpisodeCompositeKey(anime.id, ep.id || epKey);
        visitedSourceKeys.add(compositeKey);
        const override = videoSourcesMap[compositeKey];
        const effective = resolveEffectiveEpisodeSource(ep.sources, override);
        const fp = buildEpisodeSourceBaselineEntry(
          effective,
          Array.isArray(ep.subtitles) ? ep.subtitles.length : 0
        );
        if (fp) {
          sourcesByEpisode[compositeKey] = fp;
        }
      }
    }

    episodesByAnime[anime.id] = epKeys;
  }

  // Also capture any orphan/direct keys present in videoSourcesMap
  const overrideKeys = Object.keys(videoSourcesMap || {});
  for (let i = 0; i < overrideKeys.length; i += 1) {
    const compositeKey = overrideKeys[i];
    if (visitedSourceKeys.has(compositeKey)) continue;
    const fp = buildEpisodeSourceBaselineEntry(videoSourcesMap[compositeKey], 0);
    if (fp) {
      sourcesByEpisode[compositeKey] = fp;
    }
  }

  return {
    version: 1,
    liveHydratedAnimeIds: Array.from(liveHydratedSet).sort(),
    episodesByAnime,
    sourcesByEpisode,
  };
}

function describeAddedSourceChange(
  prevEntry: EpisodeSourceBaselineEntry | undefined,
  nextEntry: EpisodeSourceBaselineEntry
): { title: string; summary: string; tag: string } | null {
  const prevTokens = new Set(prevEntry ? prevEntry.tokens : []);
  const addedTokens = nextEntry.tokens.filter((t) => !prevTokens.has(t));
  const addedSubtitles = nextEntry.subtitleCount > (prevEntry ? prevEntry.subtitleCount : 0);

  if (addedTokens.length === 0 && !addedSubtitles) {
    return null;
  }

  let addedSub = false;
  let addedDub = false;
  const addedSubQualities: string[] = [];
  const addedDubQualities: string[] = [];

  for (let i = 0; i < addedTokens.length; i += 1) {
    const parts = addedTokens[i].split(':');
    const track = parts[0];
    const quality = parts[1] || '';
    if (track === 'dub') {
      addedDub = true;
      if (quality && addedDubQualities.indexOf(quality) === -1) {
        addedDubQualities.push(quality);
      }
    } else if (track === 'sub') {
      addedSub = true;
      if (quality && addedSubQualities.indexOf(quality) === -1) {
        addedSubQualities.push(quality);
      }
    }
  }

  const prevHadDub = Boolean(
    prevEntry && prevEntry.tokens.some((t) => t.indexOf('dub:') === 0)
  );
  const prevHadSub = Boolean(
    prevEntry && prevEntry.tokens.some((t) => t.indexOf('sub:') === 0)
  );

  if (addedDub && !prevHadDub && addedSub && !prevHadSub) {
    return {
      title: 'Episode Stream Added',
      summary: 'JP Sub and English Dub streams were added',
      tag: `sub-dub-${addedTokens.join('_')}`,
    };
  }
  if (addedDub && !prevHadDub) {
    return {
      title: 'English Dub Added',
      summary: 'English Dub audio stream was added',
      tag: `dub-${addedDubQualities.join('_') || 'stream'}`,
    };
  }
  if (addedSub && !prevHadSub) {
    const qText = addedSubQualities.filter((q) => q !== 'embed').join('/');
    return {
      title: 'Episode Stream Added',
      summary: qText ? `${qText} video stream was added` : 'a new video stream was added',
      tag: `sub-${addedSubQualities.join('_') || 'stream'}`,
    };
  }
  if (addedDub || addedSub) {
    const combinedQualities = addedSubQualities.concat(addedDubQualities).filter((q) => q !== 'embed');
    if (combinedQualities.length > 0) {
      const uniqueQualities: string[] = [];
      for (let i = 0; i < combinedQualities.length; i += 1) {
        if (uniqueQualities.indexOf(combinedQualities[i]) === -1) {
          uniqueQualities.push(combinedQualities[i]);
        }
      }
      return {
        title: 'Episode Quality Added',
        summary: `${uniqueQualities.join('/')} stream option was added`,
        tag: `quality-${addedTokens.join('_')}`,
      };
    }
    return {
      title: 'Episode Source Updated',
      summary: 'a new stream mirror was added',
      tag: `mirror-${addedTokens.join('_')}`,
    };
  }

  return {
    title: 'Subtitles Added',
    summary: 'new subtitles were added',
    tag: `subs-${nextEntry.subtitleCount}`,
  };
}

export interface EpisodeAdditionDiffResult {
  nextBaseline: EpisodeNotificationBaseline;
  newNotifications: AppNotification[];
}

export function detectEpisodeAdditionNotifications(params: {
  prevBaseline: EpisodeNotificationBaseline;
  catalog: Anime[];
  liveSeasonsMap: Record<string, ResolvedSeasonInfo[]>;
  videoSourcesMap: Record<string, EpisodeStreamSources>;
  nowMs?: number;
}): EpisodeAdditionDiffResult {
  const { prevBaseline, catalog, liveSeasonsMap, videoSourcesMap } = params;
  const nowMs = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const nextBaseline = createEpisodeNotificationBaseline(catalog, liveSeasonsMap, videoSourcesMap);
  const newNotifications: AppNotification[] = [];

  const prevHydratedSet = new Set(prevBaseline.liveHydratedAnimeIds || []);
  const animeById = new Map<string, Anime>();
  const animeIdByNormalized = new Map<string, Anime>();

  for (let i = 0; i < catalog.length; i += 1) {
    const anime = catalog[i];
    if (!anime || anime.deleted) continue;
    animeById.set(anime.id, anime);
    animeIdByNormalized.set(anime.slug, anime);

    const prevEpisodesList = prevBaseline.episodesByAnime[anime.id];
    const isNowLiveHydrated =
      Boolean(liveSeasonsMap[anime.id] && liveSeasonsMap[anime.id].length > 0) ||
      Boolean(liveSeasonsMap[anime.slug] && liveSeasonsMap[anime.slug].length > 0);
    const wasLiveHydrated =
      prevHydratedSet.has(anime.id) || prevHydratedSet.has(anime.slug);
    const isInitialLiveHydrationForAnime = !wasLiveHydrated && isNowLiveHydrated;

    const prevEpSet = new Set(prevEpisodesList || []);
    const newlyAddedEpisodeKeysForAnime = new Set<string>();

    // Only treat newly appearing episodes as "new episodes added" if:
    // 1. This anime already existed in the baseline (not an initial historical catalog import)
    // 2. It is NOT undergoing its very first lazy live-seasons hydration when the user opens its page
    if (!prevEpisodesList || isInitialLiveHydrationForAnime) {
      for (let sIdx = 0; sIdx < anime.seasons.length; sIdx += 1) {
        const season = anime.seasons[sIdx];
        for (let eIdx = 0; eIdx < season.episodes.length; eIdx += 1) {
          const ep = season.episodes[eIdx];
          const epKey = buildEpisodeKey(ep);
          if (!prevEpSet.has(epKey)) {
            newlyAddedEpisodeKeysForAnime.add(buildEpisodeCompositeKey(anime.id, ep.id || epKey));
          }
        }
      }
    } else {
      const addedEpisodes: Episode[] = [];
      for (let sIdx = 0; sIdx < anime.seasons.length; sIdx += 1) {
        const season = anime.seasons[sIdx];
        for (let eIdx = 0; eIdx < season.episodes.length; eIdx += 1) {
          const ep = season.episodes[eIdx];
          const epKey = buildEpisodeKey(ep);
          if (!prevEpSet.has(epKey)) {
            addedEpisodes.push(ep);
            newlyAddedEpisodeKeysForAnime.add(buildEpisodeCompositeKey(anime.id, ep.id || epKey));
          }
        }
      }

      if (addedEpisodes.length > 0 && addedEpisodes.length <= 3) {
        for (let k = 0; k < addedEpisodes.length; k += 1) {
          const ep = addedEpisodes[k];
          const epLabel = `S${ep.seasonNumber}E${ep.episodeNumber}`;
          const epTitle = ep.title && !/^Episode\s+\d+$/i.test(ep.title.trim())
            ? ` "${ep.title.trim()}"`
            : '';
          const compositeKey = buildEpisodeCompositeKey(anime.id, ep.id || buildEpisodeKey(ep));
          const nextFp = nextBaseline.sourcesByEpisode[compositeKey];
          const hasDub = Boolean(nextFp && nextFp.tokens.some((t) => t.indexOf('dub:') === 0));
          const hasSub = Boolean(nextFp && nextFp.tokens.some((t) => t.indexOf('sub:') === 0));
          const audioSuffix =
            hasSub && hasDub
              ? ' (JP Sub & EN Dub)'
              : hasDub
                ? ' (EN Dub)'
                : '';

          newNotifications.push({
            id: `ep-added__${anime.id}__${buildEpisodeKey(ep)}__${nowMs}`,
            title: 'New Episode Added',
            message: `${anime.title} ${epLabel}${epTitle} was added${audioSuffix}.`,
            animeSlug: anime.slug,
            episodeId: ep.id,
            createdAt: formatNotificationRelativeTime(nowMs, nowMs),
            createdAtMs: nowMs,
            read: false,
          });
        }
      } else if (addedEpisodes.length > 3) {
        const firstEp = addedEpisodes[0];
        const lastEp = addedEpisodes[addedEpisodes.length - 1];
        newNotifications.push({
          id: `ep-batch__${anime.id}__${addedEpisodes.length}__${buildEpisodeKey(lastEp)}__${nowMs}`,
          title: 'New Episodes Added',
          message: `${addedEpisodes.length} new episodes (${firstEp.seasonNumber === lastEp.seasonNumber ? `S${firstEp.seasonNumber}E${firstEp.episodeNumber}–E${lastEp.episodeNumber}` : `up to S${lastEp.seasonNumber}E${lastEp.episodeNumber}`}) added to ${anime.title}.`,
          animeSlug: anime.slug,
          episodeId: lastEp.id,
          createdAt: formatNotificationRelativeTime(nowMs, nowMs),
          createdAtMs: nowMs,
          read: false,
        });
      }
    }

    // Check every episode of this anime for newly added streams / dubs / qualities / subtitles
    for (let sIdx = 0; sIdx < anime.seasons.length; sIdx += 1) {
      const season = anime.seasons[sIdx];
      for (let eIdx = 0; eIdx < season.episodes.length; eIdx += 1) {
        const ep = season.episodes[eIdx];
        const epKey = buildEpisodeKey(ep);
        const compositeKey = buildEpisodeCompositeKey(anime.id, ep.id || epKey);
        if (newlyAddedEpisodeKeysForAnime.has(compositeKey)) {
          // Already emitted "New Episode Added" above; skip double-notifying on initial source.
          continue;
        }
        const nextFp = nextBaseline.sourcesByEpisode[compositeKey];
        if (!nextFp) continue;

        const prevFp = prevBaseline.sourcesByEpisode[compositeKey];
        const change = describeAddedSourceChange(prevFp, nextFp);
        if (!change) continue;

        const epLabel = `S${ep.seasonNumber}E${ep.episodeNumber}`;
        newNotifications.push({
          id: `ep-src__${compositeKey}__${hashShort(change.tag)}`,
          title: change.title,
          message: `${anime.title} ${epLabel}: ${change.summary}.`,
          animeSlug: anime.slug,
          episodeId: ep.id,
          createdAt: formatNotificationRelativeTime(nowMs, nowMs),
          createdAtMs: nowMs,
          read: false,
        });
      }
    }
  }

  // Handle any videoSourcesMap additions whose animeId might match by slug or wasn't yet visited
  const sourceKeys = Object.keys(nextBaseline.sourcesByEpisode);
  for (let i = 0; i < sourceKeys.length; i += 1) {
    const compositeKey = sourceKeys[i];
    const sepIdx = compositeKey.indexOf('__');
    if (sepIdx <= 0) continue;
    const animeId = compositeKey.slice(0, sepIdx);
    const episodeId = compositeKey.slice(sepIdx + 2);
    if (animeById.has(animeId)) continue; // Already checked above

    const nextFp = nextBaseline.sourcesByEpisode[compositeKey];
    const prevFp = prevBaseline.sourcesByEpisode[compositeKey];
    const change = describeAddedSourceChange(prevFp, nextFp);
    if (!change) continue;

    const matchedAnime = animeIdByNormalized.get(animeId);
    const labelTitle = matchedAnime ? matchedAnime.title : animeId;
    newNotifications.push({
      id: `ep-src__${compositeKey}__${hashShort(change.tag)}`,
      title: change.title,
      message: `${labelTitle} (${episodeId.toUpperCase()}): ${change.summary}.`,
      animeSlug: matchedAnime ? matchedAnime.slug : undefined,
      episodeId,
      createdAt: formatNotificationRelativeTime(nowMs, nowMs),
      createdAtMs: nowMs,
      read: false,
    });
  }

  return {
    nextBaseline,
    newNotifications,
  };
}

export function mergeEpisodeNotifications(
  existing: AppNotification[],
  incoming: AppNotification[],
  maxItems: number = MAX_STORED_NOTIFICATIONS
): AppNotification[] {
  if (incoming.length === 0) {
    return existing.slice(0, maxItems);
  }
  const seenIds = new Set<string>();
  const merged: AppNotification[] = [];

  for (let i = incoming.length - 1; i >= 0; i -= 1) {
    const item = incoming[i];
    if (!item?.id || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    merged.push(item);
  }
  for (let i = 0; i < existing.length; i += 1) {
    const item = existing[i];
    if (!item?.id || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    merged.push(item);
  }

  return merged.slice(0, maxItems);
}

export function refreshNotificationTimestamps(
  items: AppNotification[],
  nowMs: number = Date.now()
): AppNotification[] {
  return items.map((n) =>
    typeof n.createdAtMs === 'number'
      ? { ...n, createdAt: formatNotificationRelativeTime(n.createdAtMs, nowMs) }
      : n
  );
}

export function readStoredEpisodeBaseline(): EpisodeNotificationBaseline | null {
  try {
    const raw = localStorage.getItem(EPISODE_NOTIF_BASELINE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EpisodeNotificationBaseline;
    if (
      parsed &&
      parsed.version === 1 &&
      parsed.episodesByAnime &&
      typeof parsed.episodesByAnime === 'object' &&
      parsed.sourcesByEpisode &&
      typeof parsed.sourcesByEpisode === 'object'
    ) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function writeStoredEpisodeBaseline(baseline: EpisodeNotificationBaseline): void {
  try {
    localStorage.setItem(EPISODE_NOTIF_BASELINE_KEY, JSON.stringify(baseline));
  } catch {
    // ignore storage quota errors
  }
}

export function readStoredNotifications(): AppNotification[] {
  try {
    const raw = localStorage.getItem(EPISODE_NOTIFICATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AppNotification[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === 'string' && typeof item.message === 'string')
      .slice(0, MAX_STORED_NOTIFICATIONS);
  } catch {
    return [];
  }
}

export function writeStoredNotifications(items: AppNotification[]): void {
  try {
    localStorage.setItem(
      EPISODE_NOTIFICATIONS_KEY,
      JSON.stringify(items.slice(0, MAX_STORED_NOTIFICATIONS))
    );
  } catch {
    // ignore storage quota errors
  }
}
