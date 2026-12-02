export interface NovelSearchResult {
  title: string;
  url: string;
  coverUrl?: string;
  sourceId: string;
}

export interface NovelChapterMeta {
  id: string;
  number: number;
  title: string;
  url: string;
  releaseDate?: string;
  sourceId: string;
}

export interface ScrapedNovelChapterBody {
  title: string;
  paragraphs: string[];
  contentText: string;
  wordCount: number;
  readingTimeMinutes: number;
}

export interface ScrapedNovelChapter extends ScrapedNovelChapterBody {
  sourceId: string;
  sourceName: string;
  chapterUrl: string;
}

export interface NovelProvider {
  id: string;
  name: string;
  baseUrl: string;
  allowedHosts: string[];
  search(query: string): Promise<NovelSearchResult[]>;
  getChapters(novelUrl: string): Promise<NovelChapterMeta[]>;
  getChapterContent(chapterUrl: string): Promise<ScrapedNovelChapterBody>;
}

export interface NovelSourceSummary {
  id: string;
  name: string;
  baseUrl: string;
}

export interface ResolvedNovelChaptersResponse {
  sourceUsed: string | null;
  sourceName: string | null;
  availableSources: NovelSourceSummary[];
  novelTitleMatched: string | null;
  novelUrl: string | null;
  chapters: NovelChapterMeta[];
  attemptedSources: string[];
  sourceDiagnostics?: Record<string, string>;
}
