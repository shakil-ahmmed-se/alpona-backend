import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { LocalMediaStorageAdapter } from '../../common/storage/media-storage';
import { randomUUID } from 'crypto';
import { hashPassword } from '../../common/utils/crypto.util';
import { DatabaseService } from '../../db/database.service';
import { UserRole } from '../../db/database.types';
import { mapAuditLog, mapUser } from '../../db/mappers';
import { updateReturning } from '../../db/sql.util';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import {
  type AuthContext,
  assertOutletAccess,
  outletScopeIds,
} from '../auth/auth.types';

/** Keys that may be read publicly by the storefront. */
const PUBLIC_SETTING_KEYS = [
  'storeName',
  'vatRateBps',
  'vatRatePercent',
  'reservationMinutes',
  'reservationTtlMinutes',
  'codEnabled',
  'codFailBlockThreshold',
  'maxQtyPerVariantPerOrder',
  'supportPhone',
  'supportEmail',
  'whatsappNumber',
  'messengerUsername',
  'storeHours',
  'maintenanceMessage',
  'loginMethods',
  'paymentMethods',
] as const;

/** Keys that admins may change via PATCH /settings. */
const EDITABLE_SETTING_KEYS = new Set([
  'storeName',
  'vatRateBps',
  'vatRatePercent',
  'reservationMinutes',
  'reservationTtlMinutes',
  'codEnabled',
  'codFailBlockThreshold',
  'maxQtyPerVariantPerOrder',
  'mockLatencyMsMin',
  'mockLatencyMsMax',
  'failureInjectionRate',
  'supportPhone',
  'supportEmail',
  'whatsappNumber',
  'messengerUsername',
  'storeHours',
  'maintenanceMessage',
  'loginMethods',
  'paymentMethods',
]);

const VALID_ROLES: UserRole[] = ['customer', 'sales', 'manager', 'admin'];

function normalizeSettings(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const vatRateBps =
    typeof raw.vatRateBps === 'number'
      ? raw.vatRateBps
      : Math.round(Number(raw.vatRatePercent ?? 7.5) * 100);
  const reservationMinutes =
    typeof raw.reservationMinutes === 'number'
      ? raw.reservationMinutes
      : Number(raw.reservationTtlMinutes ?? 15);
  return {
    ...raw,
    vatRateBps,
    vatRatePercent: Math.round(vatRateBps) / 100,
    reservationMinutes,
    reservationTtlMinutes: reservationMinutes,
    codFailBlockThreshold: Number(raw.codFailBlockThreshold ?? 3),
    maxQtyPerVariantPerOrder: Number(raw.maxQtyPerVariantPerOrder ?? 5),
    mockLatencyMsMin: Number(raw.mockLatencyMsMin ?? 250),
    mockLatencyMsMax: Number(raw.mockLatencyMsMax ?? 700),
    failureInjectionRate: Number(raw.failureInjectionRate ?? 0),
  };
}

@Controller()
export class AdminController {
  @RequirePermission('catalog:update')
  @Post('admin/media')
  async uploadMedia(@Req() req: Request) {
    const buffer: unknown = req.body;
    if (!Buffer.isBuffer(buffer) || buffer.length > 5 * 1024 * 1024) {
      throw new BadRequestException('Image must be at most 5 MB');
    }
    const mime = req.headers['content-type']?.split(';')[0];
    const extension =
      mime === 'image/jpeg' &&
      buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
        ? '.jpg'
        : mime === 'image/png' &&
            buffer
              .subarray(0, 8)
              .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          ? '.png'
          : mime === 'image/webp' &&
              buffer.toString('ascii', 0, 4) === 'RIFF' &&
              buffer.toString('ascii', 8, 12) === 'WEBP'
            ? '.webp'
            : null;
    if (!extension)
      throw new BadRequestException('Choose a JPEG, PNG or WebP image');
    return new LocalMediaStorageAdapter().upload(extension, buffer);
  }
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('settings/public')
  async getPublicSettings() {
    const normalized = normalizeSettings(await this.db.getSettings());
    const result: Record<string, unknown> = {};
    for (const key of PUBLIC_SETTING_KEYS) {
      result[key] = normalized[key];
    }
    return result;
  }

