import {
  calculateOrderLoyaltyPoints,
  deriveLoyaltyTier,
  LOYALTY_GOLD_POINTS,
  LOYALTY_SILVER_POINTS,
} from './loyalty.util';

describe('loyalty.util', () => {
  it('awards 1 point per BDT 100 of paid order value, rounded down', () => {
    expect(calculateOrderLoyaltyPoints(0)).toBe(0);
    expect(calculateOrderLoyaltyPoints(9_999)).toBe(0);
    expect(calculateOrderLoyaltyPoints(10_000)).toBe(1);
    expect(calculateOrderLoyaltyPoints(215_050)).toBe(21);
    expect(calculateOrderLoyaltyPoints(999_999)).toBe(99);
  });

  it('treats negative or non-finite totals as zero points', () => {
    expect(calculateOrderLoyaltyPoints(-50_000)).toBe(0);
    expect(calculateOrderLoyaltyPoints(Number.NaN)).toBe(0);
    expect(calculateOrderLoyaltyPoints(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('derives Member / Silver / Gold tiers with next tier thresholds', () => {
    expect(deriveLoyaltyTier(0)).toEqual({
      tier: 'Member',
      nextTierPoints: LOYALTY_SILVER_POINTS,
    });
    expect(deriveLoyaltyTier(LOYALTY_SILVER_POINTS - 1).tier).toBe('Member');
    expect(deriveLoyaltyTier(LOYALTY_SILVER_POINTS)).toEqual({
      tier: 'Silver',
      nextTierPoints: LOYALTY_GOLD_POINTS,
    });
    expect(deriveLoyaltyTier(LOYALTY_GOLD_POINTS)).toEqual({
      tier: 'Gold',
      nextTierPoints: null,
    });
    expect(deriveLoyaltyTier(-10)).toEqual({
      tier: 'Member',
      nextTierPoints: LOYALTY_SILVER_POINTS,
    });
  });
});
