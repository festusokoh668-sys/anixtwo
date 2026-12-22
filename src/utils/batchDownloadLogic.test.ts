import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Anime, Episode } from '../types/anime';
import {
  buildEpisodeRanges,
  calculateSelectedEpisodesBytes,
  estimateEpisodeDownloadBytes,
  formatDownloadSpeed,
  formatMbSize,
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
});

