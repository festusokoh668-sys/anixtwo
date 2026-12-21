export type NetworkEffectiveType = 'slow-2g' | '2g' | '3g' | '4g';

export type NetworkFlowTier = 'offline' | 'constrained' | 'moderate' | 'fast' | 'ultra';

export interface NetworkConnectionSnapshot {
  online: boolean;
  downlinkMbps?: number;
  effectiveType?: NetworkEffectiveType;
  rttMs?: number;
  saveData?: boolean;
}

export interface NetworkFlowProfile {
  tier: NetworkFlowTier;
  effectiveMbps: number;
  segmentConcurrency: number;
  episodeConcurrency: number;
  recommendedQuality: '1080p' | '720p' | '480p' | '360p';
  flushBatchSize: number;
  retryBaseDelayMs: number;
  label: string;
}

interface NavigatorWithConnection {
  onLine?: boolean;
  connection?: {
    downlink?: number;
    effectiveType?: string;
    rtt?: number;
    saveData?: boolean;
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
  };
}

/**
 * Safely inspects browser / Service Worker network connection hints.
 */
export function readNavigatorConnection(): NetworkConnectionSnapshot {
  if (typeof navigator === 'undefined') {
    return { online: true };
  }
  const nav = navigator as unknown as NavigatorWithConnection;
  const conn = nav.connection;
  const online = nav.onLine !== false;
  if (!conn) {
    return { online };
  }

  const rawType = typeof conn.effectiveType === 'string' ? conn.effectiveType.toLowerCase() : '';
  const effectiveType: NetworkEffectiveType | undefined =
    rawType === 'slow-2g' || rawType === '2g' || rawType === '3g' || rawType === '4g'
      ? rawType
      : undefined;

  return {
    online,
    downlinkMbps:
      typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) && conn.downlink > 0
        ? conn.downlink
        : undefined,
    effectiveType,
    rttMs:
      typeof conn.rtt === 'number' && Number.isFinite(conn.rtt) && conn.rtt >= 0
        ? conn.rtt
        : undefined,
    saveData: Boolean(conn.saveData),
  };
}

/**
 * Subscribes to live browser online/offline and NetworkInformation connection changes.
 */
export function subscribeToNetworkFlowChanges(onChange: () => void): () => void {
  if (typeof globalThis === 'undefined') return () => {};

  const target = globalThis as unknown as {
    addEventListener?: (t: string, cb: () => void) => void;
    removeEventListener?: (t: string, cb: () => void) => void;
  };
  const nav =
    typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorWithConnection) : null;
  const conn = nav?.connection;

  target.addEventListener?.('online', onChange);
  target.addEventListener?.('offline', onChange);
  conn?.addEventListener?.('change', onChange);

  return () => {
    target.removeEventListener?.('online', onChange);
    target.removeEventListener?.('offline', onChange);
    conn?.removeEventListener?.('change', onChange);
  };
}

/**
 * Computes responsive EWMA throughput in bytes/sec from actual downloaded chunks.
 */
export function updateSpeedEwma(
  prevBytesPerSec: number | undefined,
  deltaBytes: number,
  durationMs: number,
  alpha = 0.35
): number {
  if (!Number.isFinite(deltaBytes) || deltaBytes <= 0) {
    return prevBytesPerSec && Number.isFinite(prevBytesPerSec) && prevBytesPerSec > 0
      ? prevBytesPerSec
      : 0;
  }
  const safeSeconds = Math.max(0.05, durationMs / 1000);
  const sampleBytesPerSec = deltaBytes / safeSeconds;
  if (!prevBytesPerSec || !Number.isFinite(prevBytesPerSec) || prevBytesPerSec <= 0) {
    return sampleBytesPerSec;
  }
  return prevBytesPerSec * (1 - alpha) + sampleBytesPerSec * alpha;
}

/**
 * Derives live download concurrency, buffering cadence, and quality tier from
 * real-time throughput + NetworkInformation hints.
 */
