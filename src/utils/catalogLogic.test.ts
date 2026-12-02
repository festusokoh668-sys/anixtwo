import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BROWSE_FILTERS,
  buildHeroTrailerEmbedUrl,
  buildHeroTrendingSlides,
  computeCommunityRatingStats,
  filterAndSortAnime,
  findAdjacentEpisodes,
  formatDuration,
  formatRemainingTime,
  formatSeasonSummary,
  getCardBadges,
  getCatalogByDiscoverTab,
  getContinueWatchingItems,
  getPersonalizedRecommendations,
  getSearchSuggestions,
  isEpisodeCompleted,
  mergeCatalogWithOverrides,
  pickRandomSlideIndex,
  sanitizeYoutubeVideoId,
  validateAuthCredentials,
  validateReviewInput,
} from './catalogLogic';
import { CURATED_TRAILER_YOUTUBE_IDS } from '../data/animeCatalog';
import type { Anime, AnimeReview, WatchHistoryEntry, WatchlistEntry } from '../types/anime';

const sampleCatalog: Anime[] = [
  {
    id: 'astral-eclipse',
    slug: 'astral-eclipse',
    title: 'Astral Eclipse',
    alternativeTitle: 'Hoshikage no Gekishoku',
    synopsis: 'A swordswoman guards Neo-Edo under a violet moon.',
    genres: ['Action', 'Fantasy', 'Supernatural'],
    releaseYear: 2026,
    studio: 'Studio Tsukimi',
    director: 'Renji Sato',
    communityRating: 9.2,
    ratingCount: 100,
    popularityScore: 98,
    totalSeasons: 1,
    episodeCount: 2,
    type: 'TV Series',
    airingStatus: 'Currently Airing',
    contentRating: 'TV-14',
    posterImage: '/a.jpg',
    coverImage: '/a-cover.jpg',
    collections: ['trending', 'popular'],
    isTrending: true,
    isNewRelease: true,
    isHD: true,
    watchCount: 250000,
    similarIds: ['velvet-orbit'],
    seasons: [
      {
        seasonNumber: 1,
        title: 'Season 1',
        episodes: [
          {
            id: 'ep-1',
            seasonNumber: 1,
            episodeNumber: 1,
            title: 'Lunar Blade',
            description: 'First episode',
            durationSeconds: 1440,
            thumbnail: '/t1.jpg',
            airedDate: '2026-10-01',
            sources: {
              sourceType: 'mp4',
              url1080p: '/media/astral-1080.mp4',
              url720p: '/media/astral-720.mp4',
              url480p: '/media/astral-720.mp4',
              embedUrl: '',
              licenseNote: 'Licensed',
            },
            subtitles: [],
          },
          {
            id: 'ep-2',
            seasonNumber: 1,
            episodeNumber: 2,
            title: 'Sakura Ashes',
            description: 'Second episode',
            durationSeconds: 1440,
            thumbnail: '/t2.jpg',
            airedDate: '2026-10-08',
            sources: {
              sourceType: 'mp4',
              url1080p: '/media/astral-1080.mp4',
              url720p: '/media/astral-720.mp4',
              url480p: '/media/astral-720.mp4',
              embedUrl: '',
              licenseNote: 'Licensed',
            },
            subtitles: [],
          },
        ],
      },
    ],
  },
  {
    id: 'velvet-orbit',
    slug: 'velvet-orbit',
    title: 'Velvet Orbit',
    alternativeTitle: 'Shinku no Kido',
    synopsis: 'Orbital mechanics and mecha pilots defend Earth ring.',
    genres: ['Sci-Fi', 'Mecha', 'Drama'],
    releaseYear: 2024,
    studio: 'Orbital Works',
    director: 'Aoi Takahashi',
    communityRating: 8.6,
    ratingCount: 50,
    popularityScore: 84,
    totalSeasons: 1,
    episodeCount: 1,
    type: 'Movie',
    airingStatus: 'Finished Airing',
    contentRating: 'PG-13',
    posterImage: '/b.jpg',
    coverImage: '/b-cover.jpg',
    collections: ['movies', 'hidden_gems'],
    hasSub: true,
    hasDub: false,
    watchCount: 120000,
    similarIds: ['astral-eclipse'],
    seasons: [],
  },
  {
    id: 'arcane-echo',
    slug: 'arcane-echo',
    title: 'Arcane Echo',
    alternativeTitle: 'Mahou Hibiki',
    synopsis: 'Fantasy scholars uncover ancient runes beneath the academy.',
    genres: ['Fantasy', 'Mystery', 'Action'],
    releaseYear: 2011,
    studio: 'Studio Tsukimi',
    director: 'Renji Sato',
    communityRating: 9.0,
    ratingCount: 80,
    popularityScore: 91,
    totalSeasons: 1,
    episodeCount: 1,
    type: 'OVA',
    airingStatus: 'Upcoming',
    contentRating: 'TV-14',
    posterImage: '/c.jpg',
    coverImage: '/c-cover.jpg',
    collections: ['recommended', 'classic'],
    hasSub: true,
    hasDub: true,
    watchCount: 60000,
    similarIds: ['astral-eclipse'],
    seasons: [],
  },
];

