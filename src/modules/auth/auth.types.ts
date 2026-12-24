import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../../db/database.types';

export type Permission =
  | 'catalog:write'
  | 'orders:read'
  | 'orders:write'
  | 'orders:refund'
  | 'orders:reconcile_cod'
  | 'inventory:read'
  | 'inventory:adjust'
  | 'inventory:transfer'
  | 'customers:read'
  | 'customers:block'
  | 'coupons:write'
  | 'reviews:moderate'
  | 'reports:read'
  | 'staff:manage'
  | 'settings:manage'
  | 'audit:read'
  | 'outlets:write'
  | 'zones:write';

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  customer: [],
  sales: ['orders:read', 'orders:write', 'inventory:read', 'customers:read'],
  manager: [
    'catalog:write',
    'orders:read',
    'orders:write',
    'orders:refund',
    'orders:reconcile_cod',
    'inventory:read',
    'inventory:adjust',
    'inventory:transfer',
    'customers:read',
    'customers:block',
    'coupons:write',
    'reviews:moderate',
    'reports:read',
    'staff:manage',
    'settings:manage',
    'audit:read',
    'outlets:write',
    'zones:write',
  ],
  admin: [
    'catalog:write',
    'orders:read',
    'orders:write',
    'orders:refund',
    'orders:reconcile_cod',
    'inventory:read',
    'inventory:adjust',
    'inventory:transfer',
    'customers:read',
    'customers:block',
    'coupons:write',
    'reviews:moderate',
    'reports:read',
    'staff:manage',
    'settings:manage',
    'audit:read',
    'outlets:write',
    'zones:write',
  ],
};

export const ROLE_LIMITS: Record<
  UserRole,
  { maxDiscountPercent: number; maxRefundPoisha: number }
> = {
  customer: { maxDiscountPercent: 0, maxRefundPoisha: 0 },
  sales: { maxDiscountPercent: 10, maxRefundPoisha: 0 },
  manager: { maxDiscountPercent: 25, maxRefundPoisha: 500_000 },
  admin: { maxDiscountPercent: 100, maxRefundPoisha: Number.MAX_SAFE_INTEGER },
};

export interface AuthContext {
  userId: string;
  role: UserRole;
  outletIds: string[];
  email?: string;
  phone?: string;
}

export function assertCan(auth: AuthContext, permission: Permission): void {
  const allowed = ROLE_PERMISSIONS[auth.role] ?? [];
  if (!allowed.includes(permission)) {
    throw new ForbiddenException(`Missing permission: ${permission}`);
  }
}

export function assertOutletAccess(auth: AuthContext, outletId: string): void {
  if (auth.role === 'admin') return;
  if (!auth.outletIds.includes(outletId)) {
    throw new ForbiddenException(
      `Access denied for outlet ${outletId}. Scoped to: ${auth.outletIds.join(', ')}`,
    );
  }
}

export function scopeByOutlets<T extends { outletId: string }>(
  auth: AuthContext,
  items: T[],
): T[] {
  if (auth.role === 'admin') return items;
  return items.filter((item) => auth.outletIds.includes(item.outletId));
}
