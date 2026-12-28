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
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import {
  InventoryRecord,
  StockTransfer,
  StockTransferItemRecord,
  TransferStatus,
} from '../../db/database.types';
import {
  mapInventory,
  mapMovement,
  mapTransfer,
  mapVariant,
} from '../../db/mappers';
import { insertReturning } from '../../db/sql.util';
import { CurrentUser, RequirePermission } from '../auth/auth.guard';
import {
  type AuthContext,
  assertOutletAccess,
  hasPermission,
  outletScopeIds,
} from '../auth/auth.types';

/**
 * Resolves the outlet filter for inventory read endpoints. A specific outlet
 * must be within the caller's scope; `ALL` is only honoured for roles holding
 * `inventory:read:all`, otherwise the caller stays scoped to its outlets.
 */
function resolveReadScope(
  user: AuthContext,
  outletId?: string,
): string[] | undefined {
  if (outletId === 'ALL') {
    return hasPermission(user, 'inventory:read:all')
      ? undefined
      : user.outletIds;
  }
  if (outletId) {
    assertOutletAccess(user, outletId);
    return [outletId];
  }
  return hasPermission(user, 'inventory:read:all') ? undefined : user.outletIds;
}

type TransferItemInput = {
  variantId?: string;
  sku?: string;
  qty?: number;
  quantity?: number;
};

const ALLOWED_TRANSFER_TRANSITIONS: Record<TransferStatus, TransferStatus[]> = {
  REQUESTED: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['IN_TRANSIT', 'CANCELLED'],
  IN_TRANSIT: ['RECEIVED', 'CANCELLED'],
  RECEIVED: [],
  REJECTED: [],
  CANCELLED: [],
};

@Controller('inventory')
export class InventoryController {
  constructor(private readonly db: DatabaseService) {}

  @RequirePermission('inventory:read:outlet')
  @Get()
  async listInventory(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    const scope = resolveReadScope(user, outletId);
    const rows = await this.db.rows(
      'SELECT * FROM inventory WHERE ($1::text[] IS NULL OR outlet_id = ANY($1::text[])) ORDER BY outlet_id, sku',
      [scope ?? null],
    );
    return rows.map(mapInventory);
  }

  @RequirePermission('inventory:read:outlet')
  @Get('low-stock')
  async listLowStock(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
    @Query('threshold') thresholdRaw?: string,
  ) {
    const scope = resolveReadScope(user, outletId);
    const threshold = Math.max(
      0,
      Math.min(1000, Number(thresholdRaw ?? 3) || 3),
    );
    const rows = await this.db.rows(
      `SELECT * FROM inventory
       WHERE ($1::text[] IS NULL OR outlet_id = ANY($1::text[]))
         AND (on_hand - reserved) <= $2
       ORDER BY (on_hand - reserved) ASC, outlet_id, sku`,
      [scope ?? null, threshold],
    );
    return rows.map((row) => ({
      ...mapInventory(row),
      available: Number(row.on_hand) - Number(row.reserved),
      threshold,
    }));
  }

  @RequirePermission('inventory:read:outlet')
  @Get('movements')
  async listMovements(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    const scope = resolveReadScope(user, outletId);
    const rows = await this.db.rows(
      `SELECT * FROM stock_movements
       WHERE ($1::text[] IS NULL OR outlet_id = ANY($1::text[]))
       ORDER BY created_at DESC, id DESC`,
      [scope ?? null],
    );
    return rows.map(mapMovement);
  }

