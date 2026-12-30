import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import { calculateOrderLoyaltyPoints } from './loyalty.util';

export interface LoyaltyOrderInput {
  id: string;
  customerId?: string;
  grandTotalPoisha: number;
  orderNumber?: string;
}

@Injectable()
export class LoyaltyService {
  private readonly logger = new Logger(LoyaltyService.name);

  constructor(private readonly db: DatabaseService) {}

  /**
   * Credits loyalty points once per paid order. Returns `{ awarded: false }`
   * when points were already credited, the order value is below the threshold
   * or the customer cannot be resolved. Never throws.
   */
  async awardForPaidOrder(
    order: LoyaltyOrderInput,
  ): Promise<{ awarded: boolean; points: number }> {
    const points = calculateOrderLoyaltyPoints(order.grandTotalPoisha);
    if (!order.customerId || points <= 0) {
      return { awarded: false, points: 0 };
    }
    try {
      const customer = await this.db.one(
        'SELECT id FROM customers WHERE id = $1 LIMIT 1',
        [order.customerId],
      );
      if (!customer) return { awarded: false, points: 0 };

      const existing = await this.db.one(
        `SELECT id FROM loyalty_ledger
         WHERE order_id = $1 AND reason = 'ORDER_PAID'
         LIMIT 1`,
        [order.id],
      );
      if (existing) return { awarded: false, points: 0 };

      await this.db.query(
        `INSERT INTO loyalty_ledger (id, customer_id, points, reason, order_id, created_at)
         VALUES ($1, $2, $3, 'ORDER_PAID', $4, $5)
         ON CONFLICT (order_id, reason) WHERE order_id IS NOT NULL DO NOTHING`,
        [
          `loy-${randomUUID().slice(0, 8)}`,
          order.customerId,
          points,
          order.id,
          new Date().toISOString(),
        ],
      );
      return { awarded: true, points };
    } catch (err) {
      this.logger.warn(
        `Loyalty award skipped for order ${order.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { awarded: false, points: 0 };
    }
  }

  /**
   * Reverses previously credited points after a full refund. Idempotent: only
   * one ORDER_REFUNDED entry is written per order and only if points existed.
   */
  async reverseForRefundedOrder(order: LoyaltyOrderInput): Promise<boolean> {
    try {
      const awarded = await this.db.one(
        `SELECT points FROM loyalty_ledger
         WHERE order_id = $1 AND reason = 'ORDER_PAID'
         LIMIT 1`,
        [order.id],
      );
      if (!awarded) return false;
      const existing = await this.db.one(
        `SELECT id FROM loyalty_ledger
         WHERE order_id = $1 AND reason = 'ORDER_REFUNDED'
         LIMIT 1`,
        [order.id],
      );
      if (existing) return false;
      const points = -Math.abs(Number(awarded.points) || 0);
      if (points === 0) return false;
      await this.db.query(
        `INSERT INTO loyalty_ledger (id, customer_id, points, reason, order_id, created_at)
         VALUES ($1, $2, $3, 'ORDER_REFUNDED', $4, $5)
         ON CONFLICT (order_id, reason) WHERE order_id IS NOT NULL DO NOTHING`,
        [
          `loy-${randomUUID().slice(0, 8)}`,
          order.customerId,
          points,
          order.id,
          new Date().toISOString(),
        ],
      );
      return true;
    } catch (err) {
      this.logger.warn(
        `Loyalty reversal skipped for order ${order.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }
}
