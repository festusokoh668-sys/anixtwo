import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAnimeCastCache,
  formatRoleLabel,
  normalizeAnimeCastEdges,
  normalizeRole,
  pickBestCastSearchCandidate,
  resolveAnimeCast,
} from './animeCastResolver';

test('normalizeRole and formatRoleLabel produce clean readable roles', () => {
  assert.equal(normalizeRole('MAIN'), 'MAIN');
  assert.equal(normalizeRole('supporting'), 'SUPPORTING');
  assert.equal(normalizeRole('BACKGROUND'), 'BACKGROUND');
  assert.equal(normalizeRole(undefined), 'SUPPORTING');

  assert.equal(formatRoleLabel('MAIN'), 'Main Role');
  assert.equal(formatRoleLabel('SUPPORTING'), 'Supporting Role');
  assert.equal(formatRoleLabel('BACKGROUND'), 'Featured');
});

test('normalizeAnimeCastEdges maps real actors & characters, strips placeholder URLs, and dedupes', () => {
  const edges = [
    {
      role: 'MAIN',
      node: {
        id: 40,
        name: { full: 'Monkey D. Luffy', native: 'モンキー・D・ルフィ' },
        image: { large: 'https://s4.anilist.co/file/anilistcdn/character/large/b40.jpg' },
        siteUrl: 'https://anilist.co/character/40',
      },
      japaneseVA: [
        {
          id: 95075,
          languageV2: 'Japanese',
          name: { full: 'Mayumi Tanaka', native: '田中真弓' },
          image: { large: 'https://s4.anilist.co/file/anilistcdn/staff/large/n95075.jpg' },
          siteUrl: 'https://anilist.co/staff/95075',
        },
      ],
      englishVA: [
        {
          id: 95395,
          languageV2: 'English',
          name: { full: 'Colleen Clinkenbeard' },
          image: { medium: 'https://s4.anilist.co/file/anilistcdn/staff/medium/95395.jpg' },
        },
      ],
    },
    // Duplicate character id should be ignored
    {
      role: 'MAIN',
      node: {
        id: 40,
        name: { full: 'Monkey D. Luffy' },
        image: { large: 'https://s4.anilist.co/file/anilistcdn/character/large/b40.jpg' },
      },
      japaneseVA: [
        {
          id: 95075,
          name: { full: 'Mayumi Tanaka' },
          image: { large: 'https://s4.anilist.co/file/anilistcdn/staff/large/n95075.jpg' },
        },
      ],
    },
    // Character with default.jpg gets empty fallback image; entry without any VA is excluded
    {
      role: 'SUPPORTING',
      node: {
        id: 999,
        name: { full: 'Nameless Villager' },
        image: { large: 'https://s4.anilist.co/file/anilistcdn/character/large/default.jpg' },
      },
      japaneseVA: [],
      englishVA: [],
    },
  ];

  const cast = normalizeAnimeCastEdges(edges);
  assert.equal(cast.length, 1);
  assert.equal(cast[0].character.name, 'Monkey D. Luffy');
  assert.equal(cast[0].character.nativeName, 'モンキー・D・ルフィ');
  assert.equal(cast[0].role, 'MAIN');
  assert.equal(cast[0].roleLabel, 'Main Role');
  assert.equal(cast[0].japaneseActor?.name, 'Mayumi Tanaka');
  assert.equal(cast[0].japaneseActor?.nativeName, '田中真弓');
  assert.equal(cast[0].englishActor?.name, 'Colleen Clinkenbeard');
});

test('pickBestCastSearchCandidate prioritizes exact match with cast and TV series', () => {
  const picked = pickBestCastSearchCandidate(
    [
      {
        id: 1,
        format: 'MOVIE',
        status: 'FINISHED',
        title: { english: 'Naruto the Movie' },
        characters: { edges: [{ role: 'MAIN', node: { id: 10 }, japaneseVA: [{ id: 1 }] }] },
      },
      {
        id: 20,
        format: 'TV',
        status: 'FINISHED',
        title: { english: 'Naruto', romaji: 'NARUTO' },
        characters: { edges: [{ role: 'MAIN', node: { id: 17 }, japaneseVA: [{ id: 2 }] }] },
      },
    ],
    'Naruto'
  );
  assert.equal(picked?.id, 20);
});

test('resolveAnimeCast returns 400 when neither anilistId nor title is supplied', async () => {
  clearAnimeCastCache();
  const res = await resolveAnimeCast({});
  assert.equal(res.status, 400);
  assert.ok('error' in res.body);
});

test('normalizeAnimeCastEdges preserves all old and new voice actors per character across pages', () => {
  const cast = normalizeAnimeCastEdges([
    {
      role: 'SUPPORTING',
      node: { id: 120001, name: { full: 'Kaidou' } },
      japaneseVA: [
        { id: 101, languageV2: 'Japanese', name: { full: 'Tesshou Genda' } },
        { id: 102, languageV2: 'Japanese', name: { full: 'Tetsu Inada' } },
      ],
      englishVA: [
        { id: 201, languageV2: 'English', name: { full: 'David Sobolov' } },
        { id: 202, languageV2: 'English', name: { full: 'Earlier Actor' } },
      ],
    },
    // Same character appearing with an additional recast VA in a later edge merges seamlessly
    {
      role: 'SUPPORTING',
      node: { id: 120001, name: { full: 'Kaidou' } },
      japaneseVA: [
        { id: 103, languageV2: 'Japanese', name: { full: 'Third Actor' } },
      ],
      englishVA: [],
    },
  ]);

  assert.equal(cast.length, 1);
  assert.deepEqual(
    cast[0].japaneseActors.map((a) => a.name),
    ['Tesshou Genda', 'Tetsu Inada', 'Third Actor']
  );
  assert.deepEqual(
    cast[0].englishActors.map((a) => a.name),
    ['David Sobolov', 'Earlier Actor']
  );
});

