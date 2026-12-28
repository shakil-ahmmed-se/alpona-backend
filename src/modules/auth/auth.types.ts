import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../../db/database.types';

/**
 * Canonical permission keys shared with the frontend RBAC module
 * (e-commerce-update/src/features/auth-rbac/permissions.ts) and
 * docs/rbac-matrix.md. Keep the vocabulary in sync across all three places.
 */
export const PERMISSIONS = [
  'catalog:read',
  'catalog:create',
  'catalog:update',
  'catalog:delete',
  'order:create:web',
  'order:create:social',
  'order:read:own',
  'order:read:outlet',
  'order:read:all',
  'order:update:status',
  'order:cancel:pre_ship',
  'order:cancel:post_ship',
  'order:discount:apply',
  'order:refund',
  'payment:collect_cod',
  'invoice:read',
  'inventory:read:outlet',
  'inventory:read:all',
  'inventory:adjust',
  'inventory:transfer:request',
  'inventory:transfer:approve',
  'customer:read',
  'customer:update',
  'customer:block',
  'report:view:sales_own',
  'report:view:outlet',
  'report:view:global',
  'courier:book',
  'settings:outlets:manage',
  'settings:users:manage',
  'settings:payments:manage',
  'audit:read',
  // Marketing module extensions (not part of the original 33-key matrix).
  'coupons:write',
  'reviews:moderate',
  // Customer contact inbox (scoped by branch/outlet on the backend).
  'contact:read',
  'contact:update',
  'contact:assign',
  // Social Inbox connected-account management (admin only; replies use contact:*).
  'social:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  customer: [
    'catalog:read',
    'order:create:web',
    'order:read:own',
    'order:cancel:pre_ship',
    'invoice:read',
  ],
  sales: [
    'catalog:read',
    'order:create:web',
    'order:create:social',
    'order:read:own',
    'order:read:outlet',
    'order:update:status',
    'order:cancel:pre_ship',
    'order:discount:apply',
    'payment:collect_cod',
    'invoice:read',
    'inventory:read:outlet',
    'customer:read',
    'report:view:sales_own',
    'courier:book',
    'contact:read',
    'contact:update',
  ],
  manager: [
    'catalog:read',
    'catalog:update',
    'order:create:web',
    'order:create:social',
    'order:read:own',
    'order:read:outlet',
    'order:update:status',
    'order:cancel:pre_ship',
    'order:cancel:post_ship',
    'order:discount:apply',
    'order:refund',
    'payment:collect_cod',
    'invoice:read',
    'inventory:read:outlet',
    'inventory:read:all',
    'inventory:adjust',
    'inventory:transfer:request',
    'inventory:transfer:approve',
    'customer:read',
    'customer:update',
    'customer:block',
    'report:view:sales_own',
    'report:view:outlet',
    'courier:book',
    'coupons:write',
    'reviews:moderate',
    'contact:read',
    'contact:update',
    'contact:assign',
  ],
  admin: [...PERMISSIONS],
};

export const ROLE_LIMITS: Record<
  UserRole,
  { maxDiscountPercent: number; maxRefundPoisha: number }
> = {
  customer: { maxDiscountPercent: 0, maxRefundPoisha: 0 },
  sales: { maxDiscountPercent: 10, maxRefundPoisha: 0 },
  manager: { maxDiscountPercent: 25, maxRefundPoisha: 1_000_000 },
  admin: { maxDiscountPercent: 100, maxRefundPoisha: Number.MAX_SAFE_INTEGER },
};

export interface AuthContext {
  userId: string;
  role: UserRole;
  outletIds: string[];
  email?: string;
  phone?: string;
}

export function hasPermission(
  auth: AuthContext,
  permission: Permission,
): boolean {
  const allowed = ROLE_PERMISSIONS[auth.role] ?? [];
  return allowed.includes(permission);
}

export function assertCan(auth: AuthContext, permission: Permission): void {
  if (!hasPermission(auth, permission)) {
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

/** SQL-friendly outlet scope: undefined means unrestricted (admin only). */
export function outletScopeIds(auth: AuthContext): string[] | undefined {
  if (auth.role === 'admin') return undefined;
  return auth.outletIds;
}
