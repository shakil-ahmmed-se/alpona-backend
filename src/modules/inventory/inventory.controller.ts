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
import { TransferStatus } from '../../db/database.types';
import { CurrentUser, RequirePermission } from '../auth/auth.guard';
import {
  type AuthContext,
  assertOutletAccess,
  scopeByOutlets,
} from '../auth/auth.types';

@Controller('inventory')
export class InventoryController {
  constructor(private readonly db: DatabaseService) {}

  @RequirePermission('inventory:read')
  @Get()
  listInventory(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    let rows = scopeByOutlets(user, this.db.inventory);
    if (outletId && outletId !== 'ALL') {
      assertOutletAccess(user, outletId);
      rows = rows.filter((r) => r.outletId === outletId);
    }
    return rows;
  }

  @RequirePermission('inventory:read')
  @Get('movements')
  listMovements(@CurrentUser() user: AuthContext) {
    return scopeByOutlets(user, this.db.stockMovements);
  }

  @RequirePermission('inventory:adjust')
  @Post('adjust')
  async adjustStock(
    @CurrentUser() user: AuthContext,
    @Body() body: { outletId: string; sku: string; delta: number; reason?: string },
  ) {
    assertOutletAccess(user, body.outletId);
    return this.db.withLock('inventory', () => {
      const inv = this.db.inventory.find(
        (i) => i.outletId === body.outletId && i.sku === body.sku,
      );
      if (!inv) throw new NotFoundException('Inventory record not found');
      if (inv.onHand + body.delta < inv.reserved) {
        throw new BadRequestException('Cannot reduce onHand below reserved');
      }
      const now = new Date().toISOString();
      inv.onHand += body.delta;
      inv.updatedAt = now;
      this.db.stockMovements.push({
        id: `sm-${randomUUID().slice(0, 8)}`,
        variantId: inv.variantId,
        sku: inv.sku,
        outletId: inv.outletId,
        delta: body.delta,
        reason: 'ADJUSTMENT',
        referenceId: body.reason || 'manual-adjustment',
        actorId: user.userId,
        createdAt: now,
      });
      return inv;
    });
  }

  @RequirePermission('inventory:read')
  @Get('transfers')
  listTransfers(@CurrentUser() user: AuthContext) {
    if (user.role === 'admin') return this.db.stockTransfers;
    return this.db.stockTransfers.filter(
      (t) =>
        user.outletIds.includes(t.fromOutletId) ||
        user.outletIds.includes(t.toOutletId),
    );
  }

  @RequirePermission('inventory:transfer')
  @Post('transfers')
  createTransfer(
    @CurrentUser() user: AuthContext,
    @Body()
    body: {
      fromOutletId: string;
      toOutletId: string;
      sku: string;
      quantity: number;
      notes?: string;
    },
  ) {
    assertOutletAccess(user, body.fromOutletId);
    if (body.quantity <= 0) {
      throw new BadRequestException('Quantity must be positive');
    }
    const now = new Date().toISOString();
    const transfer = {
      id: `trf-${randomUUID().slice(0, 8)}`,
      fromOutletId: body.fromOutletId,
      toOutletId: body.toOutletId,
      sku: body.sku,
      quantity: body.quantity,
      status: 'REQUESTED' as TransferStatus,
      requestedBy: user.userId,
      notes: body.notes,
      createdAt: now,
      updatedAt: now,
    };
    this.db.stockTransfers.push(transfer);
    return transfer;
  }

  @RequirePermission('inventory:transfer')
  @Patch('transfers/:id/transition')
  async transitionTransfer(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { status: TransferStatus },
  ) {
    return this.db.withLock('inventory', () => {
      const transfer = this.db.stockTransfers.find((t) => t.id === id);
      if (!transfer) throw new NotFoundException('Transfer not found');
      const now = new Date().toISOString();

      if (body.status === 'RECEIVED' && transfer.status !== 'RECEIVED') {
        const fromInv = this.db.inventory.find(
          (i) => i.outletId === transfer.fromOutletId && i.sku === transfer.sku,
        );
        if (!fromInv || fromInv.onHand - fromInv.reserved < transfer.quantity) {
          throw new BadRequestException('Insufficient stock in source outlet');
        }
        fromInv.onHand -= transfer.quantity;
        fromInv.updatedAt = now;

        let toInv = this.db.inventory.find(
          (i) => i.outletId === transfer.toOutletId && i.sku === transfer.sku,
        );
        if (!toInv) {
          toInv = {
            id: `inv-${randomUUID().slice(0, 8)}`,
            variantId: fromInv.variantId,
            sku: transfer.sku,
            outletId: transfer.toOutletId,
            onHand: 0,
            reserved: 0,
            updatedAt: now,
          };
          this.db.inventory.push(toInv);
        }
        toInv.onHand += transfer.quantity;
        toInv.updatedAt = now;
      }

      transfer.status = body.status;
      transfer.updatedAt = now;
      return transfer;
    });
  }
}
