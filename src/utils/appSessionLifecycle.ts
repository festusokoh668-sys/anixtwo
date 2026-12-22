export const SORA_INTRO_SESSION_KEY = 'sora_intro_seen_v1';

export interface EntranceIntroVisibilityInput {
  search: string;
  sessionSeen: string | null | undefined;
}

/**
 * Shows the entrance intro once on a fresh app session unless suppressed via `?autostart=1`.
 * Prevents re-flashing the splash screen if the browser discards and restores an idle tab.
 */
export function shouldShowEntranceIntro(input: EntranceIntroVisibilityInput): boolean {
  const params = new URLSearchParams(input.search || '');
  if (params.get('autostart') === '1') {
    return false;
  }
  if (input.sessionSeen === '1') {
    return false;
  }
  return true;
}

/**
 * On initial install (0 active controlled window clients), immediately activate the Service Worker
 * so offline download handoff works on first launch. When the user already has open app windows,
 * let the updated Service Worker wait peacefully until the next natural launch instead of
 * triggering controllerchange / mid-session reloads.
 */
export function shouldSkipWaitingOnSwInstall(controlledClientCount: number): boolean {
  return controlledClientCount === 0;
}
