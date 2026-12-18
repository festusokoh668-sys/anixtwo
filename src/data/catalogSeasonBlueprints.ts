import type { ResolvedSeasonInfo } from '../utils/animeSeasonsResolver';

function seasonEntry(
  seasonNumber: number,
  title: string,
  streamTitle: string,
  anilistId: number,
  episodeCount: number,
  releaseYear: number,
  durationSeconds = 1440
): ResolvedSeasonInfo {
  return {
    seasonNumber,
    title,
    streamTitle,
    anilistId,
    episodeCount,
    durationSeconds,
    releaseYear,
    coverImage: '',
    bannerImage: '',
    episodeMeta: {},
  };
}

/**
 * Verified official season structures and full episode counts for every series
 * in the curated Sora Two catalog so complete episode lists (1..N across all
 * seasons) are immediately available offline, before network hydration, or when
 * AniList metadata requests are rate-limited.
 */
export const CURATED_SEASON_BLUEPRINTS: Record<string, ResolvedSeasonInfo[]> = {
  'solo-leveling': [
    seasonEntry(1, 'Season 1', 'Solo Leveling', 151807, 12, 2024),
    seasonEntry(2, 'Season 2: Arise from the Shadow', 'Solo Leveling Season 2: Arise from the Shadow', 176496, 13, 2025),
  ],
  'jujutsu-kaisen': [
    seasonEntry(1, 'Season 1', 'JUJUTSU KAISEN', 113415, 24, 2020),
    seasonEntry(2, 'Season 2', 'JUJUTSU KAISEN Season 2', 145064, 23, 2023),
    seasonEntry(3, 'Season 3: The Culling Game Part 1', 'JUJUTSU KAISEN Season 3: The Culling Game Part 1', 172463, 12, 2026),
  ],
  'demon-slayer': [
    seasonEntry(1, 'Season 1', 'Demon Slayer: Kimetsu no Yaiba', 101922, 26, 2019),
    seasonEntry(2, 'Season 2: Mugen Train Arc', 'Demon Slayer: Kimetsu no Yaiba Mugen Train Arc', 129874, 7, 2021),
    seasonEntry(3, 'Season 3: Entertainment District Arc', 'Demon Slayer: Kimetsu no Yaiba Entertainment District Arc', 142329, 11, 2021),
    seasonEntry(4, 'Season 4: Swordsmith Village Arc', 'Demon Slayer: Kimetsu no Yaiba Swordsmith Village Arc', 145139, 11, 2023),
    seasonEntry(5, 'Season 5: Hashira Training Arc', 'Demon Slayer: Kimetsu no Yaiba Hashira Training Arc', 166240, 8, 2024),
  ],
  'attack-on-titan': [
    seasonEntry(1, 'Season 1', 'Attack on Titan', 16498, 25, 2013),
    seasonEntry(2, 'Season 2', 'Attack on Titan Season 2', 20958, 12, 2017),
    seasonEntry(3, 'Season 3', 'Attack on Titan Season 3', 99147, 12, 2018),
    seasonEntry(4, 'Season 4: Part 2', 'Attack on Titan Season 3 Part 2', 104578, 10, 2019),
    seasonEntry(5, 'Season 5: Final Season', 'Attack on Titan The Final Season', 110277, 16, 2020),
    seasonEntry(6, 'Season 6: Final Season Part 2', 'Attack on Titan The Final Season Part 2', 131681, 12, 2022),
  ],
  'one-piece': [
    seasonEntry(1, 'Season 1', 'ONE PIECE', 21, 1180, 1999),
  ],
  naruto: [
    seasonEntry(1, 'Season 1', 'Naruto', 20, 220, 2002, 1380),
  ],
  'naruto-shippuden': [
    seasonEntry(1, 'Season 1', 'Naruto: Shippuden', 1735, 500, 2007, 1380),
  ],
  'boruto-naruto-next-generations': [
    seasonEntry(1, 'Season 1', 'BORUTO: NARUTO NEXT GENERATIONS', 97938, 293, 2017, 1440),
  ],
  'dragon-ball': [
    seasonEntry(1, 'Season 1', 'Dragon Ball', 223, 153, 1986),
  ],
  'dragon-ball-z': [
    seasonEntry(1, 'Season 1', 'Dragon Ball Z', 813, 291, 1989),
  ],
  'dragon-ball-super': [
    seasonEntry(1, 'Season 1', 'Dragon Ball Super', 21175, 131, 2015),
  ],
  bleach: [
    seasonEntry(1, 'Season 1', 'Bleach', 269, 366, 2004),
    seasonEntry(2, 'Season 2: Thousand-Year Blood War', 'BLEACH: Thousand-Year Blood War', 116674, 13, 2022),
    seasonEntry(3, 'Season 3: Thousand-Year Blood War - The Separation', 'BLEACH: Thousand-Year Blood War - The Separation', 159322, 13, 2023),
    seasonEntry(4, 'Season 4: Thousand-Year Blood War - The Conflict', 'BLEACH: Thousand-Year Blood War - The Conflict', 169755, 14, 2024),
  ],
  'my-hero-academia': [
    seasonEntry(1, 'Season 1', 'My Hero Academia', 21459, 13, 2016),
    seasonEntry(2, 'Season 2', 'My Hero Academia Season 2', 21856, 25, 2017),
    seasonEntry(3, 'Season 3', 'My Hero Academia Season 3', 100166, 25, 2018),
    seasonEntry(4, 'Season 4', 'My Hero Academia Season 4', 104276, 25, 2019),
    seasonEntry(5, 'Season 5', 'My Hero Academia Season 5', 117193, 25, 2021),
    seasonEntry(6, 'Season 6', 'My Hero Academia Season 6', 139630, 25, 2022),
    seasonEntry(7, 'Season 7', 'My Hero Academia Season 7', 163139, 21, 2024),
    seasonEntry(8, 'Season 8: Final Season', 'My Hero Academia FINAL SEASON', 182896, 11, 2025),
  ],
  'black-clover': [
    seasonEntry(1, 'Season 1', 'Black Clover', 97940, 170, 2017),
  ],
  'hunter-x-hunter': [
    seasonEntry(1, 'Season 1', 'Hunter x Hunter (2011)', 11061, 148, 2011),
  ],
  'death-note': [
    seasonEntry(1, 'Season 1', 'Death Note', 1535, 37, 2006, 1380),
  ],
  'tokyo-revengers': [
    seasonEntry(1, 'Season 1', 'Tokyo Revengers', 120120, 24, 2021),
    seasonEntry(2, 'Season 2: Christmas Showdown', 'Tokyo Revengers Season 2', 142853, 13, 2023),
    seasonEntry(3, 'Season 3: Tenjiku Arc', 'Tokyo Revengers Season 2 Part 2', 163329, 13, 2023),
  ],
  'chainsaw-man': [
    seasonEntry(1, 'Season 1', 'Chainsaw Man', 127230, 12, 2022, 1500),
  ],
  'one-punch-man': [
    seasonEntry(1, 'Season 1', 'One-Punch Man', 21087, 12, 2015),
    seasonEntry(2, 'Season 2', 'One-Punch Man Season 2', 97668, 12, 2019),
    seasonEntry(3, 'Season 3', 'One-Punch Man Season 3', 153800, 12, 2025),
  ],
  'spy-x-family': [
    seasonEntry(1, 'Season 1', 'SPY x FAMILY', 140960, 12, 2022),
    seasonEntry(2, 'Season 2: Cour 2', 'SPY x FAMILY Cour 2', 142838, 13, 2022),
    seasonEntry(3, 'Season 3: Season 2', 'SPY x FAMILY Season 2', 158927, 12, 2023),
    seasonEntry(4, 'Season 4: Season 3', 'SPY x FAMILY Season 3', 177937, 13, 2025),
  ],
  'fullmetal-alchemist-brotherhood': [
    seasonEntry(1, 'Season 1', 'Fullmetal Alchemist: Brotherhood', 5114, 64, 2009, 1500),
  ],
  'vinland-saga': [
    seasonEntry(1, 'Season 1', 'Vinland Saga', 101348, 24, 2019),
    seasonEntry(2, 'Season 2', 'Vinland Saga Season 2', 136430, 24, 2023),
  ],
  'blue-lock': [
    seasonEntry(1, 'Season 1', 'BLUE LOCK', 137822, 24, 2022, 1500),
    seasonEntry(2, 'Season 2', 'BLUE LOCK Season 2', 163146, 14, 2024, 1500),
  ],
  haikyuu: [
    seasonEntry(1, 'Season 1', 'HAIKYU!!', 20464, 25, 2014),
    seasonEntry(2, 'Season 2', 'HAIKYU!! 2nd Season', 20992, 25, 2015),
    seasonEntry(3, 'Season 3', 'HAIKYU!! 3rd Season', 21698, 10, 2016),
    seasonEntry(4, 'Season 4: To The Top', 'HAIKYU!! TO THE TOP', 106625, 13, 2020),
    seasonEntry(5, 'Season 5: To The Top Part 2', 'HAIKYU!! TO THE TOP Part 2', 113538, 12, 2020),
  ],
  frieren: [
    seasonEntry(1, 'Season 1', 'Frieren: Beyond Journey’s End', 154587, 28, 2023),
    seasonEntry(2, 'Season 2', 'Frieren: Beyond Journey’s End Season 2', 182255, 10, 2026),
  ],
  'reincarnated-as-a-slime': [
    seasonEntry(1, 'Season 1', 'That Time I Got Reincarnated as a Slime', 101280, 24, 2018),
    seasonEntry(2, 'Season 2', 'That Time I Got Reincarnated as a Slime Season 2', 108511, 12, 2021),
    seasonEntry(3, 'Season 3: Season 2 Part 2', 'That Time I Got Reincarnated as a Slime Season 2 Part 2', 116742, 12, 2021),
    seasonEntry(4, 'Season 4: Season 3', 'That Time I Got Reincarnated as a Slime Season 3', 156822, 24, 2024),
  ],
  horimiya: [
    seasonEntry(1, 'Season 1', 'Horimiya', 124080, 13, 2021),
    seasonEntry(2, 'Season 2: The Missing Pieces', 'Horimiya: The Missing Pieces', 163132, 13, 2023),
  ],
  'steins-gate': [
    seasonEntry(1, 'Season 1', 'Steins;Gate', 9253, 24, 2011),
  ],
  mushishi: [
    seasonEntry(1, 'Season 1', 'Mushishi', 457, 26, 2005),
  ],
  'odd-taxi': [
    seasonEntry(1, 'Season 1', 'ODDTAXI', 128547, 13, 2021),
  ],
  'demon-slayer-mugen-train': [
    seasonEntry(1, 'Feature Film', 'Demon Slayer -Kimetsu no Yaiba- The Movie: Mugen Train', 112151, 1, 2020, 7020),
  ],
  'jujutsu-kaisen-0': [
    seasonEntry(1, 'Feature Film', 'JUJUTSU KAISEN 0', 131573, 1, 2021, 6300),
  ],
  'your-name': [
    seasonEntry(1, 'Feature Film', 'Your Name.', 21519, 1, 2016, 6360),
  ],
  'spirited-away': [
    seasonEntry(1, 'Feature Film', 'Spirited Away', 199, 1, 2001, 7500),
  ],
};
