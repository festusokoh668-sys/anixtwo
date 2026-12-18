import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSeasonDisplayTitle,
  cleanStreamingEpisodeTitle,
  computeSeasonEpisodeCount,
  parseStreamingEpisodeNumber,
  shouldFollowSeasonRelation,
} from './animeSeasonsResolver.ts';
import {
  findEpisodeByIdWithFallback,
  mergeAnimeWithLiveSeasons,
  mergeSeasonInfoLists,
  normalizeAnimeContiguousSeasons,
} from './seasonMergeLogic.ts';
import { CURATED_SEASON_BLUEPRINTS } from '../data/catalogSeasonBlueprints.ts';
import { ANIME_CATALOGUE } from '../data/animeCatalog.ts';
import {
  estimateHlsPlaylistBytes,
  parseHlsPlaylist,
  pickVariantForQuality,
  sanitizeDownloadFilename,
} from './episodeDownloadServer.ts';
import type { Anime } from '../types/anime.ts';
import { createUnavailableSources } from './anilistMapper.ts';

function makeSampleAnime(): Anime {
  return {
    id: 'sample-anime',
    slug: 'sample-anime',
    title: 'Sample Quest',
    alternativeTitle: 'Sample Quest JP',
    synopsis: 'A test anime.',
    genres: ['Action'],
    releaseYear: 2024,
    studio: 'Studio Test',
    director: 'Director Test',
    communityRating: 8.7,
    ratingCount: 500,
    popularityScore: 90,
    totalSeasons: 1,
    episodeCount: 12,
    type: 'TV Series',
    airingStatus: 'Finished Airing',
    contentRating: 'TV-14',
    posterImage: 'https://example.com/poster.jpg',
    coverImage: 'https://example.com/cover.jpg',
    collections: ['popular'],
    similarIds: [],
    seasons: [
      {
        seasonNumber: 1,
        title: 'Season 1',
        episodes: [
          {
            id: 'sample-anime-s1e1',
            seasonNumber: 1,
            episodeNumber: 1,
            title: 'The Beginning',
            description: 'First episode.',
            durationSeconds: 1440,
            thumbnail: 'https://example.com/ep1.jpg',
            airedDate: '2024',
            sources: createUnavailableSources(),
            subtitles: [],
          },
          {
            id: 'sample-anime-s1e2',
            seasonNumber: 1,
            episodeNumber: 2,
            title: 'Second Step',
            description: 'Second episode.',
            durationSeconds: 1440,
            thumbnail: 'https://example.com/ep2.jpg',
            airedDate: '2024',
            sources: createUnavailableSources(),
            subtitles: [],
          },
          {
            id: 'sample-anime-s1e12',
            seasonNumber: 1,
            episodeNumber: 12,
            title: 'Season Finale',
            description: 'Last episode.',
            durationSeconds: 1440,
            thumbnail: 'https://example.com/ep12.jpg',
            airedDate: '2024',
            sources: createUnavailableSources(),
            subtitles: [],
          },
        ],
      },
    ],
  };
}

describe('animeSeasonsResolver helpers', () => {
  it('computes accurate episode counts for finished, ongoing, and movie entries', () => {
    assert.equal(computeSeasonEpisodeCount({ episodes: 26 }), 26);
    assert.equal(
      computeSeasonEpisodeCount({ episodes: null, nextAiringEpisode: { episode: 1181 } }),
      1180
    );
    assert.equal(
      computeSeasonEpisodeCount({
        episodes: null,
        streamingEpisodes: [{ title: 'Episode 1 - Start' }, { title: 'Episode 8 - Climax' }],
      }),
      8
    );
    assert.equal(computeSeasonEpisodeCount({ episodes: null, format: 'MOVIE' }), 1);
  });

  it('parses and cleans streaming episode titles cleanly', () => {
    assert.equal(parseStreamingEpisodeNumber('Episode 12 - Arise'), 12);
    assert.equal(parseStreamingEpisodeNumber('Ep. 104 - Battle Begins'), 104);
    assert.equal(cleanStreamingEpisodeTitle('Episode 12 - Arise', 12), 'Arise');
    assert.equal(cleanStreamingEpisodeTitle('Episode 7', 7), 'Episode 7');
  });

  it('filters season relations to exclude unreleased titles and 1-ep promo ONAs', () => {
    assert.equal(
      shouldFollowSeasonRelation({ type: 'ANIME', format: 'TV', status: 'FINISHED', episodes: 13 }, 'TV'),
      true
    );
    assert.equal(
      shouldFollowSeasonRelation({ type: 'ANIME', format: 'TV', status: 'NOT_YET_RELEASED' }, 'TV'),
      false
    );
    assert.equal(
      shouldFollowSeasonRelation({ type: 'ANIME', format: 'ONA', status: 'FINISHED', episodes: 1 }, 'TV'),
      false
    );
    assert.equal(
      shouldFollowSeasonRelation({ type: 'ANIME', format: 'ONA', status: 'FINISHED', episodes: 12 }, 'TV'),
      true
    );
    assert.equal(
      shouldFollowSeasonRelation({ type: 'ANIME', format: 'MOVIE', status: 'FINISHED', episodes: 1 }, 'TV'),
      false
    );
  });

  it('formats concise multi-season display titles', () => {
    const title = buildSeasonDisplayTitle(
      { id: 176496, title: { english: 'Solo Leveling Season 2 -Arise from the Shadow-' } },
      2,
      2,
      'Solo Leveling'
    );
    assert.equal(title, 'Season 2: Arise from the Shadow');
  });
});

