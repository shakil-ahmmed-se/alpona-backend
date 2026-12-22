import {
  BadRequestException,
  Body,
  Controller,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import { Public } from '../auth/auth.guard';

@Controller()
export class PaymentsController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Post('payments/initiate')
  initiate(@Body() body: { orderId: string }) {
    const order = this.db.orders.find((o) => o.id === body.orderId);
    if (!order) throw new NotFoundException('Order not found');
    const attempt = this.db.paymentAttempts.find(
      (p) => p.orderId === order.id && p.status === 'INITIATED',
    );
    if (!attempt) {
      throw new BadRequestException('No initiated payment attempt found');
    }
    attempt.status = 'PENDING_GATEWAY';
    attempt.gatewayPaymentId = `GW-${randomUUID().slice(0, 8).toUpperCase()}`;
    attempt.updatedAt = new Date().toISOString();
    return {
      paymentAttemptId: attempt.id,
      gatewayPaymentId: attempt.gatewayPaymentId,
      redirectUrl: `https://sandbox.gateway.alpona.example/pay/${attempt.gatewayPaymentId}`,
    };
  }

  @Public()
  @Post('payments/verify')
  async verify(
    @Body()
    body: {
      paymentAttemptId: string;
      trxId: string;
      amountPoisha: number;
    },
  ) {
    return this.db.withLock('inventory', () => {
      const attempt = this.db.paymentAttempts.find(
        (p) => p.id === body.paymentAttemptId,
      );
      if (!attempt) throw new NotFoundException('Payment attempt not found');

      if (attempt.status === 'PAID') {
        // Idempotent return
        return { status: 'PAID', orderId: attempt.orderId, trxId: attempt.trxId };
      }

      const duplicateTrx = this.db.paymentAttempts.find(
        (p) => p.trxId === body.trxId && p.id !== attempt.id,
      );
      if (duplicateTrx) {
        throw new BadRequestException('Duplicate transaction ID');
      }

      const order = this.db.orders.find((o) => o.id === attempt.orderId);
      if (!order) throw new NotFoundException('Order not found');

      if (body.amountPoisha !== order.grandTotalPoisha) {
        throw new BadRequestException(
          `Amount mismatch: expected ${order.grandTotalPoisha}, got ${body.amountPoisha}`,
        );
      }

      const now = new Date().toISOString();
      attempt.status = 'PAID';
      attempt.trxId = body.trxId;
      attempt.updatedAt = now;

      order.paymentStatus = 'PAID';
      order.status = 'CONFIRMED';
      order.updatedAt = now;

      const reservation = this.db.stockReservations.find(
        (r) => r.orderId === order.id && r.status === 'ACTIVE',
      );
      if (reservation) {
        for (const item of reservation.items) {
          const inv = this.db.inventory.find(
            (i) => i.variantId === item.variantId && i.outletId === order.outletId,
          );
          if (inv) {
            inv.reserved = Math.max(0, inv.reserved - item.quantity);
            inv.onHand -= item.quantity;
            inv.updatedAt = now;
            this.db.stockMovements.push({
              id: `sm-${randomUUID().slice(0, 8)}`,
              variantId: item.variantId,
              sku: item.sku,
              outletId: order.outletId,
              delta: -item.quantity,
              reason: 'ORDER_DEDUCT',
              referenceId: order.id,
              actorId: order.customerId,
              createdAt: now,
            });
          }
        }
        reservation.status = 'COMMITTED';
      }

      return { status: 'PAID', orderId: order.id, trxId: attempt.trxId };
    });
  }

  @Public()
  @Post('payments/retry')
  retry(@Body() body: { orderId: string }) {
    const order = this.db.orders.find((o) => o.id === body.orderId);
    if (!order) throw new NotFoundException('Order not found');
    if (order.paymentStatus === 'PAID') {
      throw new BadRequestException('Order is already paid');
    }
    const now = new Date().toISOString();
    const attempt = {
      id: `pay-${randomUUID().slice(0, 8)}`,
      orderId: order.id,
      method: order.paymentMethod,
      amountPoisha: order.grandTotalPoisha,
      status: 'INITIATED' as const,
      createdAt: now,
      updatedAt: now,
    };
    this.db.paymentAttempts.push(attempt);
    return attempt;
  }

  @Public()
  @Post('webhooks/bkash')
  bkashWebhook(@Body() body: any) {
    return { received: true, provider: 'bkash', paymentID: body?.paymentID };
  }

  @Public()
  @Post('webhooks/sslcommerz')
  sslcommerzWebhook(@Body() body: any) {
    return { received: true, provider: 'sslcommerz', val_id: body?.val_id };
  }

  @Public()
  @Post('webhooks/courier/:partner')
  courierWebhook(@Param('partner') partner: string, @Body() body: any) {
    return { received: true, partner, trackingId: body?.trackingId };
  }
}
