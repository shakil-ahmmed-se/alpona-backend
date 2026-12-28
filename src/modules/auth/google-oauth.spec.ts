import {
  createHash,
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from 'crypto';
import {
  buildGoogleAuthorizeUrl,
  exchangeGoogleAuthCode,
  generateGoogleOAuthSecrets,
  GOOGLE_TOKEN_ENDPOINT,
  validateGoogleIdTokenClaims,
  verifyGoogleIdToken,
  type GoogleJwk,
} from './google-oauth';

function makeJwk(publicKey: KeyObject, kid = 'test-kid'): GoogleJwk {
  const exported = publicKey.export({ format: 'jwk' }) as Record<
    string,
    unknown
  >;
  return { ...exported, kid, alg: 'RS256', use: 'sig' };
}

function signIdToken(
  privateKey: KeyObject,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {
    alg: 'RS256',
    typ: 'JWT',
    kid: 'test-kid',
  },
): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const signingInput = `${encode(header)}.${encode(claims)}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  const signature = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

describe('Google OAuth helpers', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const jwk = makeJwk(publicKey);
  const nowSeconds = Math.floor(Date.now() / 1000);

  const baseClaims = () => ({
    iss: 'https://accounts.google.com',
    aud: 'test-client-id',
    sub: 'google-sub-123',
    email: 'buyer@example.com',
    email_verified: true,
    name: 'Test Buyer',
    nonce: 'expected-nonce',
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  });

  it('generates PKCE verifier/challenge pairs and a valid authorize URL', () => {
    const secrets = generateGoogleOAuthSecrets();
    expect(secrets.state.length).toBeGreaterThan(30);
    expect(
      createHash('sha256').update(secrets.codeVerifier).digest('base64url'),
    ).toBe(secrets.codeChallenge);

    const url = new URL(
      buildGoogleAuthorizeUrl({
        clientId: 'test-client-id',
        redirectUri: 'http://localhost:4000/api/v1/auth/google/callback',
        state: secrets.state,
        nonce: secrets.nonce,
        codeChallenge: secrets.codeChallenge,
      }),
    );
    expect(url.origin + url.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(url.searchParams.get('client_id')).toBe('test-client-id');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('state')).toBe(secrets.state);
    expect(url.searchParams.get('nonce')).toBe(secrets.nonce);
    expect(url.searchParams.get('code_challenge')).toBe(secrets.codeChallenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('verifies a valid Google idToken signature and claims', async () => {
    const token = signIdToken(privateKey, baseClaims());
    const profile = await verifyGoogleIdToken(token, {
      clientId: 'test-client-id',
      nonce: 'expected-nonce',
      jwks: [jwk],
    });
    expect(profile).toEqual({
      sub: 'google-sub-123',
      email: 'buyer@example.com',
      name: 'Test Buyer',
      picture: undefined,
    });
  });

  it('rejects bad audience, nonce, unverified email, expiry, and tampered signatures', async () => {
    await expect(
      verifyGoogleIdToken(
        signIdToken(privateKey, { ...baseClaims(), aud: 'other-client' }),
        { clientId: 'test-client-id', jwks: [jwk] },
      ),
    ).rejects.toThrow(/audience/i);

    await expect(
      verifyGoogleIdToken(signIdToken(privateKey, baseClaims()), {
        clientId: 'test-client-id',
        nonce: 'wrong-nonce',
        jwks: [jwk],
      }),
    ).rejects.toThrow(/nonce/i);

    await expect(
      verifyGoogleIdToken(
        signIdToken(privateKey, { ...baseClaims(), email_verified: false }),
        { clientId: 'test-client-id', jwks: [jwk] },
      ),
    ).rejects.toThrow(/not verified/i);

    await expect(
      verifyGoogleIdToken(
        signIdToken(privateKey, {
          ...baseClaims(),
          iat: nowSeconds - 7200,
          exp: nowSeconds - 3600,
        }),
        { clientId: 'test-client-id', jwks: [jwk] },
      ),
    ).rejects.toThrow(/expired/i);

    const valid = signIdToken(privateKey, baseClaims());
    const parts = valid.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...baseClaims(), email: 'attacker@example.com' }),
    ).toString('base64url');
    await expect(
      verifyGoogleIdToken(`${parts[0]}.${tamperedPayload}.${parts[2]}`, {
        clientId: 'test-client-id',
        jwks: [jwk],
      }),
    ).rejects.toThrow(/signature/i);
  });

  it('rejects tokens signed by a different key', async () => {
    const { privateKey: otherPrivateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const token = signIdToken(otherPrivateKey, baseClaims());
    await expect(
      verifyGoogleIdToken(token, { clientId: 'test-client-id', jwks: [jwk] }),
    ).rejects.toThrow(/signature/i);
  });

  it('validates issuer, subject, and array audiences', () => {
    expect(() =>
      validateGoogleIdTokenClaims(
        {
          ...baseClaims(),
          iss: 'https://evil.example.com',
        },
        { clientId: 'test-client-id' },
      ),
    ).toThrow(/issuer/i);

    expect(() =>
      validateGoogleIdTokenClaims(
        { ...baseClaims(), sub: '' },
        { clientId: 'test-client-id' },
      ),
    ).toThrow(/subject/i);

    expect(() =>
      validateGoogleIdTokenClaims(
        { ...baseClaims(), aud: ['other', 'test-client-id'] },
        { clientId: 'test-client-id' },
      ),
    ).not.toThrow();
  });

  it('exchanges an authorization code with PKCE and parses the id_token', async () => {
    let seenUrl = '';
    let seenBody = '';
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ id_token: 'signed-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await exchangeGoogleAuthCode({
      code: 'auth-code',
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      redirectUri: 'http://localhost:4000/api/v1/auth/google/callback',
      codeVerifier: 'verifier-value',
      fetchImpl: fakeFetch,
    });

    expect(seenUrl).toBe(GOOGLE_TOKEN_ENDPOINT);
    const params = new URLSearchParams(seenBody);
    expect(params.get('code')).toBe('auth-code');
    expect(params.get('client_id')).toBe('test-client-id');
    expect(params.get('client_secret')).toBe('test-client-secret');
    expect(params.get('redirect_uri')).toBe(
      'http://localhost:4000/api/v1/auth/google/callback',
    );
    expect(params.get('grant_type')).toBe('authorization_code');
    expect(params.get('code_verifier')).toBe('verifier-value');
    expect(result.idToken).toBe('signed-token');
  });

  it('surfaces Google token exchange failures', async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Bad code',
        }),
        { status: 400 },
      )) as typeof fetch;

    await expect(
      exchangeGoogleAuthCode({
        code: 'bad-code',
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        redirectUri: 'http://localhost:4000/api/v1/auth/google/callback',
        codeVerifier: 'verifier-value',
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(/invalid_grant/);
  });
});