  @RequirePermission('inventory:adjust')
  @Post('adjust')
  async adjustStock(
    @CurrentUser() user: AuthContext,
    @Body()
    body: {
      outletId: string;
      variantId?: string;
      sku?: string;
      delta: number;
      reason?: string;
      note?: string;
    },
  ) {
    if (!body?.outletId) {
      throw new BadRequestException('outletId is required');
    }
    assertOutletAccess(user, body.outletId);
    const delta = Number(body.delta);
    if (!Number.isInteger(delta) || delta === 0) {
      throw new BadRequestException('delta must be a non-zero integer');
    }
    const sku = body.sku?.trim();
    const variantId = body.variantId?.trim();
    if (!sku && !variantId) {
      throw new BadRequestException('Either variantId or sku is required');
    }

    return this.db.withInventoryLock(async (client) => {
      const res = await client.query(
        `SELECT * FROM inventory
         WHERE outlet_id = $1
           AND (($2::text IS NOT NULL AND variant_id = $2)
                OR ($3::text IS NOT NULL AND sku = $3))
         FOR UPDATE`,
        [body.outletId, variantId || null, sku || null],
      );
      if (!res.rows[0])
        throw new NotFoundException('Inventory record not found');
      const inv = mapInventory(res.rows[0]);
      if (inv.onHand + delta < inv.reserved) {
        throw new BadRequestException(
          `Cannot reduce onHand below reserved (onHand=${inv.onHand}, reserved=${inv.reserved}, delta=${delta})`,
        );
      }
      const now = new Date().toISOString();
      const beforeOnHand = inv.onHand;
      const afterOnHand = beforeOnHand + delta;
      await client.query(
        'UPDATE inventory SET on_hand = $1, updated_at = $2 WHERE id = $3',
        [afterOnHand, now, inv.id],
      );
      const reference =
        body.note?.trim() || body.reason?.trim() || 'manual-adjustment';
      await insertReturning(this.db, client, 'stock_movements', [
        ['id', `sm-${randomUUID().slice(0, 8)}`],
        ['variant_id', inv.variantId],
        ['sku', inv.sku],
        ['outlet_id', inv.outletId],
        ['before_on_hand', beforeOnHand],
        ['delta', delta],
        ['after_on_hand', afterOnHand],
        ['reason', 'ADJUSTMENT'],
        ['reference_type', 'adjustment'],
        ['reference_id', reference],
        ['actor_id', user.userId],
        ['created_at', now],
      ]);
      inv.onHand = afterOnHand;
      inv.updatedAt = now;
      return inv;
    });
  }

  @RequirePermission('inventory:read:outlet')
  @Get('transfers')
  async listTransfers(@CurrentUser() user: AuthContext) {
    const scope = outletScopeIds(user);
    const rows = scope
      ? await this.db.rows(
          `SELECT * FROM stock_transfers
           WHERE from_outlet_id = ANY($1::text[]) OR to_outlet_id = ANY($1::text[])
           ORDER BY created_at DESC, id DESC`,
          [scope],
        )
      : await this.db.rows(
          'SELECT * FROM stock_transfers ORDER BY created_at DESC, id DESC',
        );
    return rows.map(mapTransfer);
  }

