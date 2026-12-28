import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { normalizeBdPhone } from '../../common/utils/phone.util';
import { DatabaseService } from '../../db/database.service';
import { mapAddress, mapCustomer } from '../../db/mappers';
import { updateReturning } from '../../db/sql.util';
import { CurrentUser, RequirePermission } from '../auth/auth.guard';
import { type AuthContext, assertCan } from '../auth/auth.types';

@Controller()
export class CustomersController {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Returns the customer row linked to an authenticated user, creating one from
   * the users row if it is missing so address book writes always satisfy the
   * addresses.customer_id foreign key.
   */
  private async ensureCustomerForUser(
    user: AuthContext,
    executor?: PoolClient,
  ) {
    const existing = await this.db.one(
      'SELECT * FROM customers WHERE user_id = $1 LIMIT 1',
      [user.userId],
      executor,
    );
    if (existing) return mapCustomer(existing);

    const userRow = await this.db.one(
      'SELECT * FROM users WHERE id = $1 LIMIT 1',
      [user.userId],
      executor,
    );
    const now = new Date().toISOString();
    const row = await this.db.one(
      `INSERT INTO customers
         (id, user_id, name, phone, email, tags, cod_risk_score, is_blocked, total_orders, total_spent_poisha, created_at)
       VALUES ($1, $2, $3, $4, $5, '[]'::jsonb, 0, FALSE, 0, 0, $6)
       RETURNING *`,
      [
        `cust-${randomUUID().slice(0, 8)}`,
        user.userId,
        userRow?.name ?? user.email ?? 'Customer',
        userRow?.phone ?? user.phone ?? '',
        userRow?.email ?? user.email ?? null,
        now,
      ],
      executor,
    );
    return mapCustomer(row);
  }

  @RequirePermission('customer:read')
  @Get('customers')
  async listCustomers() {
    const rows = await this.db.rows(
      'SELECT * FROM customers ORDER BY created_at DESC, id DESC',
    );
    return rows.map(mapCustomer);
  }

  @RequirePermission('customer:read')
  @Get('customers/by-phone/:phone')
  async getByPhone(@Param('phone') rawPhone: string) {
    const phone = normalizeBdPhone(rawPhone);
    const row = await this.db.one(
      'SELECT * FROM customers WHERE phone = $1 LIMIT 1',
      [phone],
    );
    if (!row) throw new NotFoundException('Customer not found');
    return mapCustomer(row);
  }

  @RequirePermission('customer:read')
  @Get('customers/:id')
  async getCustomer(@Param('id') id: string) {
    const row = await this.db.one('SELECT * FROM customers WHERE id = $1', [
      id,
    ]);
    if (!row) throw new NotFoundException('Customer not found');
    return mapCustomer(row);
  }

  /**
   * Updates customer profile notes/tags (staff) or the customer's own basic
   * profile. Customers may only edit their own record.
   */
  @Patch('customers/:id')
  async updateCustomer(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body()
    body: {
      notes?: string;
      tags?: string[];
      name?: string;
      email?: string;
      phone?: string;
    },
  ) {
    const existing = await this.db.one(
      'SELECT * FROM customers WHERE id = $1',
      [id],
    );
    if (!existing) throw new NotFoundException('Customer not found');
    const cust = mapCustomer(existing);

    if (user.role === 'customer') {
      if (cust.userId !== user.userId) {
        throw new ForbiddenException(
          'Customers may only update their own profile',
        );
      }
    } else {
      assertCan(user, 'customer:update');
    }

    const entries: Array<[string, unknown, string?]> = [];
    if (body.notes !== undefined) {
      if (typeof body.notes !== 'string' || body.notes.length > 400) {
        throw new BadRequestException(
          'Notes must be a string up to 400 characters',
        );
      }
      entries.push(['notes', body.notes.trim()]);
    }
    if (body.tags !== undefined) {
      if (
        !Array.isArray(body.tags) ||
        body.tags.some(
          (t) => typeof t !== 'string' || !t.trim() || t.length > 32,
        )
      ) {
        throw new BadRequestException(
          'Tags must be non-empty strings up to 32 characters',
        );
      }
      entries.push([
        'tags',
        JSON.stringify(body.tags.map((t) => t.trim())),
        'jsonb',
      ]);
    }
    if (
      body.name !== undefined &&
      typeof body.name === 'string' &&
      body.name.trim()
    ) {
      entries.push(['name', body.name.trim()]);
    }
    if (body.email !== undefined) {
      entries.push([
        'email',
        typeof body.email === 'string' && body.email.trim()
          ? body.email.trim()
          : null,
      ]);
    }
    if (
      body.phone !== undefined &&
      typeof body.phone === 'string' &&
      body.phone.trim()
    ) {
      entries.push(['phone', normalizeBdPhone(body.phone)]);
    }
    if (entries.length === 0) return cust;
    const row = await updateReturning(
      this.db,
      this.db.pool,
      'customers',
      id,
      entries,
    );
    return mapCustomer(row);
  }