describe('seasonMergeLogic contiguous episode generation', () => {
  it('fills every skipped episode in ascending order 1..12 while keeping curated titles', () => {
    const normalized = normalizeAnimeContiguousSeasons(makeSampleAnime());
    const eps = normalized.seasons[0].episodes;
    assert.equal(eps.length, 12);
    assert.deepEqual(
      eps.map((e) => e.episodeNumber),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    );
    assert.equal(eps[0].title, 'The Beginning');
    assert.equal(eps[11].title, 'Season Finale');
    assert.equal(eps[4].title, 'Episode 5');
  });

  it('merges live multi-season metadata and resolves fallback episode IDs', () => {
    const merged = mergeAnimeWithLiveSeasons(makeSampleAnime(), [
      {
        seasonNumber: 1,
        title: 'Season 1',
        streamTitle: 'Sample Quest',
        anilistId: 1001,
        episodeCount: 12,
        durationSeconds: 1440,
        releaseYear: 2024,
        coverImage: 'https://example.com/s1.jpg',
        bannerImage: 'https://example.com/s1b.jpg',
        episodeMeta: { 3: { title: 'The Third Trial' } },
      },
      {
        seasonNumber: 2,
        title: 'Season 2: Shadow Realm',
        streamTitle: 'Sample Quest Season 2',
        anilistId: 2002,
        episodeCount: 13,
        durationSeconds: 1440,
        releaseYear: 2025,
        coverImage: 'https://example.com/s2.jpg',
        bannerImage: 'https://example.com/s2b.jpg',
        episodeMeta: { 1: { title: 'Return of the Shadow' } },
      },
    ]);

    assert.equal(merged.totalSeasons, 2);
    assert.equal(merged.episodeCount, 25);
    assert.equal(merged.seasons[0].episodes[2].title, 'The Third Trial');
    assert.equal(merged.seasons[1].anilistId, 2002);
    assert.equal(merged.seasons[1].episodes.length, 13);
    assert.equal(merged.seasons[1].episodes[0].title, 'Return of the Shadow');

    const fallbackHit = findEpisodeByIdWithFallback(merged, 'legacy-id-s2e5');
    assert.ok(fallbackHit);
    assert.equal(fallbackHit.seasonNumber, 2);
    assert.equal(fallbackHit.episodeNumber, 5);
  });

  it('merges curated season blueprints with live seasons without shrinking episode floors', () => {
    const bp = CURATED_SEASON_BLUEPRINTS['one-piece'];
    const mergedInfo = mergeSeasonInfoLists(bp, [
      {
        seasonNumber: 1,
        title: 'Season 1',
        streamTitle: 'ONE PIECE',
        anilistId: 21,
        episodeCount: 1185,
        durationSeconds: 1440,
        releaseYear: 1999,
        coverImage: '',
        bannerImage: '',
        episodeMeta: { 1185: { title: 'Live Update Episode' } },
      },
    ]);
    assert.equal(mergedInfo.length, 1);
    assert.equal(mergedInfo[0].episodeCount, 1185);
    assert.equal(mergedInfo[0].episodeMeta[1185]?.title, 'Live Update Episode');

    // Partial/stale live result cannot shrink blueprint below 1180
    const protectedInfo = mergeSeasonInfoLists(bp, [
      {
        seasonNumber: 1,
        title: 'Season 1',
        streamTitle: 'ONE PIECE',
        anilistId: 21,
        episodeCount: 2,
        durationSeconds: 1440,
        releaseYear: 1999,
        coverImage: '',
        bannerImage: '',
        episodeMeta: {},
      },
    ]);
    assert.equal(protectedInfo[0].episodeCount, 1180);
  });

  it('provides complete contiguous episode lists for every anime in the curated catalog', () => {
    for (const baseAnime of ANIME_CATALOGUE) {
      const bp = CURATED_SEASON_BLUEPRINTS[baseAnime.slug];
      assert.ok(bp && bp.length > 0, `Missing blueprint for ${baseAnime.slug}`);
      const enriched = mergeAnimeWithLiveSeasons(baseAnime, bp);
      for (const s of enriched.seasons) {
        const expectedNums = Array.from({ length: s.episodes.length }, (_, idx) => idx + 1);
        assert.deepEqual(
          s.episodes.map((ep) => ep.episodeNumber),
          expectedNums,
          `Non-contiguous episodes in ${baseAnime.slug} season ${s.seasonNumber}`
        );
      }
    }

    const shippuden = ANIME_CATALOGUE.find((a) => a.slug === 'naruto-shippuden')!;
    const fullShippuden = mergeAnimeWithLiveSeasons(
      shippuden,
      CURATED_SEASON_BLUEPRINTS['naruto-shippuden']
    );
    assert.equal(fullShippuden.episodeCount, 500);
    assert.equal(fullShippuden.seasons[0].episodes.length, 500);

    const onePiece = ANIME_CATALOGUE.find((a) => a.slug === 'one-piece')!;
    const fullOnePiece = mergeAnimeWithLiveSeasons(
      onePiece,
      CURATED_SEASON_BLUEPRINTS['one-piece']
    );
    assert.equal(fullOnePiece.episodeCount, 1180);
    assert.equal(fullOnePiece.seasons[0].episodes.length, 1180);
  });
});

