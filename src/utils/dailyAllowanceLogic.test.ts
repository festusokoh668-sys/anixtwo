import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDailyEpisodeAllowanceKey,
  DAILY_FREE_EPISODE_LIMIT,
  evaluateEpisodeAllowance,
  getLagosViewingDayKey,
  getNextLagosResetTimestamp,
  resolvePremiumPricingForCountry,
} from './dailyAllowanceLogic';

describe('dailyAllowanceLogic', () => {
  it('resets the viewing day key at exactly 8:00 AM Africa/Lagos (07:00 UTC)', () => {
    // 2026-11-30 07:59:59 WAT == 2026-11-30 06:59:59 UTC -> still belongs to 2026-11-29 viewing day
    const before8amWat = Date.UTC(2026, 10, 30, 6, 59, 59);
    assert.equal(getLagosViewingDayKey(before8amWat), '2026-11-29');

    // 2026-11-30 08:00:00 WAT == 2026-11-30 07:00:00 UTC -> new 2026-11-30 viewing day
    const at8amWat = Date.UTC(2026, 10, 30, 7, 0, 0);
    assert.equal(getLagosViewingDayKey(at8amWat), '2026-11-30');
  });

  it('computes the next 8:00 AM Africa/Lagos reset timestamp accurately', () => {
    const before8amWat = Date.UTC(2026, 10, 30, 6, 30, 0);
    const nextReset1 = getNextLagosResetTimestamp(before8amWat);
    assert.equal(nextReset1, Date.UTC(2026, 10, 30, 7, 0, 0));

    const after8amWat = Date.UTC(2026, 10, 30, 9, 15, 0);
    const nextReset2 = getNextLagosResetTimestamp(after8amWat);
    assert.equal(nextReset2, Date.UTC(2026, 11, 1, 7, 0, 0));
  });

  it('allows at least 2000 distinct episodes per day and does not double-count re-opened episodes', () => {
    assert.ok(DAILY_FREE_EPISODE_LIMIT >= 2000);
    let started: string[] = [];
    for (let i = 1; i <= DAILY_FREE_EPISODE_LIMIT; i += 1) {
      const key = buildDailyEpisodeAllowanceKey('solo-leveling', `ep-${i}`);
      const res = evaluateEpisodeAllowance({
        startedEpisodeKeys: started,
        targetEpisodeKey: key,
        isUnlimited: false,
      });
      assert.equal(res.allowed, true);
      assert.equal(res.newlyConsumed, true);
      assert.equal(res.remainingCount, DAILY_FREE_EPISODE_LIMIT - i);
      started = res.updatedStartedEpisodeKeys;
    }

    // Reopening the 1st episode when remainingCount is 0 MUST still be allowed
    const reopenFirst = evaluateEpisodeAllowance({
      startedEpisodeKeys: started,
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('solo-leveling', 'ep-1'),
      isUnlimited: false,
    });
    assert.equal(reopenFirst.allowed, true);
    assert.equal(reopenFirst.alreadyStartedToday, true);
    assert.equal(reopenFirst.newlyConsumed, false);
    assert.equal(reopenFirst.remainingCount, 0);

    // Attempting to start an episode past the limit MUST be blocked
    const overLimit = evaluateEpisodeAllowance({
      startedEpisodeKeys: started,
      targetEpisodeKey: buildDailyEpisodeAllowanceKey(
        'solo-leveling',
        `ep-${DAILY_FREE_EPISODE_LIMIT + 1}`
      ),
      isUnlimited: false,
    });
    assert.equal(overLimit.allowed, false);
    assert.equal(overLimit.reason, 'allowance_exhausted');
    assert.equal(overLimit.remainingCount, 0);
  });

  it('grants unlimited episode access to verified Jaystarbliss Studios students', () => {
    const started = Array.from({ length: 12 }, (_, i) => `frieren__ep-${i + 1}`);
    const thirteenth = evaluateEpisodeAllowance({
      startedEpisodeKeys: started,
      targetEpisodeKey: 'frieren__ep-13',
      isUnlimited: true,
    });
    assert.equal(thirteenth.allowed, true);
    assert.equal(thirteenth.isUnlimited, true);
    assert.equal(thirteenth.reason, 'unlimited');
  });

  it('resolves ₦500 monthly pricing for Nigeria and local currency for international countries', () => {
    const ng = resolvePremiumPricingForCountry('NG');
    assert.equal(ng.currency, 'NGN');
    assert.equal(ng.amountMajor, 500);
    assert.equal(ng.amountFormatted, '₦500');

    const us = resolvePremiumPricingForCountry('US');
    assert.equal(us.currency, 'USD');
    assert.equal(us.amountFormatted, '$1.99');

    const gb = resolvePremiumPricingForCountry('GB');
    assert.equal(gb.currency, 'GBP');
    assert.equal(gb.amountFormatted, '£1.59');
  });
});
