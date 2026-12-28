import { createHmac, randomBytes } from 'crypto';

export const FACEBOOK_DIALOG_ENDPOINT = 'https://www.facebook.com';
export const FACEBOOK_GRAPH_ENDPOINT = 'https://graph.facebook.com';
export const DEFAULT_FACEBOOK_GRAPH_VERSION = 'v23.0';

const GRAPH_VERSION_PATTERN = /^v\d+\.\d+$/;

export interface FacebookTokenPayload {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: { message?: string; type?: string; code?: number } | string;
  error_message?: string;
  error_code?: number;
}

export interface FacebookDebugTokenData {
  app_id?: string | number;
  is_valid?: boolean;
  user_id?: string;
  type?: string;
  scopes?: string[];
  expires_at?: number;
  application?: string;
  [key: string]: unknown;
}

export interface FacebookProfilePayload {
  id?: string;
  name?: string;
  email?: string;
  error?: { message?: string; type?: string; code?: number };
}

export interface VerifiedFacebookProfile {
  /** Stable Facebook-scoped user identifier (`id` from Graph `/me`). */
  id: string;
  email: string;
  name?: string;
}

export function normalizeFacebookGraphVersion(version?: string): string {
  const trimmed = version?.trim();
  return trimmed && GRAPH_VERSION_PATTERN.test(trimmed)
    ? trimmed
    : DEFAULT_FACEBOOK_GRAPH_VERSION;
}

/** Generates the opaque OAuth `state` parameter (CSRF protection, single-use). */
export function generateFacebookOAuthState(): string {
  return randomBytes(32).toString('base64url');
}

/** Builds the Facebook Login consent URL for the authorization-code flow. */
export function buildFacebookAuthorizeUrl(params: {
  appId: string;
  redirectUri: string;
  state: string;
  graphVersion?: string;
}): string {
  const version = normalizeFacebookGraphVersion(params.graphVersion);
  const query = new URLSearchParams({
    client_id: params.appId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    state: params.state,
    scope: 'email,public_profile',
  });
  return `${FACEBOOK_DIALOG_ENDPOINT}/${version}/dialog/oauth?${query.toString()}`;
}

/**
 * Facebook's `appsecret_proof`: HMAC-SHA256 of the access token keyed with the
 * app secret, proving Graph API calls originate from our server.
 */
export function computeAppSecretProof(
  accessToken: string,
  appSecret: string,
): string {
  return createHmac('sha256', appSecret).update(accessToken).digest('hex');
}

function describeTokenError(
  payload: FacebookTokenPayload,
  status: number,
): string {
  if (typeof payload.error === 'string' && payload.error.trim())
    return payload.error;
  if (
    payload.error &&
    typeof payload.error === 'object' &&
    payload.error.message
  ) {
    return payload.error.message;
  }
  return payload.error_message || `HTTP ${status}`;
}

