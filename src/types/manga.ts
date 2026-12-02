export type MangaPublicationStatus = 'Ongoing' | 'Completed' | 'Hiatus';
export type MangaDemographic = 'Shonen' | 'Seinen' | 'Shojo' | 'Josei';
export type MangaCollectionTag =
  | 'trending'
  | 'popular'
  | 'recent'
  | 'latest_chapters'
  | 'most_read'
  | 'recommended'
  | 'completed'
  | 'ongoing';

export type MangaLibraryStatus =
  | 'reading'
  | 'plan_to_read'
  | 'completed'
  | 'on_hold'
  | 'dropped';

export type MangaSortOption =
  | 'popular'
  | 'rating'
  | 'most_read'
  | 'latest'
  | 'alphabetical';

export type ReaderMode = 'single' | 'double' | 'vertical';
export type ReadingDirection = 'rtl' | 'ltr';
export type ReaderFitMode = 'width' | 'height' | 'actual';
export type ReaderTheme = 'dark' | 'light';

export interface MangaPage {
  id: string;
  mangaId: string;
  chapterId: string;
  pageNumber: number;
  imageUrl: string;
  caption?: string;
}

export interface MangaChapter {
  id: string;
  mangaId: string;
  chapterNumber: number;
  volume?: number;
  title: string;
  releaseDate: string;
  pageCount: number;
  sourceType: 'pages' | 'external' | 'unavailable';
  externalUrl?: string;
  externalProvider?: string;
  licenseNote: string;
  isPublished: boolean;
  pages: MangaPage[];
}

export interface Manga {
  id: string;
  slug: string;
  anilistId?: number;
  title: string;
  alternativeTitle: string;
  author: string;
  artist: string;
  synopsis: string;
  genres: string[];
  releaseYear: number;
  publicationStatus: MangaPublicationStatus;
  demographic: MangaDemographic;
  totalChapters: number;
  latestChapterNumber: number;
  latestChapterTitle: string;
  communityRating: number;
  ratingCount: number;
  popularityScore: number;
  readCount: number;
  coverImage: string;
  bannerImage: string;
  fallbackCoverImage?: string;
  fallbackBannerImage?: string;
  collections: MangaCollectionTag[];
  chapters: MangaChapter[];
  similarMangaIds: string[];
  linkedAnimeSlug?: string;
  linkedNovelSlug?: string;
  isFeatured?: boolean;
  isTrending?: boolean;
  isNewRelease?: boolean;
  deleted?: boolean;
}

export interface MangaLibraryEntry {
  userId: string;
  mangaId: string;
  status: MangaLibraryStatus;
  isFollowing: boolean;
  isFavorite: boolean;
  addedAt: number;
  updatedAt: number;
}

export interface MangaReadingProgress {
  userId: string;
  mangaId: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  currentPage: number;
  totalPages: number;
  completedChapterIds: string[];
  lastReadAt: number;
}

export interface MangaReadingHistoryEntry {
  userId: string;
  mangaId: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  lastPage: number;
  totalPages: number;
  completed: boolean;
  lastReadAt: number;
}

export interface MangaReview {
  id: string;
  mangaId: string;
  userId: string;
  authorName: string;
  authorPhoto: string;
  rating: number;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface MangaBrowseFilters {
  query: string;
  genre: string;
  status: 'all' | MangaPublicationStatus;
  demographic: 'all' | MangaDemographic;
  sortBy: MangaSortOption;
}

export interface ReaderSettings {
  mode: ReaderMode;
  direction: ReadingDirection;
  fitMode: ReaderFitMode;
  zoom: number;
  theme: ReaderTheme;
}
