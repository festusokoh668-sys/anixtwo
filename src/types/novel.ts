export type NovelPublicationStatus = 'Ongoing' | 'Completed' | 'Hiatus';
export type NovelLibraryStatus =
  | 'reading'
  | 'plan_to_read'
  | 'completed'
  | 'on_hold'
  | 'dropped';

export type NovelSortOption =
  | 'popularity'
  | 'popular'
  | 'rating'
  | 'newest'
  | 'latest'
  | 'title'
  | 'alphabetical';

export type NovelReaderTheme = 'dark' | 'sepia' | 'light';
export type NovelFontFamily = 'serif' | 'sans' | 'mono';

export interface NovelChapter {
  id: string;
  number: number;
  volumeNumber: number;
  title: string;
  subtitle?: string;
  releaseDate: string;
  wordCount: number;
  readingTimeMinutes: number;
  paragraphs: string[];
  url?: string;
  sourceId?: string;
}

export interface LightNovel {
  id: string;
  anilistId?: number;
  slug: string;
  title: string;
  japaneseTitle: string;
  altTitles?: string[];
  synopsis: string;
  author: string;
  illustrator?: string;
  publisher: string;
  releaseYear: number;
  status: NovelPublicationStatus;
  volumesCount: number;
  chaptersCount?: number;
  rating: number;
  viewsCount: number;
  genres: string[];
  coverUrl: string;
  bannerUrl: string;
  isFeatured?: boolean;
  isTrending?: boolean;
  linkedAnimeSlug?: string;
  linkedMangaSlug?: string;
  chapters: NovelChapter[];
}

export interface NovelLibraryEntry {
  novelId: string;
  status: NovelLibraryStatus;
  isBookmarked: boolean;
  isFavorite: boolean;
  updatedAt: number;
}

export interface NovelReadingProgress {
  novelId: string;
  novelSlug: string;
  chapterId: string;
  chapterNumber: number;
  chapterTitle: string;
  scrollPercentage: number;
  paragraphIndex: number;
  completedChapterIds: string[];
  lastReadAt: number;
}

export interface NovelReaderSettings {
  fontSizePx: number;
  lineHeight: number;
  maxWidthCh: number;
  fontFamily: NovelFontFamily;
  theme: NovelReaderTheme;
}

export interface NovelBrowseFilters {
  query: string;
  genre: string;
  status: 'All' | 'all' | NovelPublicationStatus;
  sortBy: NovelSortOption;
}
