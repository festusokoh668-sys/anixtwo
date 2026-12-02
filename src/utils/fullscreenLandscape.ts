export type FullscreenMode = 'none' | 'native' | 'pseudo-landscape';

export interface FullscreenOrientationResult {
  active: boolean;
  mode: FullscreenMode;
  orientationLocked: boolean;
  needsCssRotation: boolean;
}

interface VendorFullscreenDocument {
  fullscreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void> | void;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
}

interface VendorFullscreenElement {
  requestFullscreen?: (options?: FullscreenOptions) => Promise<void>;
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
}

interface VendorScreen {
  orientation?: {
    lock?: (orientation: string) => Promise<void>;
    unlock?: () => void;
    type?: string;
  };
  lockOrientation?: (orientation: string) => boolean;
  mozLockOrientation?: (orientation: string) => boolean;
  msLockOrientation?: (orientation: string) => boolean;
  unlockOrientation?: () => boolean;
  mozUnlockOrientation?: () => boolean;
  msUnlockOrientation?: () => boolean;
}

export function getFullscreenElement(
  doc: VendorFullscreenDocument | null = typeof document !== 'undefined'
    ? (document as unknown as VendorFullscreenDocument)
    : null
): Element | null {
  if (!doc) return null;
  return (
    doc.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement ||
    null
  );
}

export function isPortraitViewport(
  win: { innerWidth: number; innerHeight: number } | null = typeof window !== 'undefined'
    ? window
    : null
): boolean {
  if (!win) return false;
  return win.innerHeight > win.innerWidth;
}

export function isTouchMobileViewport(
  win: {
    innerWidth: number;
    innerHeight: number;
    matchMedia?: (q: string) => { matches: boolean };
  } | null = typeof window !== 'undefined' ? window : null,
  nav: { maxTouchPoints?: number; userAgent?: string } | null = typeof navigator !== 'undefined'
    ? navigator
    : null
): boolean {
  if (!win && !nav) return false;
  const ua = (nav?.userAgent || '').toLowerCase();
  const mobileUa = /android|iphone|ipod|ipad|mobile|blackberry|iemobile|opera mini/.test(ua);
  const hasTouch = (nav?.maxTouchPoints ?? 0) > 0;
  const coarsePointer = Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);
  const shortestSide = win ? Math.min(win.innerWidth, win.innerHeight) : 9999;

  if (mobileUa && shortestSide <= 1024) return true;
  if ((hasTouch || coarsePointer) && shortestSide <= 900) return true;
  return false;
}

export function shouldUseCssLandscapeRotation(params: {
  isFullscreen: boolean;
  isMobile: boolean;
  isPortrait: boolean;
  orientationLocked: boolean;
}): boolean {
  const { isFullscreen, isMobile, isPortrait, orientationLocked } = params;
  return Boolean(isFullscreen && isMobile && isPortrait && !orientationLocked);
}

export async function lockLandscapeOrientation(
  scr: VendorScreen | null = typeof screen !== 'undefined'
    ? (screen as unknown as VendorScreen)
    : null
): Promise<boolean> {
  if (!scr) return false;

  if (scr.orientation && typeof scr.orientation.lock === 'function') {
    for (const target of ['landscape', 'landscape-primary']) {
      try {
        await scr.orientation.lock(target);
        return true;
      } catch {
        // Try next target or fall back cleanly
      }
    }
  }

  try {
    if (typeof scr.lockOrientation === 'function') {
      return Boolean(scr.lockOrientation('landscape'));
    }
    if (typeof scr.mozLockOrientation === 'function') {
      return Boolean(scr.mozLockOrientation('landscape'));
    }
    if (typeof scr.msLockOrientation === 'function') {
      return Boolean(scr.msLockOrientation('landscape'));
    }
  } catch {
    // Ignore unsupported legacy lock errors
  }

  return false;
}

export function unlockScreenOrientation(
  scr: VendorScreen | null = typeof screen !== 'undefined'
    ? (screen as unknown as VendorScreen)
    : null
): void {
  if (!scr) return;
  try {
    if (scr.orientation && typeof scr.orientation.unlock === 'function') {
      scr.orientation.unlock();
      return;
    }
    if (typeof scr.unlockOrientation === 'function') {
      scr.unlockOrientation();
      return;
    }
    if (typeof scr.mozUnlockOrientation === 'function') {
      scr.mozUnlockOrientation();
      return;
    }
    if (typeof scr.msUnlockOrientation === 'function') {
      scr.msUnlockOrientation();
    }
  } catch {
    // Safely ignore browsers that reject unlock outside fullscreen
  }
}

