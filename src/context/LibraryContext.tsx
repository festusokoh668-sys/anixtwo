import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ALL_GENRES,
  ANIME_CATALOGUE,
} from '../data/animeCatalog';
import { useAuth } from './AuthContext';
import {
  bumpLiveAppSync,
  clearAllWatchHistory,
  deleteWatchHistoryByAnime,
  deleteWatchHistoryEntry,
  fetchAnimeCatalogOverridesCached,
  fetchLiveSyncSettings,
  fetchSiteCatalogSettingsCached,
  fetchVideoSourcesCached,
  invalidateAnimeCatalogCache,
  invalidateSiteSettingsCache,
  invalidateVideoSourcesCache,
  publishLiveAppSync,
  removeWatchlistEntry,
  saveAnimeCatalogItem,
  saveAuthorizedVideoSource,
  saveSiteGenres,
  saveWatchProgress,
  subscribeAnimeCatalogOverrides,
  subscribeLiveSyncSettings,
  subscribeSiteCatalogSettings,
  subscribeVideoSources,
  subscribeWatchHistory,
  subscribeWatchlist,
  upsertWatchlistEntry,
} from '../lib/firestoreService';
import {
  DEFAULT_APP_LIVE_SYNC_STATE,
  evaluateRemoteSyncDiff,
  type AppLiveSyncState,
} from '../utils/liveSyncLogic';
import { settleAll } from '../lib/portableFetch';
import type {
  Anime,
  AppNotification,
  Episode,
  EpisodeStreamSources,
  WatchHistoryEntry,
  WatchlistEntry,
  WatchlistStatus,
} from '../types/anime';
import {
  mapAniListMediaToAnime,
  parseAniListRouteId,
  type AniListMediaResult,
} from '../utils/anilistMapper';
import { fetchAniListJson } from '../utils/anilistClientCache';
import { buildHeroTrendingSlides, mergeCatalogWithOverrides } from '../utils/catalogLogic';
import { sanitizeRealImageUrl } from '../utils/animeImageLogic';
import { CURATED_SEASON_BLUEPRINTS } from '../data/catalogSeasonBlueprints';
import type { AnimeSeasonsResponse, ResolvedSeasonInfo } from '../utils/animeSeasonsResolver';
import {
  findEpisodeByIdWithFallback,
  mergeAnimeWithLiveSeasons,
  mergeSeasonInfoLists,
  normalizeAnimeContiguousSeasons,
} from '../utils/seasonMergeLogic';
import {
  isPausedDeploymentResponse,
  resolveStreamApiOrigins,
} from '../utils/streamFallbackLogic';
import {
  createEpisodeNotificationBaseline,
  detectEpisodeAdditionNotifications,
  mergeEpisodeNotifications,
  readStoredEpisodeBaseline,
  readStoredNotifications,
  refreshNotificationTimestamps,
  writeStoredEpisodeBaseline,
  writeStoredNotifications,
  type EpisodeNotificationBaseline,
} from '../utils/episodeNotificationsLogic';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
}

interface LibraryContextValue {
  catalog: Anime[];
  allKnownAnime: Anime[];
  heroFeaturedAnime: Anime[];
  activeGenres: string[];
  recentSearches: string[];
  addRecentSearch: (term: string) => void;
  removeRecentSearch: (term: string) => void;
  clearRecentSearches: () => void;
  getAnimeBySlug: (slug: string) => Anime | undefined;
  cacheExternalAnime: (items: Anime | Anime[]) => void;
  fetchOrGetAnimeBySlug: (slug: string) => Promise<Anime | undefined>;
  enrichAnimeSeasons: (anime: Anime) => Anime;
  loadLiveSeasons: (anime: Anime) => Promise<void>;
  isLoadingLiveSeasons: (animeId: string) => boolean;
  getEpisodeById: (anime: Anime, episodeId: string) => Episode | undefined;
  watchlist: WatchlistEntry[];
  customCollections: string[];
  watchHistory: WatchHistoryEntry[];
  videoSourcesMap: Record<string, EpisodeStreamSources>;
  notifications: AppNotification[];
  toasts: ToastMessage[];
  notify: (type: ToastMessage['type'], message: string) => void;
  dismissToast: (id: string) => void;
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
  clearNotifications: () => void;
  getWatchlistEntry: (animeId: string) => WatchlistEntry | undefined;
  setWatchlistStatus: (
    animeId: string,
    status: WatchlistStatus,
    isFavorite?: boolean,
    customCollection?: string
  ) => Promise<void>;
  setWatchlistCollection: (animeId: string, customCollection: string) => Promise<void>;
  toggleFavorite: (animeId: string) => Promise<void>;
  removeFromWatchlist: (animeId: string) => Promise<void>;
  recordPlaybackProgress: (
    entry: Omit<WatchHistoryEntry, 'userId' | 'lastWatchedAt'>,
    options?: { forceRemote?: boolean }
  ) => Promise<void>;
  getEpisodeProgress: (animeId: string, episodeId: string) => WatchHistoryEntry | undefined;
  deleteWatchHistoryItem: (animeId: string, episodeId: string) => Promise<void>;
  deleteAnimeWatchHistory: (animeId: string) => Promise<void>;
  clearWatchHistory: () => Promise<void>;
  saveVideoSourceOverride: (animeId: string, episodeId: string, source: EpisodeStreamSources) => Promise<void>;
  saveAdminAnime: (anime: Anime) => Promise<void>;
  deleteAdminAnime: (anime: Anime) => Promise<void>;
  saveManagedGenres: (genres: string[]) => Promise<void>;
  liveSyncState: AppLiveSyncState;
  announcementDismissed: boolean;
  dismissAnnouncement: () => void;
  broadcastSyncToApps: (options?: {
    announcementEnabled?: boolean;
    announcementTitle?: string;
    announcementMessage?: string;
    mainWebUrl?: string;
  }) => Promise<void>;
}