export function computeNetworkFlowProfile(input?: {
  observedBytesPerSec?: number;
  connection?: NetworkConnectionSnapshot;
}): NetworkFlowProfile {
  const conn = input?.connection ?? readNavigatorConnection();
  if (!conn.online) {
    return {
      tier: 'offline',
      effectiveMbps: 0,
      segmentConcurrency: 0,
      episodeConcurrency: 0,
      recommendedQuality: '360p',
      flushBatchSize: 1,
      retryBaseDelayMs: 1200,
      label: 'Offline',
    };
  }

  const observedMbps =
    input?.observedBytesPerSec &&
    Number.isFinite(input.observedBytesPerSec) &&
    input.observedBytesPerSec > 0
      ? (input.observedBytesPerSec * 8) / 1_000_000
      : undefined;

  const hintedMbps = conn.downlinkMbps;

  let effectiveMbps: number;
  if (observedMbps !== undefined && hintedMbps !== undefined) {
    // Never let a stale or conservative browser downlink hint pull down real measured throughput
    effectiveMbps = Math.max(observedMbps, observedMbps * 0.8 + hintedMbps * 0.2);
  } else if (observedMbps !== undefined) {
    effectiveMbps = observedMbps;
  } else if (hintedMbps !== undefined) {
    effectiveMbps = hintedMbps;
  } else if (conn.effectiveType === 'slow-2g') {
    effectiveMbps = 0.25;
  } else if (conn.effectiveType === '2g') {
    effectiveMbps = 0.6;
  } else if (conn.effectiveType === '3g') {
    effectiveMbps = 1.8;
  } else {
    // Unknown connection hints default to 8 Mbps (1 MB/s) so capable devices saturate immediately
    effectiveMbps = 8;
  }

  // Respect explicit OS Data Saver or 2G network constraints immediately
  if (conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g' || effectiveMbps < 0.8) {
    return {
      tier: 'constrained',
      effectiveMbps,
      segmentConcurrency: 1,
      episodeConcurrency: 1,
      recommendedQuality: '360p',
      flushBatchSize: 1,
      retryBaseDelayMs: 950,
      label: conn.saveData ? 'Data Saver' : 'Slow Network',
    };
  }

  // Only treat link as moderate 3G when real measured speed is actually slow or unmeasured
  const noObservedOrModerate = observedMbps === undefined || observedMbps < 2.8;
  if (
    effectiveMbps < 2.8 ||
    (conn.effectiveType === '3g' && noObservedOrModerate) ||
    (conn.rttMs !== undefined && conn.rttMs >= 320 && effectiveMbps < 6 && noObservedOrModerate)
  ) {
    return {
      tier: 'moderate',
      effectiveMbps,
      segmentConcurrency: 2,
      episodeConcurrency: 1,
      recommendedQuality: '480p',
      flushBatchSize: 2,
      retryBaseDelayMs: 700,
      label: '3G Adaptive',
    };
  }

  // Fast 4G / normal broadband: keep 4 streams around 3–7.5 Mbps, scale to 6 streams at >= 7.5 Mbps (~1 MB/s)
  if (effectiveMbps < 12) {
    const canSaturateFullWindow = effectiveMbps >= 7.5;
    return {
      tier: 'fast',
      effectiveMbps,
      segmentConcurrency: canSaturateFullWindow ? 6 : 4,
      episodeConcurrency: 2,
      recommendedQuality: canSaturateFullWindow ? '1080p' : '720p',
      flushBatchSize: canSaturateFullWindow ? 4 : 3,
      retryBaseDelayMs: 420,
      label: '4G / Wi-Fi',
    };
  }

  // Ultra / high-bandwidth Wi-Fi / 5G: scale smoothly to 6-10 workers + 3 concurrent episodes
  const segmentConcurrency = effectiveMbps >= 60 ? 10 : effectiveMbps >= 30 ? 8 : 6;
  return {
    tier: 'ultra',
    effectiveMbps,
    segmentConcurrency,
    episodeConcurrency: 3,
    recommendedQuality: '1080p',
    flushBatchSize: effectiveMbps >= 30 ? 6 : 4,
    retryBaseDelayMs: 300,
    label: 'High-Speed Flow',
  };
}

