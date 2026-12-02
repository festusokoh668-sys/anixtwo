import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import type { Request, Response } from 'express';
import { extractAnimeStream } from './streamExtractor.ts';
import { assertSafeRemoteUrl, isM3u8Manifest, sanitizeRefererUrl } from './hlsProxyLogic.ts';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_REDIRECT_HOPS = 5;
const SEGMENT_FETCH_TIMEOUT_MS = 20_000;
const SEGMENT_CONCURRENCY = 4;
const MAX_SEGMENTS_PER_EPISODE = 2400;

let cachedFfmpegBinary: string | null | undefined;

export function resolveFfmpegBinary(): string | null {
  if (cachedFfmpegBinary !== undefined) return cachedFfmpegBinary;
  for (const candidate of ['/usr/bin/ffmpeg', 'ffmpeg']) {
    try {
      const check = spawnSync(candidate, ['-version'], {
        shell: false,
        stdio: 'ignore',
        timeout: 3000,
      });
      if (check.status === 0) {
        cachedFfmpegBinary = candidate;
        return candidate;
      }
    } catch {
      // try next candidate
    }
  }
  cachedFfmpegBinary = null;
  return null;
}

export function sanitizeDownloadFilename(
  rawTitle: string,
  seasonNumber: number,
  episodeNumber: number,
  ext = 'mp4'
): string {
  const safeBase = rawTitle
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

  const titlePart = safeBase || 'Episode';
  const sStr = String(Math.max(1, Math.floor(seasonNumber || 1))).padStart(2, '0');
  const eStr = String(Math.max(1, Math.floor(episodeNumber || 1))).padStart(2, '0');
  const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';

  return `AniXTwo - ${titlePart} - S${sStr}E${eStr}.${cleanExt}`;
}

export interface ParsedMasterVariant {
  url: string;
  bandwidth: number;
  height: number;
}

export interface ParsedMediaSegment {
  url: string;
  keyMethod?: string;
  keyUri?: string;
  ivHex?: string;
  mediaSequence: number;
}

export interface ParsedPlaylistResult {
  isMaster: boolean;
  variants: ParsedMasterVariant[];
  segments: ParsedMediaSegment[];
  initMapUrl?: string;
}

function extractAttribute(line: string, key: string): string | undefined {
  const quoted = new RegExp(`${key}="([^"]+)"`);
  const mQuoted = line.match(quoted);
  if (mQuoted) return mQuoted[1];
  const unquoted = new RegExp(`${key}=([^,\\s]+)`);
  const mUnquoted = line.match(unquoted);
  return mUnquoted ? mUnquoted[1] : undefined;
}

export function parseHlsPlaylist(manifestText: string, baseUrl: string): ParsedPlaylistResult {
  const lines = manifestText.split(/\r?\n/).map((l) => l.trim());
  const variants: ParsedMasterVariant[] = [];
  const segments: ParsedMediaSegment[] = [];
  let initMapUrl: string | undefined;

  let isMaster = false;
  let pendingBandwidth = 0;
  let pendingHeight = 0;
  let mediaSequence = 0;
  let currentKeyMethod: string | undefined;
  let currentKeyUri: string | undefined;
  let currentIvHex: string | undefined;

  const resolveUri = (raw: string): string | null => {
    try {
      return new URL(raw, baseUrl).toString();
    } catch {
      return null;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMaster = true;
      const bw = Number(extractAttribute(line, 'BANDWIDTH') || 0);
      const resAttr = extractAttribute(line, 'RESOLUTION') || '';
      const resMatch = resAttr.match(/\d+x(\d+)/i);
      pendingBandwidth = Number.isFinite(bw) ? bw : 0;
      pendingHeight = resMatch ? Number(resMatch[1]) : 0;
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const seq = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length).trim());
      if (Number.isInteger(seq) && seq >= 0) {
        mediaSequence = seq;
      }
      continue;
    }

    if (line.startsWith('#EXT-X-KEY:')) {
      const method = (extractAttribute(line, 'METHOD') || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKeyMethod = undefined;
        currentKeyUri = undefined;
        currentIvHex = undefined;
      } else {
        currentKeyMethod = method;
        const rawUri = extractAttribute(line, 'URI');
        currentKeyUri = rawUri ? resolveUri(rawUri) ?? undefined : undefined;
        currentIvHex = extractAttribute(line, 'IV');
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const rawUri = extractAttribute(line, 'URI');
      if (rawUri) {
        initMapUrl = resolveUri(rawUri) ?? undefined;
      }
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    const resolved = resolveUri(line);
    if (!resolved) continue;

    if (isMaster) {
      variants.push({
        url: resolved,
        bandwidth: pendingBandwidth,
        height: pendingHeight,
      });
      pendingBandwidth = 0;
      pendingHeight = 0;
    } else {
      segments.push({
        url: resolved,
        keyMethod: currentKeyMethod,
        keyUri: currentKeyUri,
        ivHex: currentIvHex,
        mediaSequence: mediaSequence + segments.length,
      });
    }
  }

  variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  return { isMaster, variants, segments, initMapUrl };
}

