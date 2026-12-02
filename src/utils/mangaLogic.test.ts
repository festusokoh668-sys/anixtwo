import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeUnreadChapterCount,
  filterAndSortManga,
  findAdjacentChapters,
  getPageStepNavigation,
  getVisibleSpreadPages,
  mergeMangaChaptersAndPages,
  sortChapters,
} from './mangaLogic.ts';
import type { Manga, MangaChapter, MangaPage } from '../types/manga.ts';

const samplePages = (chapterId: string, count: number): MangaPage[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${chapterId}__p-${i + 1}`,
    mangaId: 'one-piece',
    chapterId,
    pageNumber: i + 1,
    imageUrl: `/api/manga/sample-page/one-piece/1/${i + 1}`,
  }));

const ch1: MangaChapter = {
  id: 'one-piece__ch-1',
  mangaId: 'one-piece',
  chapterNumber: 1,
  title: 'Romance Dawn',
  releaseDate: '1997-07-22',
  pageCount: 6,
  sourceType: 'pages',
  licenseNote: 'Authorized',
  isPublished: true,
  pages: samplePages('one-piece__ch-1', 6),
};

const ch2: MangaChapter = {
  id: 'one-piece__ch-2',
  mangaId: 'one-piece',
  chapterNumber: 2,
  title: 'Straw Hat Luffy',
  releaseDate: '1997-08-04',
  pageCount: 6,
  sourceType: 'pages',
  licenseNote: 'Authorized',
  isPublished: true,
  pages: samplePages('one-piece__ch-2', 6),
};

const baseManga: Manga[] = [
  {
    id: 'one-piece',
    slug: 'one-piece',
    title: 'One Piece',
    alternativeTitle: 'ONE PIECE',
    author: 'Eiichiro Oda',
    artist: 'Eiichiro Oda',
    synopsis: 'Pirate adventure',
    genres: ['Shonen', 'Adventure', 'Action'],
    releaseYear: 1997,
    publicationStatus: 'Ongoing',
    demographic: 'Shonen',
    totalChapters: 1134,
    latestChapterNumber: 1134,
    latestChapterTitle: 'Elbaf',
    communityRating: 9.5,
    ratingCount: 54000,
    popularityScore: 99,
    readCount: 4900000,
    coverImage: 'https://example.com/op.jpg',
    bannerImage: 'https://example.com/op-b.jpg',
    collections: ['trending', 'popular', 'ongoing'],
    chapters: [ch1, ch2],
    similarMangaIds: ['naruto'],
  },
  {
    id: 'berserk',
    slug: 'berserk',
    title: 'Berserk',
    alternativeTitle: 'Berserk',
    author: 'Kentaro Miura',
    artist: 'Kentaro Miura',
    synopsis: 'Dark fantasy seinen',
    genres: ['Seinen', 'Dark Fantasy'],
    releaseYear: 1989,
    publicationStatus: 'Completed',
    demographic: 'Seinen',
    totalChapters: 377,
    latestChapterNumber: 377,
    latestChapterTitle: 'Shadow',
    communityRating: 9.7,
    ratingCount: 60000,
    popularityScore: 98,
    readCount: 4700000,
    coverImage: 'https://example.com/be.jpg',
    bannerImage: 'https://example.com/be-b.jpg',
    collections: ['popular', 'recommended'],
    chapters: [],
    similarMangaIds: [],
  },
];

describe('mangaLogic', () => {
  it('filters by demographic, status, query, and sorts properly', () => {
    const res = filterAndSortManga(baseManga, {
      query: 'miura',
      genre: 'All',
      status: 'Completed',
      demographic: 'Seinen',
      sortBy: 'rating',
    });
    assert.equal(res.length, 1);
    assert.equal(res[0].id, 'berserk');
  });

  it('sorts chapters ascending/descending and finds adjacent chapters', () => {
    const desc = sortChapters([ch1, ch2], 'desc');
    assert.equal(desc[0].chapterNumber, 2);
    const adj = findAdjacentChapters([ch2, ch1], 'one-piece__ch-1');
    assert.equal(adj.previous, null);
    assert.equal(adj.next?.id, 'one-piece__ch-2');
  });

  it('handles RTL vs LTR and single vs double page spread step navigation', () => {
    // In RTL mode, pressing left advances forward
    const rtlLeft = getPageStepNavigation({
      currentPage: 1,
      totalPages: 6,
      mode: 'single',
      direction: 'rtl',
      visualAction: 'left',
    });
    assert.deepEqual(rtlLeft, { nextPage: 2, boundary: 'none' });

    // In RTL double-spread mode, pressing left at page 5 triggers next_chapter
    const rtlDoubleEnd = getPageStepNavigation({
      currentPage: 5,
      totalPages: 6,
      mode: 'double',
      direction: 'rtl',
      visualAction: 'left',
    });
    assert.deepEqual(rtlDoubleEnd, { nextPage: 6, boundary: 'next_chapter' });

    // In LTR mode, pressing right advances forward
    const ltrRight = getPageStepNavigation({
      currentPage: 2,
      totalPages: 6,
      mode: 'single',
      direction: 'ltr',
      visualAction: 'right',
    });
    assert.deepEqual(ltrRight, { nextPage: 3, boundary: 'none' });

    // Backward at page 1 requests previous chapter
    const prevBoundary = getPageStepNavigation({
      currentPage: 1,
      totalPages: 6,
      mode: 'single',
      direction: 'rtl',
      visualAction: 'backward',
    });
    assert.deepEqual(prevBoundary, { nextPage: 1, boundary: 'prev_chapter' });
  });

  it('returns 2 pages for double spread and all pages for vertical scroll', () => {
    const doubleSpread = getVisibleSpreadPages(ch1.pages, 3, 'double');
    assert.equal(doubleSpread.length, 2);
    assert.equal(doubleSpread[0].pageNumber, 3);
    assert.equal(doubleSpread[1].pageNumber, 4);

    const vertical = getVisibleSpreadPages(ch1.pages, 1, 'vertical');
    assert.equal(vertical.length, 6);
  });

  it('merges Firestore chapters and pages cleanly', () => {
    const adminCh3: MangaChapter = {
      id: 'one-piece__ch-3',
      mangaId: 'one-piece',
      chapterNumber: 3,
      title: 'Pirate Hunter Zoro',
      releaseDate: '1997-08-11',
      pageCount: 1,
      sourceType: 'pages',
      licenseNote: 'Admin upload',
      isPublished: true,
      pages: [
        {
          id: 'one-piece__ch-3__p-1',
          mangaId: 'one-piece',
          chapterId: 'one-piece__ch-3',
          pageNumber: 1,
          imageUrl: 'https://cdn.example/p1.jpg',
        },
      ],
    };
    const merged = mergeMangaChaptersAndPages(baseManga, [adminCh3], []);
    assert.equal(merged[0].chapters.length, 3);
    assert.equal(merged[0].chapters[2].title, 'Pirate Hunter Zoro');
  });

  it('computes unread chapter count accurately', () => {
    assert.equal(computeUnreadChapterCount(baseManga[0], ['one-piece__ch-1']), 1);
    assert.equal(computeUnreadChapterCount(baseManga[0], ['one-piece__ch-1', 'one-piece__ch-2']), 0);
  });
});
