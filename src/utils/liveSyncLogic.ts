export interface AppLiveSyncState {
  catalogRevision: number;
  mangaRevision: number;
  settingsRevision: number;
  appBuildVersion: string;
  mainWebUrl: string;
  announcementEnabled: boolean;
  announcementTitle: string;
  announcementMessage: string;
  updatedBy: string;
  updatedAt: number;
}

export const DEFAULT_MAIN_WEB_URL =
  'https://ais-pre-jlbv6npqffdmxqevqz2eba-993777217031.europe-west2.run.app';

export const DEFAULT_APP_LIVE_SYNC_STATE: AppLiveSyncState = {
  catalogRevision: 0,
  mangaRevision: 0,
  settingsRevision: 0,
  appBuildVersion: '',
  mainWebUrl: DEFAULT_MAIN_WEB_URL,
  announcementEnabled: false,
  announcementTitle: '',
  announcementMessage: '',
  updatedBy: '',
  updatedAt: 0,
};

export interface SyncDiffResult {
  shouldRefreshCatalog: boolean;
  shouldRefreshManga: boolean;
  shouldRefreshSettings: boolean;
  hasAnyChange: boolean;
}

export function evaluateRemoteSyncDiff(
  prev: Pick<AppLiveSyncState, 'catalogRevision' | 'mangaRevision' | 'settingsRevision'> | null,
  next: Pick<AppLiveSyncState, 'catalogRevision' | 'mangaRevision' | 'settingsRevision'>
): SyncDiffResult {
  const prevCat = prev ? prev.catalogRevision : 0;
  const prevManga = prev ? prev.mangaRevision : 0;
  const prevSettings = prev ? prev.settingsRevision : 0;

  const shouldRefreshCatalog = next.catalogRevision > prevCat;
  const shouldRefreshManga = next.mangaRevision > prevManga;
  const shouldRefreshSettings = next.settingsRevision > prevSettings;

  return {
    shouldRefreshCatalog,
    shouldRefreshManga,
    shouldRefreshSettings,
    hasAnyChange: shouldRefreshCatalog || shouldRefreshManga || shouldRefreshSettings,
  };
}

export function hasRemoteBuildChanged(
  knownBuildId: string | null | undefined,
  remoteBuildId: string | null | undefined
): boolean {
  const prev = String(knownBuildId || '').trim();
  const next = String(remoteBuildId || '').trim();
  if (!prev || !next) return false;
  return prev !== next;
}

export function sanitizeAnnouncementBanner(input: {
  enabled: boolean;
  title?: string;
  message?: string;
}): {
  announcementEnabled: boolean;
  announcementTitle: string;
  announcementMessage: string;
} {
  const title = String(input.title || '').trim().slice(0, 100);
  const message = String(input.message || '').trim().slice(0, 300);
  return {
    announcementEnabled: Boolean(input.enabled && (title.length > 0 || message.length > 0)),
    announcementTitle: title,
    announcementMessage: message,
  };
}
