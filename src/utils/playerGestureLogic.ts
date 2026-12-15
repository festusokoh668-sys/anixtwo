export type DesktopClickZone = 'left' | 'center' | 'right';
export type MobileSwipeZone = 'volume' | 'brightness';

export const DESKTOP_LEFT_ZONE_MAX = 0.3;
export const DESKTOP_RIGHT_ZONE_MIN = 0.7;

export const MIN_BRIGHTNESS = 0.2;
export const MAX_BRIGHTNESS = 1.5;
export const DEFAULT_BRIGHTNESS = 1.0;

export const MIN_VOLUME = 0;
export const MAX_VOLUME = 1;

export const HOLD_SPEED_DELAY_MS = 280;
export const HOLD_PLAYBACK_RATE = 2;
export const SEEK_STEP_SECONDS = 10;
export const SEEK_ACCUMULATE_WINDOW_MS = 900;
export const SWIPE_ACTIVATION_THRESHOLD_PX = 14;

export function resolveDesktopClickZone(normalizedX: number): DesktopClickZone {
  const clamped = Math.max(0, Math.min(1, normalizedX));
  if (clamped < DESKTOP_LEFT_ZONE_MAX) return 'left';
  if (clamped > DESKTOP_RIGHT_ZONE_MIN) return 'right';
  return 'center';
}

export function resolveMobileSwipeZone(normalizedX: number): MobileSwipeZone {
  const clamped = Math.max(0, Math.min(1, normalizedX));
  return clamped < 0.5 ? 'volume' : 'brightness';
}

/**
 * Maps screen client coordinates into visual [0, 1] player coordinates,
 * accounting for 90-degree clockwise CSS landscape rotation on portrait phones.
 */
export function mapSurfaceCoordinates(params: {
  clientX: number;
  clientY: number;
  rect: { left: number; top: number; width: number; height: number };
  isCssRotated: boolean;
}): { normalizedX: number; normalizedY: number } {
  const { clientX, clientY, rect, isCssRotated } = params;
  if (rect.width <= 0 || rect.height <= 0) {
    return { normalizedX: 0.5, normalizedY: 0.5 };
  }

  if (isCssRotated) {
    // 90deg clockwise rotation:
    // visual left -> right maps to screen top -> bottom (clientY)
    // visual top -> bottom maps to screen right -> left (rect.left + rect.width - clientX)
    const normalizedX = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const normalizedY = Math.max(
      0,
      Math.min(1, (rect.left + rect.width - clientX) / rect.width)
    );
    return { normalizedX, normalizedY };
  }

  const normalizedX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const normalizedY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return { normalizedX, normalizedY };
}

/**
 * Computes visual vertical (upward positive) and horizontal (rightward positive)
 * movement deltas in pixels, properly rotated for 90deg clockwise CSS fullscreen.
 */
export function computeVisualSwipeDeltas(params: {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  isCssRotated: boolean;
}): { deltaRightPx: number; deltaUpPx: number } {
  const dx = params.currentX - params.startX;
  const dy = params.currentY - params.startY;
  if (params.isCssRotated) {
    // Under 90deg clockwise rotation:
    // moving visually right => screen Y increases (+dy)
    // moving visually up => screen X increases (+dx)
    return {
      deltaRightPx: dy,
      deltaUpPx: dx,
    };
  }
  return {
    deltaRightPx: dx,
    deltaUpPx: -dy,
  };
}

export function isVerticalSwipeGesture(
  deltaRightPx: number,
  deltaUpPx: number,
  thresholdPx = SWIPE_ACTIVATION_THRESHOLD_PX
): boolean {
  const absUp = Math.abs(deltaUpPx);
  const absRight = Math.abs(deltaRightPx);
  return absUp >= thresholdPx && absUp > absRight * 1.15;
}

export function computeAdjustedVolume(
  startVolume: number,
  deltaUpPx: number,
  fullRangePx = 180
): number {
  const safeRange = Math.max(60, fullRangePx);
  const next = startVolume + deltaUpPx / safeRange;
  return Math.round(Math.max(MIN_VOLUME, Math.min(MAX_VOLUME, next)) * 100) / 100;
}

