import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { randomInt, randomUUID } from 'crypto';
import {
  hashOtp,
  signJwt,
  verifyPassword,
} from '../../common/utils/crypto.util';
import { normalizeBdPhone } from '../../common/utils/phone.util';
import { DatabaseService } from '../../db/database.service';
import { User } from '../../db/database.types';
import { AuthContext } from './auth.types';

@Injectable()
export class AuthService {
  private readonly jwtSecret =
    process.env.JWT_SECRET || 'alpona-dev-secret-change-in-production-32chars';
  private readonly jwtExpiresIn = Number(
    process.env.JWT_EXPIRES_IN_SECONDS || 604800,
  );
  private readonly otpExpiresInMs =
    Number(process.env.OTP_EXPIRES_IN_SECONDS || 300) * 1000;
  private readonly otpMaxAttempts = Number(process.env.OTP_MAX_ATTEMPTS || 5);

  constructor(private readonly db: DatabaseService) {}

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

  login(emailOrPhone: string, password: string) {
    const identifier = emailOrPhone?.trim();
    if (!identifier || !password) {
      throw new BadRequestException('Email/phone and password are required');
    }

    const user = this.db.users.find(
      (u) =>
        u.isActive &&
        (u.email?.toLowerCase() === identifier.toLowerCase() ||
          u.phone === identifier),
    );

    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      throw new UnauthorizedException('Invalid credentials');
    }

    return this.issueToken(user);
  }

  sendOtp(rawPhone: string) {
    const phone = normalizeBdPhone(rawPhone);
    const code = String(randomInt(100000, 999999));
    this.db.otpRecords.set(phone, {
      phone,
      codeHash: hashOtp(code),
      expiresAt: Date.now() + this.otpExpiresInMs,
      attempts: 0,
    });

    const isProd = process.env.NODE_ENV === 'production';
    return {
      phone,
      expiresInSeconds: Math.floor(this.otpExpiresInMs / 1000),
      // Only expose devOtp outside production for local testing
      ...(isProd ? {} : { devOtp: code }),
    };
  }

  verifyOtp(rawPhone: string, code: string) {
    const phone = normalizeBdPhone(rawPhone);
    const record = this.db.otpRecords.get(phone);
    if (!record) {
      throw new UnauthorizedException('No OTP requested for this phone');
    }
    if (record.expiresAt < Date.now()) {
      this.db.otpRecords.delete(phone);
      throw new UnauthorizedException('OTP expired');
    }
    if (record.attempts >= this.otpMaxAttempts) {
      this.db.otpRecords.delete(phone);
      throw new UnauthorizedException('Maximum OTP attempts exceeded');
    }

    record.attempts += 1;
    if (record.codeHash !== hashOtp(code.trim())) {
      throw new UnauthorizedException('Invalid OTP code');
    }

    this.db.otpRecords.delete(phone);

    let user = this.db.users.find((u) => u.phone === phone);
    if (!user) {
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
      this.db.users.push(user);
      this.db.customers.push({
        id: `cust-${randomUUID().slice(0, 8)}`,
        userId: user.id,
        name: user.name,
        phone,
        codRiskScore: 0,
        isBlocked: false,
        totalOrders: 0,
        totalSpentPoisha: 0,
        createdAt: now,
      });
    }

    return this.issueToken(user);
  }

  googleLogin(idToken: string, email?: string, name?: string) {
    if (!idToken) {
      throw new BadRequestException('Google idToken is required');
    }
    const resolvedEmail = email || 'google-user@example.com';
    let user = this.db.users.find(
      (u) => u.email?.toLowerCase() === resolvedEmail.toLowerCase(),
    );
    if (!user) {
      user = {
        id: `usr-${randomUUID().slice(0, 8)}`,
        name: name || resolvedEmail.split('@')[0],
        email: resolvedEmail,
        role: 'customer',
        outletIds: [],
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      this.db.users.push(user);
    }
    return this.issueToken(user);
  }

  me(auth: AuthContext) {
    const user = this.db.users.find((u) => u.id === auth.userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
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