test('filterAndSortAnime filters by alternative title, genre, series type, audioFilter, and sorts accurately', () => {
  const byAlt = filterAndSortAnime(sampleCatalog, {
    ...DEFAULT_BROWSE_FILTERS,
    query: 'Hoshikage',
  });
  assert.equal(byAlt.length, 1);
  assert.equal(byAlt[0].id, 'astral-eclipse');

  const bySeries = filterAndSortAnime(sampleCatalog, {
    ...DEFAULT_BROWSE_FILTERS,
    type: 'series',
  });
  assert.equal(bySeries.length, 2);

  const byDub = filterAndSortAnime(sampleCatalog, {
    ...DEFAULT_BROWSE_FILTERS,
    audioFilter: 'dub',
  });
  assert.deepEqual(
    byDub.map((a) => a.id),
    ['arcane-echo']
  );

  const byMostWatched = filterAndSortAnime(sampleCatalog, {
    ...DEFAULT_BROWSE_FILTERS,
    sortBy: 'most_watched',
  });
  assert.deepEqual(
    byMostWatched.map((a) => a.id),
    ['astral-eclipse', 'velvet-orbit', 'arcane-echo']
  );
});

test('mergeCatalogWithOverrides applies admin edits, additions, and soft-deletes', () => {
  const overrides: Anime[] = [
    { ...sampleCatalog[0], title: 'Astral Eclipse: Directors Cut', isFeatured: true },
    { ...sampleCatalog[1], deleted: true },
    {
      ...sampleCatalog[0],
      id: 'new-admin-anime',
      slug: 'new-admin-anime',
      title: 'Crimson Moon Sonata',
    },
  ];
  const merged = mergeCatalogWithOverrides(sampleCatalog, overrides);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].title, 'Astral Eclipse: Directors Cut');
  assert.equal(merged.some((a) => a.id === 'velvet-orbit'), false);
  assert.equal(merged.some((a) => a.id === 'new-admin-anime'), true);
});

test('getPersonalizedRecommendations ranks unseen genre/studio matches first', () => {
  const history: WatchHistoryEntry[] = [
    {
      userId: 'u1',
      animeId: 'astral-eclipse',
      episodeId: 'ep-1',
      episodeNumber: 1,
      episodeTitle: 'Lunar Blade',
      positionSeconds: 1400,
      durationSeconds: 1440,
      completed: true,
      lastWatchedAt: 100,
    },
  ];
  const watchlist: WatchlistEntry[] = [];
  const rec = getPersonalizedRecommendations(sampleCatalog, history, watchlist, 3);
  assert.equal(rec.items[0].id, 'arcane-echo');
  assert.match(rec.reason, /Action|Fantasy/);
});

