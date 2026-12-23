import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Anime, Episode } from '../types/anime';
import {
  DISCOVERY_STREAM_CONFIGS,
  buildDiscoveryQuerySpec,
  buildEpisodeRanges,
  calculateSelectedEpisodesBytes,
  estimateEpisodeDownloadBytes,
  formatDownloadSpeed,
  formatMbSize,
  getAnimeDedupeKeys,
  pickFreshDownloadableAnimeBatch,
  pickOtherDownloadableAnime,
  resolveDownloadableSeasonEpisodes,
} from './batchDownloadLogic';

function makeEpisode(num: number, seasonNumber = 1): Episode {
  return {
    id: `ep-${seasonNumber}-${num}`,
    seasonNumber,
    episodeNumber: num,
    title: `Episode ${num}`,
    description: '',
    durationSeconds: 1440,
    thumbnail: '',
    airedDate: '',
    sources: {
      sourceType: 'unavailable',
      url1080p: '',
      url720p: '',
      url480p: '',
      embedUrl: '',
      licenseNote: '',
    },
    subtitles: [],
  };
}

function makeAnime(overrides: Partial<Anime> = {}): Anime {
  return {
    id: overrides.id || 'a1',
    slug: overrides.slug || 'test-anime',
    title: overrides.title || 'Test Anime',
    alternativeTitle: '',
    synopsis: '',
    genres: ['Action'],
    releaseYear: 2024,
    studio: 'Studio',
    director: 'Director',
    communityRating: overrides.communityRating ?? 9.2,
    ratingCount: 100,
    popularityScore: 90,
    totalSeasons: 1,
    episodeCount: overrides.episodeCount ?? 120,
    type: overrides.type || 'TV Series',
    airingStatus: 'Finished Airing',
    contentRating: 'PG-13',
    posterImage: '',
    coverImage: '',
    collections: [],
    seasons: overrides.seasons ?? [
      {
        seasonNumber: 1,
        title: 'Season 1',
        episodes: Array.from({ length: 120 }, (_, i) => makeEpisode(i + 1)),
      },
    ],
    similarIds: [],
    hasSub: true,
    hasDub: true,
    isTrending: overrides.isTrending ?? false,
    isNewRelease: false,
  };
}