export function pickVariantForQuality(
  variants: ParsedMasterVariant[],
  requestedQuality?: string
): ParsedMasterVariant | null {
  if (variants.length === 0) return null;
  const targetHeight = Number(String(requestedQuality || '').replace(/[^0-9]/g, ''));
  if (Number.isInteger(targetHeight) && targetHeight > 0) {
    const exact = variants.find((v) => v.height === targetHeight);
    if (exact) return exact;
    const closest = variants
      .slice()
      .sort((a, b) => Math.abs(a.height - targetHeight) - Math.abs(b.height - targetHeight))[0];
    if (closest) return closest;
  }
  const preferred1080 = variants.find((v) => v.height > 0 && v.height <= 1080);
  return preferred1080 || variants[0];
}

function buildIvBuffer(ivHex: string | undefined, mediaSequence: number): Buffer {
  if (ivHex) {
    const clean = ivHex.replace(/^0x/i, '').padStart(32, '0').slice(-32);
    return Buffer.from(clean, 'hex');
  }
  const buf = Buffer.alloc(16, 0);
  buf.writeUInt32BE(Math.floor(mediaSequence / 0x100000000), 8);
  buf.writeUInt32BE(mediaSequence >>> 0, 12);
  return buf;
}

async function fetchSafeRemote(
  rawUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let finalUrl = (await assertSafeRemoteUrl(rawUrl)).toString();
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const timeoutSignal = AbortSignal.timeout(SEGMENT_FETCH_TIMEOUT_MS);
    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
    const res = await fetch(finalUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: combinedSignal,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return { response: res, finalUrl };
      }
      const nextUrl = new URL(location, finalUrl).toString();
      finalUrl = (await assertSafeRemoteUrl(nextUrl)).toString();
      continue;
    }

    return { response: res, finalUrl };
  }
  throw new Error('Too many redirects while fetching media.');
}

async function fetchSegmentBytesWithRetry(
  segment: ParsedMediaSegment,
  headers: Record<string, string>,
  keyCache: Map<string, Buffer>,
  signal: AbortSignal
): Promise<Buffer> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal.aborted) throw new Error('Download cancelled.');
    try {
      const { response } = await fetchSafeRemote(segment.url, headers, signal);
      if (!response.ok) {
        throw new Error(`Segment returned HTTP ${response.status}`);
      }
      let data: Buffer = Buffer.from(await response.arrayBuffer());

      if (segment.keyMethod === 'AES-128' && segment.keyUri) {
        let keyBuf = keyCache.get(segment.keyUri);
        if (!keyBuf) {
          const { response: keyRes } = await fetchSafeRemote(segment.keyUri, headers, signal);
          if (!keyRes.ok) throw new Error(`Key fetch failed (${keyRes.status})`);
          keyBuf = Buffer.from(await keyRes.arrayBuffer());
          keyCache.set(segment.keyUri, keyBuf);
        }
        const iv = buildIvBuffer(segment.ivHex, segment.mediaSequence);
        const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuf, iv);
        data = Buffer.concat([decipher.update(data), decipher.final()]);
      }

      return data;
    } catch (err) {
      lastError = err;
      if (signal.aborted) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Failed to fetch media segment.');
}

