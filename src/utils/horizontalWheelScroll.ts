export interface HorizontalWheelConversionInput {
  deltaX: number;
  deltaY: number;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  shiftKey?: boolean;
}

export interface HorizontalWheelConversionResult {
  shouldIntercept: boolean;
  nextScrollLeft: number;
  deltaUsed: number;
}

/**
 * Determines whether a vertical mouse-wheel event over a horizontally scrollable
 * rail should be converted into horizontal scrolling (`scrollLeft`).
 *
 * - If the container has no horizontal overflow (`scrollWidth <= clientWidth + 1`),
 *   returns `shouldIntercept: false`.
 * - If the user is already performing a primarily horizontal trackpad swipe
 *   (`|deltaX| > |deltaY|`), returns `shouldIntercept: false` so native horizontal
 *   trackpad scrolling works untouched.
 * - If the rail is already at the far-left boundary and the user scrolls up (`deltaY < 0`),
 *   or at the far-right boundary and the user scrolls down (`deltaY > 0`),
 *   returns `shouldIntercept: false` so the page can continue scrolling vertically.
 */
export function computeHorizontalWheelScroll(
  input: HorizontalWheelConversionInput
): HorizontalWheelConversionResult {
  const { deltaX, deltaY, scrollLeft, scrollWidth, clientWidth, shiftKey } = input;
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);

  if (maxScrollLeft <= 1) {
    return { shouldIntercept: false, nextScrollLeft: scrollLeft, deltaUsed: 0 };
  }

  // Let native horizontal trackpad swipes or Shift+Wheel pass through naturally
  if (shiftKey || Math.abs(deltaX) > Math.abs(deltaY)) {
    return { shouldIntercept: false, nextScrollLeft: scrollLeft, deltaUsed: 0 };
  }

  if (Math.abs(deltaY) < 0.5) {
    return { shouldIntercept: false, nextScrollLeft: scrollLeft, deltaUsed: 0 };
  }

  const atLeftEdge = scrollLeft <= 1;
  const atRightEdge = scrollLeft >= maxScrollLeft - 1;

  if ((deltaY < 0 && atLeftEdge) || (deltaY > 0 && atRightEdge)) {
    return { shouldIntercept: false, nextScrollLeft: scrollLeft, deltaUsed: 0 };
  }

  const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, scrollLeft + deltaY));
  return {
    shouldIntercept: true,
    nextScrollLeft,
    deltaUsed: deltaY,
  };
}

/**
 * Finds the nearest ancestor (or self) that is horizontally scrollable (`overflow-x: auto | scroll`)
 * and does NOT simultaneously act as a vertical scroll container (`overflow-y: auto | scroll` with vertical overflow).
 */
export function findHorizontalScrollContainer(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  let el: HTMLElement | null = target;

  while (el && el !== document.body && el !== document.documentElement) {
    if (el.scrollWidth > el.clientWidth + 2) {
      const style = window.getComputedStyle(el);
      const overflowX = style.overflowX;
      const overflowY = style.overflowY;
      const isHorizontallyScrollable = overflowX === 'auto' || overflowX === 'scroll';
      const isVerticallyScrollable =
        (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 4;

      if (isHorizontallyScrollable && !isVerticallyScrollable) {
        return el;
      }
    }
    el = el.parentElement;
  }

  return null;
}