describe('episodeDownloadServer helpers', () => {
  it('sanitizes download filenames safely', () => {
    const name = sanitizeDownloadFilename('Solo Leveling: Arise / <Test>*?', 2, 7);
    assert.equal(name, 'Sora - Solo Leveling Arise Test - S02E07.mp4');
  });

  it('parses master HLS playlists and picks requested quality', () => {
    const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080
1080p/index.m3u8`;
    const parsed = parseHlsPlaylist(master, 'https://cdn.example.com/hls/master.m3u8');
    assert.equal(parsed.isMaster, true);
    assert.equal(parsed.variants.length, 2);
    assert.equal(pickVariantForQuality(parsed.variants, '720p')?.height, 720);
    assert.equal(pickVariantForQuality(parsed.variants, 'auto')?.height, 1080);
  });

  it('parses media HLS playlists including AES-128 key directives', () => {
    const media = `#EXTM3U
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-KEY:METHOD=AES-128,URI="enc.key",IV=0x00000000000000000000000000000001
#EXTINF:6.0,
seg-1.jpg
#EXTINF:6.0,
seg-2.jpg`;
    const parsed = parseHlsPlaylist(media, 'https://cdn.example.com/hls/1080p/index.m3u8');
    assert.equal(parsed.isMaster, false);
    assert.equal(parsed.segments.length, 2);
    assert.equal(parsed.segments[0].url, 'https://cdn.example.com/hls/1080p/seg-1.jpg');
    assert.equal(parsed.segments[0].keyUri, 'https://cdn.example.com/hls/1080p/enc.key');
    assert.equal(parsed.segments[1].mediaSequence, 11);
    assert.equal(parsed.totalDurationSeconds, 12);
  });

  it('calculates real HLS byte size from BYTERANGE, sampled segment lengths, or variant bitrate', () => {
    const byteRangeMedia = `#EXTM3U
#EXTINF:5.5,
#EXT-X-BYTERANGE:1200000@0
seg-0.ts
#EXTINF:5.5,
#EXT-X-BYTERANGE:1800000@1200000
seg-1.ts`;
    const parsedRange = parseHlsPlaylist(byteRangeMedia, 'https://cdn.example.com/hls/index.m3u8');
    assert.equal(parsedRange.totalDurationSeconds, 11);
    assert.deepEqual(
      estimateHlsPlaylistBytes({
        segments: parsedRange.segments,
        totalDurationSeconds: parsedRange.totalDurationSeconds,
      }),
      { bytes: 3_000_000, isExact: true }
    );

    assert.deepEqual(
      estimateHlsPlaylistBytes({
        segments: [{}, {}, {}, {}],
        totalDurationSeconds: 24,
        sampledSegmentBytes: 420_000,
      }),
      { bytes: 1_680_000, isExact: true }
    );

    assert.deepEqual(
      estimateHlsPlaylistBytes({
        segments: [{}],
        totalDurationSeconds: 1440,
        bandwidth: 800_000,
      }),
      { bytes: 144_000_000, isExact: false }
    );
  });
});