const LOCAL_HISTORY_KEY = 'anix_guest_watch_history_v1';
const LEGACY_HISTORY_KEY = 'kurohana_guest_watch_history_v1';
const RECENT_SEARCHES_KEY = 'anix_recent_searches_v1';
const LEGACY_SEARCHES_KEY = 'kurohana_recent_searches_v1';
const CACHED_ANILIST_ANIME_KEY = 'anix_cached_anilist_anime_v1';
const LIVE_SEASONS_CACHE_KEY = 'sora_live_seasons_v1';

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function LibraryProvider({ children }: { children: React.ReactNode }) {
  const { firebaseUser, isAdmin } = useAuth();
  const [catalogOverrides, setCatalogOverrides] = useState<Anime[]>([]);
  const [liveSeasonsMap, setLiveSeasonsMap] = useState<Record<string, ResolvedSeasonInfo[]>>(() => {
    try {
      const raw = localStorage.getItem(LIVE_SEASONS_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, ResolvedSeasonInfo[]>;
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return {};
  });
  const [loadingSeasonsIds, setLoadingSeasonsIds] = useState<Record<string, boolean>>({});
  const fetchedSeasonsRef = useRef<Set<string>>(new Set());
  const inFlightSeasonsRef = useRef<Set<string>>(new Set());
  const lastRemoteWatchSyncRef = useRef<Record<string, number>>({});
  const [managedGenres, setManagedGenres] = useState<string[] | null>(null);
  const [watchlist, setWatchlist] = useState<WatchlistEntry[]>([]);
  const [watchHistory, setWatchHistory] = useState<WatchHistoryEntry[]>(() => {
    try {
      const raw =
        localStorage.getItem(LOCAL_HISTORY_KEY) || localStorage.getItem(LEGACY_HISTORY_KEY);
      if (raw) return JSON.parse(raw) as WatchHistoryEntry[];
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const raw =
        localStorage.getItem(RECENT_SEARCHES_KEY) || localStorage.getItem(LEGACY_SEARCHES_KEY);
      if (raw) return JSON.parse(raw) as string[];
    } catch {
      // ignore
    }
    return [];
  });
  const [cachedExternalAnime, setCachedExternalAnime] = useState<Record<string, Anime>>(() => {
    try {
      const raw = localStorage.getItem(CACHED_ANILIST_ANIME_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, Anime>;
        if (parsed && typeof parsed === 'object') {
          const cleaned: Record<string, Anime> = {};
          for (const [key, item] of Object.entries(parsed)) {
            if (!item || typeof item !== 'object') continue;
            cleaned[key] = {
              ...item,
              coverImage: sanitizeRealImageUrl(item.coverImage),
              posterImage: sanitizeRealImageUrl(item.posterImage),
              fallbackCoverImage: sanitizeRealImageUrl(item.fallbackCoverImage) || undefined,
              fallbackPosterImage: sanitizeRealImageUrl(item.fallbackPosterImage) || undefined,
              seasons: Array.isArray(item.seasons)
                ? item.seasons.map((s) => ({
                    ...s,
                    episodes: Array.isArray(s.episodes)
                      ? s.episodes.map((ep) => ({
                          ...ep,
                          thumbnail: sanitizeRealImageUrl(ep.thumbnail),
                        }))
                      : [],
                  }))
                : [],
            };
          }
          return cleaned;
        }
      }
    } catch {
      // ignore
    }
    return {};
  });
  const [videoSourcesMap, setVideoSourcesMap] = useState<Record<string, EpisodeStreamSources>>({});
  const [liveSyncState, setLiveSyncState] = useState<AppLiveSyncState>(DEFAULT_APP_LIVE_SYNC_STATE);
  const [dismissedAnnouncementKey, setDismissedAnnouncementKey] = useState<string>(() => {
    try {
      return localStorage.getItem('sora_dismissed_announcement') || '';
    } catch {
      return '';
    }
  });
  const lastAppliedSyncRef = useRef<AppLiveSyncState | null>(null);
  const [catalogHydrated, setCatalogHydrated] = useState(false);
  const [sourcesHydrated, setSourcesHydrated] = useState(false);
  const notifBaselineRef = useRef<EpisodeNotificationBaseline | null>(readStoredEpisodeBaseline());
  const [notifications, setNotifications] = useState<AppNotification[]>(() =>
    refreshNotificationTimestamps(readStoredNotifications())
  );
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const notify = useCallback((type: ToastMessage['type'], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const markNotificationRead = useCallback((id: string) => {
    setNotifications((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      writeStoredNotifications(next);
      return next;
    });
  }, []);

  const markAllNotificationsRead = useCallback(() => {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }));
      writeStoredNotifications(next);
      return next;
    });
  }, []);

  const clearNotifications = useCallback(() => {
    setNotifications([]);
    writeStoredNotifications([]);
  }, []);

  const addRecentSearch = useCallback((term: string) => {
    const clean = term.trim().slice(0, 64);
    if (!clean) return;
    setRecentSearches((prev) => {
      const next = [clean, ...prev.filter((t) => t.toLowerCase() !== clean.toLowerCase())].slice(
        0,
        8
      );
      try {
        localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const removeRecentSearch = useCallback((term: string) => {
    setRecentSearches((prev) => {
      const next = prev.filter((t) => t !== term);
      try {
        localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
    try {
      localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch {
      // ignore
    }
  }, []);

  // Load admin-managed anime catalog, genres, and video sources:
  // Admins subscribe live; all connected Sora apps subscribe to the single lightweight
  // siteSettings/appSync doc and immediately invalidate/refresh whenever Studio pushes updates.
  useEffect(() => {
    if (isAdmin) {
      const unsubCatalog = subscribeAnimeCatalogOverrides(
        (items) => {
          setCatalogOverrides(items);
          setCatalogHydrated(true);
        },
        () => {
          // Non-fatal fallback to bundled catalog
          setCatalogHydrated(true);
        }
      );
      const unsubSettings = subscribeSiteCatalogSettings(
        (genres) => setManagedGenres(genres),
        () => {
          // Non-fatal fallback to default ALL_GENRES
        }
      );
      const unsubSources = subscribeVideoSources(
        (map) => {
          setVideoSourcesMap(map);
          setSourcesHydrated(true);
        },
        () => {
          // Non-fatal fallback to bundled catalog sources
          setSourcesHydrated(true);
        }
      );
      const unsubSync = subscribeLiveSyncSettings(
        (syncState) => {
          lastAppliedSyncRef.current = syncState;
          setLiveSyncState(syncState);
        },
        () => {
          // Non-fatal
        }
      );

      return () => {
        unsubCatalog();
        unsubSettings();
        unsubSources();
        unsubSync();
      };
    }

    let cancelled = false;

    const refreshCatalogFromNetwork = (opts: {
      refreshCatalog: boolean;
      refreshSettings: boolean;
      refreshSources: boolean;
    }) => {
      if (opts.refreshCatalog) invalidateAnimeCatalogCache();
      if (opts.refreshSettings) invalidateSiteSettingsCache();
      if (opts.refreshSources) invalidateVideoSourcesCache();

      void settleAll([
        opts.refreshCatalog ? fetchAnimeCatalogOverridesCached() : Promise.resolve(null),
        opts.refreshSettings ? fetchSiteCatalogSettingsCached() : Promise.resolve(null),
        opts.refreshSources ? fetchVideoSourcesCached() : Promise.resolve(null),
      ]).then(([catalogRes, settingsRes, sourcesRes]) => {
        if (cancelled) return;
        if (opts.refreshCatalog && catalogRes.status === 'fulfilled' && catalogRes.value) {
          setCatalogOverrides(catalogRes.value);
        }
        if (opts.refreshSettings && settingsRes.status === 'fulfilled') {
          setManagedGenres(settingsRes.value);
        }
        if (opts.refreshSources && sourcesRes.status === 'fulfilled' && sourcesRes.value) {
          setVideoSourcesMap(sourcesRes.value);
        }
      });
    };

    void settleAll([
      fetchAnimeCatalogOverridesCached(),
      fetchSiteCatalogSettingsCached(),
      fetchVideoSourcesCached(),
    ]).then(([catalogRes, settingsRes, sourcesRes]) => {
      if (cancelled) return;
      if (catalogRes.status === 'fulfilled') setCatalogOverrides(catalogRes.value);
      if (settingsRes.status === 'fulfilled') setManagedGenres(settingsRes.value);
      if (sourcesRes.status === 'fulfilled') setVideoSourcesMap(sourcesRes.value);
      setCatalogHydrated(true);
      setSourcesHydrated(true);
    });

    const handleSyncSnapshot = (nextSync: AppLiveSyncState) => {
      if (cancelled) return;
      setLiveSyncState(nextSync);
      const diff = evaluateRemoteSyncDiff(lastAppliedSyncRef.current, nextSync);
      const hadPrev = lastAppliedSyncRef.current !== null;
      lastAppliedSyncRef.current = nextSync;

      if (diff.hasAnyChange && (hadPrev || nextSync.catalogRevision > 0 || nextSync.settingsRevision > 0)) {
        refreshCatalogFromNetwork({
          refreshCatalog: diff.shouldRefreshCatalog,
          refreshSettings: diff.shouldRefreshSettings,
          refreshSources: diff.shouldRefreshCatalog,
        });
      }
    };

    const unsubSync = subscribeLiveSyncSettings(handleSyncSnapshot, () => {
      // Non-fatal fallback to cached reads
    });

    const recheckOnResume = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void fetchLiveSyncSettings()
        .then(handleSyncSnapshot)
        .catch(() => {});
    };

    window.addEventListener('focus', recheckOnResume);
    window.addEventListener('online', recheckOnResume);

    return () => {
      cancelled = true;
      unsubSync();
      window.removeEventListener('focus', recheckOnResume);
      window.removeEventListener('online', recheckOnResume);
    };
  }, [isAdmin]);

  // Subscribe to authenticated user's Watchlist and Watch History
  useEffect(() => {
    if (!firebaseUser) {
      setWatchlist([]);
      try {
        const raw =
          localStorage.getItem(LOCAL_HISTORY_KEY) || localStorage.getItem(LEGACY_HISTORY_KEY);
        setWatchHistory(raw ? (JSON.parse(raw) as WatchHistoryEntry[]) : []);
      } catch {
        setWatchHistory([]);
      }
      return;
    }

    const unsubWatchlist = subscribeWatchlist(
      firebaseUser.uid,
      (items) => {
        setWatchlist(items);
      },
      () => {
        // Non-fatal fallback when offline or transiently unreachable
      }
    );
    const unsubHistory = subscribeWatchHistory(
      firebaseUser.uid,
      (items) => {
        setWatchHistory(items);
      },
      () => {
        // Non-fatal fallback when offline or transiently unreachable
      }
    );

    return () => {
      unsubWatchlist();
      unsubHistory();
    };
  }, [firebaseUser]);

  const enrichAnimeSeasons = useCallback(
    (anime: Anime): Anime => {
      const blueprint = CURATED_SEASON_BLUEPRINTS[anime.slug];
      const live = liveSeasonsMap[anime.id] || liveSeasonsMap[anime.slug];
      const combined = mergeSeasonInfoLists(blueprint, live);
      if (combined.length > 0) {
        return mergeAnimeWithLiveSeasons(anime, combined);
      }
      return normalizeAnimeContiguousSeasons(anime);
    },
    [liveSeasonsMap]
  );

  const catalog = useMemo(
    () => mergeCatalogWithOverrides(ANIME_CATALOGUE, catalogOverrides).map(enrichAnimeSeasons),
    [catalogOverrides, enrichAnimeSeasons]
  );

  // Detect real additions to any episode (new episodes, streams, dubs, qualities, subtitles)
  useEffect(() => {
    if (!catalogHydrated || !sourcesHydrated) return;

    const prevBaseline = notifBaselineRef.current;
    if (!prevBaseline) {
      const initialBaseline = createEpisodeNotificationBaseline(
        catalog,
        liveSeasonsMap,
        videoSourcesMap
      );
      notifBaselineRef.current = initialBaseline;
      writeStoredEpisodeBaseline(initialBaseline);
      return;
    }

    const diff = detectEpisodeAdditionNotifications({
      prevBaseline,
      catalog,
      liveSeasonsMap,
      videoSourcesMap,
    });
    notifBaselineRef.current = diff.nextBaseline;
    writeStoredEpisodeBaseline(diff.nextBaseline);

    if (diff.newNotifications.length > 0) {
      setNotifications((prev) => {
        const merged = mergeEpisodeNotifications(
          refreshNotificationTimestamps(prev),
          diff.newNotifications
        );
        writeStoredNotifications(merged);
        return merged;
      });
    }
  }, [catalogHydrated, sourcesHydrated, catalog, liveSeasonsMap, videoSourcesMap]);

  const allKnownAnime = useMemo(() => {
    const existingIds = new Set(catalog.map((a) => a.id));
    const extras = Object.values(cachedExternalAnime)
      .filter((a) => !existingIds.has(a.id))
      .map(enrichAnimeSeasons);
    return [...catalog, ...extras];
  }, [catalog, cachedExternalAnime, enrichAnimeSeasons]);

  const loadLiveSeasons = useCallback(
    async (anime: Anime): Promise<void> => {
      if (!anime?.id) return;
      if (fetchedSeasonsRef.current.has(anime.id) || inFlightSeasonsRef.current.has(anime.id)) {
        return;
      }
      inFlightSeasonsRef.current.add(anime.id);
      setLoadingSeasonsIds((prev) => ({ ...prev, [anime.id]: true }));

      try {
        const params = new URLSearchParams();
        const resolvedAlId = anime.anilistId || parseAniListRouteId(anime.slug);
        if (resolvedAlId) params.set('anilistId', String(resolvedAlId));
        if (anime.title) params.set('title', anime.title);
        const query = params.toString();
        const origins = resolveStreamApiOrigins(
          typeof window !== 'undefined' ? window.location.origin : '',
          liveSyncState.mainWebUrl
        );

        for (let i = 0; i < origins.length; i += 1) {
          const origin = origins[i];
          const endpoint = origin ? `${origin}/api/anime/seasons?${query}` : `/api/anime/seasons?${query}`;
          try {
            const res = await fetch(endpoint);
            const rawText = await res.text();
            if (isPausedDeploymentResponse(res.status, rawText)) {
              continue;
            }
            if (!res.ok) {
              continue;
            }
            const data = JSON.parse(rawText) as AnimeSeasonsResponse;
            if (Array.isArray(data.seasons) && data.seasons.length > 0) {
              fetchedSeasonsRef.current.add(anime.id);
              setLiveSeasonsMap((prev) => {
                const next: Record<string, ResolvedSeasonInfo[]> = {
                  ...prev,
                  [anime.id]: data.seasons,
                };
                const keys = Object.keys(next);
                let trimmed = next;
                if (keys.length > 100) {
                  trimmed = {};
                  for (let k = keys.length - 100; k < keys.length; k += 1) {
                    const key = keys[k];
                    trimmed[key] = next[key];
                  }
                }
                try {
                  localStorage.setItem(LIVE_SEASONS_CACHE_KEY, JSON.stringify(trimmed));
                } catch {
                  // Fallback: strip optional episodeMeta before saving if quota is tight
                  try {
                    const compact: Record<string, ResolvedSeasonInfo[]> = {};
                    const trimKeys = Object.keys(trimmed);
                    for (let k = 0; k < trimKeys.length; k += 1) {
                      const key = trimKeys[k];
                      compact[key] = trimmed[key].map((s) => ({ ...s, episodeMeta: {} }));
                    }
                    localStorage.setItem(LIVE_SEASONS_CACHE_KEY, JSON.stringify(compact));
                  } catch {
                    // ignore storage quota errors
                  }
                }
                return trimmed;
              });
              break;
            }
          } catch {
            // Try next candidate origin
          }
        }
      } finally {
        inFlightSeasonsRef.current.delete(anime.id);
        setLoadingSeasonsIds((prev) => ({ ...prev, [anime.id]: false }));
      }
    },
    [liveSyncState.mainWebUrl]
  );

  const isLoadingLiveSeasons = useCallback(
    (animeId: string) => Boolean(loadingSeasonsIds[animeId]),
    [loadingSeasonsIds]
  );

  const cacheExternalAnime = useCallback((items: Anime | Anime[]) => {
    const list = Array.isArray(items) ? items : [items];
    if (list.length === 0) return;
    setCachedExternalAnime((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of list) {
        if (!item?.id) continue;
        if (!next[item.id] || next[item.id].title !== item.title) {
          next[item.id] = item;
          changed = true;
        }
      }
      if (!changed) return prev;
      const entries = Object.entries(next);
      const trimmed =
        entries.length > 100 ? Object.fromEntries(entries.slice(entries.length - 100)) : next;
      try {
        localStorage.setItem(CACHED_ANILIST_ANIME_KEY, JSON.stringify(trimmed));
      } catch {
        // ignore storage quota errors
      }
      return trimmed;
    });
  }, []);

  const heroFeaturedAnime = useMemo(
    () => buildHeroTrendingSlides(catalog, 12),
    [catalog]
  );

  const activeGenres = useMemo(() => {
    if (managedGenres && managedGenres.length > 0) {
      return ['All', ...managedGenres.filter((g) => g.toLowerCase() !== 'all')];
    }
    const extraFromCatalog = new Set<string>();
    for (const item of catalog) {
      for (const g of item.genres) {
        if (!ALL_GENRES.some((base) => base.toLowerCase() === g.toLowerCase())) {
          extraFromCatalog.add(g);
        }
      }
    }
    return [...ALL_GENRES, ...Array.from(extraFromCatalog).sort()];
  }, [managedGenres, catalog]);

  const customCollections = useMemo(() => {
    const names = new Set<string>();
    for (const w of watchlist) {
      if (w.customCollection && w.customCollection.trim()) {
        names.add(w.customCollection.trim());
      }
    }
    return Array.from(names).sort();
  }, [watchlist]);

  const getAnimeBySlug = useCallback(
    (slug: string) => {
      const anilistId = parseAniListRouteId(slug);
      const fromCatalog = catalog.find(
        (a) =>
          a.slug === slug ||
          a.id === slug ||
          (anilistId !== null && a.anilistId === anilistId)
      );
      if (fromCatalog) return fromCatalog;

      const fromExternal =
        cachedExternalAnime[slug] ||
        Object.values(cachedExternalAnime).find(
          (a) => a.slug === slug || (anilistId !== null && a.anilistId === anilistId)
        );
      return fromExternal ? enrichAnimeSeasons(fromExternal) : undefined;
    },
    [catalog, cachedExternalAnime, enrichAnimeSeasons]
  );

  const fetchOrGetAnimeBySlug = useCallback(
    async (slug: string): Promise<Anime | undefined> => {
      const existing = getAnimeBySlug(slug);
      if (existing) return existing;

      const anilistId = parseAniListRouteId(slug);
      if (!anilistId) return undefined;

      const origins = resolveStreamApiOrigins(
        typeof window !== 'undefined' ? window.location.origin : '',
        liveSyncState.mainWebUrl
      );

      for (let i = 0; i < origins.length; i += 1) {
        const origin = origins[i];
        const endpoint = origin
          ? `${origin}/api/anilist/media?id=${anilistId}&type=ANIME`
          : `/api/anilist/media?id=${anilistId}&type=ANIME`;
        try {
          let media: AniListMediaResult | null | undefined;
          if (!origin) {
            const result = await fetchAniListJson<{ media?: AniListMediaResult | null }>(endpoint);
            if (result.ok && result.data?.media) {
              media = result.data.media;
            }
          } else {
            const res = await fetch(endpoint);
            const rawText = await res.text();
            if (!isPausedDeploymentResponse(res.status, rawText) && res.ok) {
              const parsed = JSON.parse(rawText) as { media?: AniListMediaResult | null };
              media = parsed?.media;
            }
          }
          if (media) {
            const mapped = mapAniListMediaToAnime(media);
            cacheExternalAnime(mapped);
            return enrichAnimeSeasons(mapped);
          }
        } catch {
          // Try next origin
        }
      }

      return undefined;
    },
    [getAnimeBySlug, cacheExternalAnime, enrichAnimeSeasons, liveSyncState.mainWebUrl]
  );

  const getEpisodeById = useCallback(
    (anime: Anime, episodeId: string) => findEpisodeByIdWithFallback(anime, episodeId),
    []
  );

  const getWatchlistEntry = useCallback(
    (animeId: string) => watchlist.find((w) => w.animeId === animeId),
    [watchlist]
  );

  const setWatchlistStatus = useCallback(
    async (
      animeId: string,
      status: WatchlistStatus,
      isFavorite?: boolean,
      customCollection?: string
    ) => {
      if (!firebaseUser) {
        notify('info', 'Sign in to save to My List.');
        return;
      }
      const existing = watchlist.find((w) => w.animeId === animeId);
      const nextFav = typeof isFavorite === 'boolean' ? isFavorite : existing?.isFavorite ?? false;
      const nextCollection =
        customCollection !== undefined ? customCollection : existing?.customCollection;
      await upsertWatchlistEntry(firebaseUser.uid, animeId, status, nextFav, nextCollection);
      notify('success', 'Saved.');
    },
    [firebaseUser, watchlist, notify]
  );

  const setWatchlistCollection = useCallback(
    async (animeId: string, customCollection: string) => {
      if (!firebaseUser) {
        notify('info', 'Sign in to edit collections.');
        return;
      }
      const existing = watchlist.find((w) => w.animeId === animeId);
      await upsertWatchlistEntry(
        firebaseUser.uid,
        animeId,
        existing?.status ?? 'plan_to_watch',
        existing?.isFavorite ?? false,
        customCollection
      );
      notify(
        'success',
        customCollection.trim()
          ? `Added to "${customCollection.trim()}".`
          : 'Removed from collection.'
      );
    },
    [firebaseUser, watchlist, notify]
  );

  const toggleFavorite = useCallback(
    async (animeId: string) => {
      if (!firebaseUser) {
        notify('info', 'Sign in to favourite.');
        return;
      }
      const existing = watchlist.find((w) => w.animeId === animeId);
      const nextFav = !(existing?.isFavorite ?? false);
      const status = existing?.status ?? 'plan_to_watch';
      await upsertWatchlistEntry(
        firebaseUser.uid,
        animeId,
        status,
        nextFav,
        existing?.customCollection
      );
      notify('success', nextFav ? 'Favourited.' : 'Unfavourited.');
    },
    [firebaseUser, watchlist, notify]
  );

  const removeFromWatchlist = useCallback(
    async (animeId: string) => {
      if (!firebaseUser) return;
      await removeWatchlistEntry(firebaseUser.uid, animeId);
      notify('info', 'Removed.');
    },
    [firebaseUser, notify]
  );

  const recordPlaybackProgress = useCallback(
    async (
      entry: Omit<WatchHistoryEntry, 'userId' | 'lastWatchedAt'>,
      options?: { forceRemote?: boolean }
    ) => {
      const now = Date.now();
      const actorId = firebaseUser ? firebaseUser.uid : 'guest';

      setWatchHistory((prev) => {
        const filtered = prev.filter(
          (h) => !(h.animeId === entry.animeId && h.episodeId === entry.episodeId)
        );
        const next: WatchHistoryEntry[] = [
          { ...entry, userId: actorId, lastWatchedAt: now },
          ...filtered,
        ].slice(0, firebaseUser ? 250 : 40);
        if (!firebaseUser) {
          try {
            localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(next));
          } catch {
            // ignore
          }
        }
        return next;
      });

      if (!firebaseUser) return;

      const syncKey = `${firebaseUser.uid}__${entry.animeId}__${entry.episodeId}`;
      const lastSync = lastRemoteWatchSyncRef.current[syncKey] || 0;
      const shouldSyncRemote =
        Boolean(options?.forceRemote) ||
        Boolean(entry.completed) ||
        now - lastSync >= 45_000;

      if (!shouldSyncRemote) return;
      lastRemoteWatchSyncRef.current[syncKey] = now;

      await saveWatchProgress({
        ...entry,
        userId: firebaseUser.uid,
      });
    },
    [firebaseUser]
  );

  const getEpisodeProgress = useCallback(
    (animeId: string, episodeId: string) =>
      watchHistory.find((h) => h.animeId === animeId && h.episodeId === episodeId),
    [watchHistory]
  );

  const deleteWatchHistoryItem = useCallback(
    async (animeId: string, episodeId: string) => {
      setWatchHistory((prev) => {
        const next = prev.filter(
          (h) => !(h.animeId === animeId && h.episodeId === episodeId)
        );
        if (!firebaseUser) {
          try {
            localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(next));
          } catch {
            // ignore
          }
        }
        return next;
      });
      if (firebaseUser) {
        delete lastRemoteWatchSyncRef.current[`${firebaseUser.uid}__${animeId}__${episodeId}`];
        await deleteWatchHistoryEntry(firebaseUser.uid, animeId, episodeId);
      }
      notify('info', 'Removed.');
    },
    [firebaseUser, notify]
  );

  const deleteAnimeWatchHistory = useCallback(
    async (animeId: string) => {
      setWatchHistory((prev) => {
        const next = prev.filter((h) => h.animeId !== animeId);
        if (!firebaseUser) {
          try {
            localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(next));
          } catch {
            // ignore
          }
        }
        return next;
      });
      if (firebaseUser) {
        const prefix = `${firebaseUser.uid}__${animeId}__`;
        for (const key of Object.keys(lastRemoteWatchSyncRef.current)) {
          if (key.startsWith(prefix)) {
            delete lastRemoteWatchSyncRef.current[key];
          }
        }
        await deleteWatchHistoryByAnime(firebaseUser.uid, animeId);
      }
      notify('info', 'Removed.');
    },
    [firebaseUser, notify]
  );

  const clearWatchHistory = useCallback(async () => {
    setWatchHistory([]);
    if (!firebaseUser) {
      try {
        localStorage.removeItem(LOCAL_HISTORY_KEY);
      } catch {
        // ignore
      }
    } else {
      lastRemoteWatchSyncRef.current = {};
      await clearAllWatchHistory(firebaseUser.uid);
    }
    notify('success', 'History cleared.');
  }, [firebaseUser, notify]);

  const saveVideoSourceOverride = useCallback(
    async (animeId: string, episodeId: string, source: EpisodeStreamSources) => {
      if (!firebaseUser) {
        notify('error', 'Admin required.');
        return;
      }
      await saveAuthorizedVideoSource({
        animeId,
        episodeId,
        updatedBy: firebaseUser.uid,
        source,
      });
      setVideoSourcesMap((prev) => ({
        ...prev,
        [`${animeId}__${episodeId}`]: source,
      }));
      notify('success', 'Source saved.');
    },
    [firebaseUser, notify]
  );

  const saveAdminAnime = useCallback(
    async (anime: Anime) => {
      if (!firebaseUser) {
        notify('error', 'Admin required.');
        return;
      }
      await saveAnimeCatalogItem({ ...anime, deleted: false }, firebaseUser.uid);
      notify('success', `Saved "${anime.title}".`);
    },
    [firebaseUser, notify]
  );

  const deleteAdminAnime = useCallback(
    async (anime: Anime) => {
      if (!firebaseUser) {
        notify('error', 'Admin required.');
        return;
      }
      await saveAnimeCatalogItem({ ...anime, deleted: true, isFeatured: false }, firebaseUser.uid);
      notify('info', `Removed "${anime.title}".`);
    },
    [firebaseUser, notify]
  );

  const saveManagedGenres = useCallback(
    async (genres: string[]) => {
      if (!firebaseUser) {
        notify('error', 'Admin required.');
        return;
      }
      await saveSiteGenres(genres, firebaseUser.uid);
      notify('success', 'Genres updated.');
    },
    [firebaseUser, notify]
  );

  const announcementKey = liveSyncState.announcementEnabled
    ? `${liveSyncState.announcementTitle}::${liveSyncState.announcementMessage}`
    : '';
  const announcementDismissed =
    !liveSyncState.announcementEnabled ||
    (!liveSyncState.announcementTitle && !liveSyncState.announcementMessage) ||
    dismissedAnnouncementKey === announcementKey;

  const dismissAnnouncement = useCallback(() => {
    if (!announcementKey) return;
    setDismissedAnnouncementKey(announcementKey);
    try {
      localStorage.setItem('sora_dismissed_announcement', announcementKey);
    } catch {
      // ignore
    }
  }, [announcementKey]);

  const broadcastSyncToApps = useCallback(
    async (options?: {
      announcementEnabled?: boolean;
      announcementTitle?: string;
      announcementMessage?: string;
      mainWebUrl?: string;
    }) => {
      if (!firebaseUser) {
        notify('error', 'Admin required.');
        return;
      }
      if (options) {
        const next = await publishLiveAppSync({
          updatedBy: firebaseUser.uid,
          catalogRevision: liveSyncState.catalogRevision + 1,
          mangaRevision: liveSyncState.mangaRevision + 1,
          settingsRevision: liveSyncState.settingsRevision + 1,
          appBuildVersion: new Date().toISOString().slice(0, 19),
          mainWebUrl: options.mainWebUrl ?? liveSyncState.mainWebUrl,
          announcementEnabled: options.announcementEnabled,
          announcementTitle: options.announcementTitle,
          announcementMessage: options.announcementMessage,
        });
        setLiveSyncState(next);
        notify('success', 'Update published.');
      } else {
        const next = await bumpLiveAppSync({
          updatedBy: firebaseUser.uid,
          bumpCatalog: true,
          bumpManga: true,
          bumpSettings: true,
          appBuildVersion: new Date().toISOString().slice(0, 19),
        });
        setLiveSyncState(next);
        notify('success', 'Apps synced.');
      }
    },
    [firebaseUser, liveSyncState, notify]
  );

  const value = useMemo<LibraryContextValue>(
    () => ({
      catalog,
      allKnownAnime,
      heroFeaturedAnime,
      activeGenres,
      recentSearches,
      addRecentSearch,
      removeRecentSearch,
      clearRecentSearches,
      getAnimeBySlug,
      cacheExternalAnime,
      fetchOrGetAnimeBySlug,
      enrichAnimeSeasons,
      loadLiveSeasons,
      isLoadingLiveSeasons,
      getEpisodeById,
      watchlist,
      customCollections,
      watchHistory,
      videoSourcesMap,
      notifications,
      toasts,
      notify,
      dismissToast,
      markNotificationRead,
      markAllNotificationsRead,
      clearNotifications,
      getWatchlistEntry,
      setWatchlistStatus,
      setWatchlistCollection,
      toggleFavorite,
      removeFromWatchlist,
      recordPlaybackProgress,
      getEpisodeProgress,
      deleteWatchHistoryItem,
      deleteAnimeWatchHistory,
      clearWatchHistory,
      saveVideoSourceOverride,
      saveAdminAnime,
      deleteAdminAnime,
      saveManagedGenres,
      liveSyncState,
      announcementDismissed,
      dismissAnnouncement,
      broadcastSyncToApps,
    }),
    [
      catalog,
      allKnownAnime,
      heroFeaturedAnime,
      activeGenres,
      recentSearches,
      addRecentSearch,
      removeRecentSearch,
      clearRecentSearches,
      getAnimeBySlug,
      cacheExternalAnime,
      fetchOrGetAnimeBySlug,
      enrichAnimeSeasons,
      loadLiveSeasons,
      isLoadingLiveSeasons,
      getEpisodeById,
      watchlist,
      customCollections,
      watchHistory,
      videoSourcesMap,
      notifications,
      toasts,
      notify,
      dismissToast,
      markNotificationRead,
      markAllNotificationsRead,
      clearNotifications,
      getWatchlistEntry,
      setWatchlistStatus,
      setWatchlistCollection,
      toggleFavorite,
      removeFromWatchlist,
      recordPlaybackProgress,
      getEpisodeProgress,
      deleteWatchHistoryItem,
      deleteAnimeWatchHistory,
      clearWatchHistory,
      saveVideoSourceOverride,
      saveAdminAnime,
      deleteAdminAnime,
      saveManagedGenres,
      liveSyncState,
      announcementDismissed,
      dismissAnnouncement,
      broadcastSyncToApps,
    ]
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used inside LibraryProvider');
  return ctx;
}
