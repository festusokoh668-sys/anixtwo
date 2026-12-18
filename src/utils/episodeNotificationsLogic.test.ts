import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Anime, Episode, EpisodeStreamSources } from '../types/anime.ts';
import type { ResolvedSeasonInfo } from './animeSeasonsResolver.ts';
import {
  createEpisodeNotificationBaseline,
  detectEpisodeAdditionNotifications,
  formatNotificationRelativeTime,
  mergeEpisodeNotifications,
} from './episodeNotificationsLogic.ts';

function makeSources(overrides: Partial<EpisodeStreamSources> = {}): EpisodeStreamSources {
  return {
    sourceType: 'mp4',
    url1080p: '',
    url720p: 'https://cdn.example.com/ep1-720p.m3u8',
    url480p: '',
    embedUrl: '',
    licenseNote: '',
    ...overrides,
  };
}

function makeEpisode(epNum: number, overrides: Partial<Episode> = {}): Episode {
  return {
    id: `s1e${epNum}`,
    seasonNumber: 1,
    episodeNumber: epNum,
    title: `Episode ${epNum}`,
    description: '',
    durationSeconds: 1440,
    thumbnail: '',
    airedDate: '2025-01-01',
    sources: makeSources(),
    subtitles: [],
    ...overrides,
  };
}

function makeAnime(id: string, title: string, episodes: Episode[]): Anime {
  return {
    id,
    slug: id,
    title,
    alternativeTitle: title,
    synopsis: '',
    genres: ['Action'],
    releaseYear: 2025,
    studio: 'Studio',
    director: 'Director',
    communityRating: 8.5,
    ratingCount: 100,
    popularityScore: 90,
    totalSeasons: 1,
    episodeCount: episodes.length,
    type: 'TV Series',
    airingStatus: 'Currently Airing',
    contentRating: 'PG-13',
    posterImage: '',
    coverImage: '',
    collections: [],
    seasons: [{ seasonNumber: 1, title: 'Season 1', episodes }],
    similarIds: [],
  };
}

