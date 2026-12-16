export interface SkipSegment {
  start: number;
  end: number;
  duration: number;
}

export type SkipConfidence = 'verified' | 'high' | 'medium' | 'none';
export type SkipSource = 'admin' | 'stream' | 'detected' | 'season-reused' | 'none';

export interface EpisodeSkipTimes {
  intro: SkipSegment | null;
  outro: SkipSegment | null;
  confidence: SkipConfidence;
  source: SkipSource;
  episodeKey?: string;
}

export const EMPTY_SKIP_TIMES: EpisodeSkipTimes = {
  intro: null,
  outro: null,
  confidence: 'none',
  source: 'none',
};

export interface AniSkipCandidate {
  skipType: string;
  interval?: {
    startTime?: number;
    endTime?: number;
  };
  episodeLength?: number;
}

export function validateSkipSegment(
  start: number,
  end: number,
  episodeDuration?: number,
  allowCustomRange = false
): SkipSegment | null {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const cleanStart = Math.max(0, Math.round(start * 10) / 10);
  const cleanEnd = Math.round(end * 10) / 10;
  const segDuration = Math.round((cleanEnd - cleanStart) * 10) / 10;

  if (segDuration <= 0) return null;

  if (!allowCustomRange) {
    // Anime OP/ED typically runs ~15s–180s; reject tiny/absurd automatic spans
    if (segDuration < 15 || segDuration > 180) return null;
  } else if (segDuration < 3 || segDuration > 600) {
    return null;
  }

  if (episodeDuration && Number.isFinite(episodeDuration) && episodeDuration > 30) {
    if (cleanStart >= episodeDuration - 2) return null;
    const boundedEnd = Math.min(cleanEnd, episodeDuration);
    const boundedDuration = Math.round((boundedEnd - cleanStart) * 10) / 10;
    if (boundedDuration < (allowCustomRange ? 3 : 15)) return null;
    return {
      start: cleanStart,
      end: boundedEnd,
      duration: boundedDuration,
    };
  }

  return {
    start: cleanStart,
    end: cleanEnd,
    duration: segDuration,
  };
}

export function selectBestAniSkipSegments(
  results: AniSkipCandidate[] | null | undefined,
  targetDuration?: number
): { intro: SkipSegment | null; outro: SkipSegment | null } {
  if (!Array.isArray(results) || results.length === 0) {
    return { intro: null, outro: null };
  }
  const hasRealTarget = Boolean(targetDuration && Number.isFinite(targetDuration) && targetDuration > 60);

  let bestIntro: { seg: SkipSegment; diff: number; hasLength: boolean } | null = null;
  let bestOutro: { seg: SkipSegment; diff: number; hasLength: boolean } | null = null;

  for (const item of results) {
    if (!item || (item.skipType !== 'op' && item.skipType !== 'ed')) continue;
    const start = Number(item.interval?.startTime);
    const end = Number(item.interval?.endTime);
    const itemLen = Number(item.episodeLength);
    const hasItemLen = Number.isFinite(itemLen) && itemLen > 60;

    if (hasRealTarget && hasItemLen && Math.abs(itemLen - (targetDuration as number)) > 25) {
      // Reject crowdsourced timestamps recorded against a significantly different episode cut/length
      continue;
    }

    const effectiveDur = hasRealTarget ? targetDuration : hasItemLen ? itemLen : undefined;
    const seg = validateSkipSegment(start, end, effectiveDur);
    if (!seg) continue;

    // For OP, reject clearly misplaced openings starting past the first 45% of a full episode
    if (item.skipType === 'op' && effectiveDur && effectiveDur > 120 && seg.start > effectiveDur * 0.45) {
      continue;
    }
    // For ED, reject outros starting in the first half of a full episode
    if (item.skipType === 'ed' && effectiveDur && effectiveDur > 120 && seg.start < effectiveDur * 0.5) {
      continue;
    }

    const diff =
      hasRealTarget && hasItemLen ? Math.abs(itemLen - (targetDuration as number)) : 999;

    if (item.skipType === 'op') {
      if (
        !bestIntro ||
        diff < bestIntro.diff ||
        (diff === bestIntro.diff && hasItemLen && !bestIntro.hasLength)
      ) {
        bestIntro = { seg, diff, hasLength: hasItemLen };
      }
    } else if (item.skipType === 'ed') {
      if (
        !bestOutro ||
        diff < bestOutro.diff ||
        (diff === bestOutro.diff && hasItemLen && !bestOutro.hasLength)
      ) {
        bestOutro = { seg, diff, hasLength: hasItemLen };
      }
    }
  }

  return {
    intro: bestIntro ? bestIntro.seg : null,
    outro: bestOutro ? bestOutro.seg : null,
  };
}

