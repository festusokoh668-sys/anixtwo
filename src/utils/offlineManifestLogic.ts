export interface ParsedMasterVariant {
  url: string;
  height: number;
  bandwidth: number;
}

export interface OfflineManifestExtraction {
  offlineManifest: string;
  segmentUrls: string[];
  keyUrls: string[];
  mapUrls: string[];
}

export interface ParsedIdbMediaUri {
  kind: 'manifest' | 'seg' | 'key' | 'map';
  index: number;
}

export const IDB_MEDIA_SCHEME = 'twintails-idb://';
export const IDB_MANIFEST_URI = `${IDB_MEDIA_SCHEME}manifest`;

export function buildOfflineEpisodeKey(
  animeSlug: string,
  episodeId: string,
  audioTrack: 'sub' | 'dub' = 'sub'
): string {
  return `ep::${animeSlug}::${episodeId}::${audioTrack}`;
}

export function buildOfflineChapterKey(mangaSlug: string, chapterId: string): string {
  return `ch::${mangaSlug}::${chapterId}`;
}

export function buildOfflineNovelChapterKey(novelSlug: string, chapterId: string): string {
  return `novel::${novelSlug}::${chapterId}`;
}

export function buildNovelBatchDownloadKey(novelSlug: string, batchIndex: number): string {
  return `novel_batch::${novelSlug}::${batchIndex}`;
}

export function buildSegmentStorageKey(
  episodeKey: string,
  kind: 'seg' | 'key' | 'map' | 'direct',
  index = 0
): string {
  return `${episodeKey}::${kind}::${index}`;
}

export function buildMangaPageStorageKey(chapterKey: string, pageNumber: number): string {
  return `${chapterKey}::page::${pageNumber}`;
}

export interface NovelChapterBatch<T extends { number: number }> {
  batchIndex: number;
  label: string;
  startNumber: number;
  endNumber: number;
  chapters: T[];
}

export const NOVEL_BATCH_SIZE = 100;

export function buildNovelChapterBatches<T extends { number: number }>(
  chapters: T[],
  batchSize = NOVEL_BATCH_SIZE
): NovelChapterBatch<T>[] {
  if (!Array.isArray(chapters) || chapters.length === 0) return [];
  const safeBatchSize = Math.max(1, Math.floor(batchSize));
  const sorted = [...chapters].sort((a, b) => a.number - b.number);
  const batches: NovelChapterBatch<T>[] = [];

  for (let i = 0; i < sorted.length; i += safeBatchSize) {
    const slice = sorted.slice(i, i + safeBatchSize);
    const first = slice[0];
    const last = slice[slice.length - 1];
    const batchIndex = Math.floor(i / safeBatchSize);
    batches.push({
      batchIndex,
      startNumber: first.number,
      endNumber: last.number,
      label: `Ch. ${first.number}–${last.number}`,
      chapters: slice,
    });
  }

  return batches;
}

export const GUEST_WATCH_CUTOFF_SECONDS = 300; // 5 minutes

export function shouldRequireGuestWatchSignIn(params: {
  isAuthenticated: boolean;
  isOnline: boolean;
  isPlayingSavedOffline: boolean;
  currentTimeSeconds: number;
}): boolean {
  if (params.isAuthenticated) return false;
  if (params.isPlayingSavedOffline) return false;
  if (!params.isOnline) return false;
  return params.currentTimeSeconds >= GUEST_WATCH_CUTOFF_SECONDS;
}

export function isGuestChapterAllowedOnline(params: {
  isAuthenticated: boolean;
  isOnline: boolean;
  isSavedOffline: boolean;
  chapterNumber: number;
}): boolean {
  if (params.isAuthenticated) return true;
  if (params.isSavedOffline) return true;
  if (!params.isOnline) return false;
  return params.chapterNumber <= 1;
}

export function parseIdbMediaUri(uri: string): ParsedIdbMediaUri | null {
  if (!uri || !uri.startsWith(IDB_MEDIA_SCHEME)) return null;
  const rest = uri.slice(IDB_MEDIA_SCHEME.length);
  if (rest === 'manifest') {
    return { kind: 'manifest', index: 0 };
  }
  const match = rest.match(/^(seg|key|map)\/(\d+)$/);
  if (!match) return null;
  return {
    kind: match[1] as 'seg' | 'key' | 'map',
    index: Number(match[2]),
  };
}

export function unwrapProxyTargetUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/api/proxy')) return trimmed;
  try {
    const parsed = new URL(trimmed, 'https://sora.local');
    return parsed.searchParams.get('url') || trimmed;
  } catch {
    return trimmed;
  }
}

