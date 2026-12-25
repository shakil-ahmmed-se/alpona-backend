const DEV_JWT_SECRET = 'alpona-dev-secret-change-in-production-32chars';

/**
 * Resolves the JWT signing secret. Production refuses to boot with a missing
 * or weak secret; development/test fall back to the well-known dev secret so
 * local runs and the e2e suite keep working without extra setup.
 */
export function getJwtSecret(): string {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (process.env.NODE_ENV === 'production') {
    if (secret.length < 32) {
      throw new Error(
        'JWT_SECRET must be set to a random value of at least 32 characters in production',
      );
    }
    return secret;
  }
  return secret || DEV_JWT_SECRET;
}
