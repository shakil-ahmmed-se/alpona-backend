import {
  createHash,
  createPublicKey,
  randomBytes,
  verify as cryptoVerify,
} from 'crypto';

export const GOOGLE_AUTHORIZE_ENDPOINT =
  'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_ENDPOINT =
  'https://www.googleapis.com/oauth2/v3/certs';

const ALLOWED_ISSUERS = new Set([
  'accounts.google.com',
  'https://accounts.google.com',
]);
const CLOCK_SKEW_SECONDS = 60;

export interface GoogleJwk {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
}

export interface GoogleIdTokenClaims {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
  nonce?: string;
  exp?: number | string;
  iat?: number | string;
  [key: string]: unknown;
}

export interface VerifiedGoogleProfile {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}

interface GoogleJwksCache {
  keys: GoogleJwk[];
  expiresAt: number;
}

let jwksCache: GoogleJwksCache | null = null;

/** Test helper: clears the in-memory Google JWKS cache. */
export function resetGoogleJwksCache(): void {
  jwksCache = null;
}

export function hashLoginCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

/** Generates an OAuth state, OIDC nonce, and PKCE verifier/challenge trio. */
export function generateGoogleOAuthSecrets() {
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return { state, nonce, codeVerifier, codeChallenge };
}

/** Generates a high-entropy one-time code returned to the SPA after login. */
export function generateOneTimeLoginCode(): string {
  return randomBytes(32).toString('base64url');
}

export function buildGoogleAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: params.state,
    nonce: params.nonce,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
    access_type: 'online',
  });
  return `${GOOGLE_AUTHORIZE_ENDPOINT}?${query.toString()}`;
}

function decodeJwtSegment<T>(segment: string): T {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as T;
  } catch {
    throw new Error('Malformed Google idToken');
  }
}

export function validateGoogleIdTokenClaims(
  claims: GoogleIdTokenClaims,
  options: { clientId: string; nonce?: string; nowMs?: number },
): void {
  if (!ALLOWED_ISSUERS.has(claims.iss ?? '')) {
    throw new Error('Google idToken issuer mismatch');
  }

  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(options.clientId)) {
    throw new Error('Google idToken audience mismatch');
  }

  const nowMs = options.nowMs ?? Date.now();
  const expSeconds = Number(claims.exp);
  if (
    !Number.isFinite(expSeconds) ||
    expSeconds * 1000 + CLOCK_SKEW_SECONDS * 1000 < nowMs
  ) {
    throw new Error('Google idToken has expired');
  }
  const iatSeconds = Number(claims.iat);
  if (
    Number.isFinite(iatSeconds) &&
    iatSeconds * 1000 - CLOCK_SKEW_SECONDS * 1000 > nowMs
  ) {
    throw new Error('Google idToken was issued in the future');
  }

  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    throw new Error('Google email is not verified');
  }
  if (typeof claims.email !== 'string' || !claims.email.trim()) {
    throw new Error('Google account has no email');
  }
  if (typeof claims.sub !== 'string' || !claims.sub.trim()) {
    throw new Error('Google account has no subject identifier');
  }

  if (options.nonce !== undefined && claims.nonce !== options.nonce) {
    throw new Error('Google idToken nonce mismatch');
  }
}

async function fetchGoogleJwks(
  fetchImpl: typeof fetch,
  forceRefresh = false,
): Promise<GoogleJwk[]> {
  const now = Date.now();
  if (!forceRefresh && jwksCache && jwksCache.expiresAt > now) {
    return jwksCache.keys;
  }

  let res: Response;
  try {
    res = await fetchImpl(GOOGLE_JWKS_ENDPOINT, {
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('Unable to reach Google to fetch signing keys');
  }
  if (!res.ok) {
    throw new Error('Unable to fetch Google signing keys');
  }

  const body = (await res.json()) as { keys?: GoogleJwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  const maxAgeMatch = /max-age=(\d+)/i.exec(
    res.headers?.get?.('cache-control') ?? '',
  );
  const maxAgeSeconds = maxAgeMatch
    ? Math.max(60, Number(maxAgeMatch[1]))
    : 3600;
  jwksCache = { keys, expiresAt: now + maxAgeSeconds * 1000 };
  return keys;
}

/**
 * Verifies a Google-issued OIDC ID token: RS256 signature against Google's
 * published JWKS plus issuer, audience, expiry, verified-email, and nonce claims.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  options: {
    clientId: string;
    nonce?: string;
    nowMs?: number;
    fetchImpl?: typeof fetch;
    /** Explicit keys, used by tests to avoid live network calls. */
    jwks?: GoogleJwk[];
  },
): Promise<VerifiedGoogleProfile> {
  if (!options.clientId) {
    throw new Error('Google client ID is not configured');
  }
  const parts = String(idToken ?? '').split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Google idToken');
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = decodeJwtSegment<{ alg?: string; kid?: string }>(headerPart);
  if (header.alg !== 'RS256') {
    throw new Error('Unsupported Google idToken algorithm');
  }
  const claims = decodeJwtSegment<GoogleIdTokenClaims>(payloadPart);
  validateGoogleIdTokenClaims(claims, options);

  const fetchImpl = options.fetchImpl ?? fetch;
  let keys = options.jwks;
  if (!keys) {
    keys = await fetchGoogleJwks(fetchImpl, false);
    if (header.kid && !keys.some((k) => k.kid === header.kid)) {
      keys = await fetchGoogleJwks(fetchImpl, true);
    }
  }
  const jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk) {
    throw new Error('Unknown Google signing key');
  }

  let signatureValid = false;
  try {
    const publicKey = createPublicKey({
      key: { kty: jwk.kty, n: jwk.n, e: jwk.e },
      format: 'jwk',
    });
    signatureValid = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${headerPart}.${payloadPart}`),
      publicKey,
      Buffer.from(signaturePart, 'base64url'),
    );
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    throw new Error('Invalid Google idToken signature');
  }

  return {
    sub: String(claims.sub),
    email: String(claims.email).trim(),
    name:
      (typeof claims.name === 'string' && claims.name.trim()) ||
      [claims.given_name, claims.family_name]
        .filter(Boolean)
        .join(' ')
        .trim() ||
      undefined,
    picture: typeof claims.picture === 'string' ? claims.picture : undefined,
  };
}

/** Exchanges a Google authorization code (with PKCE verifier) for tokens. */
export async function exchangeGoogleAuthCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<{ idToken: string; accessToken?: string }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: params.codeVerifier,
  });

  let res: Response;
  try {
    res = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('Unable to reach Google to exchange authorization code');
  }

  const payload = (await res.json().catch(() => ({}))) as {
    id_token?: string;
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok) {
    throw new Error(
      `Google authorization code exchange failed: ${payload.error ?? res.status}`,
    );
  }
  if (!payload.id_token) {
    throw new Error('Google token response did not include an id_token');
  }
  return { idToken: payload.id_token, accessToken: payload.access_token };
}