describe('episodeNotificationsLogic', () => {
  it('produces zero notifications when nothing new was added since baseline', () => {
    const anime = makeAnime('solo-leveling', 'Solo Leveling', [makeEpisode(1), makeEpisode(2)]);
    const baseline = createEpisodeNotificationBaseline([anime], {}, {});

    const diff = detectEpisodeAdditionNotifications({
      prevBaseline: baseline,
      catalog: [anime],
      liveSeasonsMap: {},
      videoSourcesMap: {},
      nowMs: 1_700_000_000_000,
    });

    assert.equal(diff.newNotifications.length, 0);
  });

  it('notifies once when a new episode is added to an existing anime', () => {
    const initialAnime = makeAnime('solo-leveling', 'Solo Leveling', [makeEpisode(1), makeEpisode(2)]);
    const baseline = createEpisodeNotificationBaseline([initialAnime], {}, {});

    const updatedAnime = makeAnime('solo-leveling', 'Solo Leveling', [
      makeEpisode(1),
      makeEpisode(2),
      makeEpisode(3, {
        title: 'Arise',
        sources: makeSources({ dubUrl720p: 'https://cdn.example.com/ep3-dub.m3u8' }),
      }),
    ]);

    const diff = detectEpisodeAdditionNotifications({
      prevBaseline: baseline,
      catalog: [updatedAnime],
      liveSeasonsMap: {},
      videoSourcesMap: {},
      nowMs: 1_700_000_000_000,
    });

    assert.equal(diff.newNotifications.length, 1);
    assert.equal(diff.newNotifications[0].title, 'New Episode Added');
    assert.match(diff.newNotifications[0].message, /Solo Leveling S1E3 "Arise" was added \(JP Sub & EN Dub\)\./);
    assert.equal(diff.newNotifications[0].animeSlug, 'solo-leveling');
    assert.equal(diff.newNotifications[0].episodeId, 's1e3');

    // Re-evaluating against nextBaseline produces 0 duplicates
    const secondPass = detectEpisodeAdditionNotifications({
      prevBaseline: diff.nextBaseline,
      catalog: [updatedAnime],
      liveSeasonsMap: {},
      videoSourcesMap: {},
      nowMs: 1_700_000_005_000,
    });
    assert.equal(secondPass.newNotifications.length, 0);
  });

  it('does NOT fire historical notifications on first lazy live-seasons hydration, but notifies on later live episode additions', () => {
    const anime = makeAnime('one-piece', 'One Piece', [makeEpisode(1), makeEpisode(2)]);
    const baseline = createEpisodeNotificationBaseline([anime], {}, {});

    // First lazy load of pre-existing episodes when visiting One Piece detail page
    const hydratedAnime = makeAnime('one-piece', 'One Piece', [
      makeEpisode(1),
      makeEpisode(2),
      makeEpisode(3),
      makeEpisode(4),
    ]);
    const liveSeasonsFirst: Record<string, ResolvedSeasonInfo[]> = {
      'one-piece': [
        {
          seasonNumber: 1,
          title: 'Season 1',
          streamTitle: 'One Piece',
          anilistId: 21,
          episodeCount: 4,
          durationSeconds: 1440,
          releaseYear: 1999,
          coverImage: '',
          bannerImage: '',
          episodeMeta: {},
        },
      ],
    };

    const firstHydrationDiff = detectEpisodeAdditionNotifications({
      prevBaseline: baseline,
      catalog: [hydratedAnime],
      liveSeasonsMap: liveSeasonsFirst,
      videoSourcesMap: {},
      nowMs: 1_700_000_000_000,
    });
    assert.equal(firstHydrationDiff.newNotifications.length, 0);

    // Later, Episode 5 airs and gets added after live-seasons was already hydrated
    const airingUpdatedAnime = makeAnime('one-piece', 'One Piece', [
      makeEpisode(1),
      makeEpisode(2),
      makeEpisode(3),
      makeEpisode(4),
      makeEpisode(5, { title: 'A Brand New Episode' }),
    ]);
    const liveSeasonsNext: Record<string, ResolvedSeasonInfo[]> = {
      'one-piece': [
        {
          seasonNumber: 1,
          title: 'Season 1',
          streamTitle: 'One Piece',
          anilistId: 21,
          episodeCount: 5,
          durationSeconds: 1440,
          releaseYear: 1999,
          coverImage: '',
          bannerImage: '',
          episodeMeta: {},
        },
      ],
    };

    const nextDiff = detectEpisodeAdditionNotifications({
      prevBaseline: firstHydrationDiff.nextBaseline,
      catalog: [airingUpdatedAnime],
      liveSeasonsMap: liveSeasonsNext,
      videoSourcesMap: {},
      nowMs: 1_700_000_010_000,
    });
    assert.equal(nextDiff.newNotifications.length, 1);
    assert.match(nextDiff.newNotifications[0].message, /One Piece S1E5/);
  });

  it('notifies when English Dub, HD quality, or subtitles are added to an existing episode, and ignores removals', () => {
    const anime = makeAnime('chainsaw-man', 'Chainsaw Man', [makeEpisode(1)]);
    const baseline = createEpisodeNotificationBaseline([anime], {}, {});

    // 1. Add English Dub stream override
    const dubOverride: Record<string, EpisodeStreamSources> = {
      'chainsaw-man__s1e1': makeSources({
        dubUrl1080p: 'https://cdn.example.com/cm-ep1-dub.m3u8',
      }),
    };
    const dubDiff = detectEpisodeAdditionNotifications({
      prevBaseline: baseline,
      catalog: [anime],
      liveSeasonsMap: {},
      videoSourcesMap: dubOverride,
      nowMs: 1_700_000_000_000,
    });
    assert.equal(dubDiff.newNotifications.length, 1);
    assert.equal(dubDiff.newNotifications[0].title, 'English Dub Added');

    // 2. Add 1080p sub stream upgrade
    const hdOverride: Record<string, EpisodeStreamSources> = {
      'chainsaw-man__s1e1': makeSources({
        url1080p: 'https://cdn.example.com/cm-ep1-1080p.m3u8',
        dubUrl1080p: 'https://cdn.example.com/cm-ep1-dub.m3u8',
      }),
    };
    const hdDiff = detectEpisodeAdditionNotifications({
      prevBaseline: dubDiff.nextBaseline,
      catalog: [anime],
      liveSeasonsMap: {},
      videoSourcesMap: hdOverride,
      nowMs: 1_700_000_001_000,
    });
    assert.equal(hdDiff.newNotifications.length, 1);
    assert.equal(hdDiff.newNotifications[0].title, 'Episode Quality Added');
    assert.match(hdDiff.newNotifications[0].message, /1080p stream option was added/);

    // 3. Remove 720p URL -> should NOT notify because nothing new was added
    const removedOverride: Record<string, EpisodeStreamSources> = {
      'chainsaw-man__s1e1': makeSources({
        url720p: '',
        url1080p: 'https://cdn.example.com/cm-ep1-1080p.m3u8',
        dubUrl1080p: 'https://cdn.example.com/cm-ep1-dub.m3u8',
      }),
    };
    const removalDiff = detectEpisodeAdditionNotifications({
      prevBaseline: hdDiff.nextBaseline,
      catalog: [anime],
      liveSeasonsMap: {},
      videoSourcesMap: removedOverride,
      nowMs: 1_700_000_002_000,
    });
    assert.equal(removalDiff.newNotifications.length, 0);

    // 4. Add subtitles to episode 1
    const subbedAnime = makeAnime('chainsaw-man', 'Chainsaw Man', [
      makeEpisode(1, {
        subtitles: [{ start: 1, end: 3, en: 'Hello', ja: 'こんにちは', es: 'Hola' }],
      }),
    ]);
    const subDiff = detectEpisodeAdditionNotifications({
      prevBaseline: removalDiff.nextBaseline,
      catalog: [subbedAnime],
      liveSeasonsMap: {},
      videoSourcesMap: removedOverride,
      nowMs: 1_700_000_003_000,
    });
    assert.equal(subDiff.newNotifications.length, 1);
    assert.equal(subDiff.newNotifications[0].title, 'Subtitles Added');
  });

  it('summarizes >3 simultaneous new episodes cleanly without spamming', () => {
    const anime = makeAnime('bleach', 'Bleach', [makeEpisode(1)]);
    const baseline = createEpisodeNotificationBaseline([anime], {}, {});

    const updated = makeAnime('bleach', 'Bleach', [
      makeEpisode(1),
      makeEpisode(2),
      makeEpisode(3),
      makeEpisode(4),
      makeEpisode(5),
    ]);

    const diff = detectEpisodeAdditionNotifications({
      prevBaseline: baseline,
      catalog: [updated],
      liveSeasonsMap: {},
      videoSourcesMap: {},
      nowMs: 1_700_000_000_000,
    });

    assert.equal(diff.newNotifications.length, 1);
    assert.equal(diff.newNotifications[0].title, 'New Episodes Added');
    assert.match(diff.newNotifications[0].message, /4 new episodes/);
  });

  it('merges notifications without duplicating IDs and formats relative times', () => {
    const n1 = {
      id: 'n1',
      title: 'New Episode Added',
      message: 'Ep 2 added',
      createdAt: 'Just now',
      read: true,
    };
    const n2 = {
      id: 'n2',
      title: 'English Dub Added',
      message: 'Ep 2 dub added',
      createdAt: 'Just now',
      read: false,
    };

    const merged = mergeEpisodeNotifications([n1], [n1, n2], 10);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].id, 'n2');
    assert.equal(merged[1].id, 'n1');
    assert.equal(merged[1].read, true);

    assert.equal(formatNotificationRelativeTime(1000, 30_000), 'Just now');
    assert.equal(formatNotificationRelativeTime(0, 5 * 60_000), '5m ago');
    assert.equal(formatNotificationRelativeTime(0, 3 * 3600_000), '3h ago');
  });
});