export function computeAdjustedBrightness(
  startBrightness: number,
  deltaUpPx: number,
  fullRangePx = 180
): number {
  const safeRange = Math.max(60, fullRangePx);
  const span = MAX_BRIGHTNESS - MIN_BRIGHTNESS;
  const next = startBrightness + (deltaUpPx / safeRange) * span;
  return Math.round(Math.max(MIN_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, next)) * 100) / 100;
}

export function brightnessToPercent(brightness: number): number {
  const clamped = Math.max(MIN_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, brightness));
  return Math.round(clamped * 100);
}

export function accumulateSeekDelta(
  currentAccumulated: number,
  stepSeconds: number
): number {
  if (currentAccumulated === 0) return stepSeconds;
  // If user switches seek direction, reset cleanly to the new step
  if (Math.sign(currentAccumulated) !== Math.sign(stepSeconds)) {
    return stepSeconds;
  }
  return currentAccumulated + stepSeconds;
}

export function formatSeekBadgeLabel(deltaSeconds: number): string {
  const rounded = Math.round(deltaSeconds);
  const sign = rounded >= 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  return `${sign}${abs} ${abs === 1 ? 'second' : 'seconds'}`;
}

export interface PendingTrackSwitchPosition {
  episodeId: string;
  positionSeconds: number;
  wasPlaying: boolean;
  rate: number;
}

/**
 * Resolves the initial playback position for the active episode.
 * Preserves playback time ONLY when switching Sub/Dub or quality on the SAME episode;
 * navigating to a different episode starts at 0 (or that episode's own unfinished resume point).
 */
export function resolveEpisodeInitialPosition(params: {
  currentEpisodeId: string;
  resumeTargetSeconds: number;
  pendingTrackSwitch: PendingTrackSwitchPosition | null;
}): number {
  const { currentEpisodeId, resumeTargetSeconds, pendingTrackSwitch } = params;
  if (
    currentEpisodeId &&
    pendingTrackSwitch &&
    pendingTrackSwitch.episodeId === currentEpisodeId &&
    Number.isFinite(pendingTrackSwitch.positionSeconds) &&
    pendingTrackSwitch.positionSeconds > 1
  ) {
    return pendingTrackSwitch.positionSeconds;
  }
  return Number.isFinite(resumeTargetSeconds) && resumeTargetSeconds > 1
    ? resumeTargetSeconds
    : 0;
}

export type SurfaceSingleTapAction =
  | 'seek_back'
  | 'seek_forward'
  | 'toggle_play'
  | 'toggle_controls';

/**
 * Resolves single click / single tap action on the video surface.
 * Clicking or tapping the middle zone always toggles play/pause immediately.
 */
export function resolveSurfaceSingleTapAction(
  zone: DesktopClickZone,
  isTouch: boolean
): SurfaceSingleTapAction {
  if (zone === 'center') return 'toggle_play';
  if (isTouch) return 'toggle_controls';
  return zone === 'left' ? 'seek_back' : 'seek_forward';
}

export function computeSwipeSliderFillPercent(
  kind: MobileSwipeZone,
  percent: number
): number {
  if (kind === 'brightness') {
    const minPct = MIN_BRIGHTNESS * 100;
    const spanPct = (MAX_BRIGHTNESS - MIN_BRIGHTNESS) * 100;
    return Math.min(100, Math.max(0, ((percent - minPct) / spanPct) * 100));
  }
  return Math.min(100, Math.max(0, percent));
}

export function clampContextMenuPosition(params: {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): { left: number; top: number } {
  const { x, y, menuWidth, menuHeight, viewportWidth, viewportHeight, margin = 12 } = params;
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin);
  return {
    left: Math.round(Math.max(margin, Math.min(x, maxLeft))),
    top: Math.round(Math.max(margin, Math.min(y, maxTop))),
  };
}

