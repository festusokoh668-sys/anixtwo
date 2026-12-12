export interface FetchWithTimeoutInit extends RequestInit {
  timeoutMs?: number;
}

export type SettledResult<T> =
  | { status: 'fulfilled'; value: T }
  | { status: 'rejected'; reason: unknown };

/**
 * Races a promise against a timeout without relying on modern-only APIs
 * such as AbortSignal.timeout (which fails on older Android WebViews).
 */
export function raceTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage = 'Request timed out',
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Portable fetch with timeout + optional external AbortSignal support.
 * Compatible with Android 4.4–7 Chrome/WebView and Service Workers alike.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: FetchWithTimeoutInit = {},
): Promise<Response> {
  const { timeoutMs = 12000, signal: externalSignal, ...fetchInit } = init;

  if (externalSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const hasAbortController = typeof AbortController !== 'undefined';
  const controller = hasAbortController ? new AbortController() : null;
  let timedOut = false;

  const onExternalAbort = () => {
    controller?.abort();
  };

  if (externalSignal && controller) {
    if (typeof externalSignal.addEventListener === 'function') {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller?.abort();
    }, timeoutMs);
  }

  try {
    const fetchPromise = fetch(input, {
      ...fetchInit,
      signal: controller ? controller.signal : externalSignal,
    });

    if (controller || timeoutMs <= 0) {
      return await fetchPromise;
    }

    return await raceTimeout(fetchPromise, timeoutMs, `Fetch timed out after ${timeoutMs}ms`);
  } catch (err) {
    if (timedOut && !(externalSignal?.aborted)) {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (externalSignal && controller && typeof externalSignal.removeEventListener === 'function') {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Portable alternative to Promise.allSettled for older Android Chrome / WebViews
 * (Chrome < 76 / HTC Desire EYE).
 */
export function settleAll<T extends readonly unknown[] | []>(
  promises: T
): Promise<{ -readonly [P in keyof T]: SettledResult<Awaited<T[P]>> }>;
export function settleAll<T>(
  promises: ReadonlyArray<T | PromiseLike<T>>
): Promise<SettledResult<T>[]>;
export function settleAll(promises: ReadonlyArray<unknown>): Promise<SettledResult<unknown>[]> {
  return Promise.all(
    promises.map((p) =>
      Promise.resolve(p).then(
        (value): SettledResult<unknown> => ({ status: 'fulfilled', value }),
        (reason): SettledResult<unknown> => ({ status: 'rejected', reason }),
      ),
    ),
  );
}
