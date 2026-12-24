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
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/nx85470-jt6BF9tDWB2X.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/banner/85470-akkFSKH9aacB.jpg',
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
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx94970-q77X5sfRIKvU.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/banner/94970-9PvpnfpcaaDc.jpg',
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
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx85737-WkWOr5EgwPyo.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/banner/85737-jCG8ine3fTDr.png',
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
    coverUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/bx86355-pGwmLqVTwwE4.jpg',
    bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/manga/banner/86355-f0kILfzr9zZA.jpg',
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

function normalizeNovelTitleKey(raw?: string | null): string {
  return String(raw || '')
    .replace(/\u00D7/g, 'x')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseNovelAniListId(novel: Pick<LightNovel, 'id' | 'slug' | 'anilistId'>): number | null {
  if (typeof novel.anilistId === 'number' && Number.isInteger(novel.anilistId) && novel.anilistId > 0) {
    return novel.anilistId;
  }
  const match =
    String(novel.id || '').match(/^anilist-(?:novel-)?(\d+)$/i) ||
    String(novel.slug || '').match(/^anilist-(?:novel-)?(\d+)$/i);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function getNovelIdentityKeys(
  novel: Pick<LightNovel, 'id' | 'slug' | 'anilistId' | 'title' | 'altTitles'>
): string[] {
  const keys: string[] = [];
  const idClean = String(novel.id || '').trim().toLowerCase();
  if (idClean) keys.push(`id:${idClean}`);
  const slugClean = String(novel.slug || '').trim().toLowerCase();
  if (slugClean) keys.push(`slug:${slugClean}`);
  const alId = parseNovelAniListId(novel);
  if (alId !== null) keys.push(`al:${alId}`);
  const titleKey = normalizeNovelTitleKey(novel.title);
  if (titleKey) keys.push(`title:${titleKey}`);
  if (Array.isArray(novel.altTitles)) {
    for (let i = 0; i < novel.altTitles.length; i += 1) {
      const altKey = normalizeNovelTitleKey(novel.altTitles[i]);
      if (altKey && altKey.length >= 4 && altKey !== titleKey) {
        keys.push(`title:${altKey}`);
      }
    }
  }
  return keys;
}

export function mergeNovelLists(existing: LightNovel[], incoming: LightNovel[]): LightNovel[] {
  const result: LightNovel[] = [];
  const indexByKey = new Map<string, number>();

  const registerKeys = (novel: LightNovel, idx: number) => {
    const keys = getNovelIdentityKeys(novel);
    for (let i = 0; i < keys.length; i += 1) {
      if (!indexByKey.has(keys[i])) {
        indexByKey.set(keys[i], idx);
      }
    }
  };

  const findExistingIndex = (novel: LightNovel): number => {
    const keys = getNovelIdentityKeys(novel);
    for (let i = 0; i < keys.length; i += 1) {
      const hit = indexByKey.get(keys[i]);
      if (hit !== undefined) return hit;
    }
    return -1;
  };

  for (let i = 0; i < existing.length; i += 1) {
    const item = existing[i];
    if (!item?.id) continue;
    const dupIdx = findExistingIndex(item);
    if (dupIdx >= 0) continue;
    const nextIdx = result.length;
    result.push(item);
    registerKeys(item, nextIdx);
  }

  for (let i = 0; i < incoming.length; i += 1) {
    const item = incoming[i];
    if (!item?.id) continue;
    const dupIdx = findExistingIndex(item);
    if (dupIdx >= 0) {
      const prev = result[dupIdx];
      const mergedItem: LightNovel = {
        ...item,
        id: prev.id,
        slug: prev.slug.startsWith('anilist-novel-') ? item.slug : prev.slug,
        viewsCount: Math.max(prev.viewsCount || 0, item.viewsCount || 0),
        linkedAnimeSlug: prev.linkedAnimeSlug || item.linkedAnimeSlug,
        linkedMangaSlug: prev.linkedMangaSlug || item.linkedMangaSlug,
        coverUrl: item.coverUrl || prev.coverUrl,
        bannerUrl: item.bannerUrl || prev.bannerUrl,
        altTitles: Array.from(new Set([...(prev.altTitles || []), ...(item.altTitles || [])])),
      };
      result[dupIdx] = mergedItem;
      registerKeys(mergedItem, dupIdx);
    } else {
      const nextIdx = result.length;
      result.push(item);
      registerKeys(item, nextIdx);
    }
  }

  return result;
}

export function appendUnseenNovelsPreservingPrefix(
  lockedPrefix: LightNovel[],
  fullPool: LightNovel[],
  targetCount: number
): LightNovel[] {
  const byIdentity = new Map<string, LightNovel>();
  for (let i = 0; i < fullPool.length; i += 1) {
    const item = fullPool[i];
    const keys = getNovelIdentityKeys(item);
    for (let k = 0; k < keys.length; k += 1) {
      if (!byIdentity.has(keys[k])) {
        byIdentity.set(keys[k], item);
      }
    }
  }

  const output: LightNovel[] = [];
  const seenKeys = new Set<string>();

  const tryAdd = (novel: LightNovel, refreshFromPool: boolean) => {
    const keys = getNovelIdentityKeys(novel);
    for (let k = 0; k < keys.length; k += 1) {
      if (seenKeys.has(keys[k])) return false;
    }
    let resolved = novel;
    if (refreshFromPool) {
      for (let k = 0; k < keys.length; k += 1) {
        const fresh = byIdentity.get(keys[k]);
        if (fresh) {
          resolved = fresh;
          break;
        }
      }
    }
    const resolvedKeys = getNovelIdentityKeys(resolved);
    for (let k = 0; k < resolvedKeys.length; k += 1) {
      seenKeys.add(resolvedKeys[k]);
    }
    output.push(resolved);
    return true;
  };

  for (let i = 0; i < lockedPrefix.length && output.length < targetCount; i += 1) {
    tryAdd(lockedPrefix[i], true);
  }

  for (let i = 0; i < fullPool.length && output.length < targetCount; i += 1) {
    tryAdd(fullPool[i], false);
  }

  return output;
}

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
