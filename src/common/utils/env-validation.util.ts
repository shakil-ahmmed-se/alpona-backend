export function validateRuntimeConfiguration(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const required: Array<[string, string | undefined]> = [
    ['JWT_SECRET', process.env.JWT_SECRET],
    ['DATABASE_URL', process.env.DATABASE_URL],
    ['FRONTEND_ORIGIN', process.env.FRONTEND_ORIGIN],
  ];
  const missing = required
    .filter(([, value]) => !value?.trim())
    .map(([key]) => key);
  if (missing.length)
    throw new Error(`Missing production configuration: ${missing.join(', ')}`);
  if (process.env.PAYMENTS_SIMULATION_ENABLED === 'true') {
    throw new Error('PAYMENTS_SIMULATION_ENABLED must be false in production');
  }
  if (
    String(process.env.SSLCOMMERZ_IS_LIVE).toLowerCase() === 'true' &&
    (!process.env.SSLCOMMERZ_STORE_ID || !process.env.SSLCOMMERZ_STORE_PASSWORD)
  ) {
    throw new Error('Live SSLCommerz requires store credentials');
  }
}