export interface SeekTargetLock {
  targetSeconds: number;
  expiresAtMs: number;
}

/**
 * Ignores stale pre-seek timeupdate ticks emitted by HLS/browser media elements
 * while an explicit seek target is still settling or actively seeking.
 */
export function shouldAcceptPlaybackTimeUpdate(params: {
  isScrubbing: boolean;
  hasPendingIncrementalSeek: boolean;
  isVideoSeeking: boolean;
  videoCurrentTime: number;
  seekLock: SeekTargetLock | null;
  nowMs: number;
}): boolean {
  const {
    isScrubbing,
    hasPendingIncrementalSeek,
    isVideoSeeking,
    videoCurrentTime,
    seekLock,
    nowMs,
  } = params;

  if (isScrubbing || hasPendingIncrementalSeek || isVideoSeeking) {
    return false;
  }

  if (seekLock && nowMs < seekLock.expiresAtMs) {
    if (Math.abs(videoCurrentTime - seekLock.targetSeconds) > 2.5) {
      return false;
    }
  }

  return true;
}

/**
 * Resolves the starting timestamp for an incremental seek (+10s / -10s),
 * preserving the active target when rapidly skipping while HLS is buffering.
 */
export function resolveIncrementalSeekBaseTime(params: {
  pendingIncrementalTarget: number | null;
  seekLock: SeekTargetLock | null;
  videoCurrentTime: number;
  nowMs: number;
}): number {
  const { pendingIncrementalTarget, seekLock, videoCurrentTime, nowMs } = params;
  if (pendingIncrementalTarget !== null && Number.isFinite(pendingIncrementalTarget)) {
    return pendingIncrementalTarget;
  }
  if (
    seekLock &&
    nowMs < seekLock.expiresAtMs &&
    Math.abs(videoCurrentTime - seekLock.targetSeconds) > 2
  ) {
    return seekLock.targetSeconds;
  }
  return Number.isFinite(videoCurrentTime) ? videoCurrentTime : 0;
}

/**
 * Determines whether the player should immediately start the next episode
 * as soon as the current episode finishes playback.
 */
export function shouldAdvanceOnEpisodeEnd(params: {
  autoNext: boolean;
  hasNextEpisode: boolean;
  canControlPartyPlayback: boolean;
}): boolean {
  return params.autoNext && params.hasNextEpisode && params.canControlPartyPlayback;
}

/**
 * Determines whether an explicit initial currentTime seek is actually required.
 * Avoids redundant seeks when hls.js startPosition has already positioned playback
 * near the target timestamp (or when starting near 0s on a stream whose first frame PTS is > 0s),
 * preventing MSE audio buffer flushes and startup cracking.
 */
export function shouldSeekToInitialPosition(params: {
  currentTime: number;
  targetSeconds: number;
  durationSeconds?: number;
  toleranceSeconds?: number;
}): boolean {
  const { currentTime, targetSeconds, durationSeconds, toleranceSeconds = 2.5 } = params;
  if (!Number.isFinite(targetSeconds) || targetSeconds <= 1) {
    return false;
  }
  if (
    typeof durationSeconds === 'number' &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0 &&
    targetSeconds >= durationSeconds - 1
  ) {
    return false;
  }
  if (!Number.isFinite(currentTime)) {
    return true;
  }
  return Math.abs(currentTime - targetSeconds) > toleranceSeconds;
}

/**
 * Resolves whether the player should auto-play after mounting/switching audio or quality tracks
 * on the same episode, respecting whether the user was paused or playing before the switch.
 */
export function resolveTrackSwitchAutoPlay(params: {
  pendingTrackSwitch: PendingTrackSwitchPosition | null;
  episodeId: string;
  baseAutoPlay: boolean;
}): boolean {
  const { pendingTrackSwitch, episodeId, baseAutoPlay } = params;
  if (!baseAutoPlay) return false;
  if (pendingTrackSwitch && pendingTrackSwitch.episodeId === episodeId) {
    return pendingTrackSwitch.wasPlaying;
  }
  return true;
}

