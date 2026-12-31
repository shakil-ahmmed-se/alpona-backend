import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import {
  calculatePercentPoisha,
  calculateVatPoisha,
} from '../../common/utils/money.util';
import { normalizeBdPhone } from '../../common/utils/phone.util';
import { DatabaseService, Executor } from '../../db/database.service';
import {
  mapCustomer,
  mapOrder,
  mapOrderItem,
  mapPaymentAttempt,
  mapReservation,
} from '../../db/mappers';
import { insertReturning, updateReturning } from '../../db/sql.util';
import {
  Customer,
  Order,
  OrderItem,
  OrderStatus,
  PaymentAttempt,
  PaymentMethod,
  Refund,
  StockReservation,
} from '../../db/database.types';
import {
  AuthContext,
  ROLE_LIMITS,
  assertCan,
  assertOutletAccess,
  outletScopeIds,
} from '../auth/auth.types';
import { CartService } from '../cart/cart.service';
import { LoyaltyService } from '../notifications/loyalty.service';
import { NotificationsService } from '../notifications/notifications.service';

const ORDER_STATUS_ALIASES: Record<string, OrderStatus> = {
  pending: 'PENDING_PAYMENT',
  pending_payment: 'PENDING_PAYMENT',
  confirmed: 'CONFIRMED',
  packed: 'PACKED',
  shipped: 'DISPATCHED',
  dispatched: 'DISPATCHED',
  delivered: 'DELIVERED',
  cancelled: 'CANCELLED',
  canceled: 'CANCELLED',
  returned: 'RETURNED',
  refunded: 'REFUNDED',
};

const ALLOWED_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PACKED', 'DISPATCHED', 'CANCELLED'],
  PACKED: ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'RETURNED', 'CANCELLED'],
  DELIVERED: ['RETURNED', 'REFUNDED'],
  CANCELLED: [],
  RETURNED: ['REFUNDED'],
  REFUNDED: [],
};

const ALLOWED_COURIER_PARTNERS = ['pathao', 'steadfast', 'redx', 'self_pickup'];
const ALLOWED_PAYMENT_METHODS: PaymentMethod[] = ['BKASH', 'SSLCOMMERZ', 'COD'];

function normalizeOrderStatus(raw: string | undefined): OrderStatus {
  const key = String(raw ?? '')
    .trim()
    .toLowerCase();
  const status = ORDER_STATUS_ALIASES[key];
  if (!status) {
    throw new BadRequestException(`Unknown order status: ${raw}`);
  }
  return status;
}

export type CheckoutInput = {
  outletId: string;
  items: Array<{ sku: string; quantity: number }>;
  paymentMethod: PaymentMethod;
  couponCode?: string;
  deliveryZoneId?: string;
  deliveryMethod?: string;
  deliveryNotes?: string;
  utmSource?: string;
  channel?: 'WEB' | 'POS' | 'SOCIAL';
  shippingAddress: {
    name: string;
    phone: string;
    division: string;
    district: string;
    upazila: string;
    streetAddress: string;
  };
};

