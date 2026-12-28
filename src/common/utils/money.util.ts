/**
 * Integer poisha money helpers (100 poisha = 1 BDT).
 * Never use floating-point arithmetic for stored totals.
 */
export function assertNonNegativeInt(value: number, label = 'amount'): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer in poisha`);
  }
  return value;
}

export function calculatePercentPoisha(
  amountPoisha: number,
  percent: number,
): number {
  return Math.round((amountPoisha * percent) / 100);
}

export function calculateVatPoisha(
  taxablePoisha: number,
  vatBps = 750,
): number {
  // Default 7.5% = 750 basis points
  return Math.round((taxablePoisha * vatBps) / 10_000);
}
