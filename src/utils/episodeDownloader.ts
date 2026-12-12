import type { StreamApiResponse } from '../components/VideoPlayer';
import {
  resolveNetworkAdaptiveQuality,
  runAdaptiveSegmentPool,
  waitUntilOnline,
} from './adaptiveNetworkDownloader';
import {
  isMasterHlsPlaylist,
  parseMasterHlsVariants,
  pickPreferredMasterVariant,
} from './offlineManifestLogic';

export interface EpisodeDownloadOptions {
  animeTitle: string;
  anilistId?: number;
  seasonNumber: number;
  episodeNumber: number;
  audioTrack?: 'sub' | 'dub';
  quality?: string;
  signal?: AbortSignal;
  onProgress?: (percent: number | null, phase: 'preparing' | 'downloading' | 'saving') => void;
}

function buildCleanFilename(
  title: string,
  seasonNumber: number,
  episodeNumber: number,
  ext: string
): string {
  const safeBase = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const s = String(Math.max(1, seasonNumber)).padStart(2, '0');
  const e = String(Math.max(1, episodeNumber)).padStart(2, '0');
  return `Sora - ${safeBase || 'Episode'} - S${s}E${e}.${ext}`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}

function extractFilenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const utfMatch = header.match(/filename\*=UTF-8''([^;\s]+)/i);
  if (utfMatch) {
    try {
      return decodeURIComponent(utfMatch[1]);
    } catch {
      // fall through
    }
  }
  const plainMatch = header.match(/filename="([^"]+)"/i);
  return plainMatch ? plainMatch[1] : null;
}

function parseRewrittenManifestUrls(manifestText: string): {
  isMaster: boolean;
  urls: string[];
} {
  const lines = manifestText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  const urls = lines.filter((l) => !l.startsWith('#'));
  return { isMaster, urls };
}

