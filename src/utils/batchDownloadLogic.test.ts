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
  });

  it('estimates episode MB sizes cleanly and computes combined total MB for multiple selected episodes', () => {
    const ep1 = makeEpisode(1);
    const ep2 = makeEpisode(2);
    const epLong = { ...makeEpisode(3), durationSeconds: 2880 };

    // 1080p standard 24-min episode = 354 MB
    assert.equal(formatMbSize(estimateEpisodeDownloadBytes(ep1, '1080p')), '354 MB');
    // Double-length episode scales proportionally
    assert.equal(formatMbSize(estimateEpisodeDownloadBytes(epLong, '1080p')), '708 MB');

    // Selecting two 50 MB episodes (360p) totals 100 MB
    const total50x2 = calculateSelectedEpisodesBytes(
      [ep1, ep2],
      new Set([ep1.id, ep2.id]),
      '360p'
    );
    assert.equal(formatMbSize(total50x2), '100 MB');

    // Resolved real byte overrides (e.g. 330 MB) take precedence
    const resolvedMap = new Map<string, number>([[ep1.id, 330 * 1024 * 1024]]);
    const totalResolved = calculateSelectedEpisodesBytes(
      [ep1, ep2],
      new Set([ep1.id]),
      '720p',
      resolvedMap
    );
    assert.equal(formatMbSize(totalResolved), '330 MB');
  });
});

