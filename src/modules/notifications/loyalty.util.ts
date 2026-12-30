export type LoyaltyTier = 'Member' | 'Silver' | 'Gold';

export const LOYALTY_POISHA_PER_POINT = 10_000; // BDT 100 = 1 point
export const LOYALTY_SILVER_POINTS = 100;
export const LOYALTY_GOLD_POINTS = 300;

/** 1 point per BDT 100 (10,000 poisha) of paid order value, rounded down. */
export function calculateOrderLoyaltyPoints(grandTotalPoisha: number): number {
  if (!Number.isFinite(grandTotalPoisha) || grandTotalPoisha <= 0) return 0;
  return Math.floor(grandTotalPoisha / LOYALTY_POISHA_PER_POINT);
}

export function deriveLoyaltyTier(points: number): {
  tier: LoyaltyTier;
  nextTierPoints: number | null;
} {
  const safe = Number.isFinite(points) ? Math.max(0, Math.floor(points)) : 0;
  if (safe >= LOYALTY_GOLD_POINTS) {
    return { tier: 'Gold', nextTierPoints: null };
  }
  if (safe >= LOYALTY_SILVER_POINTS) {
    return { tier: 'Silver', nextTierPoints: LOYALTY_GOLD_POINTS };
  }
  return { tier: 'Member', nextTierPoints: LOYALTY_SILVER_POINTS };
}