  @RequirePermission('settings:payments:manage')
  @Get('settings')
  async getSettings() {
    const normalized = normalizeSettings(await this.db.getSettings());
    await this.db.saveSettings(normalized);
    return normalized;
  }

  @RequirePermission('settings:payments:manage')
  @Get('admin/settings')
  getAdminSettings() {
    return this.getSettings();
  }

  @RequirePermission('settings:payments:manage')
  @Patch('settings')
  async updateSettings(@Body() body: Record<string, unknown>) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Settings payload must be an object');
    }
    const unknownKeys = Object.keys(body).filter(
      (key) => !EDITABLE_SETTING_KEYS.has(key),
    );
    if (unknownKeys.length > 0) {
      throw new BadRequestException(
        `Unknown settings keys: ${unknownKeys.join(', ')}`,
      );
    }

    const patch: Record<string, unknown> = { ...body };

    if (patch.vatRatePercent !== undefined) {
      const percent = Number(patch.vatRatePercent);
      if (!Number.isFinite(percent) || percent < 0 || percent > 25) {
        throw new BadRequestException(
          'vatRatePercent must be between 0 and 25',
        );
      }
      patch.vatRateBps = Math.round(percent * 100);
    } else if (patch.vatRateBps !== undefined) {
      const bps = Number(patch.vatRateBps);
      if (!Number.isFinite(bps) || bps < 0 || bps > 2500) {
        throw new BadRequestException('vatRateBps must be between 0 and 2500');
      }
      patch.vatRatePercent = Math.round(bps) / 100;
    } else {
      delete patch.vatRateBps;
      delete patch.vatRatePercent;
    }

    if (patch.reservationTtlMinutes !== undefined) {
      const minutes = Number(patch.reservationTtlMinutes);
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 120) {
        throw new BadRequestException(
          'reservationTtlMinutes must be an integer between 5 and 120',
        );
      }
      patch.reservationMinutes = minutes;
    } else if (patch.reservationMinutes !== undefined) {
      const minutes = Number(patch.reservationMinutes);
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 120) {
        throw new BadRequestException(
          'reservationMinutes must be an integer between 5 and 120',
        );
      }
      patch.reservationTtlMinutes = minutes;
    } else {
      delete patch.reservationMinutes;
      delete patch.reservationTtlMinutes;
    }

    if (patch.codFailBlockThreshold !== undefined) {
      const value = Number(patch.codFailBlockThreshold);
      if (!Number.isInteger(value) || value < 1 || value > 10) {
        throw new BadRequestException(
          'codFailBlockThreshold must be an integer between 1 and 10',
        );
      }
      patch.codFailBlockThreshold = value;
    }

    const current = await this.db.getSettings();
    const merged = normalizeSettings({ ...current, ...patch });
    await this.db.saveSettings(merged);
    return merged;
  }

  @RequirePermission('settings:users:manage')
  @Get('staff')
  async listStaff() {
    const rows = await this.db.rows(
      "SELECT * FROM users WHERE role <> 'customer' ORDER BY created_at, id",
    );
    return rows.map(mapUser).map(({ passwordHash: _pw, ...safe }) => safe);
  }

  @RequirePermission('settings:users:manage')
  @Post('staff')
  async createStaff(
    @Body()
    body: {
      name: string;
      email: string;
      phone?: string;
      password: string;
      role: UserRole;
      outletIds: string[];
    },
  ) {
    if (!body.name || !body.email || !body.password) {
      throw new BadRequestException('Name, email, and password are required');
    }
    if (!VALID_ROLES.includes(body.role)) {
      throw new BadRequestException(`Invalid role: ${body.role}`);
    }
    const email = String(body.email).trim();
    const existing = await this.db.one(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [email],
    );
    if (existing) {
      throw new BadRequestException('A user with this email already exists');
    }
    if (body.phone) {
      const existingPhone = await this.db.one(
        'SELECT id FROM users WHERE phone = $1 LIMIT 1',
        [String(body.phone).trim()],
      );
      if (existingPhone) {
        throw new BadRequestException('A user with this phone already exists');
      }
    }
    const row = await this.db.one(
      `INSERT INTO users (id, name, email, phone, password_hash, role, outlet_ids, is_active, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, TRUE, $8)
       RETURNING *`,
      [
        `usr-${randomUUID().slice(0, 8)}`,
        body.name,
        email,
        body.phone ? String(body.phone).trim() : null,
        hashPassword(body.password),
        body.role,
        JSON.stringify(Array.isArray(body.outletIds) ? body.outletIds : []),
        new Date().toISOString(),
      ],
    );
    const { passwordHash: _pw, ...safe } = mapUser(row);
    return safe;
  }

  @RequirePermission('settings:users:manage')
  @Patch('staff/:id')
  async updateStaff(@Param('id') id: string, @Body() body: any) {
    const row = await this.db.one('SELECT * FROM users WHERE id = $1', [id]);
    if (!row) throw new NotFoundException('Staff user not found');
    const user = mapUser(row);

    if (body.role !== undefined && !VALID_ROLES.includes(body.role)) {
      throw new BadRequestException(`Invalid role: ${body.role}`);
    }
    const removesAdmin =
      user.role === 'admin' &&
      (body.isActive === false || (body.role && body.role !== 'admin'));
    if (removesAdmin) {
      const countRow = await this.db.one(
        "SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND is_active = TRUE AND id <> $1",
        [id],
      );
      if (Number(countRow?.count ?? 0) === 0) {
        throw new BadRequestException(
          'Cannot deactivate the last active admin',
        );
      }
    }

    const patch: Record<string, unknown> = { ...body };
    if (patch.email !== undefined) {
      const email = String(patch.email).trim();
      const dup = await this.db.one(
        'SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id <> $2 LIMIT 1',
        [email, id],
      );
      if (dup) {
        throw new BadRequestException('A user with this email already exists');
      }
      patch.email = email;
    }

    const columnMap: Record<string, { column: string; json?: boolean }> = {
      name: { column: 'name' },
      email: { column: 'email' },
      phone: { column: 'phone' },
      role: { column: 'role' },
      outletIds: { column: 'outlet_ids', json: true },
      isActive: { column: 'is_active' },
    };
    const entries: Array<[string, unknown, string?]> = [];
    for (const [key, spec] of Object.entries(columnMap)) {
      if (patch[key] !== undefined) {
        entries.push([
          spec.column,
          spec.json
            ? JSON.stringify(Array.isArray(patch[key]) ? patch[key] : [])
            : patch[key],
          spec.json ? 'jsonb' : undefined,
        ]);
      }
    }
    if (body.password) {
      entries.push(['password_hash', hashPassword(body.password)]);
    }
    if (entries.length === 0) {
      const { passwordHash: _hash, ...safe } = user;
      return safe;
    }
    const updated = await updateReturning(
      this.db,
      this.db.pool,
      'users',
      id,
      entries,
    );
    const { passwordHash: _hash, ...safe } = mapUser(updated);
    return safe;
  }

  @RequirePermission('report:view:sales_own')
  @Get('reports/summary')
  async reportsSummary(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    let scope: string[] | undefined;
    if (outletId && outletId !== 'ALL') {
      assertOutletAccess(user, outletId);
      scope = [outletId];
    } else {
      scope = outletScopeIds(user);
    }
    const row = await this.db.one(
      `SELECT
         COUNT(*)::int AS total_orders,
         COALESCE(SUM(CASE WHEN status NOT IN ('CANCELLED', 'REFUNDED')
                           THEN grand_total_poisha ELSE 0 END), 0)::bigint AS total_revenue,
         COUNT(*) FILTER (WHERE payment_status = 'PAID')::int AS paid_orders,
         COUNT(*) FILTER (WHERE payment_method = 'COD' AND payment_status = 'UNPAID')::int AS pending_cod
       FROM orders
       WHERE ($1::text[] IS NULL OR outlet_id = ANY($1::text[]))`,
      [scope ?? null],
    );
    return {
      totalOrders: Number(row?.total_orders ?? 0),
      totalRevenuePoisha: Number(row?.total_revenue ?? 0),
      paidOrders: Number(row?.paid_orders ?? 0),
      pendingCodOrders: Number(row?.pending_cod ?? 0),
    };
  }

  @RequirePermission('audit:read')
  @Get('audit-logs')
  async listAuditLogs() {
    const rows = await this.db.rows(
      'SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC',
    );
    return rows.map(mapAuditLog);
  }
}