  @RequirePermission('inventory:transfer:request')
  @Post('transfers')
  async createTransfer(
    @CurrentUser() user: AuthContext,
    @Body()
    body: {
      fromOutletId: string;
      toOutletId: string;
      items?: TransferItemInput[];
      sku?: string;
      quantity?: number;
      notes?: string;
    },
  ) {
    if (!body?.fromOutletId || !body?.toOutletId) {
      throw new BadRequestException('fromOutletId and toOutletId are required');
    }
    if (body.fromOutletId === body.toOutletId) {
      throw new BadRequestException(
        'Source and destination outlets must differ',
      );
    }
    assertOutletAccess(user, body.fromOutletId);

    const rawItems: TransferItemInput[] =
      Array.isArray(body.items) && body.items.length > 0
        ? body.items
        : body.sku
          ? [{ sku: body.sku, quantity: body.quantity }]
          : [];
    if (rawItems.length === 0) {
      throw new BadRequestException('At least one transfer item is required');
    }

    const items: StockTransferItemRecord[] = rawItems.map((item) => {
      const qty = Number(item.qty ?? item.quantity);
      if (!Number.isInteger(qty) || qty <= 0 || qty > 1000) {
        throw new BadRequestException(
          'Transfer quantity must be a positive integer',
        );
      }
      return {
        variantId: item.variantId ?? '',
        sku: item.sku ?? '',
        quantity: qty,
      };
    });

    const merged = new Map<string, StockTransferItemRecord>();
    for (const rawItem of rawItems) {
      const qty = Number(rawItem.qty ?? rawItem.quantity);
      const variantRow = rawItem.variantId
        ? await this.db.one('SELECT * FROM product_variants WHERE id = $1', [
            rawItem.variantId,
          ])
        : rawItem.sku
          ? await this.db.one('SELECT * FROM product_variants WHERE sku = $1', [
              rawItem.sku,
            ])
          : undefined;
      if (!variantRow) {
        throw new NotFoundException(
          `Variant not found for item ${rawItem.sku ?? rawItem.variantId ?? ''}`,
        );
      }
      const variant = mapVariant(variantRow);
      const sourceInvRow = await this.db.one(
        'SELECT * FROM inventory WHERE outlet_id = $1 AND variant_id = $2',
        [body.fromOutletId, variant.id],
      );
      const sourceInv = sourceInvRow ? mapInventory(sourceInvRow) : undefined;
      const available = sourceInv
        ? Math.max(0, sourceInv.onHand - sourceInv.reserved)
        : 0;
      if (available < qty) {
        throw new BadRequestException(
          `Insufficient stock for SKU ${variant.sku} at source outlet (available ${available}, requested ${qty})`,
        );
      }
      const existing = merged.get(variant.id);
      if (existing) {
        existing.quantity += qty;
      } else {
        merged.set(variant.id, {
          variantId: variant.id,
          sku: variant.sku,
          quantity: qty,
        });
      }
    }
    const mergedItems = [...merged.values()];

    const now = new Date().toISOString();
    const row = await this.db.one(
      `INSERT INTO stock_transfers
         (id, transfer_number, from_outlet_id, to_outlet_id, items, sku, quantity,
          status, requested_by, notes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, 'REQUESTED', $8, $9, $10, $10)
       RETURNING *`,
      [
        `trf-${randomUUID().slice(0, 8)}`,
        `TRF-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`,
        body.fromOutletId,
        body.toOutletId,
        JSON.stringify(mergedItems),
        mergedItems[0].sku,
        mergedItems[0].quantity,
        user.userId,
        body.notes ?? null,
        now,
      ],
    );
    return mapTransfer(row);
  }