export function mergeStreamAndApiSkipTimes(params: {
  apiSkip: EpisodeSkipTimes;
  streamIntro?: { start: number; end: number } | null;
  streamOutro?: { start: number; end: number } | null;
  durationSeconds?: number;
}): EpisodeSkipTimes {
  const { apiSkip, streamIntro, streamOutro, durationSeconds } = params;
  if (apiSkip.source === 'admin') {
    return apiSkip;
  }

  const validStreamIntro = streamIntro
    ? validateSkipSegment(streamIntro.start, streamIntro.end, durationSeconds, true)
    : null;
  const validStreamOutro = streamOutro
    ? validateSkipSegment(streamOutro.start, streamOutro.end, durationSeconds, true)
    : null;

  if (!validStreamIntro && !validStreamOutro) {
    return apiSkip;
  }

  const intro = validStreamIntro || apiSkip.intro;
  const outro = validStreamOutro || apiSkip.outro;

  return {
    intro,
    outro,
    confidence: 'verified',
    source: 'stream',
    episodeKey: apiSkip.episodeKey,
  };
}

export function isWithinSkipSegment(
  currentTime: number,
  segment: SkipSegment | null | undefined
): boolean {
  if (!segment) return false;
  if (!Number.isFinite(currentTime)) return false;
  return currentTime >= segment.start && currentTime < Math.max(segment.start, segment.end - 0.5);
}

export function getEndOfEpisodeThreshold(
  duration: number,
  configuredThresholdSeconds = 90
): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  if (duration >= 300) {
    return Math.min(configuredThresholdSeconds, Math.max(30, duration * 0.2));
  }
  // Short videos/clips: last 15% (clamped between 6s and 30s)
  return Math.max(6, Math.min(30, duration * 0.15));
}

export function shouldShowNextEpisodePreview(params: {
  currentTime: number;
  duration: number;
  outro: SkipSegment | null;
  dismissed: boolean;
  hasNextEpisode: boolean;
  fallbackThresholdSeconds?: number;
}): boolean {
  const {
    currentTime,
    duration,
    outro,
    dismissed,
    hasNextEpisode,
    fallbackThresholdSeconds = 90,
  } = params;

  if (dismissed || !hasNextEpisode) return false;
  if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 12) {
    return false;
  }

  if (outro && currentTime >= outro.start) {
    return true;
  }

  const threshold = getEndOfEpisodeThreshold(duration, fallbackThresholdSeconds);
  const triggerPoint = Math.max(10, duration - threshold);
  return currentTime >= triggerPoint;
}

export function shouldShowEndOfSeriesOverlay(params: {
  currentTime: number;
  duration: number;
  outro: SkipSegment | null;
  dismissed: boolean;
  hasNextEpisode: boolean;
}): boolean {
  const { currentTime, duration, outro, dismissed, hasNextEpisode } = params;
  if (dismissed || hasNextEpisode) return false;
  if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 12) {
    return false;
  }
  if (outro && currentTime >= outro.start) return true;
  const threshold = Math.min(45, getEndOfEpisodeThreshold(duration, 45));
  return currentTime >= Math.max(10, duration - threshold);
}

export function resolveSkipOutroAction(params: {
  duration: number;
  outro: SkipSegment;
  hasNextEpisode: boolean;
}): { action: 'seek'; targetSeconds: number } | { action: 'next_episode' } | { action: 'end_series' } {
  const { duration, outro, hasNextEpisode } = params;
  // If there is a meaningful post-credits scene (>= 8s remaining after outro ends), jump to it
  if (Number.isFinite(duration) && duration - outro.end >= 8) {
    return { action: 'seek', targetSeconds: outro.end };
  }
  if (hasNextEpisode) {
    return { action: 'next_episode' };
  }
  return { action: 'end_series' };
}

export function formatTimestampMmSs(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '';
  }
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function parseTimestampInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }
  const parts = trimmed.split(':').map((p) => p.trim());
  if (parts.length === 2 && parts.every((p) => /^\d+(\.\d+)?$/.test(p))) {
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (secs < 60) return mins * 60 + secs;
  }
  if (parts.length === 3 && parts.every((p) => /^\d+(\.\d+)?$/.test(p))) {
    const hrs = Number(parts[0]);
    const mins = Number(parts[1]);
    const secs = Number(parts[2]);
    if (mins < 60 && secs < 60) return hrs * 3600 + mins * 60 + secs;
  }
  return null;
}
