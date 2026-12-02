import { LightNovel, NovelBrowseFilters } from '../types/novel';

/**
 * Lightweight AniList-verified novel metadata seeds (ZERO hardcoded/mock chapter prose).
 * All full catalogs and additional titles hydrate live from /api/novels (AniList GraphQL
 * type: MANGA, format: NOVEL), and all chapters are scraped live via /api/novels/chapters
 * and /api/novels/read.
 */
export const INITIAL_NOVEL_CATALOG: LightNovel[] = [
  {
    id: 'anilist-novel-105397',
    anilistId: 105397,
    slug: 'solo-leveling-novel',
    title: 'Solo Leveling',
    japaneseTitle: '나 혼자만 레벨업',
    altTitles: ['Only I Level Up', 'I Alone Level-Up', 'Na Honjaman Level Up'],
    synopsis:
      'Ten years ago, after the Gate that connected the real world with the monster world opened, ordinary people received the power to hunt monsters within the Gate. Sung Jinwoo, known as the Weakest Hunter of All Mankind, barely survives a lethal double dungeon and awakens as the sole Player of an enigmatic System.',
    author: 'Chugong',
    illustrator: 'DUBU',
    publisher: 'AniList Verified Novel',
    releaseYear: 2016,
    status: 'Completed',
    volumesCount: 14,
    chaptersCount: 270,
    rating: 8.6,
    viewsCount: 92000,
    genres: ['Action', 'Adventure', 'Fantasy'],
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx105398-b673Vt5ZSuz3.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/151807-37yfQA3ym8PA.jpg',
    isFeatured: true,
    isTrending: true,
    linkedAnimeSlug: 'solo-leveling',
    linkedMangaSlug: 'solo-leveling',
    chapters: [],
  },
  {
    id: 'anilist-novel-85470',
    anilistId: 85470,
    slug: 'mushoku-tensei-novel',
    title: 'Mushoku Tensei: Jobless Reincarnation',
    japaneseTitle: '無職転生 ～異世界行ったら本気だす～',
    altTitles: ['Mushoku Tensei', 'Mushoku Tensei: Isekai Ittara Honki Dasu'],
    synopsis:
      'Kicked out by his family and wandering the streets, an unemployed 34-year-old shut-in is struck by a truck while trying to save a stranger—and awakens reborn as Rudeus Greyrat in a world of swords and sorcery, vowing to live his second life without regret.',
    author: 'Rifujin na Magonote',
    illustrator: 'Shirotaka',
    publisher: 'AniList Verified Novel',
    releaseYear: 2014,
    status: 'Completed',
    volumesCount: 26,
    chaptersCount: 285,
    rating: 8.8,
    viewsCount: 112000,
    genres: ['Adventure', 'Drama', 'Fantasy'],
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx85470-632227495c2d.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/108465-RgsMunAn0pgK.jpg',
    isFeatured: true,
    isTrending: true,
    linkedAnimeSlug: 'mushoku-tensei',
    chapters: [],
  },
  {
    id: 'anilist-novel-94970',
    anilistId: 94970,
    slug: 'classroom-of-the-elite-novel',
    title: 'Classroom of the Elite',
    japaneseTitle: 'ようこそ実力至上主義の教室へ',
    altTitles: ['Youkoso Jitsuryoku Shijou Shugi no Kyoushitsu e', 'Classroom Of The Elite Year 1'],
    synopsis:
      'Students of the prestigious Tokyo Metropolitan Advanced Nurturing High School enjoy remarkable freedom—until Class 1-D discovers that every privilege is tied to ruthless meritocracy and psychological warfare. Quietly watching from the back row is Kiyotaka Ayanokoji.',
    author: 'Syougo Kinugasa',
    illustrator: 'Shunsaku Tomose',
    publisher: 'AniList Verified Novel',
    releaseYear: 2015,
    status: 'Completed',
    volumesCount: 14,
    chaptersCount: 200,
    rating: 8.7,
    viewsCount: 126000,
    genres: ['Drama', 'Psychological'],
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx94970-715145.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/98659-u46B5RMaxll9.jpg',
    isFeatured: true,
    isTrending: true,
    chapters: [],
  },
  {
    id: 'anilist-novel-85737',
    anilistId: 85737,
    slug: 're-zero-novel',
    title: 'Re:ZERO -Starting Life in Another World-',
    japaneseTitle: 'Re:ゼロから始める異世界生活',
    altTitles: ['Re:Zero Kara Hajimeru Isekai Seikatsu', 'Re:Zero'],
    synopsis:
      'Suddenly summoned to a fantasy capital on his way home from a convenience store, Subaru Natsuki discovers the only power he possesses is Return by Death—rewinding time each time he dies, carrying every painful memory alone.',
    author: 'Tappei Nagatsuki',
    illustrator: 'Shinichirou Otsuka',
    publisher: 'AniList Verified Novel',
    releaseYear: 2014,
    status: 'Ongoing',
    volumesCount: 39,
    chaptersCount: 200,
    rating: 8.8,
    viewsCount: 98000,
    genres: ['Action', 'Adventure', 'Drama', 'Fantasy', 'Psychological'],
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx85737-654231.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/21355-f9ZakCOF8t4A.jpg',
    isFeatured: true,
    isTrending: true,
    chapters: [],
  },
  {
    id: 'anilist-novel-86355',
    anilistId: 86355,
    slug: 'that-time-i-got-reincarnated-as-a-slime-novel',
    title: 'That Time I Got Reincarnated as a Slime',
    japaneseTitle: '転生したらスライムだった件',
    altTitles: ['Tensei Shitara Slime Datta Ken', 'TenSura'],
    synopsis:
      'Reincarnated in another world as a humble slime armed with the Predator skill, Rimuru Tempest befriends the Storm Dragon Veldora and builds a nation where monsters and humans coexist.',
    author: 'Fuse',
    illustrator: 'Mitz Vah',
    publisher: 'AniList Verified Novel',
    releaseYear: 2014,
    status: 'Ongoing',
    volumesCount: 22,
    chaptersCount: 250,
    rating: 8.5,
    viewsCount: 84000,
    genres: ['Action', 'Adventure', 'Comedy', 'Fantasy'],
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx86355-372472.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/101280-c7730c023a1d.jpg',
    isFeatured: true,
    isTrending: true,
    chapters: [],
  },
];