test('getCardBadges and getCatalogByDiscoverTab return accurate labels and slices', () => {
  assert.deepEqual(getCardBadges(sampleCatalog[0]), ['TRENDING', 'NEW']);
  assert.equal(getCatalogByDiscoverTab(sampleCatalog, 'upcoming')[0].id, 'arcane-echo');
  assert.equal(getCatalogByDiscoverTab(sampleCatalog, 'completed')[0].id, 'velvet-orbit');
  assert.equal(getCatalogByDiscoverTab(sampleCatalog, 'movies')[0].id, 'velvet-orbit');
  assert.deepEqual(
    getCatalogByDiscoverTab(sampleCatalog, 'series').map((a) => a.id),
    ['astral-eclipse', 'arcane-echo']
  );
  assert.equal(getCatalogByDiscoverTab(sampleCatalog, 'dubbed')[0].id, 'arcane-echo');
  assert.equal(getCatalogByDiscoverTab(sampleCatalog, 'classics')[0].id, 'arcane-echo');
  assert.equal(getCatalogByDiscoverTab(sampleCatalog, 'hidden_gems')[0].id, 'velvet-orbit');
});

test('getSearchSuggestions prioritizes prefix matches', () => {
  const suggestions = getSearchSuggestions(sampleCatalog, 'vel');
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].id, 'velvet-orbit');
});

test('isEpisodeCompleted respects the 85% completion threshold', () => {
  assert.equal(isEpisodeCompleted(20, 24), false);
  assert.equal(isEpisodeCompleted(21, 24), true);
  assert.equal(isEpisodeCompleted(0, 0), false);
});