/**
 * Resolves 'auto' to the quality tier suited for the user's current network flow.
 */
export function resolveNetworkAdaptiveQuality(
  requestedQuality?: string,
  observedBytesPerSec?: number,
  connection?: NetworkConnectionSnapshot
): '1080p' | '720p' | '480p' | '360p' | string {
  const normalized = (requestedQuality || '').trim().toLowerCase();
  if (!normalized || normalized === 'auto') {
    return computeNetworkFlowProfile({ observedBytesPerSec, connection }).recommendedQuality;
  }
  return requestedQuality as string;
}

/**
 * Estimates remaining download time in whole seconds from remaining bytes & live throughput.
 */
export function computeEtaSeconds(
  remainingBytes?: number,
  speedBytesPerSec?: number
): number | undefined {
  if (
    !remainingBytes ||
    !speedBytesPerSec ||
    !Number.isFinite(remainingBytes) ||
    !Number.isFinite(speedBytesPerSec) ||
    remainingBytes <= 0 ||
    speedBytesPerSec <= 0
  ) {
    return undefined;
  }
  return Math.max(1, Math.round(remainingBytes / speedBytesPerSec));
}

export function formatEtaDuration(etaSeconds?: number): string {
  if (!etaSeconds || !Number.isFinite(etaSeconds) || etaSeconds <= 0) return '';
  if (etaSeconds < 60) return `${Math.round(etaSeconds)}s left`;
  const mins = Math.floor(etaSeconds / 60);
  const secs = Math.round(etaSeconds % 60);
  if (mins < 60) {
    return secs > 0 ? `${mins}m ${secs}s left` : `${mins}m left`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m left` : `${hrs}h left`;
}

/**
 * Waits cleanly without failing while the device is offline, waking up immediately when online returns.
 */
export async function waitUntilOnline(signal?: AbortSignal): Promise<void> {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return;

  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Download cancelled.'));
      return;
    }

    const hasWindowEvents =
      typeof globalThis !== 'undefined' &&
      typeof (globalThis as unknown as { addEventListener?: unknown }).addEventListener === 'function';

    let pollId: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (hasWindowEvents) {
        (globalThis as unknown as { removeEventListener: (t: string, cb: () => void) => void })
          .removeEventListener('online', onCheck);
      }
      if (pollId !== null) clearInterval(pollId);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new Error('Download cancelled.'));
    };

    const onCheck = () => {
      if (signal?.aborted) {
        onAbort();
        return;
      }
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        cleanup();
        resolve();
      }
    };

    if (hasWindowEvents) {
      (globalThis as unknown as { addEventListener: (t: string, cb: () => void) => void })
        .addEventListener('online', onCheck);
    }
    pollId = setInterval(onCheck, 1000);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface AdaptiveSegmentPoolProgress {
  completedMissing: number;
  totalMissing: number;
  /** Smooth fractional completed count including bytes already streamed for in-flight segments. */
  fractionalCompleted: number;
  totalBytesAdded: number;
  inFlightBytes: number;
  speedBytesPerSec: number;
  profile: NetworkFlowProfile;
}

export interface AdaptiveSegmentPoolOptions<T> {
  indices: number[];
  signal?: AbortSignal;
  initialSpeedBytesPerSec?: number;
  getConnection?: () => NetworkConnectionSnapshot;
  getDynamicConcurrencyCap?: () => number | undefined;
  fetchItem: (
    segIndex: number,
    signal?: AbortSignal,
    onChunkBytes?: (deltaBytes: number, totalLoadedBytes: number, expectedTotalBytes?: number) => void
  ) => Promise<{ item: T; byteLength: number }>;
  onFlushBatch: (items: T[]) => Promise<void>;
  onProgress?: (progress: AdaptiveSegmentPoolProgress) => void;
}

const SPEED_WINDOW_MS = 2800;
const HEARTBEAT_INTERVAL_MS = 260;

/**
 * Dynamic streaming worker pool for HLS segments:
 * Continuously pulls segments one-by-one without batch barriers, measures real-time
 * byte-by-byte throughput (with stall decay when the link slows), scales active worker
 * count smoothly via AIMD + NetworkInformation hints, and pauses cleanly when offline.
 */
export async function runAdaptiveSegmentPool<T>(
  options: AdaptiveSegmentPoolOptions<T>
): Promise<{
  totalBytesAdded: number;
  speedBytesPerSec: number;
  completedCount: number;
}> {
  const {
    indices,
    signal,
    initialSpeedBytesPerSec,
    getConnection = readNavigatorConnection,
    getDynamicConcurrencyCap,
    fetchItem,
    onFlushBatch,
    onProgress,
  } = options;

  if (indices.length === 0) {
    return {
      totalBytesAdded: 0,
      speedBytesPerSec: initialSpeedBytesPerSec || 0,
      completedCount: 0,
    };
  }

  let cursor = 0;
  let completedMissing = 0;
  let totalBytesAdded = 0;
  let speedBytesPerSec = initialSpeedBytesPerSec || 0;
  let activeWorkers = 0;
  let fatalError: unknown = null;
  let congestionCap: number | null = null;
  let cleanCompletionsSinceCongestion = 0;
  let lastByteAt = Date.now();
  let lastHeartbeatEmitAt = 0;
  const poolStartedAt = Date.now();
  const rollingSamples: Array<{ at: number; bytes: number }> = [];
  const inFlightBytesBySeg = new Map<number, number>();
  const inFlightExpectedBySeg = new Map<number, number>();

  let currentProfile = computeNetworkFlowProfile({
    observedBytesPerSec: speedBytesPerSec,
    connection: getConnection(),
  });

  const getSumInFlightBytes = (): number => {
    let sum = 0;
    inFlightBytesBySeg.forEach((v) => {
      sum += v;
    });
    return sum;
  };

  const getFractionalInFlightSegments = (): number => {
    if (inFlightBytesBySeg.size === 0) return 0;
    const avgCompletedBytes =
      completedMissing > 0 && totalBytesAdded > 0 ? totalBytesAdded / completedMissing : 0;
    let frac = 0;
    inFlightBytesBySeg.forEach((loaded, segIdx) => {
      const expected = inFlightExpectedBySeg.get(segIdx) || avgCompletedBytes;
      if (expected > 0 && loaded > 0) {
        frac += Math.min(0.95, loaded / expected);
      }
    });
    return frac;
  };

  const pruneRollingSamples = (now: number) => {
    const cutoff = now - SPEED_WINDOW_MS;
    while (rollingSamples.length > 0 && rollingSamples[0].at < cutoff) {
      rollingSamples.shift();
    }
  };

  const recordTransferredBytes = (deltaBytes: number, now: number) => {
    if (!Number.isFinite(deltaBytes) || deltaBytes <= 0) return;
    lastByteAt = now;
    rollingSamples.push({ at: now, bytes: deltaBytes });
    pruneRollingSamples(now);

    const elapsedSinceStart = now - poolStartedAt;
    let windowBytes = 0;
    for (let i = 0; i < rollingSamples.length; i += 1) {
      windowBytes += rollingSamples[i].bytes;
    }

    let spanSec: number;
    if (elapsedSinceStart < SPEED_WINDOW_MS) {
      spanSec = Math.max(0.05, elapsedSinceStart / 1000);
    } else if (rollingSamples.length <= 1) {
      // Avoid dividing a single late chunk by 50ms and causing a fake speed spike
      spanSec = Math.max(0.28, (now - rollingSamples[0].at) / 1000);
    } else {
      spanSec = Math.max(0.2, (now - rollingSamples[0].at) / 1000);
    }

    const aggregateRate = windowBytes / spanSec;
    if (speedBytesPerSec <= 0) {
      speedBytesPerSec = aggregateRate;
    } else {
      // Respond briskly to speed shifts while smoothing tiny packet bursts
      const alpha = aggregateRate > speedBytesPerSec ? 0.5 : 0.38;
      speedBytesPerSec = speedBytesPerSec * (1 - alpha) + aggregateRate * alpha;
    }
  };

  const emitProgressSnapshot = (now: number) => {
    currentProfile = computeNetworkFlowProfile({
      observedBytesPerSec: speedBytesPerSec,
      connection: getConnection(),
    });
    const inFlightBytes = getSumInFlightBytes();
    const fracInFlight = getFractionalInFlightSegments();
    const fractionalCompleted = Math.min(indices.length, completedMissing + fracInFlight);
    lastHeartbeatEmitAt = now;
    onProgress?.({
      completedMissing,
      totalMissing: indices.length,
      fractionalCompleted,
      totalBytesAdded,
      inFlightBytes,
      speedBytesPerSec,
      profile: currentProfile,
    });
  };

  const pendingFlush: T[] = [];
  let flushChain: Promise<void> = Promise.resolve();

  let flushError: unknown = null;
  const enqueueFlush = (force = false) => {
    const threshold = Math.max(1, currentProfile.flushBatchSize);
    if (!force && pendingFlush.length < threshold) return;
    if (pendingFlush.length === 0) return;
    const batch = pendingFlush.splice(0, pendingFlush.length);
    flushChain = flushChain.then(async () => {
      if (flushError !== null) return;
      try {
        await onFlushBatch(batch);
      } catch (err) {
        flushError = err;
        if (fatalError === null) fatalError = err;
      }
    });
  };

  await new Promise<void>((resolve, reject) => {
    let finalizing = false;
    let heartbeatId: ReturnType<typeof setInterval> | null = null;

    const resolveTargetConcurrency = (profileSegConcurrency: number): number => {
      let base = Math.max(1, profileSegConcurrency || 1);
      if (congestionCap !== null) {
        base = Math.min(base, Math.max(1, congestionCap));
      }
      const cap = getDynamicConcurrencyCap?.();
      if (typeof cap === 'number' && Number.isFinite(cap) && cap >= 1) {
        return Math.max(1, Math.min(base, Math.floor(cap)));
      }
      return base;
    };

    const stopTimers = () => {
      if (heartbeatId !== null) {
        clearInterval(heartbeatId);
        heartbeatId = null;
      }
    };

    const maybeResolve = () => {
      if (fatalError !== null) {
        if (activeWorkers === 0 && !finalizing) {
          finalizing = true;
          stopTimers();
          const finishErr = fatalError;
          if (pendingFlush.length > 0) {
            enqueueFlush(true);
          }
          flushChain.then(
            () => reject(finishErr),
            () => reject(finishErr)
          );
        }
        return;
      }
      if (cursor >= indices.length && activeWorkers === 0 && !finalizing) {
        finalizing = true;
        stopTimers();
        enqueueFlush(true);
        flushChain.then(() => {
          if (flushError !== null) reject(flushError);
          else resolve();
        }, reject);
      }
    };

    const spawnNeededWorkers = () => {
      if (signal?.aborted) {
        if (fatalError === null) fatalError = new Error('Download cancelled.');
        maybeResolve();
        return;
      }
      currentProfile = computeNetworkFlowProfile({
        observedBytesPerSec: speedBytesPerSec,
        connection: getConnection(),
      });
      const targetWorkers = resolveTargetConcurrency(currentProfile.segmentConcurrency);

      while (
        fatalError === null &&
        !signal?.aborted &&
        activeWorkers < targetWorkers &&
        cursor < indices.length
      ) {
        activeWorkers += 1;
        void runWorker();
      }
    };

    const runWorker = async () => {
      try {
        while (fatalError === null && !signal?.aborted) {
          currentProfile = computeNetworkFlowProfile({
            observedBytesPerSec: speedBytesPerSec,
            connection: getConnection(),
          });
          // Scale down naturally if active workers exceed narrowed network capacity or multi-download share
          const allowedConcurrency = resolveTargetConcurrency(currentProfile.segmentConcurrency);
          if (activeWorkers > allowedConcurrency && cursor < indices.length) {
            break;
          }

          if (cursor >= indices.length) break;
          const segIndex = indices[cursor];
          cursor += 1;

          await waitUntilOnline(signal);

          let succeeded = false;
          let lastErr: unknown;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            if (signal?.aborted) throw new Error('Download cancelled.');
            let streamedForThisAttempt = 0;
            inFlightBytesBySeg.set(segIndex, 0);
            try {
              const { item, byteLength } = await fetchItem(
                segIndex,
                signal,
                (deltaBytes, totalLoadedBytes, expectedTotalBytes) => {
                  if (deltaBytes > 0) {
                    const nowChunk = Date.now();
                    streamedForThisAttempt += deltaBytes;
                    inFlightBytesBySeg.set(segIndex, totalLoadedBytes);
                    if (expectedTotalBytes && expectedTotalBytes > 0) {
                      inFlightExpectedBySeg.set(segIndex, expectedTotalBytes);
                    }
                    recordTransferredBytes(deltaBytes, nowChunk);
                    if (nowChunk - lastHeartbeatEmitAt >= 90) {
                      emitProgressSnapshot(nowChunk);
                    }
                  }
                }
              );

              inFlightBytesBySeg.delete(segIndex);
              inFlightExpectedBySeg.delete(segIndex);

              const now = Date.now();
              if (byteLength > 0) {
                totalBytesAdded += byteLength;
                const uncountedBytes = Math.max(0, byteLength - streamedForThisAttempt);
                if (uncountedBytes > 0) {
                  recordTransferredBytes(uncountedBytes, now);
                }
              }
              completedMissing += 1;
              pendingFlush.push(item);

              // Recover gracefully from temporary congestion after clean segment completions
              if (congestionCap !== null) {
                cleanCompletionsSinceCongestion += 1;
                if (cleanCompletionsSinceCongestion >= 2) {
                  cleanCompletionsSinceCongestion = 0;
                  const targetBase = Math.max(1, currentProfile.segmentConcurrency);
                  if (congestionCap >= targetBase) {
                    congestionCap = null;
                  } else {
                    congestionCap += 1;
                  }
                }
              }

              currentProfile = computeNetworkFlowProfile({
                observedBytesPerSec: speedBytesPerSec,
                connection: getConnection(),
              });
              enqueueFlush(false);
              emitProgressSnapshot(now);

              succeeded = true;
              break;
            } catch (err) {
              inFlightBytesBySeg.delete(segIndex);
              inFlightExpectedBySeg.delete(segIndex);
              if (signal?.aborted) throw err;
              lastErr = err;
              // Gently back off concurrency on congestion/timeouts instead of hammering the link
              cleanCompletionsSinceCongestion = 0;
              congestionCap = Math.max(
                1,
                Math.floor((congestionCap ?? Math.max(2, activeWorkers)) / 2)
              );
              await waitUntilOnline(signal);
              if (attempt < 3) {
                const jitter = Math.round(Math.random() * 180);
                const delay = currentProfile.retryBaseDelayMs * (attempt + 1) + jitter;
                await new Promise((r) => setTimeout(r, delay));
              }
            }
          }

          if (!succeeded) {
            throw lastErr || new Error('Video segment download failed.');
          }

          if (completedMissing % 4 === 0) {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
              await Promise.resolve();
            } else {
              await new Promise((r) => setTimeout(r, 0));
            }
          }

          // Re-check if network widened enough to launch additional workers
          spawnNeededWorkers();
        }
      } catch (err) {
        if (fatalError === null) {
          fatalError = err;
        }
      } finally {
        activeWorkers -= 1;
        maybeResolve();
      }
    };

    const unsubscribe = subscribeToNetworkFlowChanges(() => {
      if (fatalError === null && !signal?.aborted) {
        congestionCap = null;
        spawnNeededWorkers();
      }
    });

    // Live stall-decay heartbeat: when internet dips mid-segment, smoothly lower displayed
    // speed and concurrency so the progress indicator genuinely moves with the network.
    heartbeatId = setInterval(() => {
      if (fatalError !== null || signal?.aborted || finalizing) return;
      const now = Date.now();
      pruneRollingSamples(now);
      const idleMs = now - lastByteAt;
      if (activeWorkers > 0 && idleMs > 1200) {
        if (rollingSamples.length === 0) {
          speedBytesPerSec = speedBytesPerSec > 4096 ? speedBytesPerSec * 0.65 : 0;
        } else {
          let windowBytes = 0;
          for (let i = 0; i < rollingSamples.length; i += 1) {
            windowBytes += rollingSamples[i].bytes;
          }
          const spanSec = Math.max(0.5, (now - rollingSamples[0].at) / 1000);
          speedBytesPerSec = speedBytesPerSec * 0.5 + (windowBytes / spanSec) * 0.5;
        }
        emitProgressSnapshot(now);
      } else if (activeWorkers > 0 && now - lastHeartbeatEmitAt >= 260 && inFlightBytesBySeg.size > 0) {
        emitProgressSnapshot(now);
      }
    }, HEARTBEAT_INTERVAL_MS);

    const origResolve = resolve;
    const origReject = reject;
    void flushChain;
    const wrapCleanup = () => {
      stopTimers();
      unsubscribe();
    };
    const wrappedResolve = () => {
      wrapCleanup();
      origResolve();
    };
    const wrappedReject = (e: unknown) => {
      wrapCleanup();
      origReject(e);
    };
    resolve = wrappedResolve;
    reject = wrappedReject;

    spawnNeededWorkers();
    if (cursor >= indices.length && activeWorkers === 0) {
      maybeResolve();
    }
  });

  return {
    totalBytesAdded,
    speedBytesPerSec,
    completedCount: completedMissing,
  };
}

/**
 * Reads a Fetch Response body incrementally as bytes arrive from the network socket,
 * invoking `onChunk` for real-time speed and progress tracking while assembling a single
 * contiguous ArrayBuffer cleanly (pre-allocated when Content-Length is known).
 */
export async function readResponseBytesStreaming(
  res: Response,
  onChunk?: (deltaBytes: number, totalLoadedBytes: number, expectedTotalBytes?: number) => void,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  const headerLen = Number(res.headers.get('content-length') || 0);
  const expectedTotal =
    Number.isFinite(headerLen) && headerLen > 0 ? Math.floor(headerLen) : undefined;

  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 0) {
      onChunk?.(buf.byteLength, buf.byteLength, expectedTotal || buf.byteLength);
    }
    return buf;
  }

  let prealloc: Uint8Array | null =
    expectedTotal && expectedTotal <= 32 * 1024 * 1024 ? new Uint8Array(expectedTotal) : null;
  const overflowChunks: Uint8Array[] = [];
  let totalLoaded = 0;

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new Error('Download cancelled.');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (prealloc && totalLoaded + value.byteLength <= prealloc.byteLength) {
        prealloc.set(value, totalLoaded);
      } else {
        if (prealloc) {
          if (totalLoaded > 0) {
            overflowChunks.push(prealloc.subarray(0, totalLoaded));
          }
          prealloc = null;
        }
        overflowChunks.push(value);
      }

      totalLoaded += value.byteLength;
      onChunk?.(value.byteLength, totalLoaded, expectedTotal);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }

  if (prealloc) {
    if (totalLoaded === prealloc.byteLength) {
      return prealloc.buffer.slice(prealloc.byteOffset, prealloc.byteOffset + totalLoaded) as ArrayBuffer;
    }
    const exact = new Uint8Array(totalLoaded);
    exact.set(prealloc.subarray(0, totalLoaded));
    return exact.buffer;
  }

  if (overflowChunks.length === 0) {
    return new ArrayBuffer(0);
  }
  if (overflowChunks.length === 1) {
    const single = overflowChunks[0];
    return single.buffer.slice(single.byteOffset, single.byteOffset + single.byteLength) as ArrayBuffer;
  }

  const combined = new Uint8Array(totalLoaded);
  let offset = 0;
  for (let i = 0; i < overflowChunks.length; i += 1) {
    const part = overflowChunks[i];
    combined.set(part, offset);
    offset += part.byteLength;
  }
  return combined.buffer;
}