  @RequirePermission('inventory:transfer:approve')
  @Patch('transfers/:id/transition')
  async transitionTransfer(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { status: TransferStatus },
  ) {
    return this.db.withInventoryLock(async (client) => {
      const transferRes = await client.query(
        'SELECT * FROM stock_transfers WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!transferRes.rows[0])
        throw new NotFoundException('Transfer not found');
      const transfer: StockTransfer = mapTransfer(transferRes.rows[0]);
      if (user.role !== 'admin') {
        if (!user.outletIds.includes(transfer.fromOutletId)) {
          assertOutletAccess(user, transfer.fromOutletId);
        }
      }
      const nextStatus = String(
        body?.status ?? '',
      ).toUpperCase() as TransferStatus;
      const allowed = ALLOWED_TRANSFER_TRANSITIONS[transfer.status] ?? [];
      if (!allowed.includes(nextStatus)) {
        throw new BadRequestException(
          `Cannot transition transfer from ${transfer.status} to ${nextStatus}`,
        );
      }

      const now = new Date().toISOString();
      let items: StockTransferItemRecord[] =
        Array.isArray(transfer.items) && transfer.items.length > 0
          ? transfer.items
          : [];
      if (items.length === 0 && transfer.sku && transfer.quantity) {
        const variantRow = await client.query(
          'SELECT * FROM product_variants WHERE sku = $1',
          [transfer.sku],
        );
        items = [
          {
            variantId: variantRow.rows[0]?.id ?? transfer.sku,
            sku: transfer.sku,
            quantity: transfer.quantity,
          },
        ];
      }

      let approvedBy = transfer.approvedBy;
      let receivedBy = transfer.receivedBy;

      if (nextStatus === 'APPROVED') {
        approvedBy = user.userId;
      }

      if (nextStatus === 'RECEIVED') {
        // Validate every line before mutating anything.
        const resolved: Array<{
          item: StockTransferItemRecord;
          fromInv: InventoryRecord;
        }> = [];
        for (const item of items) {
          const fromRes = await client.query(
            `SELECT * FROM inventory
             WHERE outlet_id = $1 AND (variant_id = $2 OR sku = $3)
             LIMIT 1
             FOR UPDATE`,
            [transfer.fromOutletId, item.variantId, item.sku],
          );
          const fromInv = fromRes.rows[0]
            ? mapInventory(fromRes.rows[0])
            : undefined;
          if (!fromInv || fromInv.onHand - fromInv.reserved < item.quantity) {
            throw new BadRequestException(
              `Insufficient stock in source outlet for SKU ${item.sku}`,
            );
          }
          resolved.push({ item, fromInv });
        }

        for (const { item, fromInv } of resolved) {
          const fromBefore = fromInv.onHand;
          const fromAfter = fromBefore - item.quantity;
          await client.query(
            'UPDATE inventory SET on_hand = $1, updated_at = $2 WHERE id = $3',
            [fromAfter, now, fromInv.id],
          );
          await insertReturning(this.db, client, 'stock_movements', [
            ['id', `sm-${randomUUID().slice(0, 8)}`],
            ['variant_id', fromInv.variantId],
            ['sku', fromInv.sku],
            ['outlet_id', transfer.fromOutletId],
            ['before_on_hand', fromBefore],
            ['delta', -item.quantity],
            ['after_on_hand', fromAfter],
            ['reason', 'TRANSFER_OUT'],
            ['reference_type', 'transfer'],
            ['reference_id', transfer.id],
            ['actor_id', user.userId],
            ['created_at', now],
          ]);

          const toRes = await client.query(
            `SELECT * FROM inventory
             WHERE outlet_id = $1 AND variant_id = $2
             FOR UPDATE`,
            [transfer.toOutletId, fromInv.variantId],
          );
          let toInv: InventoryRecord;
          if (toRes.rows[0]) {
            toInv = mapInventory(toRes.rows[0]);
          } else {
            const created: InventoryRecord = {
              id: `inv-${randomUUID().slice(0, 8)}`,
              variantId: fromInv.variantId,
              sku: fromInv.sku,
              outletId: transfer.toOutletId,
              onHand: 0,
              reserved: 0,
              updatedAt: now,
            };
            await insertReturning(this.db, client, 'inventory', [
              ['id', created.id],
              ['variant_id', created.variantId],
              ['sku', created.sku],
              ['outlet_id', created.outletId],
              ['on_hand', 0],
              ['reserved', 0],
              ['updated_at', now],
            ]);
            toInv = created;
          }
          const toBefore = toInv.onHand;
          const toAfter = toBefore + item.quantity;
          await client.query(
            'UPDATE inventory SET on_hand = $1, updated_at = $2 WHERE id = $3',
            [toAfter, now, toInv.id],
          );
          await insertReturning(this.db, client, 'stock_movements', [
            ['id', `sm-${randomUUID().slice(0, 8)}`],
            ['variant_id', fromInv.variantId],
            ['sku', fromInv.sku],
            ['outlet_id', transfer.toOutletId],
            ['before_on_hand', toBefore],
            ['delta', item.quantity],
            ['after_on_hand', toAfter],
            ['reason', 'TRANSFER_IN'],
            ['reference_type', 'transfer'],
            ['reference_id', transfer.id],
            ['actor_id', user.userId],
            ['created_at', now],
          ]);
        }
        receivedBy = user.userId;
      }

      const updatedRes = await client.query(
        `UPDATE stock_transfers
         SET status = $1, approved_by = $2, received_by = $3, updated_at = $4
         WHERE id = $5
         RETURNING *`,
        [nextStatus, approvedBy ?? null, receivedBy ?? null, now, transfer.id],
      );
      return mapTransfer(updatedRes.rows[0]);
    });
  }
}
