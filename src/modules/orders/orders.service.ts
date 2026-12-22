import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { normalizeBdPhone } from '../../common/utils/phone.util';
import { DatabaseService } from '../../db/database.service';
import {
  Order,
  OrderItem,
  OrderStatus,
  PaymentAttempt,
  PaymentMethod,
  StockReservation,
} from '../../db/database.types';
import {
  AuthContext,
  ROLE_LIMITS,
  assertOutletAccess,
  scopeByOutlets,
} from '../auth/auth.types';
import { CartService } from '../cart/cart.service';

@Injectable()
export class OrdersService {
  private readonly reservationMs =
    Number(process.env.RESERVATION_EXPIRES_IN_SECONDS || 900) * 1000;

  constructor(
    private readonly db: DatabaseService,
    private readonly cartService: CartService,
  ) {}

  private logAudit(
    actor: AuthContext,
    action: string,
    resource: string,
    resourceId: string,
    details?: Record<string, unknown>,
  ) {
    this.db.auditLogs.push({
      id: `aud-${randomUUID().slice(0, 8)}`,
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      resource,
      resourceId,
      details,
      createdAt: new Date().toISOString(),
    });
  }

  async checkout(
    body: {
      outletId: string;
      items: Array<{ sku: string; quantity: number }>;
      paymentMethod: PaymentMethod;
      couponCode?: string;
      deliveryZoneId?: string;
      shippingAddress: {
        name: string;
        phone: string;
        division: string;
        district: string;
        upazila: string;
        streetAddress: string;
      };
    },
    idempotencyKey?: string,
    actor?: AuthContext,
  ) {
    if (idempotencyKey && this.db.idempotencyKeys.has(idempotencyKey)) {
      return this.db.idempotencyKeys.get(idempotencyKey)!.body;
    }

    const phone = normalizeBdPhone(body.shippingAddress?.phone || '');
    const customer = this.upsertCustomer(
      body.shippingAddress.name,
      phone,
      actor?.userId,
    );

    if (customer.isBlocked && body.paymentMethod === 'COD') {
      throw new ForbiddenException(
        'Cash on Delivery is disabled for this account due to prior COD risk.',
      );
    }

    return this.db.withLock('inventory', () => {
      const validated = this.cartService.validateCart({
        outletId: body.outletId,
        items: body.items,
        couponCode: body.couponCode,
        deliveryZoneId: body.deliveryZoneId,
      });

      const now = new Date().toISOString();
      const orderId = `ord-${randomUUID().slice(0, 8)}`;
      const orderNumber = `ALP-${Date.now().toString().slice(-6)}`;

      const isCod = body.paymentMethod === 'COD';
      const order: Order = {
        id: orderId,
        orderNumber,
        customerId: customer.id,
        outletId: validated.outletId,
        channel: 'WEB',
        status: isCod ? 'CONFIRMED' : 'PENDING_PAYMENT',
        paymentMethod: body.paymentMethod,
        paymentStatus: 'UNPAID',
        subtotalPoisha: validated.subtotalPoisha,
        discountPoisha: validated.discountPoisha,
        vatPoisha: validated.vatPoisha,
        deliveryFeePoisha: validated.deliveryFeePoisha,
        grandTotalPoisha: validated.grandTotalPoisha,
        couponCode: validated.couponCode,
        deliveryZoneId: body.deliveryZoneId,
        shippingAddress: { ...body.shippingAddress, phone },
        createdBy: actor?.userId ?? customer.id,
        createdAt: now,
        updatedAt: now,
      };

      const orderItems: OrderItem[] = validated.items.map((item) => ({
        id: `oi-${randomUUID().slice(0, 8)}`,
        orderId,
        ...item,
      }));

      // Reserve or deduct stock atomically
      for (const item of validated.items) {
        const inv = this.db.inventory.find(
          (i) => i.variantId === item.variantId && i.outletId === validated.outletId,
        )!;
        if (isCod) {
          inv.onHand -= item.quantity;
          this.db.stockMovements.push({
            id: `sm-${randomUUID().slice(0, 8)}`,
            variantId: item.variantId,
            sku: item.sku,
            outletId: validated.outletId,
            delta: -item.quantity,
            reason: 'ORDER_DEDUCT',
            referenceId: orderId,
            actorId: order.createdBy,
            createdAt: now,
          });
        } else {
          inv.reserved += item.quantity;
        }
        inv.updatedAt = now;
      }

      if (!isCod) {
        const reservation: StockReservation = {
          id: `res-${randomUUID().slice(0, 8)}`,
          orderId,
          outletId: validated.outletId,
          items: validated.items.map((i) => ({
            variantId: i.variantId,
            sku: i.sku,
            quantity: i.quantity,
          })),
          expiresAt: Date.now() + this.reservationMs,
          status: 'ACTIVE',
        };
        this.db.stockReservations.push(reservation);
      }

      const paymentAttempt: PaymentAttempt | undefined = isCod
        ? undefined
        : {
            id: `pay-${randomUUID().slice(0, 8)}`,
            orderId,
            method: body.paymentMethod,
            amountPoisha: validated.grandTotalPoisha,
            status: 'INITIATED',
            createdAt: now,
            updatedAt: now,
          };

      if (paymentAttempt) {
        this.db.paymentAttempts.push(paymentAttempt);
      }

      this.db.orders.push(order);
      this.db.orderItems.push(...orderItems);
      customer.totalOrders += 1;

      const result = { order, items: orderItems, paymentAttempt };
      if (idempotencyKey) {
        this.db.idempotencyKeys.set(idempotencyKey, {
          statusCode: 201,
          body: result,
        });
      }
      return result;
    });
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
    },
    idempotencyKey?: string,
  ) {
    assertOutletAccess(actor, body.outletId);
    const maxDiscount = ROLE_LIMITS[actor.role].maxDiscountPercent;
    if ((body.discountPercent ?? 0) > maxDiscount) {
      throw new ForbiddenException(
        `Role ${actor.role} cannot apply discount > ${maxDiscount}%`,
      );
    }

    return this.checkout(
      {
        outletId: body.outletId,
        items: body.items,
        paymentMethod: body.paymentMethod,
        shippingAddress: {
          name: body.customerName,
          phone: body.customerPhone,
          division: 'Dhaka',
          district: 'Dhaka',
          upazila: 'Dhanmondi',
          streetAddress: `${body.channel} Order`,
        },
      },
      idempotencyKey,
      actor,
    );
  }

  private upsertCustomer(name: string, phone: string, userId?: string) {
    let customer = this.db.customers.find((c) => c.phone === phone);
    if (!customer) {
      customer = {
        id: `cust-${randomUUID().slice(0, 8)}`,
        userId,
        name,
        phone,
        codRiskScore: 0,
        isBlocked: false,
        totalOrders: 0,
        totalSpentPoisha: 0,
        createdAt: new Date().toISOString(),
      };
      this.db.customers.push(customer);
    }
    return customer;
  }

  listOrders(actor: AuthContext, outletId?: string) {
    if (actor.role === 'customer') {
      const cust = this.db.customers.find((c) => c.userId === actor.userId);
      return cust
        ? this.db.orders.filter((o) => o.customerId === cust.id)
        : [];
    }
    let scoped = scopeByOutlets(actor, this.db.orders);
    if (outletId && outletId !== 'ALL') {
      assertOutletAccess(actor, outletId);
      scoped = scoped.filter((o) => o.outletId === outletId);
    }
    return scoped;
  }

  getOrder(actor: AuthContext, id: string) {
    const order = this.db.orders.find((o) => o.id === id);
    if (!order) throw new NotFoundException('Order not found');
    if (actor.role === 'customer') {
      const cust = this.db.customers.find((c) => c.userId === actor.userId);
      if (!cust || order.customerId !== cust.id) {
        throw new ForbiddenException('Access denied');
      }
    } else {
      assertOutletAccess(actor, order.outletId);
    }
    return order;
  }

  getOrderBundle(actor: AuthContext, id: string) {
    const order = this.getOrder(actor, id);
    const items = this.db.orderItems.filter((i) => i.orderId === order.id);
    const payments = this.db.paymentAttempts.filter((p) => p.orderId === order.id);
    return { order, items, payments };
  }

  trackOrder(orderNumber: string, rawPhone: string) {
    const phone = normalizeBdPhone(rawPhone);
    const order = this.db.orders.find(
      (o) =>
        o.orderNumber === orderNumber && o.shippingAddress.phone === phone,
    );
    if (!order) throw new NotFoundException('Order not found');
    const items = this.db.orderItems.filter((i) => i.orderId === order.id);
    return { order, items };
  }

  async cancelTrackedOrder(orderNumber: string, rawPhone: string) {
    const phone = normalizeBdPhone(rawPhone);
    const order = this.db.orders.find(
      (o) =>
        o.orderNumber === orderNumber && o.shippingAddress.phone === phone,
    );
    if (!order) throw new NotFoundException('Order not found');
    if (!['PENDING_PAYMENT', 'CONFIRMED', 'PACKED'].includes(order.status)) {
      throw new BadRequestException(
        `Cannot cancel order in status ${order.status}`,
      );
    }

    return this.db.withLock('inventory', () => {
      const now = new Date().toISOString();
      const reservation = this.db.stockReservations.find(
        (r) => r.orderId === order.id && r.status === 'ACTIVE',
      );
      if (reservation) {
        for (const item of reservation.items) {
          const inv = this.db.inventory.find(
            (i) => i.variantId === item.variantId && i.outletId === order.outletId,
          );
          if (inv) inv.reserved = Math.max(0, inv.reserved - item.quantity);
        }
        reservation.status = 'RELEASED';
      } else {
        const items = this.db.orderItems.filter((i) => i.orderId === order.id);
        for (const item of items) {
          const inv = this.db.inventory.find(
            (i) => i.variantId === item.variantId && i.outletId === order.outletId,
          );
          if (inv) {
            inv.onHand += item.quantity;
            this.db.stockMovements.push({
              id: `sm-${randomUUID().slice(0, 8)}`,
              variantId: item.variantId,
              sku: item.sku,
              outletId: order.outletId,
              delta: item.quantity,
              reason: 'ORDER_RESTOCK',
              referenceId: order.id,
              actorId: order.customerId,
              createdAt: now,
            });
          }
        }
      }
      order.status = 'CANCELLED';
      order.updatedAt = now;
      return order;
    });
  }

  updateStatus(actor: AuthContext, id: string, status: OrderStatus) {
    const order = this.getOrder(actor, id);
    order.status = status;
    order.updatedAt = new Date().toISOString();
    this.logAudit(actor, 'ORDER_STATUS_UPDATE', 'order', order.id, { status });
    return order;
  }

  collectCod(actor: AuthContext, id: string, amountPoisha: number) {
    const order = this.getOrder(actor, id);
    order.codCollectedPoisha = amountPoisha;
    order.paymentStatus = 'PAID';
    order.updatedAt = new Date().toISOString();
    this.logAudit(actor, 'COD_COLLECTED', 'order', order.id, { amountPoisha });
    return order;
  }

  assignCourier(
    actor: AuthContext,
    id: string,
    partner: string,
    trackingId?: string,
  ) {
    const order = this.getOrder(actor, id);
    order.courierPartner = partner;
    order.courierTrackingId = trackingId || `TRK-${randomUUID().slice(0, 8).toUpperCase()}`;
    order.status = 'DISPATCHED';
    order.updatedAt = new Date().toISOString();
    this.logAudit(actor, 'COURIER_ASSIGNED', 'order', order.id, {
      partner,
      trackingId: order.courierTrackingId,
    });
    return order;
  }

  reconcileCod(actor: AuthContext, id: string) {
    const order = this.getOrder(actor, id);
    order.codReconciled = true;
    order.updatedAt = new Date().toISOString();
    this.logAudit(actor, 'COD_RECONCILED', 'order', order.id);
    return order;
  }

  refundOrder(actor: AuthContext, id: string, amountPoisha: number, reason: string) {
    const order = this.getOrder(actor, id);
    const maxRefund = ROLE_LIMITS[actor.role].maxRefundPoisha;
    if (amountPoisha > maxRefund) {
      throw new ForbiddenException(
        `Role ${actor.role} cannot refund more than ${maxRefund} poisha`,
      );
    }
    order.status = 'REFUNDED';
    order.paymentStatus = 'REFUNDED';
    order.updatedAt = new Date().toISOString();
    this.logAudit(actor, 'ORDER_REFUNDED', 'order', order.id, {
      amountPoisha,
      reason,
    });
    return order;
  }

  getInvoice(actor: AuthContext, orderId: string) {
    const bundle = this.getOrderBundle(actor, orderId);
    const outlet = this.db.outlets.find((o) => o.id === bundle.order.outletId);
    return {
      invoiceNumber: `${outlet?.code ?? 'ALP'}-${bundle.order.orderNumber}`,
      outlet,
      ...bundle,
    };
  }
}