  @RequirePermission('customer:block')
  @Patch('customers/:id/block')
  async blockCustomer(
    @Param('id') id: string,
    @Body()
    body: { isBlocked: boolean; blockReason?: string; reason?: string | null },
  ) {
    const existing = await this.db.one(
      'SELECT * FROM customers WHERE id = $1',
      [id],
    );
    if (!existing) throw new NotFoundException('Customer not found');
    if (typeof body.isBlocked !== 'boolean') {
      throw new BadRequestException('isBlocked must be a boolean');
    }
    const reason = body.blockReason ?? body.reason ?? undefined;
    const row = await this.db.one(
      `UPDATE customers SET is_blocked = $1, block_reason = $2
       WHERE id = $3 RETURNING *`,
      [
        body.isBlocked,
        body.isBlocked ? reason || 'Blocked by staff' : null,
        id,
      ],
    );
    return mapCustomer(row);
  }

  @Get('addresses')
  async listMyAddresses(@CurrentUser() user: AuthContext) {
    const custRow = await this.db.one(
      'SELECT id FROM customers WHERE user_id = $1 LIMIT 1',
      [user.userId],
    );
    if (!custRow) return [];
    const rows = await this.db.rows(
      'SELECT * FROM addresses WHERE customer_id = $1 ORDER BY is_default DESC, id',
      [custRow.id],
    );
    return rows.map(mapAddress);
  }

  @Post('addresses')
  async createAddress(@CurrentUser() user: AuthContext, @Body() body: any) {
    const cust = await this.ensureCustomerForUser(user);
    const customerId = cust.id;
    const streetAddress = String(
      body?.streetAddress ?? body?.streetLine ?? '',
    ).trim();
    if (!streetAddress) {
      throw new BadRequestException('Street address is required');
    }
    if (!body?.division || !body?.district || !body?.upazila) {
      throw new BadRequestException(
        'Division, district and upazila are required',
      );
    }
    const rawPhone =
      typeof body.phone === 'string' && body.phone.trim()
        ? body.phone
        : cust.phone;
    const id = `addr-${randomUUID().slice(0, 8)}`;

    const row = await this.db.tx(async (client) => {
      const countRes = await client.query(
        'SELECT COUNT(*)::int AS count FROM addresses WHERE customer_id = $1',
        [customerId],
      );
      const isDefault =
        Boolean(body.isDefault) || Number(countRes.rows[0].count) === 0;
      if (isDefault) {
        await client.query(
          'UPDATE addresses SET is_default = FALSE WHERE customer_id = $1',
          [customerId],
        );
      }
      const res = await client.query(
        `INSERT INTO addresses
           (id, customer_id, label, division, district, upazila, street_address, phone, is_default)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          id,
          customerId,
          body.label || 'Home',
          body.division,
          body.district,
          body.upazila,
          streetAddress,
          rawPhone ? normalizeBdPhone(rawPhone) : '',
          isDefault,
        ],
      );
      return res.rows[0];
    });
    return mapAddress(row);
  }

  @Delete('addresses/:id')
  async deleteAddress(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
  ) {
    const custRow = await this.db.one(
      'SELECT id FROM customers WHERE user_id = $1 LIMIT 1',
      [user.userId],
    );
    const row = custRow
      ? await this.db.one(
          'DELETE FROM addresses WHERE id = $1 AND customer_id = $2 RETURNING id',
          [id, custRow.id],
        )
      : undefined;
    if (!row) throw new NotFoundException('Address not found');
    return { deleted: true };
  }

  @Get('loyalty/me')
  async myLoyalty(@CurrentUser() user: AuthContext) {
    const custRow = await this.db.one(
      'SELECT id FROM customers WHERE user_id = $1 LIMIT 1',
      [user.userId],
    );
    if (!custRow) return { points: 0, entries: [] };
    const rows = await this.db.rows(
      'SELECT * FROM loyalty_ledger WHERE customer_id = $1 ORDER BY created_at, id',
      [custRow.id],
    );
    const entries = rows.map((r) => ({
      id: r.id,
      customerId: r.customer_id,
      points: Number(r.points),
      reason: r.reason,
      orderId: r.order_id ?? undefined,
      createdAt:
        r.created_at instanceof Date
          ? r.created_at.toISOString()
          : String(r.created_at),
    }));
    const points = entries.reduce((s, e) => s + e.points, 0);
    return { points, entries };
  }
}