export async function streamEpisodeDownloadToResponse(
  req: Request,
  res: Response,
  params: {
    title?: string;
    anilistId?: string;
    season?: string;
    episode?: string;
    audio?: string;
    quality?: string;
  }
): Promise<void> {
  const title = (params.title || '').trim();
  const seasonNum = Math.max(1, Number(params.season) || 1);
  const episodeNum = Math.max(1, Number(params.episode) || 1);

  if (!title && !params.anilistId) {
    res.status(400).json({ error: 'Missing required episode title.' });
    return;
  }

  const streamResult = await extractAnimeStream({
    title: params.title,
    anilistId: params.anilistId,
    season: String(seasonNum),
    episode: String(episodeNum),
    audio: params.audio,
  });

  const payload = streamResult.body as Partial<import('./streamExtractor.ts').StreamExtractionPayload>;
  if (streamResult.status !== 200 || !Array.isArray(payload.sources) || payload.sources.length === 0) {
    res.status(404).json({ error: 'This episode is currently unavailable for download.' });
    return;
  }

  const sources = payload.sources;
  const primarySource = sources[0];
  const referer = sanitizeRefererUrl(payload.headers?.Referer);
  const userAgent = payload.headers?.['User-Agent'] || DEFAULT_USER_AGENT;

  const fetchHeaders: Record<string, string> = {
    'User-Agent': userAgent,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  if (referer) {
    fetchHeaders.Referer = referer;
    try {
      fetchHeaders.Origin = new URL(referer).origin;
    } catch {
      // ignore
    }
  }

  const abortController = new AbortController();
  const onClientClose = () => {
    abortController.abort();
  };
  req.on('close', onClientClose);
  res.on('close', onClientClose);

  try {
    const filename = sanitizeDownloadFilename(
      title || payload.matchedTitle || 'Episode',
      seasonNum,
      episodeNum,
      'mp4'
    );
    const encodedFilename = encodeURIComponent(filename);

    const { response: initialRes, finalUrl: initialUrl } = await fetchSafeRemote(
      primarySource.url,
      fetchHeaders,
      abortController.signal
    );

    if (!initialRes.ok) {
      res.status(502).json({ error: 'Unable to reach media source for download.' });
      return;
    }

    const contentType = initialRes.headers.get('content-type') || '';
    const treatAsHls = primarySource.isM3U8 || isM3u8Manifest(initialUrl, contentType);

    // Direct MP4 / video file stream
    if (!treatAsHls) {
      res.status(200);
      res.setHeader('Content-Type', contentType.startsWith('video/') ? contentType : 'video/mp4');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename.replace(/"/g, '')}"; filename*=UTF-8''${encodedFilename}`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      const len = initialRes.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);

      if (initialRes.body) {
        const nodeStream = Readable.fromWeb(
          initialRes.body as unknown as NodeWebReadableStream
        );
        abortController.signal.addEventListener('abort', () => nodeStream.destroy());
        nodeStream.pipe(res);
      } else {
        res.end();
      }
      return;
    }

    // HLS stream: verify ffmpeg is available for clean MP4 remuxing
    const ffmpegBin = resolveFfmpegBinary();
    if (!ffmpegBin) {
      res.status(501).json({
        error: 'Direct MP4 remuxing unavailable on this host; use browser fallback.',
        fallbackAvailable: true,
      });
      return;
    }

    const firstManifestText = await initialRes.text();
    let parsed = parseHlsPlaylist(firstManifestText, initialUrl);

    if (parsed.isMaster) {
      const chosen = pickVariantForQuality(parsed.variants, params.quality);
      if (!chosen) {
        res.status(502).json({ error: 'No downloadable quality variant found.' });
        return;
      }
      const { response: mediaRes, finalUrl: mediaUrl } = await fetchSafeRemote(
        chosen.url,
        fetchHeaders,
        abortController.signal
      );
      if (!mediaRes.ok) {
        res.status(502).json({ error: 'Unable to fetch episode playlist.' });
        return;
      }
      parsed = parseHlsPlaylist(await mediaRes.text(), mediaUrl);
    }

    if (parsed.segments.length === 0) {
      res.status(502).json({ error: 'Episode playlist contained no video segments.' });
      return;
    }

    if (parsed.segments.length > MAX_SEGMENTS_PER_EPISODE) {
      res.status(413).json({ error: 'Episode exceeds maximum downloadable length.' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename.replace(/"/g, '')}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const inputFormat = parsed.initMapUrl ? 'mp4' : 'mpegts';
    const ffmpegArgs =
      inputFormat === 'mpegts'
        ? [
            '-loglevel',
            'error',
            '-fflags',
            '+genpts+discardcorrupt',
            '-f',
            'mpegts',
            '-i',
            'pipe:0',
            '-c',
            'copy',
            '-bsf:a',
            'aac_adtstoasc',
            '-movflags',
            'frag_keyframe+empty_moov+default_base_moof',
            '-f',
            'mp4',
            'pipe:1',
          ]
        : [
            '-loglevel',
            'error',
            '-f',
            'mp4',
            '-i',
            'pipe:0',
            '-c',
            'copy',
            '-movflags',
            'frag_keyframe+empty_moov+default_base_moof',
            '-f',
            'mp4',
            'pipe:1',
          ];

    const ffmpeg = spawn(ffmpegBin, ffmpegArgs, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let ffmpegExited = false;
    const ffmpegDone = new Promise<void>((resolve) => {
      ffmpeg.on('close', () => {
        ffmpegExited = true;
        resolve();
      });
      ffmpeg.on('error', () => {
        ffmpegExited = true;
        resolve();
      });
    });

    ffmpeg.stdin.on('error', () => {
      // Ignore EPIPE when client cancels early
    });
    ffmpeg.stderr.on('data', () => {
      // Drain stderr to avoid blocking ffmpeg process
    });

    const killFfmpeg = () => {
      if (!ffmpegExited) {
        try {
          ffmpeg.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    };
    abortController.signal.addEventListener('abort', killFfmpeg);

    ffmpeg.stdout.pipe(res);

    const writeChunkToFfmpeg = async (chunk: Buffer): Promise<void> => {
      if (abortController.signal.aborted || ffmpegExited) return;
      const ok = ffmpeg.stdin.write(chunk);
      if (!ok && !abortController.signal.aborted && !ffmpegExited) {
        await Promise.race([
          once(ffmpeg.stdin, 'drain'),
          ffmpegDone,
        ]);
      }
    };

    const keyCache = new Map<string, Buffer>();

    if (parsed.initMapUrl) {
      const { response: mapRes } = await fetchSafeRemote(
        parsed.initMapUrl,
        fetchHeaders,
        abortController.signal
      );
      if (mapRes.ok) {
        await writeChunkToFfmpeg(Buffer.from(await mapRes.arrayBuffer()));
      }
    }

    // Fetch segments in ordered sliding batches of SEGMENT_CONCURRENCY
    const total = parsed.segments.length;
    for (let start = 0; start < total; start += SEGMENT_CONCURRENCY) {
      if (abortController.signal.aborted || ffmpegExited) break;
      const batch = parsed.segments.slice(start, start + SEGMENT_CONCURRENCY);
      const buffers = await Promise.all(
        batch.map((seg) =>
          fetchSegmentBytesWithRetry(seg, fetchHeaders, keyCache, abortController.signal)
        )
      );
      for (const buf of buffers) {
        if (abortController.signal.aborted || ffmpegExited) break;
        await writeChunkToFfmpeg(buf);
      }
    }

    if (!ffmpegExited) {
      ffmpeg.stdin.end();
      await ffmpegDone;
    }
  } catch (err) {
    if (!abortController.signal.aborted && !res.headersSent) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to download this episode right now.',
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    req.off('close', onClientClose);
    res.off('close', onClientClose);
  }
}
