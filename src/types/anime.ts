export type AnimeType = 'TV Series' | 'Movie' | 'OVA';
export type AiringStatus = 'Currently Airing' | 'Finished Airing' | 'Upcoming';
export type WatchlistStatus = 'plan_to_watch' | 'watching' | 'completed' | 'on_hold' | 'dropped';
export type VideoQuality = 'auto' | '1080p' | '720p' | '480p' | '360p' | '240p';
export type SubtitleLang = 'off' | 'en' | 'ja' | 'es';
export type AudioTrack = 'sub' | 'dub';
export type AudioFilter = 'all' | 'sub' | 'dub';
export type SortOption = 'popular' | 'rating' | 'newest' | 'most_watched' | 'alphabetical';
export type DiscoverCategoryTab =
  | 'all'
  | 'trending'
  | 'popular'
  | 'latest'
  | 'upcoming'
  | 'completed'
  | 'movies'
  | 'series'
  | 'dubbed'
  | 'classics'
  | 'hidden_gems'
  | 'top_rated'
  | 'most_watched';

export interface SubtitleCue {
  start: number;
  end: number;
  en: string;
  ja: string;
  es: string;
}

export interface EpisodeStreamSources {
  sourceType: 'mp4' | 'embed' | 'unavailable';
  url1080p: string;
  url720p: string;
  url480p: string;
  url360p?: string;
  url240p?: string;
  embedUrl: string;
  dubUrl1080p?: string;
  dubUrl720p?: string;
  dubUrl480p?: string;
  dubUrl360p?: string;
  dubUrl240p?: string;
  dubEmbedUrl?: string;
  licenseNote: string;
}

export interface Episode {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  description: string;
  durationSeconds: number;
  thumbnail: string;
  airedDate: string;
  sources: EpisodeStreamSources;
  subtitles: SubtitleCue[];
}

export interface Season {
  seasonNumber: number;
  title: string;
  anilistId?: number;
  streamTitle?: string;
  releaseYear?: number;
  episodes: Episode[];
}

export type CollectionTag =
  | 'trending'
  | 'popular'
  | 'recent'
  | 'top_rated'
  | 'new_episodes'
  | 'airing'
  | 'recommended'
  | 'movies'
  | 'most_watched'
  | 'classic'
  | 'hidden_gems';

export interface Anime {
  id: string;
  slug: string;
  title: string;
  alternativeTitle: string;
  synopsis: string;
  genres: string[];
  releaseYear: number;
  studio: string;
  director: string;
  communityRating: number;
  ratingCount: number;
  popularityScore: number;
  totalSeasons: number;
  episodeCount: number;
  type: AnimeType;
  airingStatus: AiringStatus;
  contentRating: string;
  posterImage: string;
  coverImage: string;
  fallbackPosterImage?: string;
  fallbackCoverImage?: string;
  anilistId?: number;
  trailerYoutubeId?: string;
  linkedMangaSlug?: string;
  linkedNovelSlug?: string;
  broadcastDay?: 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday';
  broadcastTime?: string;
  collections: CollectionTag[];
  seasons: Season[];
  similarIds: string[];
  hasSub?: boolean;
  hasDub?: boolean;
  isFeatured?: boolean;
  isNewRelease?: boolean;
  isTrending?: boolean;
  isHD?: boolean;
  watchCount?: number;
  deleted?: boolean;
}

export interface WatchlistEntry {
  userId: string;
  animeId: string;
  status: WatchlistStatus;
  isFavorite: boolean;
  customCollection?: string;
  addedAt: number;
  updatedAt: number;
}

export interface WatchHistoryEntry {
  userId: string;
  animeId: string;
  episodeId: string;
  episodeNumber: number;
  episodeTitle: string;
  positionSeconds: number;
  durationSeconds: number;
  completed: boolean;
  lastWatchedAt: number;
}

export interface AnimeReview {
  id: string;
  animeId: string;
  userId: string;
  authorName: string;
  authorPhoto: string;
  rating: number;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export type StudentVerificationStatus = 'none' | 'pending' | 'approved' | 'rejected';

export interface StudentVerificationRequest {
  uid: string;
  email: string;
  displayName: string;
  fullName: string;
  studentIdOrCohort: string;
  verificationNote: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy?: string;
  reviewNote?: string;
  submittedAt: number;
  updatedAt: number;
}

export interface PremiumApplicationEntry {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  countryCode: string;
  currency: string;
  amountFormatted: string;
  amountMinor: number;
  paymentProvider: 'stripe';
  paymentStatus: 'application_submitted' | 'checkout_pending' | 'active' | 'cancelled';
  stripeSessionId?: string;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  bio: string;
  preferredQuality: VideoQuality;
  autoPlayNext: boolean;
  accountStatus?: 'active' | 'suspended';
  createdAt: number;
  updatedAt: number;
}

export interface BrowseFilters {
  query: string;
  genre: string;
  year: string;
  minRating: number;
  popularityTier: 'all' | 'top50' | 'rising' | 'cult';
  type: 'all' | 'series' | AnimeType;
  airingStatus: 'all' | AiringStatus;
  audioFilter?: AudioFilter;
  sortBy: SortOption;
  categoryTab?: DiscoverCategoryTab;
}

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  animeSlug?: string;
  episodeId?: string;
  createdAt: string;
  createdAtMs?: number;
  read: boolean;
}

export interface PartyParticipant {
  clientId: string;
  uid?: string;
  displayName: string;
  photoURL?: string;
  isHost: boolean;
  joinedAt: number;
}

export interface PartyChatMessage {
  id: string;
  clientId: string;
  uid?: string;
  senderName: string;
  senderPhoto?: string;
  text: string;
  kind: 'chat' | 'system';
  createdAt: number;
}

export interface WatchPartyState {
  roomCode: string;
  animeSlug: string;
  episodeId: string;
  hostClientId: string;
  hostOnlyControls: boolean;
  isPlaying: boolean;
  positionSeconds: number;
  playbackRate: number;
  updatedAt: number;
  participants: PartyParticipant[];
  messages: PartyChatMessage[];
}