async function requestNativeElementFullscreen(
  element: VendorFullscreenElement
): Promise<boolean> {
  if (typeof element.requestFullscreen === 'function') {
    try {
      await element.requestFullscreen({ navigationUI: 'hide' });
      return true;
    } catch {
      try {
        await element.requestFullscreen();
        return true;
      } catch {
        // Continue to vendor fallbacks
      }
    }
  }

  const vendorMethods: Array<(() => Promise<void> | void) | undefined> = [
    element.webkitRequestFullscreen?.bind(element),
    element.mozRequestFullScreen?.bind(element),
    element.msRequestFullscreen?.bind(element),
  ];

  for (const method of vendorMethods) {
    if (typeof method === 'function') {
      try {
        await Promise.resolve(method());
        return true;
      } catch {
        // Try next vendor method
      }
    }
  }

  return false;
}

export async function enterLandscapeFullscreen(
  container: Element | null,
  deps?: {
    doc?: VendorFullscreenDocument | null;
    win?: {
      innerWidth: number;
      innerHeight: number;
      matchMedia?: (q: string) => { matches: boolean };
    } | null;
    nav?: { maxTouchPoints?: number; userAgent?: string } | null;
    scr?: VendorScreen | null;
  }
): Promise<FullscreenOrientationResult> {
  if (!container) {
    return {
      active: false,
      mode: 'none',
      orientationLocked: false,
      needsCssRotation: false,
    };
  }

  const win = deps?.win !== undefined ? deps.win : typeof window !== 'undefined' ? window : null;
  const nav = deps?.nav !== undefined ? deps.nav : typeof navigator !== 'undefined' ? navigator : null;
  const scr =
    deps?.scr !== undefined
      ? deps.scr
      : typeof screen !== 'undefined'
        ? (screen as unknown as VendorScreen)
        : null;

  const isMobile = isTouchMobileViewport(win, nav);
  const nativeEntered = await requestNativeElementFullscreen(
    container as unknown as VendorFullscreenElement
  );

  // Always request hardware landscape orientation on mobile devices
  const orientationLocked = isMobile ? await lockLandscapeOrientation(scr) : false;

  // Re-evaluate portrait after orientation lock attempt (browsers may rotate immediately or asynchronously)
  const isPortrait = isPortraitViewport(win);
  const mode: FullscreenMode = nativeEntered ? 'native' : 'pseudo-landscape';

  const needsCssRotation = shouldUseCssLandscapeRotation({
    isFullscreen: true,
    isMobile,
    isPortrait,
    orientationLocked,
  });

  return {
    active: true,
    mode,
    orientationLocked,
    needsCssRotation,
  };
}

export async function exitLandscapeFullscreen(deps?: {
  doc?: VendorFullscreenDocument | null;
  scr?: VendorScreen | null;
}): Promise<void> {
  const doc =
    deps?.doc !== undefined
      ? deps.doc
      : typeof document !== 'undefined'
        ? (document as unknown as VendorFullscreenDocument)
        : null;
  const scr =
    deps?.scr !== undefined
      ? deps.scr
      : typeof screen !== 'undefined'
        ? (screen as unknown as VendorScreen)
        : null;

  if (doc && getFullscreenElement(doc)) {
    const exitMethods: Array<(() => Promise<void> | void) | undefined> = [
      doc.exitFullscreen?.bind(doc),
      doc.webkitExitFullscreen?.bind(doc),
      doc.mozCancelFullScreen?.bind(doc),
      doc.msExitFullscreen?.bind(doc),
    ];

    for (const method of exitMethods) {
      if (typeof method === 'function') {
        try {
          await Promise.resolve(method());
          break;
        } catch {
          // Try next vendor exit method
        }
      }
    }
  }

  unlockScreenOrientation(scr);
}

/**
 * Computes a normalized [0, 1] seek ratio from pointer coordinates,
 * properly accounting for CSS 90-degree clockwise landscape rotation
 * when hardware orientation lock is unavailable on portrait phones.
 */
export function computeRotatedSeekRatio(params: {
  clientX: number;
  clientY: number;
  rect: { left: number; top: number; width: number; height: number };
  isCssRotated: boolean;
}): number {
  const { clientX, clientY, rect, isCssRotated } = params;
  if (isCssRotated) {
    if (rect.height <= 0) return 0;
    return Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  }
  if (rect.width <= 0) return 0;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}