describe('batchDownloadLogic', () => {
  it('groups episodes into MovieBox-style buckets of 50 (1-50, 51-100, 101-120)', () => {
    const eps = Array.from({ length: 120 }, (_, i) => makeEpisode(120 - i));
    const ranges = buildEpisodeRanges(eps, 50);

    assert.equal(ranges.length, 3);
    assert.equal(ranges[0].label, '1–50');
    assert.equal(ranges[0].episodes.length, 50);
    assert.equal(ranges[0].startEpisode, 1);
    assert.equal(ranges[0].endEpisode, 50);

    assert.equal(ranges[1].label, '51–100');
    assert.equal(ranges[1].episodes.length, 50);
    assert.equal(ranges[1].startEpisode, 51);
    assert.equal(ranges[1].endEpisode, 100);

    assert.equal(ranges[2].label, '101–120');
    assert.equal(ranges[2].episodes.length, 20);
    assert.equal(ranges[2].startEpisode, 101);
    assert.equal(ranges[2].endEpisode, 120);
  });

  it('fills contiguous downloadable episodes when catalog summary only hydrated initial episodes', () => {
    const anime = makeAnime({
      slug: 'one-piece-sample',
      episodeCount: 125,
      seasons: [
        {
          seasonNumber: 1,
          title: 'Season 1',
          episodes: [makeEpisode(1), makeEpisode(2)],
        },
      ],
    });

    const { episodes } = resolveDownloadableSeasonEpisodes(anime, 1);
    assert.equal(episodes.length, 125);
    assert.equal(episodes[0].episodeNumber, 1);
    assert.equal(episodes[49].episodeNumber, 50);
    assert.equal(episodes[99].episodeNumber, 100);
    assert.equal(episodes[124].episodeNumber, 125);
  });

  it('formats download speeds accurately in B/s, KB/s, and MB/s', () => {
    assert.equal(formatDownloadSpeed(0), '');
    assert.equal(formatDownloadSpeed(800), '800 B/s');
    assert.equal(formatDownloadSpeed(512 * 1024), '512 KB/s');
    assert.equal(formatDownloadSpeed(2.4 * 1024 * 1024), '2.4 MB/s');
    assert.equal(formatDownloadSpeed(14.2 * 1024 * 1024), '14 MB/s');
  });

  it('recommends other anime to download while prioritizing unsaved trending titles', () => {
    const catalog = [
      makeAnime({ id: '1', slug: 'saved-one', title: 'Saved Show', isTrending: true, communityRating: 9.8 }),
      makeAnime({ id: '2', slug: 'queued-two', title: 'Queued Show', isTrending: true, communityRating: 9.6 }),
      makeAnime({ id: '3', slug: 'fresh-three', title: 'Fresh Hit', isTrending: true, communityRating: 9.5 }),
      makeAnime({ id: '4', slug: 'fresh-four', title: 'Fresh Gem', isTrending: false, communityRating: 9.1 }),
    ];

    const picks = pickOtherDownloadableAnime(
      catalog,
      new Set(['saved-one']),
      new Set(['queued-two']),
      2
    );

    assert.deepEqual(
      picks.map((p) => p.slug),
      ['fresh-three', 'fresh-four']
    );

    const nextBatch = pickOtherDownloadableAnime(
      catalog,
      new Set(['saved-one']),
      new Set(['queued-two']),
      2,
      1
    );
    assert.deepEqual(
      nextBatch.map((p) => p.slug),
      ['saved-one', 'queued-two']
    );
  });

  it('varies episode MB estimates per anime/episode, scales by quality and duration, and prefers real probed sizes', () => {
    const opEp1 = { ...makeEpisode(1), id: 'one-piece-s1-e1' };
    const opEp2 = { ...makeEpisode(2), id: 'one-piece-s1-e2' };
    const aotEp1 = { ...makeEpisode(1), id: 'attack-on-titan-s1-e1' };
    const opEp1Long = { ...opEp1, durationSeconds: 2880 };

    const op1_360 = estimateEpisodeDownloadBytes(opEp1, '360p');
    const op2_360 = estimateEpisodeDownloadBytes(opEp2, '360p');
    const aot1_360 = estimateEpisodeDownloadBytes(aotEp1, '360p');
    const op1_1080 = estimateEpisodeDownloadBytes(opEp1, '1080p');
    const op1Long_1080 = estimateEpisodeDownloadBytes(opEp1Long, '1080p');

    // Different episodes and different anime must not all be cloned 50 MB / 50 MB
    assert.notEqual(op1_360, op2_360);
    assert.notEqual(op1_360, aot1_360);
    // Higher quality and longer duration increase size proportionally
    assert.ok(op1_1080 > op1_360);
    assert.equal(op1Long_1080, op1_1080 * 2);

    // Combined total sums each selected episode accurately
    const combinedEst = calculateSelectedEpisodesBytes(
      [opEp1, opEp2],
      new Set([opEp1.id, opEp2.id]),
      '360p'
    );
    assert.equal(combinedEst, op1_360 + op2_360);

    // Real probed byte overrides (e.g. 64 MB + 41 MB = 105 MB) take precedence
    const resolvedMap = new Map<string, number>([
      [opEp1.id, 64 * 1024 * 1024],
      [opEp2.id, 41 * 1024 * 1024],
    ]);
    const totalResolved = calculateSelectedEpisodesBytes(
      [opEp1, opEp2],
      new Set([opEp1.id, opEp2.id]),
      '360p',
      resolvedMap
    );
    assert.equal(formatMbSize(totalResolved), '105 MB');
  });

  it('cycles discovery queries across varied genres/formats before advancing pages', () => {
    const first = buildDiscoveryQuerySpec(0);
    const second = buildDiscoveryQuerySpec(1);
    const wrapCycle = buildDiscoveryQuerySpec(DISCOVERY_STREAM_CONFIGS.length);
    const distinctGenresOrFormats = new Set(
      Array.from({ length: DISCOVERY_STREAM_CONFIGS.length }, (_, i) => {
        const s = buildDiscoveryQuerySpec(i);
        return `${s.sort}:${s.genre || 'ALL'}:${s.format || 'ANY'}`;
      })
    );

    assert.equal(first.page, 1);
    assert.notDeepEqual(first, second);
    assert.equal(distinctGenresOrFormats.size, DISCOVERY_STREAM_CONFIGS.length);
    assert.equal(wrapCycle.page, 2);
    assert.equal(wrapCycle.sort, first.sort);
  });

  it('never repeats seen anime across consecutive refreshes and maximizes genre variety', () => {
    const pool: Anime[] = [
      { ...makeAnime({ id: 'a1', slug: 'a1', title: 'Sword Zero' }), genres: ['Action'], type: 'TV Series' },
      { ...makeAnime({ id: 'a2', slug: 'a2', title: 'Blade One' }), genres: ['Action'], type: 'TV Series' },
      { ...makeAnime({ id: 'a3', slug: 'a3', title: 'Magic Realm' }), genres: ['Fantasy'], type: 'TV Series' },
      { ...makeAnime({ id: 'a4', slug: 'a4', title: 'Star Drifter' }), genres: ['Sci-Fi'], type: 'Movie' },
      { ...makeAnime({ id: 'a5', slug: 'a5', title: 'Love Letter' }), genres: ['Romance'], type: 'TV Series' },
      { ...makeAnime({ id: 'a6', slug: 'a6', title: 'Dark Clue' }), genres: ['Mystery'], type: 'TV Series' },
      { ...makeAnime({ id: 'a7', slug: 'a7', title: 'Court Aces' }), genres: ['Sports'], type: 'TV Series' },
      { ...makeAnime({ id: 'a8', slug: 'a8', title: 'Ghost House' }), genres: ['Horror'], type: 'OVA' },
      // Duplicate by title should also be deduplicated
      { ...makeAnime({ id: 'anilist-100', slug: 'anilist-100', title: 'Sword Zero!' }), genres: ['Action'], type: 'TV Series' },
    ];

    const seenKeys = new Set<string>();
    const batch1 = pickFreshDownloadableAnimeBatch({
      pool,
      savedSlugs: new Set(),
      activeSlugs: new Set(),
      seenKeys,
      limit: 4,
    });
    assert.equal(batch1.items.length, 4);
    assert.equal(batch1.resetSeenKeys, false);
    // First 4 picks prioritize distinct genres/types instead of taking two Action shows first
    const batch1Genres = new Set(batch1.items.map((x) => x.genres[0]));
    assert.equal(batch1Genres.size, 4);

    for (const item of batch1.items) {
      for (const key of getAnimeDedupeKeys(item)) seenKeys.add(key);
    }

    const batch2 = pickFreshDownloadableAnimeBatch({
      pool,
      savedSlugs: new Set(),
      activeSlugs: new Set(),
      seenKeys,
      limit: 4,
    });
    assert.equal(batch2.items.length, 4);
    assert.equal(batch2.resetSeenKeys, false);

    const overlap = batch2.items.filter((b2) => batch1.items.some((b1) => b1.id === b2.id));
    assert.equal(overlap.length, 0);
    // Duplicate 'anilist-100' matching 'Sword Zero' must never appear
    assert.equal(batch2.items.some((x) => x.id === 'anilist-100'), false);
  });
});