@Injectable()
export class OrdersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrdersService.name);
  private readonly reservationMs =
    Number(process.env.RESERVATION_EXPIRES_IN_SECONDS || 900) * 1000;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly cartService: CartService,
    private readonly notifications: NotificationsService,
    private readonly loyalty: LoyaltyService,
  ) {}

  onModuleInit() {
    const intervalMs = Math.max(
      5_000,
      Number(process.env.RESERVATION_SWEEP_INTERVAL_MS || 60_000),
    );
    this.sweepTimer = setInterval(() => {
      void this.expireStaleReservations()
        .then(({ expiredOrders, expiredReservations, reconciledAttempts }) => {
          if (
            expiredOrders > 0 ||
            expiredReservations > 0 ||
            reconciledAttempts > 0
          ) {
            this.logger.log(
              `Expired ${expiredOrders} unpaid order(s), released ${expiredReservations} reservation(s), reconciled ${reconciledAttempts} payment attempt(s)`,
            );
          }
        })
        .catch((err) => {
          this.logger.error(
            `Reservation expiry sweep failed: ${(err as Error).message}`,
          );
        });
    }, intervalMs);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  /**
   * Releases stock held by online orders whose payment window has elapsed and
   * marks those orders CANCELLED / EXPIRED. Safe to call repeatedly; expired
   * reservations are no longer ACTIVE so they are skipped on later sweeps.
   */
  async expireStaleReservations(nowMs: number = Date.now()) {
    return this.db.withInventoryLock(async (client) => {
      const nowIso = new Date(nowMs).toISOString();
      let expiredReservations = 0;
      let expiredOrders = 0;
      let reconciledAttempts = 0;

      const res = await client.query(
        `SELECT * FROM stock_reservations
         WHERE status = 'ACTIVE' AND expires_at <= $1
         ORDER BY id
         FOR UPDATE`,
        [nowMs],
      );

      for (const row of res.rows) {
        const reservation = mapReservation(row);
        const orderRow = await client.query(
          'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
          [reservation.orderId],
        );
        const order = orderRow.rows[0] ? mapOrder(orderRow.rows[0]) : undefined;

        if (order && order.paymentStatus === 'PAID') {
          // Money already captured; never release stock for a paid order.
          await client.query(
            "UPDATE stock_reservations SET status = 'COMMITTED' WHERE id = $1",
            [reservation.id],
          );
          continue;
        }

        for (const item of reservation.items) {
          await client.query(
            `UPDATE inventory
             SET reserved = GREATEST(0, reserved - $1), updated_at = $2
             WHERE variant_id = $3 AND outlet_id = $4`,
            [item.quantity, nowIso, item.variantId, reservation.outletId],
          );
        }
        await client.query(
          "UPDATE stock_reservations SET status = 'EXPIRED' WHERE id = $1",
          [reservation.id],
        );
        expiredReservations += 1;

        if (!order) continue;
        if (
          order.status === 'PENDING_PAYMENT' &&
          order.paymentStatus === 'UNPAID'
        ) {
          await client.query(
            `UPDATE orders
             SET status = 'CANCELLED', payment_status = 'EXPIRED',
                 reservation_expires_at = NULL, updated_at = $1
             WHERE id = $2`,
            [nowIso, order.id],
          );
          await client.query(
            `UPDATE payment_attempts
             SET status = 'EXPIRED', failure_reason = 'expired', updated_at = $1
             WHERE order_id = $2 AND status IN ('INITIATED', 'PENDING_GATEWAY')`,
            [nowIso, order.id],
          );
          expiredOrders += 1;
        }
      }

      // Reconcile gateway attempts whose order has already been cancelled or
      // expired. This protects against delayed/retried gateway callbacks and
      // keeps the payment ledger consistent with the order state.
      const reconciled = await client.query(
        `UPDATE payment_attempts p
         SET status = 'EXPIRED', failure_reason = COALESCE(p.failure_reason, 'order_expired'), updated_at = $1
         FROM orders o
         WHERE p.order_id = o.id
           AND p.status IN ('INITIATED', 'PENDING_GATEWAY')
           AND o.status = 'CANCELLED'
           AND o.payment_status IN ('EXPIRED', 'CANCELLED')
         RETURNING p.id`,
        [nowIso],
      );
      reconciledAttempts = reconciled.rowCount ?? 0;

      return { expiredOrders, expiredReservations, reconciledAttempts };
    });
  }

  private async logAudit(
    actor: AuthContext,
    action: string,
    resource: string,
    resourceId: string,
    details?: Record<string, unknown>,
    outletId?: string,
    executor: Executor = this.db.pool,
  ) {
    await this.db.query(
      `INSERT INTO audit_logs
         (id, actor_id, actor_role, outlet_id, action, resource, resource_id,
          entity_type, entity_id, details, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $7, $8::jsonb, $8::jsonb, $9)`,
      [
        `aud-${randomUUID().slice(0, 8)}`,
        actor.userId,
        actor.role,
        outletId ?? null,
        action,
        resource,
        resourceId,
        details ? JSON.stringify(details) : null,
        new Date().toISOString(),
      ],
      executor,
    );
  }

  private async getItems(orderId: string, executor: Executor = this.db.pool) {
    const rows = await this.db.rows(
      'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id',
      [orderId],
      executor,
    );
    return rows.map(mapOrderItem);
  }

  private async withItems(order: Order, executor: Executor = this.db.pool) {
    const items = await this.getItems(order.id, executor);
    return { ...order, items };
  }

  private async attachItemsToOrders(
    orders: Order[],
    executor: Executor = this.db.pool,
  ) {
    if (orders.length === 0) return [];
    const rows = await this.db.rows(
      'SELECT * FROM order_items WHERE order_id = ANY($1::text[]) ORDER BY id',
      [orders.map((o) => o.id)],
      executor,
    );
    const byOrder = new Map<string, OrderItem[]>();
    for (const row of rows) {
      const item = mapOrderItem(row);
      const list = byOrder.get(item.orderId) ?? [];
      list.push(item);
      byOrder.set(item.orderId, list);
    }
    return orders.map((o) => ({ ...o, items: byOrder.get(o.id) ?? [] }));
  }

  /** Public view of an order including its line items. */
  attachItems(order: Order) {
    return this.withItems(order);
  }

  private buildShipment(order: Order) {
    if (!order.courierPartner) return null;
    return {
      id: `shp-${order.id}`,
      orderId: order.id,
      courierPartner: order.courierPartner,
      consignmentId: order.courierTrackingId ?? null,
      trackingStatus: order.codReconciled
        ? 'reconciled'
        : order.status.toLowerCase(),
      codAmountPoisha:
        order.paymentMethod === 'COD' ? order.grandTotalPoisha : 0,
      codReconciled: Boolean(order.codReconciled),
      createdAt: order.updatedAt,
    };
  }

  private buildInvoice(order: Order, outletPrefix: string) {
    return {
      id: `inv-${order.id}`,
      invoiceNumber: `${outletPrefix}-${order.orderNumber}`,
      orderId: order.id,
      outletId: order.outletId,
      issuedAt: order.createdAt,
      subtotalPoisha: order.subtotalPoisha,
      discountPoisha: order.discountPoisha,
      vatPoisha: order.vatPoisha,
      deliveryFeePoisha: order.deliveryFeePoisha,
      grandTotalPoisha: order.grandTotalPoisha,
    };
  }

  /** Full order aggregate used by admin bundles and public tracking. */
  async buildBundle(order: Order, executor: Executor = this.db.pool) {
    // Run sequentially: this method is also called with a transaction client,
    // and a single pg client must not have concurrent queries in flight.
    const items = await this.getItems(order.id, executor);
    const paymentRows = await this.db.rows(
      'SELECT * FROM payment_attempts WHERE order_id = $1 ORDER BY created_at, id',
      [order.id],
      executor,
    );
    const outletRow = await this.db.one(
      'SELECT * FROM outlets WHERE id = $1',
      [order.outletId],
      executor,
    );
    const payments = paymentRows.map(mapPaymentAttempt);
    const outlet = outletRow
      ? {
          id: outletRow.id,
          code: outletRow.code,
          invoicePrefix: outletRow.invoice_prefix ?? undefined,
          nameEn: outletRow.name_en,
          nameBn: outletRow.name_bn,
          city: outletRow.city,
          division: outletRow.division ?? undefined,
          district: outletRow.district ?? undefined,
          address: outletRow.address,
          phone: outletRow.phone,
          hours: outletRow.hours ?? undefined,
          isActive: Boolean(outletRow.is_active),
        }
      : null;
    return {
      order: { ...order, items },
      items,
      payments,
      attempts: payments,
      outlet,
      invoice: this.buildInvoice(
        order,
        outlet?.invoicePrefix ?? outlet?.code ?? 'ALP',
      ),
      shipment: this.buildShipment(order),
    };
  }

  private async upsertCustomer(
    client: PoolClient,
    name: string,
    phone: string,
    userId?: string,
  ): Promise<Customer> {
    const existingRes = await client.query(
      "SELECT * FROM customers WHERE phone = $1 AND phone <> '' LIMIT 1 FOR UPDATE",
      [phone],
    );
    const phoneCustomer = existingRes.rows[0]
      ? mapCustomer(existingRes.rows[0])
      : null;

    if (userId) {
      const boundRes = await client.query(
        'SELECT * FROM customers WHERE user_id = $1 LIMIT 1 FOR UPDATE',
        [userId],
      );
      const boundCustomer = boundRes.rows[0]
        ? mapCustomer(boundRes.rows[0])
        : null;
      if (boundCustomer) {
        // Accounts get a customer row at registration (usually without a phone
        // yet). Keep the order attached to that row so loyalty, returns and
        // order history stay visible to the signed-in customer.
        if (!boundCustomer.phone) {
          await client.query('UPDATE customers SET phone = $1 WHERE id = $2', [
            phone,
            boundCustomer.id,
          ]);
        }
        return boundCustomer;
      }
      if (phoneCustomer) {
        if (!phoneCustomer.userId) {
          await client.query(
            'UPDATE customers SET user_id = $1 WHERE id = $2',
            [userId, phoneCustomer.id],
          );
          phoneCustomer.userId = userId;
        }
        return phoneCustomer;
      }
    } else if (phoneCustomer) {
      return phoneCustomer;
    }

    const now = new Date().toISOString();
    const row = await insertReturning(this.db, client, 'customers', [
      ['id', `cust-${randomUUID().slice(0, 8)}`],
      ['user_id', userId ?? null],
      ['name', name],
      ['phone', phone],
      ['tags', '[]', 'jsonb'],
      ['cod_risk_score', 0],
      ['is_blocked', false],
      ['total_orders', 0],
      ['total_spent_poisha', 0],
      ['created_at', now],
    ]);
    return mapCustomer(row);
  }

  async checkout(
    body: CheckoutInput,
    idempotencyKey?: string,
    actor?: AuthContext,
    options?: { discountPercent?: number; deliveryMethod?: string },
  ): Promise<{
    order: Order;
    items: OrderItem[];
    paymentAttempt?: PaymentAttempt;
  }> {
    if (!body || !Array.isArray(body.items) || body.items.length === 0) {
      throw new BadRequestException('Checkout items are required');
    }
    if (!ALLOWED_PAYMENT_METHODS.includes(body.paymentMethod)) {
      throw new BadRequestException('Unsupported payment method');
    }
    if (
      !body.shippingAddress ||
      !body.shippingAddress.name ||
      !body.shippingAddress.phone
    ) {
      throw new BadRequestException('Shipping name and phone are required');
    }

    const phone = normalizeBdPhone(body.shippingAddress.phone || '');

    // Only authenticated staff may attribute an order to a non-web channel;
    // public checkout is always a web order regardless of body.channel.
    const isStaffActor = Boolean(actor && actor.role !== 'customer');
    const requestedChannel =
      body.channel === 'POS' || body.channel === 'SOCIAL'
        ? body.channel
        : 'WEB';
    const channel = isStaffActor ? requestedChannel : 'WEB';
    const deliveryMethodRaw = options?.deliveryMethod ?? body.deliveryMethod;
    const deliveryMethod =
      String(deliveryMethodRaw ?? '').toLowerCase() === 'outlet_pickup'
        ? 'OUTLET_PICKUP'
        : 'HOME_DELIVERY';
    const rawZoneId = body.deliveryZoneId;
    const deliveryZoneId =
      deliveryMethod === 'OUTLET_PICKUP' || rawZoneId === 'zone-pickup'
        ? undefined
        : rawZoneId;

    let createdNewOrder = false;
    const checkoutResult = await this.db.withInventoryLock(async (client) => {
      if (idempotencyKey) {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext('alpona:idem:' || $1))",
          [idempotencyKey],
        );
        const cached = await client.query(
          'SELECT body FROM idempotency_keys WHERE key = $1',
          [idempotencyKey],
        );
        if (cached.rows[0]) {
          return cached.rows[0].body as {
            order: Order;
            items: OrderItem[];
            paymentAttempt?: PaymentAttempt;
          };
        }
      }

      const validated = await this.cartService.validateCart(
        {
          outletId: body.outletId,
          items: body.items,
          couponCode: body.couponCode,
          deliveryZoneId,
          deliveryMethod,
        },
        client,
      );

      const customer = await this.upsertCustomer(
        client,
        body.shippingAddress.name,
        phone,
        actor?.userId,
      );

      if (customer.isBlocked && body.paymentMethod === 'COD') {
        throw new ForbiddenException(
          'Cash on Delivery is disabled for this account due to prior COD risk.',
        );
      }

      const discountPercent = Math.max(
        0,
        Math.min(100, Number(options?.discountPercent ?? 0) || 0),
      );
      let discountPoisha = validated.discountPoisha;
      if (discountPercent > 0) {
        const manualDiscount = calculatePercentPoisha(
          Math.max(0, validated.subtotalPoisha - validated.discountPoisha),
          discountPercent,
        );
        discountPoisha = Math.min(
          validated.subtotalPoisha,
          validated.discountPoisha + manualDiscount,
        );
      }
      const taxablePoisha = Math.max(
        0,
        validated.subtotalPoisha - discountPoisha,
      );
      const settings = await this.db.getSettings(client);
      const vatPoisha = calculateVatPoisha(
        taxablePoisha,
        Number(settings.vatRateBps ?? 750),
      );
      const deliveryFeePoisha = validated.deliveryFeePoisha;
      const grandTotalPoisha = taxablePoisha + vatPoisha + deliveryFeePoisha;

      const now = new Date().toISOString();
      const orderId = `ord-${randomUUID().slice(0, 8)}`;
      const orderNumber = `${this.nextOrderPrefix()}${Date.now().toString().slice(-6)}`;

      const isCod = body.paymentMethod === 'COD';
      const reservationExpiresAt = isCod
        ? null
        : Date.now() + this.reservationMs;

      const shippingAddress = { ...body.shippingAddress, phone };
      const order: Order = {
        id: orderId,
        orderNumber,
        customerId: customer.id,
        outletId: validated.outletId,
        channel,
        status: isCod ? 'CONFIRMED' : 'PENDING_PAYMENT',
        paymentMethod: body.paymentMethod,
        paymentStatus: 'UNPAID',
        subtotalPoisha: validated.subtotalPoisha,
        discountPoisha,
        vatPoisha,
        deliveryFeePoisha,
        grandTotalPoisha,
        couponCode: validated.couponCode,
        deliveryZoneId,
        deliveryMethod,
        deliveryNotes: body.deliveryNotes,
        utmSource: body.utmSource,
        createdByStaffId: isStaffActor ? actor!.userId : undefined,
        reservationExpiresAt: reservationExpiresAt ?? undefined,
        shippingAddress,
        createdBy: actor?.userId ?? customer.id,
        createdAt: now,
        updatedAt: now,
      };

      await insertReturning(this.db, client, 'orders', [
        ['id', order.id],
        ['order_number', order.orderNumber],
        ['outlet_id', order.outletId],
        ['customer_id', order.customerId],
        ['customer_name', shippingAddress.name],
        ['customer_phone', phone],
        ['channel', order.channel],
        ['status', order.status],
        ['payment_method', order.paymentMethod],
        ['payment_status', order.paymentStatus],
        ['subtotal_poisha', order.subtotalPoisha],
        ['discount_poisha', order.discountPoisha],
        ['vat_poisha', order.vatPoisha],
        ['delivery_fee_poisha', order.deliveryFeePoisha],
        ['grand_total_poisha', order.grandTotalPoisha],
        ['coupon_code', order.couponCode ?? null],
        ['delivery_zone_id', order.deliveryZoneId ?? null],
        ['shipping_address', JSON.stringify(shippingAddress), 'jsonb'],
        ['delivery_method', order.deliveryMethod ?? null],
        ['delivery_notes', order.deliveryNotes ?? null],
        ['utm_source', order.utmSource ?? null],
        ['created_by_staff_id', order.createdByStaffId ?? null],
        ['reservation_expires_at', reservationExpiresAt],
        ['cod_reconciled', false],
        ['created_by', order.createdBy],
        ['created_at', now],
        ['updated_at', now],
      ]);

      const orderItems: OrderItem[] = [];
      for (const item of validated.items) {
        const orderItem: OrderItem = {
          id: `oi-${randomUUID().slice(0, 8)}`,
          orderId,
          ...item,
        };
        await insertReturning(this.db, client, 'order_items', [
          ['id', orderItem.id],
          ['order_id', orderItem.orderId],
          ['product_id', orderItem.productId],
          ['variant_id', orderItem.variantId],
          ['sku', orderItem.sku],
          ['product_name_en', orderItem.productNameEn],
          ['color', orderItem.color],
          ['size', orderItem.size],
          ['quantity', orderItem.quantity],
          ['unit_price_poisha', orderItem.unitPricePoisha],
          ['line_total_poisha', orderItem.lineTotalPoisha],
        ]);
        orderItems.push(orderItem);

        // Reserve or deduct stock atomically (lock held for the transaction).
        const invRes = await client.query(
          `SELECT * FROM inventory
           WHERE variant_id = $1 AND outlet_id = $2
           FOR UPDATE`,
          [item.variantId, validated.outletId],
        );
        const inv = invRes.rows[0];
        if (!inv) {
          throw new BadRequestException(
            `No inventory record for SKU ${item.sku} at selected outlet`,
          );
        }
        const beforeOnHand = Number(inv.on_hand);
        let onHand = beforeOnHand;
        let reserved = Number(inv.reserved);
        if (isCod) {
          onHand -= item.quantity;
          await insertReturning(this.db, client, 'stock_movements', [
            ['id', `sm-${randomUUID().slice(0, 8)}`],
            ['variant_id', item.variantId],
            ['sku', item.sku],
            ['outlet_id', validated.outletId],
            ['before_on_hand', beforeOnHand],
            ['delta', -item.quantity],
            ['after_on_hand', onHand],
            ['reason', 'ORDER_DEDUCT'],
            ['reference_type', 'order'],
            ['reference_id', orderId],
            ['actor_id', order.createdBy],
            ['created_at', now],
          ]);
        } else {
          reserved += item.quantity;
        }
        await client.query(
          'UPDATE inventory SET on_hand = $1, reserved = $2, updated_at = $3 WHERE id = $4',
          [onHand, reserved, now, inv.id],
        );
      }

      if (!isCod) {
        await insertReturning(this.db, client, 'stock_reservations', [
          ['id', `res-${randomUUID().slice(0, 8)}`],
          ['order_id', orderId],
          ['outlet_id', validated.outletId],
          [
            'items',
            JSON.stringify(
              validated.items.map((i) => ({
                variantId: i.variantId,
                sku: i.sku,
                quantity: i.quantity,
              })),
            ),
            'jsonb',
          ],
          ['expires_at', reservationExpiresAt],
          ['status', 'ACTIVE'],
        ]);
      }

      let paymentAttempt: PaymentAttempt | undefined;
      if (!isCod) {
        paymentAttempt = {
          id: `pay-${randomUUID().slice(0, 8)}`,
          orderId,
          method: body.paymentMethod,
          amountPoisha: grandTotalPoisha,
          status: 'INITIATED',
          createdAt: now,
          updatedAt: now,
        };
        await insertReturning(this.db, client, 'payment_attempts', [
          ['id', paymentAttempt.id],
          ['order_id', orderId],
          ['method', paymentAttempt.method],
          ['status', paymentAttempt.status],
          ['amount_poisha', paymentAttempt.amountPoisha],
          ['created_at', now],
          ['updated_at', now],
        ]);
      }

      await client.query(
        'UPDATE customers SET total_orders = total_orders + 1 WHERE id = $1',
        [customer.id],
      );

      const result = { order, items: orderItems, paymentAttempt };
      if (idempotencyKey) {
        await client.query(
          `INSERT INTO idempotency_keys (key, status_code, body)
           VALUES ($1, 201, $2::jsonb)
           ON CONFLICT (key) DO NOTHING`,
          [idempotencyKey, JSON.stringify(result)],
        );
      }
      createdNewOrder = true;
      return result;
    });
    if (createdNewOrder) {
      // Fire-and-forget: email failures must never fail checkout.
      void this.notifications.sendOrderConfirmation(checkoutResult.order);
    }
    return checkoutResult;
  }

  private nextOrderPrefix(): string {
    return `ALP-${new Date().getFullYear()}-`;
  }

  async createStaffOrder(
    actor: AuthContext,
    body: {
      outletId: string;
      channel: 'POS' | 'SOCIAL';
      customerName: string;
      customerPhone: string;
      items: Array<{ sku: string; quantity: number }>;
      discountPercent?: number;
      paymentMethod: PaymentMethod;
      deliveryMethod?: string;
      deliveryZoneId?: string;
      deliveryNotes?: string;
      utmSource?: string;
      shippingAddress?: {
        name?: string;
        phone?: string;
        division?: string;
        district?: string;
        upazila?: string;
        streetAddress?: string;
      };
    },
    idempotencyKey?: string,
  ) {
    assertOutletAccess(actor, body.outletId);
    const discountPercent = Number(body.discountPercent ?? 0) || 0;
    if (discountPercent < 0 || discountPercent > 100) {
      throw new BadRequestException(
        'Discount percent must be between 0 and 100',
      );
    }
    if (discountPercent > 0) {
      assertCan(actor, 'order:discount:apply');
    }
    const maxDiscount = ROLE_LIMITS[actor.role].maxDiscountPercent;
    if (discountPercent > maxDiscount) {
      throw new ForbiddenException(
        `Role ${actor.role} cannot apply discount > ${maxDiscount}%`,
      );
    }
    if (!ALLOWED_PAYMENT_METHODS.includes(body.paymentMethod)) {
      throw new BadRequestException('Unsupported payment method');
    }

    if (idempotencyKey) {
      const cached = await this.db.one<{ body: { order?: Order } }>(
        'SELECT body FROM idempotency_keys WHERE key = $1',
        [idempotencyKey],
      );
      const existingOrderId = cached?.body?.order?.id;
      if (existingOrderId) {
        const existingOrder = await this.getOrderById(existingOrderId);
        if (existingOrder) return this.buildBundle(existingOrder);
      }
    }

    const ship = body.shippingAddress ?? {};
    const customerName = ship.name || body.customerName;
    const customerPhone = ship.phone || body.customerPhone;
    if (!customerName || !customerPhone) {
      throw new BadRequestException('Customer name and phone are required');
    }

    const result = await this.checkout(
      {
        outletId: body.outletId,
        items: body.items,
        paymentMethod: body.paymentMethod,
        couponCode: undefined,
        deliveryZoneId: body.deliveryZoneId,
        deliveryMethod: body.deliveryMethod,
        deliveryNotes: body.deliveryNotes,
        utmSource: body.utmSource,
        channel: body.channel === 'POS' ? 'POS' : 'SOCIAL',
        shippingAddress: {
          name: customerName,
          phone: customerPhone,
          division: ship.division || 'Dhaka',
          district: ship.district || 'Dhaka',
          upazila: ship.upazila || 'Dhanmondi',
          streetAddress: ship.streetAddress || `${body.channel} Order`,
        },
      },
      idempotencyKey,
      actor,
      { discountPercent, deliveryMethod: body.deliveryMethod },
    );
    if (discountPercent > 0) {
      await this.logAudit(
        actor,
        'ORDER_DISCOUNT_APPLIED',
        'order',
        result.order.id,
        { discountPercent },
        body.outletId,
      );
    }
    return this.buildBundle(result.order);
  }

  private async getOrderById(id: string, executor: Executor = this.db.pool) {
    const row = await this.db.one(
      'SELECT * FROM orders WHERE id = $1',
      [id],
      executor,
    );
    return row ? mapOrder(row) : undefined;
  }

  async listOrders(actor: AuthContext, outletId?: string) {
    let rows: any[];
    if (actor.role === 'customer') {
      rows = await this.db.rows(
        `SELECT o.* FROM orders o
         JOIN customers c ON c.id = o.customer_id
         WHERE c.user_id = $1
         ORDER BY o.created_at DESC, o.id DESC`,
        [actor.userId],
      );
    } else if (outletId && outletId !== 'ALL') {
      assertOutletAccess(actor, outletId);
      rows = await this.db.rows(
        'SELECT * FROM orders WHERE outlet_id = $1 ORDER BY created_at DESC, id DESC',
        [outletId],
      );
    } else {
      const scope = outletScopeIds(actor);
      rows = scope
        ? await this.db.rows(
            'SELECT * FROM orders WHERE outlet_id = ANY($1::text[]) ORDER BY created_at DESC, id DESC',
            [scope],
          )
        : await this.db.rows(
            'SELECT * FROM orders ORDER BY created_at DESC, id DESC',
          );
    }
    return this.attachItemsToOrders(rows.map(mapOrder));
  }

  private authorizeOrder(actor: AuthContext, order: Order): void {
    if (actor.role === 'customer') {
      return; // async ownership verified in getOrder()
    }
    assertOutletAccess(actor, order.outletId);
  }

  private async assertOrderOwner(
    actor: AuthContext,
    order: Order,
    executor: Executor = this.db.pool,
  ): Promise<void> {
    if (actor.role !== 'customer') return;
    const cust = await this.db.one(
      'SELECT id FROM customers WHERE user_id = $1 LIMIT 1',
      [actor.userId],
      executor,
    );
    if (!cust || order.customerId !== cust.id) {
      throw new ForbiddenException('Access denied');
    }
  }

  /** Loads an order after enforcing customer ownership / staff outlet scope. */
  async getOrder(
    actor: AuthContext,
    id: string,
    executor: Executor = this.db.pool,
  ) {
    const order = await this.getOrderById(id, executor);
    if (!order) throw new NotFoundException('Order not found');
    if (actor.role === 'customer') {
      await this.assertOrderOwner(actor, order, executor);
    } else {
      this.authorizeOrder(actor, order);
    }
    return order;
  }

  async getOrderWithItems(actor: AuthContext, id: string) {
    return this.withItems(await this.getOrder(actor, id));
  }

  async getPaidOrderForPaymentResult(id: string) {
    const row = await this.db.one(
      "SELECT * FROM orders WHERE id = $1 AND payment_status = 'PAID'",
      [id],
    );
    if (!row) throw new NotFoundException('Paid order not found');
    return this.withItems(mapOrder(row));
  }

  async getOrderBundle(actor: AuthContext, id: string) {
    return this.buildBundle(await this.getOrder(actor, id));
  }

  private async findTrackedOrder(orderNumber: string, rawPhone: string) {
    const phone = normalizeBdPhone(rawPhone);
    const row = await this.db.one(
      `SELECT * FROM orders
       WHERE order_number = $1
         AND (customer_phone = $2 OR shipping_address->>'phone' = $2)
       LIMIT 1`,
      [orderNumber, phone],
    );
    return row ? mapOrder(row) : undefined;
  }

  async trackOrder(orderNumber: string, rawPhone: string) {
    const order = await this.findTrackedOrder(orderNumber, rawPhone);
    if (!order) throw new NotFoundException('Order not found');
    return this.buildBundle(order);
  }

  async cancelTrackedOrder(
    orderNumber: string,
    rawPhone: string,
    reason?: string,
  ) {
    const found = await this.findTrackedOrder(orderNumber, rawPhone);
    if (!found) throw new NotFoundException('Order not found');

    return this.db.withInventoryLock(async (client) => {
      const row = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [found.id],
      );
      const order = mapOrder(row.rows[0]);
      if (!['PENDING_PAYMENT', 'CONFIRMED', 'PACKED'].includes(order.status)) {
        throw new BadRequestException(
          `Cannot cancel order in status ${order.status}`,
        );
      }
      const now = new Date().toISOString();
      await this.releaseOrRestockOrder(client, order);
      await client.query(
        `UPDATE payment_attempts
         SET status = 'CANCELLED', updated_at = $1
         WHERE order_id = $2 AND status IN ('INITIATED', 'PENDING_GATEWAY')`,
        [now, order.id],
      );
      const paymentStatus =
        order.paymentStatus === 'UNPAID' ? 'CANCELLED' : order.paymentStatus;
      await updateReturning(this.db, client, 'orders', order.id, [
        ['status', 'CANCELLED'],
        ['payment_status', paymentStatus],
        ['updated_at', now],
      ]);
      await this.db.query(
        `INSERT INTO audit_logs
           (id, actor_id, actor_role, outlet_id, action, resource, resource_id,
            entity_type, entity_id, details, metadata, created_at)
         VALUES ($1, $2, 'customer', $3, 'ORDER_CANCELLED_BY_CUSTOMER', 'order', $4,
                 'order', $4, $5::jsonb, $5::jsonb, $6)`,
        [
          `aud-${randomUUID().slice(0, 8)}`,
          order.customerId,
          order.outletId,
          order.id,
          reason ? JSON.stringify({ reason }) : null,
          now,
        ],
      );
      order.status = 'CANCELLED';
      order.paymentStatus = paymentStatus;
      order.updatedAt = now;
      return this.buildBundle(order, client);
    });
  }

  /**
   * Releases reserved stock for unpaid/online orders, or puts already-deducted
   * stock back on hand for COD/paid orders. Idempotent per active reservation.
   */
  private async releaseOrRestockOrder(client: PoolClient, order: Order) {
    const now = new Date().toISOString();
    const res = await client.query(
      `SELECT * FROM stock_reservations
       WHERE order_id = $1 AND status = 'ACTIVE'
       ORDER BY id LIMIT 1
       FOR UPDATE`,
      [order.id],
    );
    if (res.rows[0]) {
      const reservation = mapReservation(res.rows[0]);
      for (const item of reservation.items) {
        await client.query(
          `UPDATE inventory
           SET reserved = GREATEST(0, reserved - $1), updated_at = $2
           WHERE variant_id = $3 AND outlet_id = $4`,
          [item.quantity, now, item.variantId, order.outletId],
        );
      }
      await client.query(
        "UPDATE stock_reservations SET status = 'RELEASED' WHERE id = $1",
        [reservation.id],
      );
      return;
    }

    const items = await this.getItems(order.id, client);
    for (const item of items) {
      const invRes = await client.query(
        'SELECT * FROM inventory WHERE variant_id = $1 AND outlet_id = $2 FOR UPDATE',
        [item.variantId, order.outletId],
      );
      const inv = invRes.rows[0];
      if (!inv) continue;
      const beforeOnHand = Number(inv.on_hand);
      const afterOnHand = beforeOnHand + item.quantity;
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
        ['delta', item.quantity],
        ['after_on_hand', afterOnHand],
        ['reason', 'ORDER_RESTOCK'],
        ['reference_type', 'order'],
        ['reference_id', order.id],
        ['actor_id', order.createdBy],
        ['created_at', now],
      ]);
    }
  }

  private async afterOrderPaid(order: Order) {
    await this.loyalty.awardForPaidOrder({
      id: order.id,
      customerId: order.customerId || undefined,
      grandTotalPoisha: order.grandTotalPoisha,
      orderNumber: order.orderNumber,
    });
    void this.notifications.sendPaymentReceived(order);
  }

  async updateStatus(actor: AuthContext, id: string, rawStatus: string) {
    const status = normalizeOrderStatus(rawStatus);
    let changedFrom: string | null = null;
    const result = await this.db.withInventoryLock(async (client) => {
      const orderRow = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!orderRow.rows[0]) throw new NotFoundException('Order not found');
      const order = mapOrder(orderRow.rows[0]);
      this.authorizeOrder(actor, order);
      if (order.status === status) {
        return this.withItems(order, client);
      }
      const from = order.status;
      const allowed = ALLOWED_STATUS_TRANSITIONS[from] ?? [];
      if (!allowed.includes(status)) {
        throw new BadRequestException(
          `Cannot transition order from ${from} to ${status}`,
        );
      }
      if (status === 'CANCELLED') {
        assertCan(
          actor,
          from === 'DISPATCHED'
            ? 'order:cancel:post_ship'
            : 'order:cancel:pre_ship',
        );
      }

      const now = new Date().toISOString();
      let paymentStatus = order.paymentStatus;
      if (status === 'CANCELLED') {
        await this.releaseOrRestockOrder(client, order);
        await client.query(
          `UPDATE payment_attempts
           SET status = 'CANCELLED', updated_at = $1
           WHERE order_id = $2 AND status IN ('INITIATED', 'PENDING_GATEWAY')`,
          [now, order.id],
        );
        if (order.paymentStatus === 'UNPAID') {
          paymentStatus = 'CANCELLED';
        }
      } else if (status === 'RETURNED') {
        await this.releaseOrRestockOrder(client, order);
      }

      await updateReturning(this.db, client, 'orders', order.id, [
        ['status', status],
        ['payment_status', paymentStatus],
        ['updated_at', now],
      ]);
      await this.logAudit(
        actor,
        'ORDER_STATUS_UPDATE',
        'order',
        order.id,
        { from, to: status },
        order.outletId,
        client,
      );
      order.status = status;
      order.paymentStatus = paymentStatus;
      order.updatedAt = now;
      changedFrom = from;
      return this.withItems(order, client);
    });
    const fromStatus = changedFrom as string | null;
    if (fromStatus && fromStatus !== status) {
      void this.notifications.sendOrderStatusChanged(
        result,
        fromStatus,
        status,
      );
    }
    return result;
  }

  async collectCod(actor: AuthContext, id: string, requestedAmount?: number) {
    let fullyPaidOrder: Order | null = null;
    const updatedOrder = await this.db.tx(async (client) => {
      const orderRow = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!orderRow.rows[0]) throw new NotFoundException('Order not found');
      const order = mapOrder(orderRow.rows[0]);
      this.authorizeOrder(actor, order);
      if (order.paymentMethod !== 'COD') {
        throw new BadRequestException(
          'Only COD orders can be collected via collect-cod',
        );
      }
      const expected = order.grandTotalPoisha;
      const amountPoisha =
        typeof requestedAmount === 'number' && Number.isFinite(requestedAmount)
          ? requestedAmount
          : expected;
      if (!Number.isFinite(amountPoisha) || amountPoisha <= 0) {
        throw new BadRequestException('Collected amount must be positive');
      }
      if (amountPoisha > expected) {
        throw new BadRequestException(
          `Collected amount ${amountPoisha} exceeds order total ${expected}`,
        );
      }
      if (order.paymentStatus === 'PAID') {
        return this.withItems(order, client);
      }
      const now = new Date().toISOString();
      const paymentStatus = amountPoisha >= expected ? 'PAID' : 'PARTIAL';
      await updateReturning(this.db, client, 'orders', order.id, [
        ['cod_collected_poisha', amountPoisha],
        ['payment_status', paymentStatus],
        ['updated_at', now],
      ]);
      await this.logAudit(
        actor,
        'COD_COLLECTED',
        'order',
        order.id,
        { amountPoisha },
        order.outletId,
        client,
      );
      order.codCollectedPoisha = amountPoisha;
      order.paymentStatus = paymentStatus;
      order.updatedAt = now;
      const nextOrder = await this.withItems(order, client);
      if (paymentStatus === 'PAID') fullyPaidOrder = nextOrder;
      return nextOrder;
    });
    const paidOrder = fullyPaidOrder as Order | null;
    if (paidOrder) await this.afterOrderPaid(paidOrder);
    return updatedOrder;
  }

  async assignCourier(
    actor: AuthContext,
    id: string,
    rawPartner: string,
    trackingId?: string,
  ) {
    return this.db.tx(async (client) => {
      const orderRow = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!orderRow.rows[0]) throw new NotFoundException('Order not found');
      const order = mapOrder(orderRow.rows[0]);
      this.authorizeOrder(actor, order);
      const partner = String(rawPartner ?? '')
        .trim()
        .toLowerCase();
      if (!ALLOWED_COURIER_PARTNERS.includes(partner)) {
        throw new BadRequestException(
          `Unsupported courier partner. Allowed: ${ALLOWED_COURIER_PARTNERS.join(', ')}`,
        );
      }
      if (!['CONFIRMED', 'PACKED', 'DISPATCHED'].includes(order.status)) {
        throw new BadRequestException(
          `Cannot book courier for order in status ${order.status}`,
        );
      }
      const now = new Date().toISOString();
      const courierTrackingId =
        trackingId || `TRK-${randomUUID().slice(0, 8).toUpperCase()}`;
      await updateReturning(this.db, client, 'orders', order.id, [
        ['courier_partner', partner],
        ['courier_tracking_id', courierTrackingId],
        ['status', 'DISPATCHED'],
        ['updated_at', now],
      ]);
      await this.logAudit(
        actor,
        'COURIER_ASSIGNED',
        'order',
        order.id,
        { partner, trackingId: courierTrackingId },
        order.outletId,
        client,
      );
      order.courierPartner = partner;
      order.courierTrackingId = courierTrackingId;
      order.status = 'DISPATCHED';
      order.updatedAt = now;
      return this.withItems(order, client);
    });
  }

  async reconcileCod(actor: AuthContext, id: string) {
    let newlyPaidOrder: Order | null = null;
    const bundle = await this.db.tx(async (client) => {
      const orderRow = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!orderRow.rows[0]) throw new NotFoundException('Order not found');
      const order = mapOrder(orderRow.rows[0]);
      this.authorizeOrder(actor, order);
      if (order.paymentMethod !== 'COD') {
        throw new BadRequestException('Only COD orders can be reconciled');
      }
      if (!order.courierPartner) {
        throw new BadRequestException(
          'No courier consignment exists for this order',
        );
      }
      const now = new Date().toISOString();
      const paidNow = order.paymentStatus !== 'PAID';
      await updateReturning(this.db, client, 'orders', order.id, [
        ['cod_reconciled', true],
        ['payment_status', 'PAID'],
        [
          'cod_collected_poisha',
          paidNow ? order.grandTotalPoisha : (order.codCollectedPoisha ?? null),
        ],
        ['updated_at', now],
      ]);
      await this.logAudit(
        actor,
        'COD_RECONCILED',
        'order',
        order.id,
        undefined,
        order.outletId,
        client,
      );
      order.codReconciled = true;
      order.paymentStatus = 'PAID';
      if (paidNow) order.codCollectedPoisha = order.grandTotalPoisha;
      order.updatedAt = now;
      const items = await this.getItems(order.id, client);
      const fullOrder = { ...order, items };
      if (paidNow) newlyPaidOrder = fullOrder;
      return {
        order: fullOrder,
        shipment: this.buildShipment(order),
        items,
      };
    });
    const paidOrder = newlyPaidOrder as Order | null;
    if (paidOrder) await this.afterOrderPaid(paidOrder);
    return bundle;
  }

  async refundOrder(
    actor: AuthContext,
    id: string,
    amountPoisha: number,
    reason: string,
    restock = true,
  ) {
    if (!Number.isInteger(amountPoisha) || amountPoisha <= 0) {
      throw new BadRequestException(
        'Refund amount must be a positive integer (poisha)',
      );
    }
    if (!reason || reason.trim().length < 2) {
      throw new BadRequestException('Refund reason is required');
    }

    let fullyRefundedOrder: Order | null = null;
    const refund = await this.db.withInventoryLock(async (client) => {
      const orderRow = await client.query(
        'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!orderRow.rows[0]) throw new NotFoundException('Order not found');
      const order = mapOrder(orderRow.rows[0]);
      this.authorizeOrder(actor, order);
      if (order.status === 'CANCELLED') {
        throw new BadRequestException('Cancelled orders cannot be refunded');
      }
      if (order.paymentStatus === 'REFUNDED') {
        throw new BadRequestException('Order is already fully refunded');
      }
      if (order.paymentStatus !== 'PAID' && order.paymentStatus !== 'PARTIAL') {
        throw new BadRequestException(
          'Only paid or partially paid orders can be refunded',
        );
      }
      const maxRefund = ROLE_LIMITS[actor.role].maxRefundPoisha;
      if (amountPoisha > maxRefund) {
        throw new ForbiddenException(
          `Role ${actor.role} cannot refund more than ${maxRefund} poisha`,
        );
      }

      const priorRes = await client.query(
        `SELECT COALESCE(SUM(amount_poisha), 0)::bigint AS total,
                COUNT(*)::int AS count,
                BOOL_OR(restock_outlet_id IS NOT NULL) AS restocked
         FROM refunds WHERE order_id = $1`,
        [order.id],
      );
      const priorRefunded = Number(priorRes.rows[0].total);
      const priorCount = Number(priorRes.rows[0].count);
      const alreadyRestocked = Boolean(priorRes.rows[0].restocked);
      if (priorRefunded + amountPoisha > order.grandTotalPoisha) {
        throw new BadRequestException(
          `Refund exceeds remaining refundable amount (${order.grandTotalPoisha - priorRefunded} poisha)`,
        );
      }

      const now = new Date().toISOString();
      // Restock at most once per order, even across partial refunds.
      const shouldRestock = restock && !alreadyRestocked;
      if (shouldRestock) {
        await this.releaseOrRestockOrder(client, order);
      }

      const fullyRefunded =
        priorRefunded + amountPoisha >= order.grandTotalPoisha;
      const paymentStatus = fullyRefunded ? 'REFUNDED' : 'PARTIAL';
      const nextStatus = fullyRefunded ? 'REFUNDED' : order.status;
      await updateReturning(this.db, client, 'orders', order.id, [
        ['payment_status', paymentStatus],
        ['status', nextStatus],
        ['updated_at', now],
      ]);

      const refund: Refund = {
        id: `ref-${randomUUID().slice(0, 8)}`,
        creditNoteNumber: `CN-${order.orderNumber}-${priorCount + 1}`,
        orderId: order.id,
        amountPoisha,
        reason: reason.trim(),
        restockOutletId: shouldRestock ? order.outletId : null,
        issuedBy: actor.userId,
        createdAt: now,
      };
      await insertReturning(this.db, client, 'refunds', [
        ['id', refund.id],
        ['credit_note_number', refund.creditNoteNumber],
        ['order_id', refund.orderId],
        ['amount_poisha', refund.amountPoisha],
        ['reason', refund.reason],
        ['restock_outlet_id', refund.restockOutletId],
        ['issued_by', refund.issuedBy],
        ['created_at', now],
      ]);
      await this.logAudit(
        actor,
        'ORDER_REFUNDED',
        'order',
        order.id,
        {
          amountPoisha,
          reason: reason.trim(),
          restock: shouldRestock,
          creditNoteNumber: refund.creditNoteNumber,
        },
        order.outletId,
        client,
      );
      if (fullyRefunded) {
        fullyRefundedOrder = {
          ...order,
          status: nextStatus,
          paymentStatus,
        };
      }
      return refund;
    });
    const refundedOrder = fullyRefundedOrder as Order | null;
    if (refundedOrder) {
      await this.loyalty.reverseForRefundedOrder({
        id: refundedOrder.id,
        customerId: refundedOrder.customerId || undefined,
        grandTotalPoisha: refundedOrder.grandTotalPoisha,
        orderNumber: refundedOrder.orderNumber,
      });
    }
    return refund;
  }

  async getInvoice(actor: AuthContext, orderId: string) {
    const bundle = await this.getOrderBundle(actor, orderId);
    return {
      ...bundle.invoice,
      outlet: bundle.outlet,
      order: bundle.order,
      items: bundle.items,
      payments: bundle.payments,
    };
  }
}