/** Exchanges the Facebook authorization code for a user access token. */
export async function exchangeFacebookAuthCode(params: {
  code: string;
  appId: string;
  appSecret: string;
  redirectUri: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accessToken: string; tokenType?: string }> {
  const version = normalizeFacebookGraphVersion(params.graphVersion);
  const fetchImpl = params.fetchImpl ?? fetch;
  const query = new URLSearchParams({
    client_id: params.appId,
    redirect_uri: params.redirectUri,
    client_secret: params.appSecret,
    code: params.code,
  });

  let res: Response;
  try {
    res = await fetchImpl(
      `${FACEBOOK_GRAPH_ENDPOINT}/${version}/oauth/access_token?${query.toString()}`,
      { signal: AbortSignal.timeout(8000) },
    );
  } catch {
    throw new Error('Unable to reach Facebook to exchange authorization code');
  }

  const payload = (await res.json().catch(() => ({}))) as FacebookTokenPayload;
  if (!res.ok || payload.error || !payload.access_token) {
    throw new Error(
      `Facebook authorization code exchange failed: ${describeTokenError(payload, res.status)}`,
    );
  }
  return {
    accessToken: payload.access_token,
    tokenType:
      typeof payload.token_type === 'string' ? payload.token_type : undefined,
  };
}

/**
 * Server-side token inspection via `GET /debug_token`. Confirms the token is
 * valid, belongs to our Facebook app, and represents a user (never a page/app token).
 */
export async function debugFacebookAccessToken(params: {
  accessToken: string;
  appId: string;
  appSecret: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ userId: string; scopes: string[] }> {
  const version = normalizeFacebookGraphVersion(params.graphVersion);
  const fetchImpl = params.fetchImpl ?? fetch;
  const query = new URLSearchParams({
    input_token: params.accessToken,
    access_token: `${params.appId}|${params.appSecret}`,
  });

  let res: Response;
  try {
    res = await fetchImpl(
      `${FACEBOOK_GRAPH_ENDPOINT}/${version}/debug_token?${query.toString()}`,
      { signal: AbortSignal.timeout(8000) },
    );
  } catch {
    throw new Error('Unable to reach Facebook to verify the access token');
  }

  const payload = (await res.json().catch(() => ({}))) as {
    data?: FacebookDebugTokenData;
    error?: { message?: string };
  };
  if (!res.ok || !payload.data) {
    throw new Error(
      `Facebook token verification failed: ${payload.error?.message ?? `HTTP ${res.status}`}`,
    );
  }
  const data = payload.data;
  if (data.is_valid !== true) {
    throw new Error('Facebook access token is not valid');
  }
  if (String(data.app_id ?? '') !== String(params.appId)) {
    throw new Error('Facebook access token was issued for a different app');
  }
  if (data.type !== undefined && String(data.type).toUpperCase() !== 'USER') {
    throw new Error('Facebook access token is not a user token');
  }
  const userId = typeof data.user_id === 'string' ? data.user_id.trim() : '';
  if (!userId) {
    throw new Error('Facebook access token has no user');
  }
  return { userId, scopes: Array.isArray(data.scopes) ? data.scopes : [] };
}

/** Fetches the signed-in user's basic profile from Graph `/me`. */
export async function fetchFacebookProfile(params: {
  accessToken: string;
  appId: string;
  appSecret: string;
  expectedUserId?: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<VerifiedFacebookProfile> {
  const version = normalizeFacebookGraphVersion(params.graphVersion);
  const fetchImpl = params.fetchImpl ?? fetch;
  const query = new URLSearchParams({
    fields: 'id,name,email',
    access_token: params.accessToken,
    appsecret_proof: computeAppSecretProof(
      params.accessToken,
      params.appSecret,
    ),
  });

  let res: Response;
  try {
    res = await fetchImpl(
      `${FACEBOOK_GRAPH_ENDPOINT}/${version}/me?${query.toString()}`,
      {
        signal: AbortSignal.timeout(8000),
      },
    );
  } catch {
    throw new Error('Unable to reach Facebook to load the profile');
  }

  const payload = (await res
    .json()
    .catch(() => ({}))) as FacebookProfilePayload;
  if (!res.ok || payload.error) {
    throw new Error(
      `Facebook profile request failed: ${payload.error?.message ?? `HTTP ${res.status}`}`,
    );
  }
  const id = typeof payload.id === 'string' ? payload.id.trim() : '';
  if (!id) {
    throw new Error('Facebook account has no user identifier');
  }
  if (params.expectedUserId && id !== params.expectedUserId) {
    throw new Error('Facebook profile does not match the access token');
  }
  const email =
    typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    // Facebook omits `email` when the account has no confirmed email or the
    // user declined the email permission.
    throw new Error('Facebook account has no email');
  }
  const name =
    typeof payload.name === 'string' && payload.name.trim()
      ? payload.name.trim()
      : undefined;
  return { id, email, name };
}

/**
 * Full verification chain for a Facebook user access token: inspect via
 * `debug_token`, then load the profile with `appsecret_proof` and confirm both
 * responses describe the same user.
 */
export async function verifyFacebookAccessToken(params: {
  accessToken: string;
  appId: string;
  appSecret: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<VerifiedFacebookProfile> {
  const accessToken = params.accessToken?.trim();
  if (!accessToken) {
    throw new Error('Facebook access token is required');
  }
  const tokenInfo = await debugFacebookAccessToken({ ...params, accessToken });
  return fetchFacebookProfile({
    ...params,
    accessToken,
    expectedUserId: tokenInfo.userId,
  });
}
