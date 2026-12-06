export const DAILY_FREE_EPISODE_LIMIT = 2000;

/**
 * Africa/Lagos (West Africa Time, WAT) is permanently UTC+1 (no DST).
 * A viewing day starts at 08:00:00 Africa/Lagos (which is 07:00:00 UTC).
 * Subtracting 7 hours from any UTC timestamp maps [08:00 WAT today .. 07:59:59.999 WAT tomorrow]
 * onto a single deterministic YYYY-MM-DD viewing day key.
 */
const WAT_8AM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function getLagosViewingDayKey(timestampMs: number = Date.now()): string {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const shifted = new Date(safeMs - WAT_8AM_UTC_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Computes the exact UTC epoch millisecond timestamp of the next 8:00 AM Africa/Lagos reset.
 */
export function getNextLagosResetTimestamp(timestampMs: number = Date.now()): number {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const shiftedMs = safeMs - WAT_8AM_UTC_OFFSET_MS;
  const shiftedDate = new Date(shiftedMs);
  const startOfShiftedDayUtc = Date.UTC(
    shiftedDate.getUTCFullYear(),
    shiftedDate.getUTCMonth(),
    shiftedDate.getUTCDate(),
    0,
    0,
    0,
    0
  );
  const nextShiftedDayUtc = startOfShiftedDayUtc + ONE_DAY_MS;
  return nextShiftedDayUtc + WAT_8AM_UTC_OFFSET_MS;
}

/**
 * Formats a human-readable countdown until the next 8:00 AM WAT reset (e.g. "6h 42m").
 */
export function formatTimeUntilReset(
  nowMs: number = Date.now(),
  nextResetMs: number = getNextLagosResetTimestamp(nowMs)
): string {
  const diffMs = Math.max(0, nextResetMs - nowMs);
  const totalMinutes = Math.ceil(diffMs / (60 * 1000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) {
    return `${Math.max(1, minutes)}m`;
  }
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/**
 * Canonical episode key so reopening, refreshing, pausing, or switching audio on the same episode
 * on the same viewing day never double-counts.
 */
export function buildDailyEpisodeAllowanceKey(animeSlug: string, episodeId: string): string {
  return `${String(animeSlug || '').trim().toLowerCase()}__${String(episodeId || '').trim().toLowerCase()}`;
}

export interface AllowanceEvaluationInput {
  startedEpisodeKeys: string[];
  targetEpisodeKey: string;
  isUnlimited: boolean;
  maxAllowance?: number;
}

export interface AllowanceEvaluationResult {
  allowed: boolean;
  isUnlimited: boolean;
  alreadyStartedToday: boolean;
  newlyConsumed: boolean;
  updatedStartedEpisodeKeys: string[];
  usedCount: number;
  remainingCount: number;
  maxAllowance: number;
  reason?: 'unlimited' | 'already_started' | 'consumed' | 'allowance_exhausted';
}

/**
 * Evaluates whether a user may start or continue watching a given anime episode today.
 * - Unlimited users (Verified Jaystarbliss Studios Student or Admin) are always allowed.
 * - If the episode is already in `startedEpisodeKeys` for today, it is ALWAYS allowed
 *   (even if remainingCount === 0), and does not consume an additional slot.
 * - If the episode is new and `startedEpisodeKeys.length < maxAllowance`, it is allowed
 *   and added to `updatedStartedEpisodeKeys`.
 * - If the episode is new and `startedEpisodeKeys.length >= maxAllowance`, playback is blocked.
 */
export function evaluateEpisodeAllowance({
  startedEpisodeKeys,
  targetEpisodeKey,
  isUnlimited,
  maxAllowance = DAILY_FREE_EPISODE_LIMIT,
}: AllowanceEvaluationInput): AllowanceEvaluationResult {
  const uniqueStarted = Array.from(
    new Set((startedEpisodeKeys || []).map((k) => String(k || '').trim()).filter(Boolean))
  );
  const normalizedTarget = String(targetEpisodeKey || '').trim();

  if (isUnlimited) {
    const updated =
      normalizedTarget && !uniqueStarted.includes(normalizedTarget)
        ? [...uniqueStarted, normalizedTarget]
        : uniqueStarted;
    return {
      allowed: true,
      isUnlimited: true,
      alreadyStartedToday: uniqueStarted.includes(normalizedTarget),
      newlyConsumed: false,
      updatedStartedEpisodeKeys: updated,
      usedCount: updated.length,
      remainingCount: maxAllowance,
      maxAllowance,
      reason: 'unlimited',
    };
  }

  if (normalizedTarget && uniqueStarted.includes(normalizedTarget)) {
    const usedCount = uniqueStarted.length;
    return {
      allowed: true,
      isUnlimited: false,
      alreadyStartedToday: true,
      newlyConsumed: false,
      updatedStartedEpisodeKeys: uniqueStarted,
      usedCount,
      remainingCount: Math.max(0, maxAllowance - usedCount),
      maxAllowance,
      reason: 'already_started',
    };
  }

  if (uniqueStarted.length >= maxAllowance) {
    return {
      allowed: false,
      isUnlimited: false,
      alreadyStartedToday: false,
      newlyConsumed: false,
      updatedStartedEpisodeKeys: uniqueStarted,
      usedCount: uniqueStarted.length,
      remainingCount: 0,
      maxAllowance,
      reason: 'allowance_exhausted',
    };
  }

  const updated = normalizedTarget ? [...uniqueStarted, normalizedTarget] : uniqueStarted;
  const usedCount = updated.length;
  return {
    allowed: true,
    isUnlimited: false,
    alreadyStartedToday: false,
    newlyConsumed: Boolean(normalizedTarget),
    updatedStartedEpisodeKeys: updated,
    usedCount,
    remainingCount: Math.max(0, maxAllowance - usedCount),
    maxAllowance,
    reason: 'consumed',
  };
}

export interface CountryPricingTier {
  countryCode: string;
  countryName: string;
  currency: string;
  amountMajor: number;
  amountMinor: number;
  amountFormatted: string;
  intervalLabel: string;
}

const COUNTRY_PRICING_MAP: Record<string, CountryPricingTier> = {
  NG: {
    countryCode: 'NG',
    countryName: 'Nigeria',
    currency: 'NGN',
    amountMajor: 500,
    amountMinor: 50000,
    amountFormatted: '₦500',
    intervalLabel: 'per month',
  },
  GH: {
    countryCode: 'GH',
    countryName: 'Ghana',
    currency: 'GHS',
    amountMajor: 25,
    amountMinor: 2500,
    amountFormatted: 'GH₵25',
    intervalLabel: 'per month',
  },
  KE: {
    countryCode: 'KE',
    countryName: 'Kenya',
    currency: 'KES',
    amountMajor: 250,
    amountMinor: 25000,
    amountFormatted: 'KSh 250',
    intervalLabel: 'per month',
  },
  ZA: {
    countryCode: 'ZA',
    countryName: 'South Africa',
    currency: 'ZAR',
    amountMajor: 35,
    amountMinor: 3500,
    amountFormatted: 'R35',
    intervalLabel: 'per month',
  },
  GB: {
    countryCode: 'GB',
    countryName: 'United Kingdom',
    currency: 'GBP',
    amountMajor: 1.59,
    amountMinor: 159,
    amountFormatted: '£1.59',
    intervalLabel: 'per month',
  },
  DE: {
    countryCode: 'DE',
    countryName: 'Germany (Eurozone)',
    currency: 'EUR',
    amountMajor: 1.79,
    amountMinor: 179,
    amountFormatted: '€1.79',
    intervalLabel: 'per month',
  },
  FR: {
    countryCode: 'FR',
    countryName: 'France (Eurozone)',
    currency: 'EUR',
    amountMajor: 1.79,
    amountMinor: 179,
    amountFormatted: '€1.79',
    intervalLabel: 'per month',
  },
  CA: {
    countryCode: 'CA',
    countryName: 'Canada',
    currency: 'CAD',
    amountMajor: 2.49,
    amountMinor: 249,
    amountFormatted: 'CA$2.49',
    intervalLabel: 'per month',
  },
  IN: {
    countryCode: 'IN',
    countryName: 'India',
    currency: 'INR',
    amountMajor: 149,
    amountMinor: 14900,
    amountFormatted: '₹149',
    intervalLabel: 'per month',
  },
  US: {
    countryCode: 'US',
    countryName: 'International (USD)',
    currency: 'USD',
    amountMajor: 1.99,
    amountMinor: 199,
    amountFormatted: '$1.99',
    intervalLabel: 'per month',
  },
};

export const SUPPORTED_PRICING_COUNTRIES: readonly CountryPricingTier[] = Object.values(
  COUNTRY_PRICING_MAP
);

/**
 * Resolves country-aware pricing for Premium Membership.
 * Nigeria ('NG') is strictly ₦500 NGN; other countries map to their Stripe-supported local currency.
 */
export function resolvePremiumPricingForCountry(countryCodeInput?: string | null): CountryPricingTier {
  const code = String(countryCodeInput || 'NG').trim().toUpperCase();
  return COUNTRY_PRICING_MAP[code] || {
    ...COUNTRY_PRICING_MAP.US,
    countryCode: code || 'US',
  };
}
