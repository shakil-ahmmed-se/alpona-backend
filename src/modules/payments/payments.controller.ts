import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { DatabaseService, Executor } from '../../db/database.service';
import {
  Order,
  OrderItem,
  PaymentAttempt,
  PaymentMethod,
  StockReservation,
} from '../../db/database.types';
import {
  mapOrder,
  mapOrderItem,
  mapPaymentAttempt,
  mapReservation,
} from '../../db/mappers';
import { insertReturning } from '../../db/sql.util';
import { signPaymentResultToken } from '../../common/utils/payment-result-token.util';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import { LoyaltyService } from '../notifications/loyalty.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SslCommerzService } from './sslcommerz.service';
import {
  InitiatePaymentDto,
  RetryPaymentDto,
  VerifyPaymentDto,
} from './dto/payment.dto';

const SIMULATED_FAILURES = new Set([
  'insufficient_balance',
  'wrong_pin',
  'timeout',
  'user_cancelled',
  'network_error',
]);
const ALLOWED_PAYMENT_METHODS: PaymentMethod[] = ['BKASH', 'SSLCOMMERZ', 'COD'];

@Controller()
export class PaymentsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly sslCommerz: SslCommerzService,
    private readonly notifications: NotificationsService,
    private readonly loyalty: LoyaltyService,
  ) {}

  @RequirePermission('settings:payments:manage')
  @Get('payments/reconciliation')
  async reconciliation(
    @CurrentUser() _user: AuthContext,
    @Query('status') status?: string,
    @Query('limit') limitRaw?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const allowed = new Set([
      'INITIATED',
      'PENDING_GATEWAY',
      'PAID',
      'FAILED',
      'CANCELLED',
      'EXPIRED',
    ]);
    const normalized = status?.toUpperCase();
    const limit = Math.max(1, Math.min(200, Number(limitRaw ?? 50) || 50));
    const rows = await this.db.rows(
      `SELECT p.id, p.order_id, p.method, p.status, p.amount_poisha,
              p.gateway_payment_id, p.trx_id, p.failure_reason,
              p.created_at, p.updated_at, o.order_number, o.payment_status,
              o.status AS order_status
       FROM payment_attempts p
       JOIN orders o ON o.id = p.order_id
       WHERE ($1::text IS NULL OR p.status = $1)
         AND ($3::timestamptz IS NULL OR p.updated_at >= $3::timestamptz)
         AND ($4::date IS NULL OR p.updated_at < ($4::date + INTERVAL '1 day'))
       ORDER BY p.updated_at DESC, p.id DESC
       LIMIT $2`,
      [
        normalized && allowed.has(normalized) ? normalized : null,
        limit,
        from || null,
        to || null,
      ],
    );
    return rows.map((row) => ({
      id: row.id,
      orderId: row.order_id,
      orderNumber: row.order_number,
      method: row.method,
      status: row.status,
      paymentStatus: row.payment_status,
      orderStatus: row.order_status,
      amountPoisha: Number(row.amount_poisha),
      gatewayPaymentId: row.gateway_payment_id,
      trxId: row.trx_id,
      failureReason: row.failure_reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  private async withItems(order: Order, executor: Executor = this.db.pool) {
    const rows = await this.db.rows(
      'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id',
      [order.id],
      executor,
    );
    const items: OrderItem[] = rows.map(mapOrderItem);
    return { ...order, items };
  }

  private assertSimulationAllowed() {
    const isProd = process.env.NODE_ENV === 'production';
    const simulationExplicitlyEnabled =
      process.env.PAYMENTS_SIMULATION_ENABLED === 'true';
    if (isProd && !simulationExplicitlyEnabled) {
      throw new ServiceUnavailableException(
        'Payment gateway verification is not configured on this server',
      );
    }
  }

  @Public()
  @Post('payments/initiate')
  async initiate(@Body() body: InitiatePaymentDto) {
    const orderRow = await this.db.one('SELECT * FROM orders WHERE id = $1', [
      body.orderId,
    ]);
    if (!orderRow) throw new NotFoundException('Order not found');
    const order = mapOrder(orderRow);
    if (order.status === 'CANCELLED') {
      throw new BadRequestException(
        'Cannot initiate payment for a cancelled order',
      );
    }
    const attemptRow = await this.db.one(
      `SELECT * FROM payment_attempts
       WHERE order_id = $1 AND status IN ('INITIATED', 'FAILED', 'CANCELLED')
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [order.id],
    );
    if (!attemptRow) {
      throw new BadRequestException('No initiated payment attempt found');
    }
    const attempt = mapPaymentAttempt(attemptRow);
    if (attempt.method === 'SSLCOMMERZ') {
      const orderItems = await this.db.rows<{ product_name_en: string }>(
        'SELECT product_name_en FROM order_items WHERE order_id = $1 ORDER BY id',
        [order.id],
      );
      const address = (order.shippingAddress ?? {}) as Record<string, string>;
      const gateway = await this.sslCommerz.initiate({
        tranId: attempt.id,
        amount: order.grandTotalPoisha / 100,
        currency: 'BDT',
        productName:
          orderItems
            .map((item) => item.product_name_en)
            .join(', ')
            .slice(0, 255) || 'Alpona fashion order',
        customerName: address.name || 'Alpona Customer',
        customerPhone: address.phone || '01711111111',
        customerAddress: address?.streetAddress || 'Bangladesh',
        customerCity: address?.district || 'Dhaka',
      });
      await this.db.query(
        `UPDATE payment_attempts SET status = 'PENDING_GATEWAY', gateway_payment_id = $1, raw_response = $2::jsonb, updated_at = $3 WHERE id = $4`,
        [
          gateway.sessionKey || attempt.id,
          JSON.stringify(gateway),
          new Date().toISOString(),
          attempt.id,
        ],
      );
      return {
        paymentAttemptId: attempt.id,
        gatewayPaymentId: gateway.sessionKey || attempt.id,
        redirectUrl: gateway.gatewayUrl,
      };
    }
    const gatewayPaymentId =
      attempt.gatewayPaymentId ??
      `GW-${randomUUID().slice(0, 8).toUpperCase()}`;
    await this.db.query(
      `UPDATE payment_attempts
       SET status = 'PENDING_GATEWAY', gateway_payment_id = $1, updated_at = $2
       WHERE id = $3`,
      [gatewayPaymentId, new Date().toISOString(), attempt.id],
    );
    return {
      paymentAttemptId: attempt.id,
      gatewayPaymentId,
      redirectUrl: `https://sandbox.gateway.alpona.example/pay/${gatewayPaymentId}`,
    };
  }

  @Public()
  @Post('payments/verify')
  async verify(@Body() body: VerifyPaymentDto) {
    this.assertSimulationAllowed();

    let paidOrderForHooks: Order | null = null;
    const result = await this.db.withInventoryLock(async (client) => {
      const attemptRes = await client.query(
        'SELECT * FROM payment_attempts WHERE id = $1 FOR UPDATE',
        [body.paymentAttemptId],
      );
      if (!attemptRes.rows[0])
        throw new NotFoundException('Payment attempt not found');
      const attempt = mapPaymentAttempt(attemptRes.rows[0]);
      if (body.orderId && attempt.orderId !== body.orderId) {
        throw new BadRequestException(
          'Payment attempt does not belong to this order',
        );
      }

      const orderRes = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [attempt.orderId],
      );
      if (!orderRes.rows[0]) throw new NotFoundException('Order not found');
      const order = mapOrder(orderRes.rows[0]);

      if (attempt.status === 'PAID' && order.paymentStatus === 'PAID') {
        // Idempotent return
        return {
          status: 'PAID',
          orderId: attempt.orderId,
          trxId: attempt.trxId,
          order: await this.withItems(order, client),
          attempt,
          paymentAttempt: attempt,
        };
      }
      if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
        throw new BadRequestException(
          `Cannot verify payment for order in status ${order.status}`,
        );
      }
      if (attempt.amountPoisha !== order.grandTotalPoisha) {
        throw new BadRequestException(
          `Payment attempt amount (${attempt.amountPoisha}) does not match order total (${order.grandTotalPoisha})`,
        );
      }
      if (
        typeof body.amountPoisha === 'number' &&
        body.amountPoisha !== order.grandTotalPoisha
      ) {
        throw new BadRequestException(
          `Amount mismatch: expected ${order.grandTotalPoisha}, got ${body.amountPoisha}`,
        );
      }

      const outcome = body.outcome ?? 'success';
      const now = new Date().toISOString();

      if (SIMULATED_FAILURES.has(outcome)) {
        await client.query(
          `UPDATE payment_attempts
           SET status = 'FAILED', failure_reason = $1, updated_at = $2
           WHERE id = $3`,
          [outcome, now, attempt.id],
        );
        const updatedRow = await client.query(
          'SELECT * FROM payment_attempts WHERE id = $1',
          [attempt.id],
        );
        const failed = mapPaymentAttempt(updatedRow.rows[0]);
        order.updatedAt = now;
        return {
          status: 'FAILED',
          reason: outcome,
          orderId: order.id,
          trxId: null,
          order: await this.withItems(order, client),
          attempt: failed,
          paymentAttempt: failed,
        };
      }
      if (outcome !== 'success') {
        throw new BadRequestException(
          `Unsupported simulated outcome: ${outcome}`,
        );
      }

      const trxId =
        (body.trxId ?? '').trim() ||
        `TRX-${randomUUID().slice(0, 12).toUpperCase()}`;
      const duplicateTrx = await client.query(
        'SELECT id FROM payment_attempts WHERE trx_id = $1 AND id <> $2 LIMIT 1',
        [trxId, attempt.id],
      );
      if (duplicateTrx.rows[0]) {
        throw new BadRequestException('Duplicate transaction ID');
      }

      const reservationRes = await client.query(
        `SELECT * FROM stock_reservations
         WHERE order_id = $1 AND status = 'ACTIVE'
         ORDER BY id
         LIMIT 1
         FOR UPDATE`,
        [order.id],
      );
      const reservation: StockReservation | undefined = reservationRes.rows[0]
        ? mapReservation(reservationRes.rows[0])
        : undefined;

      if (reservation) {
        for (const item of reservation.items) {
          const invRes = await client.query(
            `SELECT * FROM inventory
             WHERE variant_id = $1 AND outlet_id = $2
             FOR UPDATE`,
            [item.variantId, order.outletId],
          );
          const inv = invRes.rows[0];
          if (!inv || Number(inv.on_hand) < item.quantity) {
            throw new BadRequestException(
              `Insufficient stock to confirm order for SKU ${item.sku}`,
            );
          }
          const beforeOnHand = Number(inv.on_hand);
          const afterOnHand = beforeOnHand - item.quantity;
          const nextReserved = Math.max(
            0,
            Number(inv.reserved) - item.quantity,
          );
          await client.query(
            `UPDATE inventory
             SET on_hand = $1, reserved = $2, updated_at = $3
             WHERE id = $4`,
            [afterOnHand, nextReserved, now, inv.id],
          );
          await insertReturning(this.db, client, 'stock_movements', [
            ['id', `sm-${randomUUID().slice(0, 8)}`],
            ['variant_id', item.variantId],
            ['sku', item.sku],
            ['outlet_id', order.outletId],
            ['before_on_hand', beforeOnHand],
            ['delta', -item.quantity],
            ['after_on_hand', afterOnHand],
            ['reason', 'ORDER_DEDUCT'],
            ['reference_type', 'order'],
            ['reference_id', order.id],
            ['actor_id', order.createdBy],
            ['created_at', now],
          ]);
        }
        await client.query(
          "UPDATE stock_reservations SET status = 'COMMITTED' WHERE id = $1",
          [reservation.id],
        );
      } else {
        // No active reservation (e.g. earlier attempt expired/released): deduct
        // directly after confirming stock is still available.
        const itemsRes = await client.query(
          'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id',
          [order.id],
        );
        const items = itemsRes.rows.map(mapOrderItem);
        for (const item of items) {
          const invRes = await client.query(
            `SELECT * FROM inventory
             WHERE variant_id = $1 AND outlet_id = $2
             FOR UPDATE`,
            [item.variantId, order.outletId],
          );
          const inv = invRes.rows[0];
          if (
            !inv ||
            Number(inv.on_hand) - Number(inv.reserved) < item.quantity
          ) {
            throw new BadRequestException(
              `Insufficient stock to confirm order for SKU ${item.sku}`,
            );
          }
          const beforeOnHand = Number(inv.on_hand);
          const afterOnHand = beforeOnHand - item.quantity;
          await client.query(
            'UPDATE inventory SET on_hand = $1, updated_at = $2 WHERE id = $3',
            [afterOnHand, now, inv.id],
          );
          await insertReturning(this.db, client, 'stock_movements', [
            ['id', `sm-${randomUUID().slice(0, 8)}`],
            ['variant_id', item.variantId],
            ['sku', item.sku],
            ['outlet_id', order.outletId],
            ['before_on_hand', beforeOnHand],
            ['delta', -item.quantity],
            ['after_on_hand', afterOnHand],
            ['reason', 'ORDER_DEDUCT'],
            ['reference_type', 'order'],
            ['reference_id', order.id],
            ['actor_id', order.createdBy],
            ['created_at', now],
          ]);
        }
      }

      const gatewayPaymentId =
        attempt.gatewayPaymentId ??
        `GW-${randomUUID().slice(0, 8).toUpperCase()}`;
      const attemptUpdate = await client.query(
        `UPDATE payment_attempts
         SET status = 'PAID', trx_id = $1, failure_reason = NULL,
             gateway_payment_id = $2, updated_at = $3
         WHERE id = $4
         RETURNING *`,
        [trxId, gatewayPaymentId, now, attempt.id],
      );
      const paidAttempt = mapPaymentAttempt(attemptUpdate.rows[0]);

      await client.query(
        `UPDATE orders
         SET payment_status = 'PAID', status = 'CONFIRMED',
             reservation_expires_at = NULL, updated_at = $1
         WHERE id = $2`,
        [now, order.id],
      );
      order.paymentStatus = 'PAID';
      order.status = 'CONFIRMED';
      order.reservationExpiresAt = undefined;
      order.updatedAt = now;

      const fullOrder = await this.withItems(order, client);
      paidOrderForHooks = fullOrder;
      return {
        status: 'PAID',
        orderId: order.id,
        trxId: paidAttempt.trxId,
        order: fullOrder,
        attempt: paidAttempt,
        paymentAttempt: paidAttempt,
      };
    });

    const paidOrder = paidOrderForHooks as Order | null;
    if (paidOrder) {
      await this.loyalty.awardForPaidOrder({
        id: paidOrder.id,
        customerId: paidOrder.customerId || undefined,
        grandTotalPoisha: paidOrder.grandTotalPoisha,
        orderNumber: paidOrder.orderNumber,
      });
      const trxId =
        result && typeof result === 'object' && 'trxId' in result
          ? ((result as { trxId?: string | null }).trxId ?? undefined)
          : undefined;
      void this.notifications.sendPaymentReceived(paidOrder, trxId);
    }
    return result;
  }

  @Public()
  @Post('payments/retry')
  async retry(@Body() body: RetryPaymentDto) {
    return this.db.withInventoryLock(async (client) => {
      const orderRes = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [body.orderId],
      );
      if (!orderRes.rows[0]) throw new NotFoundException('Order not found');
      const order = mapOrder(orderRes.rows[0]);
      if (order.paymentStatus === 'PAID') {
        throw new BadRequestException('Order is already paid');
      }
      if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
        throw new BadRequestException(
          `Cannot retry payment for order in status ${order.status}`,
        );
      }
      if (
        body.paymentMethod !== undefined &&
        !ALLOWED_PAYMENT_METHODS.includes(body.paymentMethod)
      ) {
        throw new BadRequestException('Unsupported payment method');
      }

      const now = new Date().toISOString();
      const nextMethod = body.paymentMethod ?? order.paymentMethod;

      // Cancel any stale pending attempts before issuing a new one.
      await client.query(
        `UPDATE payment_attempts
         SET status = 'CANCELLED', updated_at = $1
         WHERE order_id = $2 AND status IN ('INITIATED', 'PENDING_GATEWAY')`,
        [now, order.id],
      );

      if (nextMethod === 'COD') {
        // Convert an active online reservation into an immediate COD deduction.
        const reservationRes = await client.query(
          `SELECT * FROM stock_reservations
           WHERE order_id = $1 AND status = 'ACTIVE'
           ORDER BY id
           LIMIT 1
           FOR UPDATE`,
          [order.id],
        );
        if (reservationRes.rows[0]) {
          const reservation = mapReservation(reservationRes.rows[0]);
          for (const item of reservation.items) {
            const invRes = await client.query(
              `SELECT * FROM inventory
               WHERE variant_id = $1 AND outlet_id = $2
               FOR UPDATE`,
              [item.variantId, order.outletId],
            );
            const inv = invRes.rows[0];
            if (!inv || Number(inv.on_hand) < item.quantity) {
              throw new BadRequestException(
                `Insufficient stock to switch order to COD for SKU ${item.sku}`,
              );
            }
            const beforeOnHand = Number(inv.on_hand);
            const afterOnHand = beforeOnHand - item.quantity;
            const nextReserved = Math.max(
              0,
              Number(inv.reserved) - item.quantity,
            );
            await client.query(
              `UPDATE inventory
               SET on_hand = $1, reserved = $2, updated_at = $3
               WHERE id = $4`,
              [afterOnHand, nextReserved, now, inv.id],
            );
            await insertReturning(this.db, client, 'stock_movements', [
              ['id', `sm-${randomUUID().slice(0, 8)}`],
              ['variant_id', item.variantId],
              ['sku', item.sku],
              ['outlet_id', order.outletId],
              ['before_on_hand', beforeOnHand],
              ['delta', -item.quantity],
              ['after_on_hand', afterOnHand],
              ['reason', 'ORDER_DEDUCT'],
              ['reference_type', 'order'],
              ['reference_id', order.id],
              ['actor_id', order.createdBy],
              ['created_at', now],
            ]);
          }
          await client.query(
            "UPDATE stock_reservations SET status = 'COMMITTED' WHERE id = $1",
            [reservation.id],
          );
        }
        await client.query(
          `UPDATE orders
           SET payment_method = 'COD', payment_status = 'UNPAID',
               status = 'CONFIRMED', reservation_expires_at = NULL, updated_at = $1
           WHERE id = $2`,
          [now, order.id],
        );
        order.paymentMethod = 'COD';
        order.paymentStatus = 'UNPAID';
        order.status = 'CONFIRMED';
        order.reservationExpiresAt = undefined;
        order.updatedAt = now;
        return {
          order: await this.withItems(order, client),
          attempt: null,
          paymentAttempt: null,
        };
      }

      await client.query(
        'UPDATE orders SET payment_method = $1, updated_at = $2 WHERE id = $3',
        [nextMethod, now, order.id],
      );
      order.paymentMethod = nextMethod;
      order.updatedAt = now;
      const attempt: PaymentAttempt = {
        id: `pay-${randomUUID().slice(0, 8)}`,
        orderId: order.id,
        method: nextMethod,
        amountPoisha: order.grandTotalPoisha,
        status: 'INITIATED',
        createdAt: now,
        updatedAt: now,
      };
      await insertReturning(this.db, client, 'payment_attempts', [
        ['id', attempt.id],
        ['order_id', attempt.orderId],
        ['method', attempt.method],
        ['status', attempt.status],
        ['amount_poisha', attempt.amountPoisha],
        ['created_at', now],
        ['updated_at', now],
      ]);
      return {
        order: await this.withItems(order, client),
        attempt,
        paymentAttempt: attempt,
      };
    });
  }

  @Public()
  @Post('webhooks/bkash')
  bkashWebhook(@Body() body: any) {
    // TODO(phase-1): verify callback against bKash execute/query API before
    // mutating payment state. This endpoint intentionally does not trust the
    // payload until real gateway verification is wired up.
    return { received: true, provider: 'bkash', paymentID: body?.paymentID };
  }

  @Public()
  @Post('webhooks/sslcommerz')
  async sslcommerzWebhook(@Body() body: any) {
    const valId = String(body?.val_id || '').trim();
    if (!valId) throw new BadRequestException('val_id is required');
    const validated = await this.sslCommerz.validate(valId);
    if (validated.status !== 'VALID' && validated.status !== 'VALIDATED')
      throw new BadRequestException('SSLCommerz transaction is not valid');
    const attemptId = String(validated.tran_id || '').trim();
    const row = await this.db.one(
      'SELECT * FROM payment_attempts WHERE id = $1',
      [attemptId],
    );
    if (!row) throw new NotFoundException('Payment attempt not found');
    const order = await this.db.one('SELECT * FROM orders WHERE id = $1', [
      row.order_id,
    ]);
    if (!order) throw new NotFoundException('Order not found');
    const amountPoisha = Math.round(Number(validated.amount) * 100);
    if (
      amountPoisha !== Number(order.grand_total_poisha) ||
      String(validated.currency || '').toUpperCase() !== 'BDT'
    )
      throw new BadRequestException('SSLCommerz amount or currency mismatch');
    await this.db.query(
      'UPDATE payment_attempts SET raw_response = $1::jsonb, updated_at = $2 WHERE id = $3',
      [JSON.stringify(validated), new Date().toISOString(), attemptId],
    );
    return this.verify({
      paymentAttemptId: attemptId,
      orderId: row.order_id,
      trxId: String(validated.bank_tran_id || validated.val_id),
      amountPoisha,
      outcome: 'success',
    });
  }

  private async sslCommerzRedirect(
    body: any,
    outcome: 'success' | 'fail' | 'cancel',
    response: Response,
  ) {
    const frontend = (
      process.env.FRONTEND_URL ||
      process.env.FRONTEND_ORIGIN ||
      'http://localhost:3001'
    )
      .split(',')[0]
      .replace(/\/$/, '');
    if (outcome !== 'success')
      return response.redirect(`${frontend}/checkout?payment=${outcome}`);
    const valId = String(body?.val_id || '').trim();
    if (!valId)
      return response.redirect(`${frontend}/checkout?payment=pending`);
    const result = await this.sslcommerzWebhook(body);
    return response.redirect(
      `${frontend}/checkout?payment=success&resultToken=${encodeURIComponent(signPaymentResultToken(String(result.orderId || '')))}`,
    );
  }

  @Public()
  @Post('payments/sslcommerz/success')
  sslcommerzSuccessPost(@Body() body: any, @Res() response: Response) {
    return this.sslCommerzRedirect(body, 'success', response);
  }

  @Public()
  @Get('payments/sslcommerz/success')
  sslcommerzSuccessGet(@Query() query: any, @Res() response: Response) {
    return this.sslCommerzRedirect(query, 'success', response);
  }

  @Public()
  @Post('payments/sslcommerz/fail')
  sslcommerzFailPost(@Body() body: any, @Res() response: Response) {
    return this.sslCommerzRedirect(body, 'fail', response);
  }

  @Public()
  @Get('payments/sslcommerz/fail')
  sslcommerzFailGet(@Query() query: any, @Res() response: Response) {
    return this.sslCommerzRedirect(query, 'fail', response);
  }

  @Public()
  @Post('payments/sslcommerz/cancel')
  sslcommerzCancelPost(@Body() body: any, @Res() response: Response) {
    return this.sslCommerzRedirect(body, 'cancel', response);
  }

  @Public()
  @Get('payments/sslcommerz/cancel')
  sslcommerzCancelGet(@Query() query: any, @Res() response: Response) {
    return this.sslCommerzRedirect(query, 'cancel', response);
  }

  @RequirePermission('settings:payments:manage')
  @Get('admin/payments')
  async listAdminPayments(
    @Query('status') status?: string,
    @Query('provider') provider?: string,
    @Query('page') pageRaw?: string,
    @Query('pageSize') pageSizeRaw?: string,
  ) {
    const page = Math.max(1, Number(pageRaw) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeRaw) || 20));
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (status && status !== 'ALL') {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    if (provider && provider !== 'ALL') {
      params.push(provider);
      conditions.push(`provider = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (page - 1) * pageSize;
    const rows = await this.db.rows(
      `SELECT * FROM payment_attempts ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset],
    );
    const countRow = await this.db.one<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM payment_attempts ${where}`,
      params,
    );
    return {
      items: rows.map(mapPaymentAttempt),
      total: countRow?.total ?? 0,
      page,
      pageSize,
    };
  }

  @Public()
  @Post('webhooks/courier/:partner')
  courierWebhook(@Param('partner') partner: string, @Body() body: any) {
    return { received: true, partner, trackingId: body?.trackingId };
  }
}
