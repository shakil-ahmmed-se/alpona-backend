import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomInt, randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import {
  hashOtp,
  signJwt,
  verifyPassword,
  hashPassword,
} from '../../common/utils/crypto.util';
import { getJwtSecret } from '../../common/utils/jwt-secret.util';
import { normalizeBdPhone } from '../../common/utils/phone.util';
import { DatabaseService } from '../../db/database.service';
import { mapUser } from '../../db/mappers';
import { User } from '../../db/database.types';
import { AuthContext } from './auth.types';
import {
  buildGoogleAuthorizeUrl,
  exchangeGoogleAuthCode,
  generateGoogleOAuthSecrets,
  generateOneTimeLoginCode,
  hashLoginCode,
  verifyGoogleIdToken,
  type VerifiedGoogleProfile,
} from './google-oauth';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly jwtSecret = getJwtSecret();
  private readonly jwtExpiresIn = Number(
    process.env.JWT_EXPIRES_IN_SECONDS || 604800,
  );
  private readonly otpExpiresInMs =
    Number(process.env.OTP_EXPIRES_IN_SECONDS || 300) * 1000;
  private readonly otpMaxAttempts = Number(process.env.OTP_MAX_ATTEMPTS || 5);

  constructor(private readonly db: DatabaseService) {}

  private get googleClientId(): string {
    return process.env.GOOGLE_CLIENT_ID?.trim() ?? '';
  }

  private get googleClientSecret(): string {
    return process.env.GOOGLE_CLIENT_SECRET?.trim() ?? '';
  }

  private get googleRedirectUri(): string {
    const explicit = process.env.GOOGLE_REDIRECT_URI?.trim();
    if (explicit) return explicit;
    const base = (
      process.env.BACKEND_PUBLIC_URL?.trim() ||
      `http://localhost:${process.env.PORT?.trim() || 4001}`
    ).replace(/\/+$/, '');
    return `${base}/api/v1/auth/google/callback`;
  }

  private get frontendOrigin(): string {
    const raw =
      process.env.FRONTEND_ORIGIN || 'http://localhost:3001,http://localhost:3000';
    return (
      raw
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)[0] || 'http://localhost:3001'
    ).replace(/\/+$/, '');
  }

  private get isGoogleOAuthConfigured(): boolean {
    return Boolean(this.googleClientId && this.googleClientSecret);
  }

  /** Builds the SPA redirect URL carrying either a one-time code or an error. */
  buildFrontendAuthRedirect(params: { code?: string; error?: string }): string {
    const url = new URL('/auth', this.frontendOrigin);
    if (params.code) url.searchParams.set('google_code', params.code);
    if (params.error) url.searchParams.set('google_error', params.error);
    return url.toString();
  }

  private issueToken(user: User) {
    const token = signJwt(
      {
        sub: user.id,
        role: user.role,
        outletIds: user.outletIds,
        email: user.email,
        phone: user.phone,
      },
      this.jwtSecret,
      this.jwtExpiresIn,
    );
    return {
      accessToken: token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        outletIds: user.outletIds,
      },
    };
  }

  async login(emailOrPhone: string, password: string) {
    const identifier = emailOrPhone?.trim();
    if (!identifier || !password) {
      throw new BadRequestException('Email/phone and password are required');
    }

    const row = await this.db.one(
      `SELECT * FROM users
       WHERE is_active = TRUE
         AND (LOWER(email) = LOWER($1) OR phone = $1)
       LIMIT 1`,
      [identifier],
    );
    const user = row ? mapUser(row) : undefined;

    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      throw new UnauthorizedException('Invalid credentials');
    }

    return this.issueToken(user);
  }

  async register(name: string, email: string, password: string, phone?: string) {
    if (!email || !password) {
      throw new BadRequestException('Email and password are required');
    }
    const existing = await this.db.one(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1)',
      [email],
    );
    if (existing) {
      throw new BadRequestException('Email already registered');
    }
    const now = new Date().toISOString();
    const user: User = {
      id: `usr-${randomUUID().slice(0, 8)}`,
      name: name || email.split('@')[0],
      email,
      phone: phone || '',
      passwordHash: hashPassword(password),
      role: 'customer',
      outletIds: [],
      isActive: true,
      createdAt: now,
    };
    await this.db.tx(async (client) => {
      await client.query(
        `INSERT INTO users (id, name, email, phone, password_hash, role, outlet_ids, is_active, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, '[]'::jsonb, TRUE, $7)`,
        [user.id, user.name, user.email, user.phone || null, user.passwordHash, user.role, now],
      );
      await this.ensureCustomerForUser(client, user, phone || '');
    });
    return this.issueToken(user);
  }

  async sendOtp(rawPhone: string) {
    const phone = normalizeBdPhone(rawPhone);
    const code = String(randomInt(100000, 999999));
    await this.db.query(
      `INSERT INTO otp_records (phone, code_hash, expires_at, attempts)
       VALUES ($1, $2, $3, 0)
       ON CONFLICT (phone) DO UPDATE
         SET code_hash = EXCLUDED.code_hash,
             expires_at = EXCLUDED.expires_at,
             attempts = 0`,
      [phone, hashOtp(code), Date.now() + this.otpExpiresInMs],
    );

    const isProd = process.env.NODE_ENV === 'production';
    return {
      phone,
      expiresInSeconds: Math.floor(this.otpExpiresInMs / 1000),
      // Only expose devOtp outside production for local testing
      ...(isProd ? {} : { devOtp: code }),
    };
  }

  private async ensureCustomerForUser(
    client: PoolClient,
    user: User,
    fallbackPhone: string,
  ): Promise<void> {
    const existing = await client.query(
      'SELECT id FROM customers WHERE user_id = $1 LIMIT 1',
      [user.id],
    );
    if (existing.rows.length > 0) return;
    const now = new Date().toISOString();
    await client.query(
      `INSERT INTO customers
         (id, user_id, name, phone, email, tags, cod_risk_score, is_blocked, total_orders, total_spent_poisha, created_at)
       VALUES ($1, $2, $3, $4, $5, '[]'::jsonb, 0, FALSE, 0, 0, $6)`,
      [
        `cust-${randomUUID().slice(0, 8)}`,
        user.id,
        user.name,
        fallbackPhone || user.phone || '',
        user.email ?? null,
        now,
      ],
    );
  }

  async verifyOtp(rawPhone: string, code: string) {
    const phone = normalizeBdPhone(rawPhone);

    const outcome = await this.db.tx(async (client) => {
      const res = await client.query(
        'SELECT * FROM otp_records WHERE phone = $1 FOR UPDATE',
        [phone],
      );
      const record = res.rows[0];
      if (!record) {
        return { error: 'No OTP requested for this phone' } as const;
      }
      if (Number(record.expires_at) < Date.now()) {
        await client.query('DELETE FROM otp_records WHERE phone = $1', [phone]);
        return { error: 'OTP expired' } as const;
      }
      if (Number(record.attempts) >= this.otpMaxAttempts) {
        await client.query('DELETE FROM otp_records WHERE phone = $1', [phone]);
        return { error: 'Maximum OTP attempts exceeded' } as const;
      }
      if (record.code_hash !== hashOtp(code.trim())) {
        await client.query(
          'UPDATE otp_records SET attempts = attempts + 1 WHERE phone = $1',
          [phone],
        );
        return { error: 'Invalid OTP code' } as const;
      }

      await client.query('DELETE FROM otp_records WHERE phone = $1', [phone]);

      const userRes = await client.query(
        'SELECT * FROM users WHERE phone = $1 LIMIT 1',
        [phone],
      );
      let user: User;
      if (userRes.rows[0]) {
        user = mapUser(userRes.rows[0]);
      } else {
        const now = new Date().toISOString();
        user = {
          id: `usr-${randomUUID().slice(0, 8)}`,
          name: `Customer ${phone.slice(-4)}`,
          phone,
          role: 'customer',
          outletIds: [],
          isActive: true,
          createdAt: now,
        };
        await client.query(
          `INSERT INTO users (id, name, phone, role, outlet_ids, is_active, created_at)
           VALUES ($1, $2, $3, $4, '[]'::jsonb, TRUE, $5)`,
          [user.id, user.name, user.phone, user.role, now],
        );
      }
      await this.ensureCustomerForUser(client, user, phone);
      return { user } as const;
    });

    if ('error' in outcome) {
      throw new UnauthorizedException(outcome.error);
    }
    return this.issueToken(outcome.user);
  }

  /**
   * Starts the server-side Google OAuth 2.0 Authorization Code flow with
   * state, nonce, and PKCE. Returns the Google consent-screen URL to redirect to.
   */
  async startGoogleLogin(): Promise<string> {
    if (!this.isGoogleOAuthConfigured) {
      throw new ServiceUnavailableException(
        'Google login is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server.',
      );
    }

    const { state, nonce, codeVerifier, codeChallenge } =
      generateGoogleOAuthSecrets();
    const redirectUri = this.googleRedirectUri;
    const now = Date.now();

    await this.db.query('DELETE FROM oauth_states WHERE expires_at < $1', [now]);
    await this.db.query(
      `INSERT INTO oauth_states (state, code_verifier, nonce, redirect_uri, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [state, codeVerifier, nonce, redirectUri, now + 10 * 60 * 1000],
    );

    return buildGoogleAuthorizeUrl({
      clientId: this.googleClientId,
      redirectUri,
      state,
      nonce,
      codeChallenge,
    });
  }

  /**
   * Handles Google's redirect back to the backend. Always returns a frontend
   * redirect URL: either `/auth?google_code=<one-time code>` on success or
   * `/auth?google_error=<reason>` on failure.
   */
  async handleGoogleCallback(input: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<string> {
    const failed = (error: string) =>
      this.buildFrontendAuthRedirect({ error });

    if (input.error) {
      if (input.state) {
        await this.db
          .query('DELETE FROM oauth_states WHERE state = $1', [input.state])
          .catch(() => undefined);
      }
      return failed(
        input.error === 'access_denied' ? 'access_denied' : 'google_error',
      );
    }

    const state = input.state?.trim();
    if (!state) return failed('invalid_state');
    if (!this.isGoogleOAuthConfigured) return failed('not_configured');

    // State is single-use: consume it atomically before processing the callback.
    const stateRow = await this.db.one(
      'DELETE FROM oauth_states WHERE state = $1 RETURNING *',
      [state],
    );
    if (!stateRow || Number(stateRow.expires_at) < Date.now()) {
      return failed('invalid_state');
    }

    const code = input.code?.trim();
    if (!code) return failed('missing_code');

    try {
      const tokens = await exchangeGoogleAuthCode({
        code,
        clientId: this.googleClientId,
        clientSecret: this.googleClientSecret,
        redirectUri: stateRow.redirect_uri || this.googleRedirectUri,
        codeVerifier: stateRow.code_verifier,
      });
      const profile = await verifyGoogleIdToken(tokens.idToken, {
        clientId: this.googleClientId,
        nonce: stateRow.nonce ?? undefined,
      });
      const user = await this.resolveGoogleUser(profile);

      const loginCode = generateOneTimeLoginCode();
      const now = Date.now();
      await this.db.query(
        'INSERT INTO oauth_login_codes (code_hash, user_id, expires_at) VALUES ($1, $2, $3)',
        [hashLoginCode(loginCode), user.id, now + 120_000],
      );
      await this.db.query('DELETE FROM oauth_login_codes WHERE expires_at < $1', [
        now,
      ]);
      return this.buildFrontendAuthRedirect({ code: loginCode });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.logger.warn(`Google login callback failed: ${message}`);
      if (message.includes('Staff accounts')) {
        return failed('staff_not_allowed');
      }
      if (
        message.includes('not verified') ||
        message.includes('no email')
      ) {
        return failed('email_not_verified');
      }
      return failed('google_auth_failed');
    }
  }

  /** Exchanges the short-lived one-time code delivered to the SPA for an app JWT. */
  async exchangeGoogleLoginCode(rawCode: string) {
    const code = rawCode?.trim();
    if (!code) {
      throw new BadRequestException('Google login code is required');
    }

    return this.db.tx(async (client) => {
      const consumed = await client.query(
        'DELETE FROM oauth_login_codes WHERE code_hash = $1 AND expires_at > $2 RETURNING user_id',
        [hashLoginCode(code), Date.now()],
      );
      const userId = consumed.rows[0]?.user_id;
      if (!userId) {
        throw new UnauthorizedException(
          'Invalid or expired Google login code',
        );
      }
      const userRes = await client.query(
        'SELECT * FROM users WHERE id = $1 AND is_active = TRUE',
        [userId],
      );
      if (!userRes.rows[0]) {
        throw new UnauthorizedException('Account is inactive');
      }
      return this.issueToken(mapUser(userRes.rows[0]));
    });
  }

  /**
   * Finds or creates the customer account for a verified Google profile.
   * Staff accounts can never be created or signed into through Google.
   */
  private async resolveGoogleUser(
    profile: VerifiedGoogleProfile,
  ): Promise<User> {
    const email = profile.email.trim();
    const sub = (profile.sub ?? '').trim() || null;

    return this.db.tx(async (client) => {
      let row: Record<string, any> | undefined;
      if (sub) {
        const bySub = await client.query(
          'SELECT * FROM users WHERE google_sub = $1 LIMIT 1',
          [sub],
        );
        row = bySub.rows[0];
      }
      if (!row) {
        const byEmail = await client.query(
          'SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
          [email],
        );
        row = byEmail.rows[0];
      }

      if (row) {
        const existing = mapUser(row);
        if (existing.role !== 'customer') {
          throw new UnauthorizedException(
            'Staff accounts must sign in with email and password',
          );
        }
        if (!existing.isActive) {
          throw new UnauthorizedException('Account is inactive');
        }
        if (sub) {
          if (existing.googleSub && existing.googleSub !== sub) {
            throw new UnauthorizedException(
              'Google account does not match the linked account',
            );
          }
          if (!existing.googleSub) {
            await client.query(
              'UPDATE users SET google_sub = $1 WHERE id = $2',
              [sub, existing.id],
            );
          }
        }
        await this.ensureCustomerForUser(client, existing, '');
        return existing;
      }

      const now = new Date().toISOString();
      const created: User = {
        id: `usr-${randomUUID().slice(0, 8)}`,
        name: profile.name || email.split('@')[0],
        email,
        googleSub: sub ?? undefined,
        role: 'customer',
        outletIds: [],
        isActive: true,
        createdAt: now,
      };
      await client.query(
        `INSERT INTO users (id, name, email, google_sub, role, outlet_ids, is_active, created_at)
         VALUES ($1, $2, $3, $4, $5, '[]'::jsonb, TRUE, $6)`,
        [created.id, created.name, created.email, sub, created.role, now],
      );
      await this.ensureCustomerForUser(client, created, '');
      return created;
    });
  }

  /**
   * Direct Google ID-token sign-in (e.g. Google Identity Services). The token is
   * always verified against Google's JWKS; client-supplied profile fields are
   * never trusted.
   */
  async googleLogin(idToken: string) {
    if (!idToken?.trim()) {
      throw new BadRequestException('Google idToken is required');
    }
    if (!this.googleClientId) {
      throw new UnauthorizedException(
        'Google login is not configured. Set GOOGLE_CLIENT_ID on the server.',
      );
    }

    let profile: VerifiedGoogleProfile;
    try {
      profile = await verifyGoogleIdToken(idToken.trim(), {
        clientId: this.googleClientId,
      });
    } catch (err) {
      throw new UnauthorizedException(
        err instanceof Error ? err.message : 'Invalid Google idToken',
      );
    }
    const user = await this.resolveGoogleUser(profile);
    return this.issueToken(user);
  }

  async me(auth: AuthContext) {
    const row = await this.db.one('SELECT * FROM users WHERE id = $1', [
      auth.userId,
    ]);
    if (!row) {
      throw new UnauthorizedException('User not found');
    }
    const user = mapUser(row);
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      outletIds: user.outletIds,
    };
  }
}