export function ensureProxiedMediaUrl(rawUrl: string, referer?: string): string {
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith('/api/') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith(IDB_MEDIA_SCHEME)
  ) {
    return trimmed;
  }
  const cleanReferer = referer ? referer.trim() : '';
  return `/api/proxy?url=${encodeURIComponent(trimmed)}${
    cleanReferer ? `&referer=${encodeURIComponent(cleanReferer)}` : ''
  }`;
}

function resolvePlaylistUrl(rawUrl: string, baseUrl?: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (
    /^https?:\/\//i.test(trimmed) ||
    trimmed.startsWith('/api/proxy') ||
    trimmed.startsWith('/api/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith(IDB_MEDIA_SCHEME)
  ) {
    return trimmed;
  }
  const upstreamBase = baseUrl ? unwrapProxyTargetUrl(baseUrl) : '';
  if (!upstreamBase) return trimmed;
  try {
    return new URL(trimmed, upstreamBase).toString();
  } catch {
    return trimmed;
  }
}

export function isMasterHlsPlaylist(manifestText: string): boolean {
  return manifestText.includes('#EXT-X-STREAM-INF');
}

export function parseMasterHlsVariants(
  manifestText: string,
  baseUrl?: string
): ParsedMasterVariant[] {
  const lines = manifestText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const variants: ParsedMasterVariant[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
    const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
    const height = resMatch ? Number(resMatch[1]) : 0;
    const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;

    let nextUrl = '';
    for (let j = i + 1; j < lines.length; j += 1) {
      if (!lines[j].startsWith('#')) {
        nextUrl = resolvePlaylistUrl(lines[j], baseUrl);
        i = j;
        break;
      }
    }
    if (nextUrl) {
      variants.push({ url: nextUrl, height, bandwidth });
    }
  }

  return variants;
}

export function pickPreferredMasterVariant(
  variants: ParsedMasterVariant[],
  preferredQuality = '720p'
): ParsedMasterVariant | null {
  if (variants.length === 0) return null;
  const targetHeight = Number(preferredQuality.replace(/[^0-9]/g, '')) || 720;

  // Exact height match first
  const exact = variants.find((v) => v.height === targetHeight);
  if (exact) return exact;

  // Otherwise pick the highest resolution <= targetHeight, or the lowest available above it
  const sorted = [...variants].sort(
    (a, b) => b.height - a.height || b.bandwidth - a.bandwidth
  );
  const atOrBelow = sorted.find((v) => v.height > 0 && v.height <= targetHeight);
  if (atOrBelow) return atOrBelow;
  return sorted[0];
}

/**
 * Parses a media HLS (.m3u8) playlist, extracts all segment, key, and init-map URLs,
 * and rewrites them into deterministic `twintails-idb://` URIs for 100% offline playback.
 */
export function rewriteMediaPlaylistForOffline(
  manifestText: string,
  baseUrl?: string
): OfflineManifestExtraction {
  const lines = manifestText.split(/\r?\n/);
  const segmentUrls: string[] = [];
  const keyUrls: string[] = [];
  const mapUrls: string[] = [];
  const keyUrlToIndex = new Map<string, number>();
  const mapUrlToIndex = new Map<string, number>();

  const outLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-KEY:')) {
      const rewritten = line.replace(/URI="([^"]+)"/i, (_match, rawUri: string) => {
        const resolved = resolvePlaylistUrl(rawUri, baseUrl);
        let idx = keyUrlToIndex.get(resolved);
        if (idx === undefined) {
          idx = keyUrls.length;
          keyUrls.push(resolved);
          keyUrlToIndex.set(resolved, idx);
        }
        return `URI="${IDB_MEDIA_SCHEME}key/${idx}"`;
      });
      outLines.push(rewritten);
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const rewritten = line.replace(/URI="([^"]+)"/i, (_match, rawUri: string) => {
        const resolved = resolvePlaylistUrl(rawUri, baseUrl);
        let idx = mapUrlToIndex.get(resolved);
        if (idx === undefined) {
          idx = mapUrls.length;
          mapUrls.push(resolved);
          mapUrlToIndex.set(resolved, idx);
        }
        return `URI="${IDB_MEDIA_SCHEME}map/${idx}"`;
      });
      outLines.push(rewritten);
      continue;
    }

    if (line.startsWith('#')) {
      outLines.push(line);
      continue;
    }

    const resolvedSeg = resolvePlaylistUrl(line, baseUrl);
    if (!resolvedSeg) continue;
    const segIdx = segmentUrls.length;
    segmentUrls.push(resolvedSeg);
    outLines.push(`${IDB_MEDIA_SCHEME}seg/${segIdx}`);
  }

  return {
    offlineManifest: outLines.join('\n'),
    segmentUrls,
    keyUrls,
    mapUrls,
  };
}

export function formatOfflineBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
