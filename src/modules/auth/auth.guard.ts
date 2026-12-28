import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { verifyJwt } from '../../common/utils/crypto.util';
import { getJwtSecret } from '../../common/utils/jwt-secret.util';
import { UserRole } from '../../db/database.types';
import { AuthContext, Permission, assertCan } from './auth.types';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const PERMISSION_KEY = 'required_permission';
export const RequirePermission = (permission: Permission) =>
  SetMetadata(PERMISSION_KEY, permission);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const req = ctx
      .switchToHttp()
      .getRequest<Request & { user?: AuthContext }>();
    if (!req.user) {
      throw new UnauthorizedException('Authentication required');
    }
    return req.user;
  },
);

@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly jwtSecret = getJwtSecret();

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthContext }>();
    const authHeader = req.headers.authorization;
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : null;

    if (token) {
      const payload = verifyJwt(token, this.jwtSecret);
      if (payload) {
        req.user = {
          userId: payload.sub,
          role: payload.role as UserRole,
          outletIds: payload.outletIds ?? [],
          email: payload.email,
          phone: payload.phone,
        };
      }
    }

    if (isPublic) {
      return true;
    }

    if (!req.user) {
      throw new UnauthorizedException('Missing or invalid bearer token');
    }

    const requiredPermission = this.reflector.getAllAndOverride<Permission>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredPermission) {
      assertCan(req.user, requiredPermission);
    }

    return true;
  }
}