export const ALL_NOVEL_GENRES: string[] = [
  'Action',
  'Adventure',
  'Comedy',
  'Drama',
  'Fantasy',
  'Horror',
  'Mystery',
  'Psychological',
  'Romance',
  'Sci-Fi',
  'Slice of Life',
  'Supernatural',
  'Thriller',
];

export function getRelatedNovelsForAnime(
  catalog: LightNovel[],
  animeSlug: string,
  explicitLinkedNovelSlug?: string
): LightNovel[] {
  return catalog.filter(
    (novel) =>
      novel.linkedAnimeSlug === animeSlug ||
      (explicitLinkedNovelSlug && novel.slug === explicitLinkedNovelSlug)
  );
}

export function getRelatedNovelsForManga(
  catalog: LightNovel[],
  mangaSlug: string,
  linkedAnimeSlug?: string,
  explicitLinkedNovelSlug?: string
): LightNovel[] {
  return catalog.filter(
    (novel) =>
      novel.linkedMangaSlug === mangaSlug ||
      (explicitLinkedNovelSlug && novel.slug === explicitLinkedNovelSlug) ||
      (linkedAnimeSlug && novel.linkedAnimeSlug === linkedAnimeSlug)
  );
}

export function filterAndSortNovels(
  catalog: LightNovel[],
  filters: NovelBrowseFilters
): LightNovel[] {
  const query = filters.query.trim().toLowerCase();

  const filtered = catalog.filter((novel) => {
    if (query) {
      const matchesTitle =
        novel.title.toLowerCase().includes(query) ||
        novel.japaneseTitle.toLowerCase().includes(query) ||
        (novel.altTitles || []).some((alt) => alt.toLowerCase().includes(query)) ||
        novel.author.toLowerCase().includes(query) ||
        novel.synopsis.toLowerCase().includes(query);
      if (!matchesTitle) return false;
    }

    if (filters.genre !== 'All' && !novel.genres.includes(filters.genre)) {
      return false;
    }

    if (
      filters.status !== 'All' &&
      filters.status !== 'all' &&
      novel.status !== filters.status
    ) {
      return false;
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case 'rating':
        return b.rating - a.rating;
      case 'newest':
      case 'latest':
        return b.releaseYear - a.releaseYear;
      case 'title':
      case 'alphabetical':
        return a.title.localeCompare(b.title);
      case 'popularity':
      case 'popular':
      default:
        return b.viewsCount - a.viewsCount;
    }
  });
}
