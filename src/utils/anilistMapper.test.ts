import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractLinkedSlugFromRelations,
  mapAniListMediaToAnime,
  mapAniListMediaToManga,
  mergeAnimeSearchResults,
  mergeMangaSearchResults,
  parseAniListRouteId,
  stripHtmlTags,
  type AniListMediaResult,
} from './anilistMapper';
import type { Anime } from '../types/anime';
import type { Manga } from '../types/manga';

const sampleAniListAnime: AniListMediaResult = {
  id: 20,
  type: 'ANIME',
  format: 'TV',
  countryOfOrigin: 'JP',
  title: {
    english: 'Naruto',
    romaji: 'NARUTO',
    native: 'ナルト',
  },
  coverImage: {
    extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx20-YJvLbgJQPCoI.jpg',
    large: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx20.jpg',
  },
  bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/20.jpg',
  description: '<b>Naruto Uzumaki</b> dreams of becoming Hokage.<br>Never gives up &amp; fights hard.',
  genres: ['Action', 'Adventure', 'Comedy'],
  seasonYear: 2002,
  startDate: { year: 2002 },
  episodes: 220,
  duration: 23,
  averageScore: 80,
  popularity: 600000,
  status: 'FINISHED',
  studios: { nodes: [{ name: 'Studio Pierrot' }] },
  staff: { edges: [{ role: 'Director', node: { name: { full: 'Hayato Date' } } }] },
  relations: {
    edges: [
      {
        relationType: 'SOURCE',
        node: { id: 30011, type: 'MANGA', countryOfOrigin: 'JP', title: { english: 'Naruto' } },
      },
    ],
  },
};

test('parseAniListRouteId parses valid anilist-<id> slugs and rejects invalid values', () => {
  assert.equal(parseAniListRouteId('anilist-20'), 20);
  assert.equal(parseAniListRouteId('ANILIST-16498'), 16498);
  assert.equal(parseAniListRouteId('naruto'), null);
  assert.equal(parseAniListRouteId('anilist-0'), null);
  assert.equal(parseAniListRouteId('anilist-abc'), null);
});

test('stripHtmlTags removes tags and decodes HTML entities cleanly', () => {
  assert.equal(
    stripHtmlTags('<b>Hello</b><br>World &amp; &quot;Anix&quot; &#039;26'),
    'Hello World & "Anix" \'26'
  );
});

test('mapAniListMediaToAnime produces honest unavailable episode streams and preserves metadata', () => {
  const mapped = mapAniListMediaToAnime(sampleAniListAnime);
  assert.equal(mapped.id, 'anilist-20');
  assert.equal(mapped.slug, 'anilist-20');
  assert.equal(mapped.anilistId, 20);
  assert.equal(mapped.title, 'Naruto');
  assert.equal(mapped.studio, 'Studio Pierrot');
  assert.equal(mapped.director, 'Hayato Date');
  assert.equal(mapped.communityRating, 8.0);
  assert.equal(mapped.linkedMangaSlug, 'anilist-30011');
  assert.equal(mapped.episodeCount, 220);
  assert.equal(mapped.isHD, false);
  assert.equal(mapped.seasons[0].episodes.length, 220);
  for (const ep of mapped.seasons[0].episodes) {
    assert.equal(ep.sources.sourceType, 'unavailable');
    assert.equal(ep.sources.url1080p, '');
  }
});

test('mapAniListMediaToManga links back to anime adaptation and avoids fake chapters', () => {
  const mangaRaw: AniListMediaResult = {
    id: 30011,
    type: 'MANGA',
    countryOfOrigin: 'JP',
    title: { english: 'Naruto', romaji: 'NARUTO' },
    coverImage: { extraLarge: 'https://s4.anilist.co/cover.jpg' },
    description: 'Ninjas &amp; shinobi.',
    genres: ['Action', 'Adventure'],
    startDate: { year: 1999 },
    chapters: 700,
    averageScore: 81,
    popularity: 250000,
    status: 'FINISHED',
    staff: { edges: [{ role: 'Story & Art', node: { name: { full: 'Masashi Kishimoto' } } }] },
    relations: {
      edges: [
        {
          relationType: 'ADAPTATION',
          node: { id: 20, type: 'ANIME', countryOfOrigin: 'JP' },
        },
      ],
    },
  };
  const manga = mapAniListMediaToManga(mangaRaw);
  assert.equal(manga.id, 'anilist-30011');
  assert.equal(manga.author, 'Masashi Kishimoto');
  assert.equal(manga.linkedAnimeSlug, 'anilist-20');
  assert.equal(manga.totalChapters, 700);
  assert.equal(manga.chapters[0].sourceType, 'unavailable');
});

test('extractLinkedSlugFromRelations filters non-Japanese relations and prioritizes SOURCE/ADAPTATION', () => {
  const slug = extractLinkedSlugFromRelations(
    {
      edges: [
        { relationType: 'SIDE_STORY', node: { id: 99, type: 'MANGA', countryOfOrigin: 'JP' } },
        { relationType: 'ADAPTATION', node: { id: 44, type: 'MANGA', countryOfOrigin: 'KR' } },
        { relationType: 'SOURCE', node: { id: 77, type: 'MANGA', countryOfOrigin: 'JP' } },
      ],
    },
    'MANGA'
  );
  assert.equal(slug, 'anilist-77');
});

test('mergeAnimeSearchResults & mergeMangaSearchResults deduplicate curated and AniList entries', () => {
  const curatedAnime: Anime[] = [
    {
      ...mapAniListMediaToAnime(sampleAniListAnime),
      id: 'naruto',
      slug: 'naruto',
      anilistId: 20,
    },
  ];
  const extSameId = mapAniListMediaToAnime(sampleAniListAnime);
  const extSameTitle = {
    ...mapAniListMediaToAnime({ ...sampleAniListAnime, id: 999999 }),
    title: 'Naruto!',
  };
  const extDistinct = mapAniListMediaToAnime({
    ...sampleAniListAnime,
    id: 1735,
    title: { english: 'Naruto: Shippuden' },
  });

  const merged = mergeAnimeSearchResults(curatedAnime, [extSameId, extSameTitle, extDistinct]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'naruto');
  assert.equal(merged[1].id, 'anilist-1735');

  const curatedManga: Manga[] = [
    {
      ...mapAniListMediaToManga({ ...sampleAniListAnime, type: 'MANGA', id: 30011 }),
      id: 'naruto-manga',
      slug: 'naruto-manga',
      anilistId: 30011,
    },
  ];
  const extMangaDup = mapAniListMediaToManga({ ...sampleAniListAnime, type: 'MANGA', id: 30011 });
  const extMangaNew = mapAniListMediaToManga({
    ...sampleAniListAnime,
    type: 'MANGA',
    id: 30013,
    title: { english: 'One Piece' },
  });
  const mergedManga = mergeMangaSearchResults(curatedManga, [extMangaDup, extMangaNew]);
  assert.equal(mergedManga.length, 2);
  assert.equal(mergedManga[1].id, 'anilist-30013');
});
