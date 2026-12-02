import type { AudioTrack, EpisodeStreamSources, VideoQuality } from '../types/anime';

export const STANDARD_QUALITY_HEIGHTS = [1080, 720, 480, 360, 240] as const;
export type StandardQualityHeight = (typeof STANDARD_QUALITY_HEIGHTS)[number];
export type StandardQualityLabel = `${StandardQualityHeight}p`;

export const ORDERED_QUALITY_LABELS: readonly StandardQualityLabel[] = [
  '1080p',
  '720p',
  '480p',
  '360p',
  '240p',
];

export interface HlsLevelLike {
  height?: number;
  bitrate?: number;
  name?: string;
}

export interface MappedQualityLevel {
  label: string;
  levelIndex: number;
  height: number;
}

/**
 * Maps raw HLS manifest levels to supported quality options (1080p, 720p, 480p, 360p, 240p),
 * returning ONLY resolutions that are actually present in the stream manifest.
 */
export function mapHlsLevelsToQualityOptions(levels: HlsLevelLike[]): MappedQualityLevel[] {
  if (!Array.isArray(levels) || levels.length === 0) return [];

  const bucketed = new Map<number, { levelIndex: number; height: number }>();

  levels.forEach((lvl, idx) => {
    const rawHeight = Number(lvl?.height || 0);
    if (!Number.isFinite(rawHeight) || rawHeight <= 0) return;

    let canonicalHeight: number = rawHeight;
    if (rawHeight >= 960 && rawHeight <= 1200) canonicalHeight = 1080;
    else if (rawHeight >= 660 && rawHeight < 960) canonicalHeight = 720;
    else if (rawHeight >= 440 && rawHeight < 660) canonicalHeight = 480;
    else if (rawHeight >= 320 && rawHeight < 440) canonicalHeight = 360;
    else if (rawHeight >= 180 && rawHeight < 320) canonicalHeight = 240;

    if (!bucketed.has(canonicalHeight)) {
      bucketed.set(canonicalHeight, { levelIndex: idx, height: canonicalHeight });
    }
  });

  const mapped: MappedQualityLevel[] = [];
  for (const target of STANDARD_QUALITY_HEIGHTS) {
    const found = bucketed.get(target);
    if (found) {
      mapped.push({
        label: `${target}p`,
        levelIndex: found.levelIndex,
        height: target,
      });
    }
  }

  // Include any non-standard resolutions if none matched standard tiers
  if (mapped.length === 0) {
    Array.from(bucketed.values())
      .sort((a, b) => b.height - a.height)
      .forEach((entry) => {
        mapped.push({
          label: `${entry.height}p`,
          levelIndex: entry.levelIndex,
          height: entry.height,
        });
      });
  }

  return mapped;
}

/**
 * Extracts available MP4 resolutions for the given EpisodeStreamSources and audio track.
 * Only returns resolutions for which a non-empty stream URL actually exists.
 */
export function getAvailableMp4Qualities(
  source: EpisodeStreamSources | null | undefined,
  audioTrack: AudioTrack = 'sub'
): StandardQualityLabel[] {
  if (!source || source.sourceType !== 'mp4') return [];

  const entries: Array<{ label: StandardQualityLabel; url: string | undefined }> =
    audioTrack === 'dub'
      ? [
          { label: '1080p', url: source.dubUrl1080p },
          { label: '720p', url: source.dubUrl720p },
          { label: '480p', url: source.dubUrl480p },
          { label: '360p', url: source.dubUrl360p },
          { label: '240p', url: source.dubUrl240p },
        ]
      : [
          { label: '1080p', url: source.url1080p },
          { label: '720p', url: source.url720p },
          { label: '480p', url: source.url480p },
          { label: '360p', url: source.url360p },
          { label: '240p', url: source.url240p },
        ];

  return entries
    .filter((item) => typeof item.url === 'string' && item.url.trim().length > 0)
    .map((item) => item.label);
}

/**
 * Picks the optimal available resolution for 'auto' based on network downlink speed (Mbps).
 */
export function selectAutoMp4Quality(
  available: readonly StandardQualityLabel[],
  downlinkMbps?: number
): StandardQualityLabel | null {
  if (available.length === 0) return null;
  if (available.length === 1) return available[0];

  const speed =
    typeof downlinkMbps === 'number' && Number.isFinite(downlinkMbps) && downlinkMbps > 0
      ? downlinkMbps
      : 6; // Default healthy broadband assumption

  let targetOrder: StandardQualityLabel[];
  if (speed >= 5) {
    targetOrder = ['1080p', '720p', '480p', '360p', '240p'];
  } else if (speed >= 2.5) {
    targetOrder = ['720p', '1080p', '480p', '360p', '240p'];
  } else if (speed >= 1.2) {
    targetOrder = ['480p', '360p', '720p', '240p', '1080p'];
  } else if (speed >= 0.6) {
    targetOrder = ['360p', '240p', '480p', '720p', '1080p'];
  } else {
    targetOrder = ['240p', '360p', '480p', '720p', '1080p'];
  }

  for (const candidate of targetOrder) {
    if (available.includes(candidate)) return candidate;
  }
  return available[0];
}

/**
 * Resolves the concrete MP4 stream URL for a requested VideoQuality ('auto' | '1080p' | '720p' | '480p' | '360p' | '240p'),
 * falling back gracefully to the nearest available stream URL.
 */
export function resolveMp4StreamUrl(
  source: EpisodeStreamSources | null | undefined,
  requestedQuality: VideoQuality | string,
  audioTrack: AudioTrack = 'sub',
  downlinkMbps?: number
): string {
  if (!source || source.sourceType !== 'mp4') return '';

  const available = getAvailableMp4Qualities(source, audioTrack);
  if (available.length === 0) return '';

  const urlMap: Record<StandardQualityLabel, string> =
    audioTrack === 'dub'
      ? {
          '1080p': (source.dubUrl1080p || '').trim(),
          '720p': (source.dubUrl720p || '').trim(),
          '480p': (source.dubUrl480p || '').trim(),
          '360p': (source.dubUrl360p || '').trim(),
          '240p': (source.dubUrl240p || '').trim(),
        }
      : {
          '1080p': (source.url1080p || '').trim(),
          '720p': (source.url720p || '').trim(),
          '480p': (source.url480p || '').trim(),
          '360p': (source.url360p || '').trim(),
          '240p': (source.url240p || '').trim(),
        };

  if (requestedQuality === 'auto' || !requestedQuality) {
    const autoTier = selectAutoMp4Quality(available, downlinkMbps);
    return autoTier ? urlMap[autoTier] : '';
  }

  const normalized = requestedQuality.toLowerCase() as StandardQualityLabel;
  if (available.includes(normalized) && urlMap[normalized]) {
    return urlMap[normalized];
  }

  // Fallback to the highest available resolution
  return urlMap[available[0]] || '';
}