async function waitUntilForegroundAndOnline(signal?: AbortSignal): Promise<void> {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return;
  if (document.visibilityState === 'visible' && navigator.onLine) return;

  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Download cancelled.'));
      return;
    }

    const cleanup = () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', check);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new Error('Download cancelled.'));
    };

    const check = () => {
      if (signal?.aborted) {
        onAbort();
        return;
      }
      if (document.visibilityState === 'visible' && navigator.onLine) {
        cleanup();
        resolve();
      }
    };

    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('online', check);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithBackgroundRetry(url: string, signal?: AbortSignal): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (signal?.aborted) throw new Error('Download cancelled.');
    try {
      const res = await fetch(url, { signal });
      if (!res.ok && res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      return res;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      if (typeof document !== 'undefined' && (document.visibilityState === 'hidden' || !navigator.onLine)) {
        await waitUntilForegroundAndOnline(signal);
      } else {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Episode download interrupted.');
}

async function downloadViaClientFallback(options: EpisodeDownloadOptions): Promise<void> {
  const { animeTitle, anilistId, seasonNumber, episodeNumber, audioTrack = 'sub', signal, onProgress } = options;

  onProgress?.(null, 'preparing');
  const excludedProviders: string[] = [];
  let chosenSource: { url: string; quality?: string; isM3U8?: boolean } | null = null;
  let chosenReferer = '';
  let resolvedParsed: { isMaster: boolean; urls: string[] } | null = null;

  for (let providerTry = 0; providerTry < 6; providerTry += 1) {
    const params = new URLSearchParams({
      title: animeTitle,
      season: String(seasonNumber),
      episode: String(episodeNumber),
      audio: audioTrack,
    });
    if (anilistId) params.set('anilistId', String(anilistId));
    if (excludedProviders.length > 0) params.set('exclude', excludedProviders.join(','));

    const res = await fetchWithBackgroundRetry(`/api/stream?${params.toString()}`, signal);
    const data = (await res.json()) as StreamApiResponse & { providerUsed?: string };
    if (!res.ok || !data.sources?.length) {
      break;
    }

    const referer = data.headers?.Referer || '';
    for (const source of data.sources) {
      const proxiedEntry = `/api/proxy?url=${encodeURIComponent(source.url)}${
        referer ? `&referer=${encodeURIComponent(referer)}` : ''
      }`;
      if (!source.isM3U8 && !source.url.includes('.m3u8')) {
        chosenSource = source;
        chosenReferer = referer;
        break;
      }
      try {
        const manifestRes = await fetchWithBackgroundRetry(proxiedEntry, signal);
        if (!manifestRes.ok) continue;
        const rawManifestText = await manifestRes.text();
        let parsed = parseRewrittenManifestUrls(rawManifestText);

        if (isMasterHlsPlaylist(rawManifestText) || (parsed.isMaster && parsed.urls.length > 0)) {
          const variants = parseMasterHlsVariants(rawManifestText);
          const adaptiveQuality = resolveNetworkAdaptiveQuality(options.quality || 'auto');
          const picked = pickPreferredMasterVariant(variants, adaptiveQuality);
          const variantUrl = picked?.url || parsed.urls[0];
          if (variantUrl) {
            const variantRes = await fetchWithBackgroundRetry(variantUrl, signal);
            if (!variantRes.ok) continue;
            parsed = parseRewrittenManifestUrls(await variantRes.text());
          }
        }
        if (parsed.urls.length > 0) {
          chosenSource = source;
          chosenReferer = referer;
          resolvedParsed = parsed;
          break;
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    if (chosenSource) break;
    if (data.providerUsed && !excludedProviders.includes(data.providerUsed)) {
      excludedProviders.push(data.providerUsed);
    } else {
      break;
    }
  }

  if (!chosenSource) {
    throw new Error('This episode is temporarily unavailable for download.');
  }

  const proxiedEntry = `/api/proxy?url=${encodeURIComponent(chosenSource.url)}${
    chosenReferer ? `&referer=${encodeURIComponent(chosenReferer)}` : ''
  }`;

  if (!resolvedParsed) {
    onProgress?.(50, 'downloading');
    const directRes = await fetchWithBackgroundRetry(proxiedEntry, signal);
    if (!directRes.ok) throw new Error('Unable to download episode file.');
    const blob = await directRes.blob();
    onProgress?.(100, 'saving');
    triggerBlobDownload(blob, buildCleanFilename(animeTitle, seasonNumber, episodeNumber, 'mp4'));
    return;
  }

  const parsed = resolvedParsed;

  if (parsed.urls.length === 0) {
    throw new Error('No downloadable segments found for this episode.');
  }

  const total = parsed.urls.length;
  const orderedChunks = new Array<ArrayBuffer>(total);
  const indices = Array.from({ length: total }, (_, idx) => idx);

  await runAdaptiveSegmentPool<{ index: number; buffer: ArrayBuffer }>({
    indices,
    signal,
    fetchItem: async (segIndex, segSignal) => {
      await waitUntilForegroundAndOnline(segSignal);
      const segRes = await fetchWithBackgroundRetry(parsed.urls[segIndex], segSignal);
      if (!segRes.ok) throw new Error('Episode download interrupted.');
      const buffer = await segRes.arrayBuffer();
      return { item: { index: segIndex, buffer }, byteLength: buffer.byteLength };
    },
    onFlushBatch: async (items) => {
      for (const entry of items) {
        orderedChunks[entry.index] = entry.buffer;
      }
    },
    onProgress: (poolProg) => {
      const pct = Math.min(99, Math.round((poolProg.completedMissing / total) * 100));
      onProgress?.(pct, 'downloading');
    },
  });

  const chunks = orderedChunks.filter(Boolean);
  onProgress?.(100, 'saving');
  const blob = new Blob(chunks, { type: 'video/mp2t' });
  triggerBlobDownload(blob, buildCleanFilename(animeTitle, seasonNumber, episodeNumber, 'ts'));
}

export async function downloadEpisodeVideo(options: EpisodeDownloadOptions): Promise<void> {
  const {
    animeTitle,
    anilistId,
    seasonNumber,
    episodeNumber,
    audioTrack = 'sub',
    quality = 'auto',
    signal,
    onProgress,
  } = options;

  const effectiveQuality = resolveNetworkAdaptiveQuality(quality);
  onProgress?.(null, 'preparing');
  await waitUntilOnline(signal);

  const params = new URLSearchParams({
    title: animeTitle,
    season: String(seasonNumber),
    episode: String(episodeNumber),
    audio: audioTrack,
    quality: effectiveQuality,
  });
  if (anilistId) params.set('anilistId', String(anilistId));

  const response = await fetch(`/api/stream/download?${params.toString()}`, { signal });

  if (response.status === 501) {
    await downloadViaClientFallback({ ...options, quality: effectiveQuality });
    return;
  }

  if (!response.ok) {
    let message = 'Unable to download this episode right now.';
    try {
      const errBody = (await response.json()) as { error?: string };
      if (errBody.error) message = errBody.error;
    } catch {
      // ignore JSON parse errors
    }
    throw new Error(message);
  }

  const filename =
    extractFilenameFromDisposition(response.headers.get('content-disposition')) ||
    buildCleanFilename(animeTitle, seasonNumber, episodeNumber, 'mp4');

  const contentLength = Number(response.headers.get('content-length') || 0);
  const reader = response.body?.getReader();

  if (!reader) {
    onProgress?.(null, 'downloading');
    const blob = await response.blob();
    onProgress?.(100, 'saving');
    triggerBlobDownload(blob, filename);
    return;
  }

  const chunks: Uint8Array[] = [];
  let received = 0;
  onProgress?.(contentLength > 0 ? 1 : null, 'downloading');

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      if (contentLength > 0) {
        onProgress?.(Math.min(99, Math.round((received / contentLength) * 100)), 'downloading');
      } else {
        // Show incremental activity without fake percentage
        onProgress?.(null, 'downloading');
      }
    }
  }

  if (signal?.aborted) {
    throw new Error('Download cancelled.');
  }

  onProgress?.(100, 'saving');
  const blobParts: BlobPart[] = chunks.map((c) => {
    const copy = new Uint8Array(c.byteLength);
    copy.set(c);
    return copy.buffer;
  });
  const blob = new Blob(blobParts, { type: 'video/mp4' });
  triggerBlobDownload(blob, filename);
}