test('formatDuration and formatRemainingTime produce readable formats', () => {
  assert.equal(formatDuration(125), '2:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatRemainingTime(60, 240), '3m left');
  assert.equal(formatRemainingTime(240, 240), 'Finished');
});

test('computeCommunityRatingStats aggregates base and user reviews cleanly', () => {
  const reviews: AnimeReview[] = [
    {
      id: 'astral-eclipse__u1',
      animeId: 'astral-eclipse',
      userId: 'u1',
      authorName: 'Kaito',
      authorPhoto: '',
      rating: 10,
      title: 'Masterpiece',
      body: 'Stunning sakuga and soundtrack.',
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];
  const stats = computeCommunityRatingStats(9.0, 9, reviews);
  assert.equal(stats.totalCount, 10);
  assert.equal(stats.averageRating, 9.1);
});

test('validateReviewInput and validateAuthCredentials enforce schema bounds', () => {
  assert.ok(validateReviewInput({ rating: 11, title: 'Ok', body: 'Long enough body text' }));
  assert.ok(validateReviewInput({ rating: 8, title: 'Ok', body: 'Too short' }));
  assert.equal(
    validateReviewInput({ rating: 9, title: 'Great', body: 'Incredible direction and pacing.' }),
    null
  );

  assert.ok(validateAuthCredentials({ mode: 'login', email: 'bad-email', password: '123' }));
  assert.ok(
    validateAuthCredentials({
      mode: 'register',
      email: 'a@b.com',
      password: 'password123',
      displayName: 'A',
    })
  );
  assert.equal(
    validateAuthCredentials({
      mode: 'register',
      email: 'a@b.com',
      password: 'password123',
      displayName: 'Kuro',
    }),
    null
  );
});

test('getContinueWatchingItems resolves latest episode per anime and retains recently completed series', () => {
  const history: WatchHistoryEntry[] = [
    {
      userId: 'u1',
      animeId: 'astral-eclipse',
      episodeId: 'ep-1',
      episodeNumber: 1,
      episodeTitle: 'Lunar Blade',
      positionSeconds: 1400,
      durationSeconds: 1440,
      completed: true,
      lastWatchedAt: 100,
    },
    {
      userId: 'u1',
      animeId: 'astral-eclipse',
      episodeId: 'ep-2',
      episodeNumber: 2,
      episodeTitle: 'Sakura Ashes',
      positionSeconds: 720,
      durationSeconds: 1440,
      completed: false,
      lastWatchedAt: 200,
    },
  ];
  const items = getContinueWatchingItems(history, sampleCatalog);
  assert.equal(items.length, 1);
  assert.equal(items[0].episode.id, 'ep-2');
  assert.equal(items[0].progressPercent, 50);

  // When an anime's latest watched episode is completed, it stays in Continue Watching
  const finishedHistory: WatchHistoryEntry[] = [
    {
      userId: 'u1',
      animeId: 'astral-eclipse',
      episodeId: 'ep-2',
      episodeNumber: 2,
      episodeTitle: 'Sakura Ashes',
      positionSeconds: 1440,
      durationSeconds: 1440,
      completed: true,
      lastWatchedAt: 300,
    },
  ];
  const finishedItems = getContinueWatchingItems(finishedHistory, sampleCatalog);
  assert.equal(finishedItems.length, 1);
  assert.equal(finishedItems[0].progressPercent, 100);
});

test('findAdjacentEpisodes resolves prev and next across episodes', () => {
  const { previous, current, next } = findAdjacentEpisodes(sampleCatalog[0], 'ep-1');
  assert.equal(previous, null);
  assert.equal(current?.id, 'ep-1');
  assert.equal(next?.id, 'ep-2');
});

test('formatSeasonSummary formats movies, singular, and plural seasons cleanly', () => {
  assert.equal(formatSeasonSummary(sampleCatalog[0]), '1 Season');
  assert.equal(formatSeasonSummary(sampleCatalog[1]), 'Movie');
  assert.equal(
    formatSeasonSummary({ type: 'TV Series', totalSeasons: 3, seasons: [] }),
    '3 Seasons'
  );
});

test('buildHeroTrendingSlides returns at least 10 unique trending/popular anime when catalog allows', () => {
  const largeCatalog: Anime[] = Array.from({ length: 14 }, (_, idx) => ({
    ...sampleCatalog[0],
    id: `anime-${idx + 1}`,
    slug: `anime-${idx + 1}`,
    title: `Anime ${idx + 1}`,
    popularityScore: 100 - idx,
    isTrending: idx < 11,
    collections: idx < 11 ? ['trending'] : ['popular'],
  }));
  const slides = buildHeroTrendingSlides(largeCatalog, 12);
  assert.equal(slides.length, 12);
  assert.equal(new Set(slides.map((s) => s.id)).size, 12);
  assert.equal(slides[0].id, 'anime-1');
});

test('pickRandomSlideIndex avoids repeating the previous starting index on reload', () => {
  assert.equal(pickRandomSlideIndex(0, null), 0);
  assert.equal(pickRandomSlideIndex(1, 0), 0);
  // Even if rng returns 0 (matching lastIndex=0), picker rotates away from lastIndex
  const next = pickRandomSlideIndex(10, 0, () => 0);
  assert.notEqual(next, 0);
  assert.ok(next >= 0 && next < 10);
});

test('sanitizeYoutubeVideoId trims whitespace, parses URLs, and rejects unsafe input', () => {
  assert.equal(sanitizeYoutubeVideoId('LHtdKWJdif4\t'), 'LHtdKWJdif4');
  assert.equal(
    sanitizeYoutubeVideoId('https://www.youtube.com/watch?v=HkIKAnwLZCw&t=5s'),
    'HkIKAnwLZCw'
  );
  assert.equal(sanitizeYoutubeVideoId('https://youtu.be/RIyb52EMx8c'), 'RIyb52EMx8c');
  assert.equal(sanitizeYoutubeVideoId('javascript:alert(1)'), undefined);
  assert.equal(sanitizeYoutubeVideoId('too-short'), undefined);
});

test('buildHeroTrailerEmbedUrl builds muted autoplaying nocookie embed URLs', () => {
  const url = buildHeroTrailerEmbedUrl('HkIKAnwLZCw', {
    startSeconds: 6,
    origin: 'https://twintails.cc.cd',
  });
  assert.ok(url);
  assert.ok(url.startsWith('https://www.youtube-nocookie.com/embed/HkIKAnwLZCw?'));
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('autoplay'), '1');
  assert.equal(parsed.searchParams.get('mute'), '1');
  assert.equal(parsed.searchParams.get('controls'), '0');
  assert.equal(parsed.searchParams.get('playsinline'), '1');
  assert.equal(parsed.searchParams.get('playlist'), 'HkIKAnwLZCw');
  assert.equal(parsed.searchParams.get('origin'), 'https://twintails.cc.cd');
  assert.equal(buildHeroTrailerEmbedUrl('bad<script>'), null);
});

test('curated trailer map supplies valid 11-char YouTube IDs for featured anime', () => {
  const entries = Object.entries(CURATED_TRAILER_YOUTUBE_IDS);
  assert.ok(entries.length >= 30);
  for (const [, ytId] of entries) {
    assert.equal(sanitizeYoutubeVideoId(ytId), ytId);
  }
});


