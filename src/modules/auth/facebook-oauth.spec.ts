import {
  DEFAULT_FACEBOOK_GRAPH_VERSION,
  buildFacebookAuthorizeUrl,
  computeAppSecretProof,
  debugFacebookAccessToken,
  exchangeFacebookAuthCode,
  fetchFacebookProfile,
  generateFacebookOAuthState,
  normalizeFacebookGraphVersion,
  verifyFacebookAccessToken,
} from './facebook-oauth';

type FetchCall = { url: URL; init?: RequestInit };

function mockFetch(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(raw);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('facebook-oauth', () => {
  it('generates high-entropy unique state values and normalizes graph versions', () => {
    const a = generateFacebookOAuthState();
    const b = generateFacebookOAuthState();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    expect(normalizeFacebookGraphVersion(undefined)).toBe(
      DEFAULT_FACEBOOK_GRAPH_VERSION,
    );
    expect(normalizeFacebookGraphVersion('v20.0')).toBe('v20.0');
    expect(normalizeFacebookGraphVersion('not-a-version')).toBe(
      DEFAULT_FACEBOOK_GRAPH_VERSION,
    );
  });

  it('builds the Facebook Login dialog URL with the expected parameters', () => {
    const url = new URL(
      buildFacebookAuthorizeUrl({
        appId: '1234567890',
        redirectUri: 'http://localhost:4000/api/v1/auth/facebook/callback',
        state: 'state-abc',
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://www.facebook.com/v23.0/dialog/oauth',
    );
    expect(url.searchParams.get('client_id')).toBe('1234567890');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://localhost:4000/api/v1/auth/facebook/callback',
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('state')).toBe('state-abc');
    expect(url.searchParams.get('scope')).toBe('email,public_profile');

    const custom = new URL(
      buildFacebookAuthorizeUrl({
        appId: '1',
        redirectUri: 'http://localhost:4000/auth/facebook/callback',
        state: 's',
        graphVersion: 'v20.0',
      }),
    );
    expect(custom.pathname).toBe('/v20.0/dialog/oauth');
  });

  it('computes the HMAC-SHA256 appsecret_proof', () => {
    // Well-known RFC-style HMAC-SHA256 vector (key=key, message=quick brown fox).
    expect(
      computeAppSecretProof(
        'The quick brown fox jumps over the lazy dog',
        'key',
      ),
    ).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
  });

  describe('exchangeFacebookAuthCode', () => {
    it('exchanges the authorization code with the configured redirect URI', async () => {
      const { fetchImpl, calls } = mockFetch(() =>
        jsonResponse({ access_token: 'fb-user-token', token_type: 'bearer' }),
      );
      const result = await exchangeFacebookAuthCode({
        code: 'auth-code-1',
        appId: 'app-id',
        appSecret: 'app-secret',
        redirectUri: 'http://localhost:4000/api/v1/auth/facebook/callback',
        fetchImpl,
      });
      expect(result).toEqual({
        accessToken: 'fb-user-token',
        tokenType: 'bearer',
      });
      expect(calls).toHaveLength(1);
      const sent = calls[0].url;
      expect(`${sent.origin}${sent.pathname}`).toBe(
        'https://graph.facebook.com/v23.0/oauth/access_token',
      );
      expect(sent.searchParams.get('client_id')).toBe('app-id');
      expect(sent.searchParams.get('client_secret')).toBe('app-secret');
      expect(sent.searchParams.get('code')).toBe('auth-code-1');
      expect(sent.searchParams.get('redirect_uri')).toBe(
        'http://localhost:4000/api/v1/auth/facebook/callback',
      );
    });

    it('surfaces Graph API errors without leaking the secret', async () => {
      const { fetchImpl } = mockFetch(() =>
        jsonResponse(
          {
            error: {
              message: 'Invalid verification code format.',
              type: 'OAuthException',
              code: 100,
            },
          },
          400,
        ),
      );
      await expect(
        exchangeFacebookAuthCode({
          code: 'bad-code',
          appId: 'app-id',
          appSecret: 'super-secret',
          redirectUri: 'http://localhost:4000/api/v1/auth/facebook/callback',
          fetchImpl,
        }),
      ).rejects.toThrow(
        /Facebook authorization code exchange failed.*Invalid verification code/,
      );
    });

    it('rejects network failures and responses without an access token', async () => {
      const offline = mockFetch(() => {
        throw new TypeError('network down');
      });
      await expect(
        exchangeFacebookAuthCode({
          code: 'c',
          appId: 'a',
          appSecret: 's',
          redirectUri: 'http://localhost/cb',
          fetchImpl: offline.fetchImpl,
        }),
      ).rejects.toThrow(
        'Unable to reach Facebook to exchange authorization code',
      );

      const empty = mockFetch(() => jsonResponse({ token_type: 'bearer' }));
      await expect(
        exchangeFacebookAuthCode({
          code: 'c',
          appId: 'a',
          appSecret: 's',
          redirectUri: 'http://localhost/cb',
          fetchImpl: empty.fetchImpl,
        }),
      ).rejects.toThrow('Facebook authorization code exchange failed');
    });
  });

  describe('token inspection and profile verification', () => {
    function happyGraph(
      profile: Record<string, unknown> = {
        id: 'fb-user-42',
        name: '  Facebook Buyer  ',
        email: '  FB.Buyer@Example.COM ',
      },
      debugOverrides: Record<string, unknown> = {},
    ) {
      return mockFetch((url) => {
        if (url.pathname.endsWith('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: 'app-id',
              is_valid: true,
              user_id: 'fb-user-42',
              type: 'USER',
              scopes: ['email', 'public_profile'],
              ...debugOverrides,
            },
          });
        }
        if (url.pathname.endsWith('/me')) {
          return jsonResponse(profile);
        }
        throw new Error(`Unexpected Facebook URL: ${url.toString()}`);
      });
    }

    it('verifies the token, loads the profile with appsecret_proof and normalizes it', async () => {
      const { fetchImpl, calls } = happyGraph();
      const profile = await verifyFacebookAccessToken({
        accessToken: 'fb-user-token',
        appId: 'app-id',
        appSecret: 'app-secret',
        fetchImpl,
      });
      expect(profile).toEqual({
        id: 'fb-user-42',
        email: 'fb.buyer@example.com',
        name: 'Facebook Buyer',
      });
      expect(calls).toHaveLength(2);

      const debugUrl = calls[0].url;
      expect(`${debugUrl.origin}${debugUrl.pathname}`).toBe(
        'https://graph.facebook.com/v23.0/debug_token',
      );
      expect(debugUrl.searchParams.get('input_token')).toBe('fb-user-token');
      expect(debugUrl.searchParams.get('access_token')).toBe(
        'app-id|app-secret',
      );

      const meUrl = calls[1].url;
      expect(`${meUrl.origin}${meUrl.pathname}`).toBe(
        'https://graph.facebook.com/v23.0/me',
      );
      expect(meUrl.searchParams.get('fields')).toBe('id,name,email');
      expect(meUrl.searchParams.get('access_token')).toBe('fb-user-token');
      expect(meUrl.searchParams.get('appsecret_proof')).toBe(
        computeAppSecretProof('fb-user-token', 'app-secret'),
      );
    });

    it('uses an explicit graph version when provided', async () => {
      const { fetchImpl, calls } = happyGraph();
      await verifyFacebookAccessToken({
        accessToken: 'fb-user-token',
        appId: 'app-id',
        appSecret: 'app-secret',
        graphVersion: 'v20.0',
        fetchImpl,
      });
      expect(calls[0].url.pathname).toBe('/v20.0/debug_token');
      expect(calls[1].url.pathname).toBe('/v20.0/me');
    });

    it('rejects tokens that are invalid, from another app, or not a user token', async () => {
      const invalid = happyGraph(undefined, { is_valid: false });
      await expect(
        debugFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: invalid.fetchImpl,
        }),
      ).rejects.toThrow('Facebook access token is not valid');

      const wrongApp = happyGraph(undefined, { app_id: 'other-app' });
      await expect(
        debugFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: wrongApp.fetchImpl,
        }),
      ).rejects.toThrow('Facebook access token was issued for a different app');

      const pageToken = happyGraph(undefined, { type: 'PAGE' });
      await expect(
        debugFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: pageToken.fetchImpl,
        }),
      ).rejects.toThrow('Facebook access token is not a user token');

      const noUser = happyGraph(undefined, { user_id: '' });
      await expect(
        debugFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: noUser.fetchImpl,
        }),
      ).rejects.toThrow('Facebook access token has no user');
    });

    it('rejects missing email, mismatched profile ids and Graph profile errors', async () => {
      const noEmail = happyGraph({ id: 'fb-user-42', name: 'No Email' });
      await expect(
        verifyFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: noEmail.fetchImpl,
        }),
      ).rejects.toThrow('Facebook account has no email');

      const mismatched = happyGraph({
        id: 'fb-user-99',
        email: 'x@example.com',
      });
      await expect(
        verifyFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: mismatched.fetchImpl,
        }),
      ).rejects.toThrow('Facebook profile does not match the access token');

      const noId = happyGraph({ email: 'x@example.com' });
      await expect(
        fetchFacebookProfile({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: noId.fetchImpl,
        }),
      ).rejects.toThrow('Facebook account has no user identifier');
    });

    it('surfaces debug_token and /me errors as descriptive failures', async () => {
      const debugError = mockFetch(() =>
        jsonResponse(
          { error: { message: 'Invalid OAuth access token.' } },
          400,
        ),
      );
      await expect(
        verifyFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: debugError.fetchImpl,
        }),
      ).rejects.toThrow(
        'Facebook token verification failed: Invalid OAuth access token.',
      );

      const offline = mockFetch(() => {
        throw new TypeError('offline');
      });
      await expect(
        verifyFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: offline.fetchImpl,
        }),
      ).rejects.toThrow('Unable to reach Facebook to verify the access token');

      const meError = mockFetch((url) => {
        if (url.pathname.endsWith('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: 'app-id',
              is_valid: true,
              user_id: 'u1',
              type: 'USER',
            },
          });
        }
        return jsonResponse(
          { error: { message: 'An active access token must be used.' } },
          400,
        );
      });
      await expect(
        verifyFacebookAccessToken({
          accessToken: 't',
          appId: 'app-id',
          appSecret: 's',
          fetchImpl: meError.fetchImpl,
        }),
      ).rejects.toThrow(
        'Facebook profile request failed: An active access token must be used.',
      );
    });

    it('requires a non-empty access token', async () => {
      await expect(
        verifyFacebookAccessToken({
          accessToken: '   ',
          appId: 'app-id',
          appSecret: 's',
        }),
      ).rejects.toThrow('Facebook access token is required');
    });
  });
});
