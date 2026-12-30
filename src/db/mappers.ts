import {
  AuditLog,
  Category,
  ContactMessage,
  ContactMessageStatus,
  Coupon,
  Campaign,
  Customer,
  CustomerAddress,
  DeliveryZone,
  FlashSale,
  InventoryRecord,
  Order,
  OrderItem,
  Outlet,
  PaymentAttempt,
  Product,
  ProductVariant,
  Refund,
  ReturnRequest,
  Review,
  StockMovement,
  StockReservation,
  StockTransfer,
  User,
  UserRole,
  Wishlist,
} from './database.types';

type Row = Record<string, any>;

export function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? value : d.toISOString();
  }
  return new Date().toISOString();
}

export function toIsoOrUndefined(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return toIso(value);
}

export function num(value: unknown, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function numOrUndefined(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function strOrUndefined(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return String(value);
}

export function jsonArray<T = unknown>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function mapOutlet(r: Row): Outlet {
  return {
    id: r.id,
    code: r.code,
    invoicePrefix: strOrUndefined(r.invoice_prefix),
    nameEn: r.name_en,
    nameBn: r.name_bn,
    city: r.city,
    division: strOrUndefined(r.division),
    district: strOrUndefined(r.district),
    address: r.address,
    phone: r.phone,
    hours: strOrUndefined(r.hours),
    isActive: Boolean(r.is_active),
  };
}

export function mapZone(r: Row): DeliveryZone & { code?: string } {
  return {
    id: r.id,
    code: strOrUndefined(r.code),
    nameEn: r.name_en,
    nameBn: r.name_bn,
    feePoisha: num(r.fee_poisha),
    freeThresholdPoisha: num(r.free_threshold_poisha),
    estimatedDays: r.estimated_days ?? '2-4 days',
    isActive: Boolean(r.is_active),
  };
}

export function mapCategory(r: Row): Category & { parentId?: string } {
  return {
    id: r.id,
    slug: r.slug,
    nameEn: r.name_en,
    nameBn: r.name_bn,
    parentId: r.parent_id ?? undefined,
    isActive: Boolean(r.is_active),
  };
}

export function mapProduct(r: Row): Product {
  return {
    id: r.id,
    slug: r.slug,
    categoryId: r.category_id,
    nameEn: r.name_en,
    nameBn: r.name_bn,
    descriptionEn: r.description_en ?? '',
    descriptionBn: r.description_bn ?? '',
    basePricePoisha: num(r.base_price_poisha),
    salePricePoisha: numOrUndefined(r.sale_price_poisha),
    costPoisha: num(r.cost_poisha),
    brand: strOrUndefined(r.brand),
    fabric: strOrUndefined(r.fabric),
    tags: jsonArray<string>(r.tags),
    images: jsonArray<string>(r.images),
    isActive: Boolean(r.is_active),
    createdAt: toIso(r.created_at),
  };
}

export function mapVariant(r: Row): ProductVariant {
  return {
    id: r.id,
    productId: r.product_id,
    sku: r.sku,
    color: r.color,
    colorHex: strOrUndefined(r.color_hex),
    size: r.size,
    pricePoisha: num(r.price_poisha),
    salePricePoisha: numOrUndefined(r.sale_price_poisha),
    costPoisha: num(r.cost_poisha),
    imageUrl: strOrUndefined(r.image_url),
  };
}

export function mapInventory(r: Row): InventoryRecord {
  return {
    id: r.id,
    variantId: r.variant_id,
    sku: r.sku,
    outletId: r.outlet_id,
    onHand: num(r.on_hand),
    reserved: num(r.reserved),
    updatedAt: toIso(r.updated_at),
  };
}

export function mapMovement(r: Row): StockMovement {
  return {
    id: r.id,
    variantId: r.variant_id,
    sku: r.sku,
    outletId: r.outlet_id,
    beforeOnHand: numOrUndefined(r.before_on_hand),
    delta: num(r.delta),
    afterOnHand: numOrUndefined(r.after_on_hand),
    reason: r.reason,
    referenceType: r.reference_type ?? undefined,
    referenceId: r.reference_id ?? '',
    actorId: r.actor_id ?? '',
    createdAt: toIso(r.created_at),
  };
}

export function mapTransfer(r: Row): StockTransfer {
  return {
    id: r.id,
    transferNumber: r.transfer_number ?? undefined,
    fromOutletId: r.from_outlet_id,
    toOutletId: r.to_outlet_id,
    items: Array.isArray(r.items) ? r.items : undefined,
    sku: r.sku ?? undefined,
    quantity: numOrUndefined(r.quantity),
    status: r.status,
    requestedBy: r.requested_by,
    approvedBy: r.approved_by ?? undefined,
    receivedBy: r.received_by ?? undefined,
    notes: r.notes ?? undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function mapUser(r: Row): User {
  return {
    id: r.id,
    name: r.name,
    email: r.email ?? undefined,
    phone: r.phone ?? undefined,
    passwordHash: r.password_hash ?? undefined,
    googleSub: r.google_sub ?? undefined,
    facebookSub: r.facebook_sub ?? undefined,
    role: r.role as UserRole,
    outletIds: jsonArray<string>(r.outlet_ids),
    isActive: Boolean(r.is_active),
    createdAt: toIso(r.created_at),
  };
}

export function mapCustomer(r: Row): Customer {
  return {
    id: r.id,
    userId: r.user_id ?? undefined,
    name: r.name,
    phone: r.phone ?? '',
    email: r.email ?? undefined,
    tags: jsonArray<string>(r.tags),
    notes: r.notes ?? undefined,
    codRiskScore: num(r.cod_risk_score),
    isBlocked: Boolean(r.is_blocked),
    blockReason: r.block_reason ?? undefined,
    totalOrders: num(r.total_orders),
    totalSpentPoisha: num(r.total_spent_poisha),
    createdAt: toIso(r.created_at),
  };
}

export function mapAddress(r: Row): CustomerAddress {
  return {
    id: r.id,
    customerId: r.customer_id,
    label: r.label ?? 'Home',
    division: r.division,
    district: r.district,
    upazila: r.upazila,
    streetAddress: r.street_address,
    phone: r.phone ?? '',
    isDefault: Boolean(r.is_default),
  };
}

export function mapOrderItem(r: Row): OrderItem {
  return {
    id: r.id,
    orderId: r.order_id,
    productId: r.product_id ?? '',
    variantId: r.variant_id,
    sku: r.sku,
    productNameEn: r.product_name_en,
    color: r.color ?? '',
    size: r.size ?? '',
    quantity: num(r.quantity),
    unitPricePoisha: num(r.unit_price_poisha),
    lineTotalPoisha: num(r.line_total_poisha),
  };
}

export function mapOrder(r: Row): Order {
  const shipping =
    r.shipping_address && typeof r.shipping_address === 'object'
      ? r.shipping_address
      : {};
  const expiresAt =
    r.reservation_expires_at !== null && r.reservation_expires_at !== undefined
      ? Number(r.reservation_expires_at)
      : undefined;
  return {
    id: r.id,
    orderNumber: r.order_number,
    customerId: r.customer_id ?? '',
    outletId: r.outlet_id,
    channel: r.channel,
    status: r.status,
    paymentMethod: r.payment_method,
    paymentStatus: r.payment_status,
    subtotalPoisha: num(r.subtotal_poisha),
    discountPoisha: num(r.discount_poisha),
    vatPoisha: num(r.vat_poisha),
    deliveryFeePoisha: num(r.delivery_fee_poisha),
    grandTotalPoisha: num(r.grand_total_poisha),
    couponCode: r.coupon_code ?? undefined,
    deliveryZoneId: r.delivery_zone_id ?? undefined,
    shippingAddress: {
      name: shipping.name ?? r.customer_name ?? '',
      phone: shipping.phone ?? r.customer_phone ?? '',
      division: shipping.division ?? '',
      district: shipping.district ?? '',
      upazila: shipping.upazila ?? '',
      streetAddress: shipping.streetAddress ?? '',
    },
    deliveryMethod: r.delivery_method ?? undefined,
    deliveryNotes: r.delivery_notes ?? undefined,
    utmSource: r.utm_source ?? undefined,
    createdByStaffId: r.created_by_staff_id ?? undefined,
    reservationExpiresAt: expiresAt,
    codCollectedPoisha: numOrUndefined(r.cod_collected_poisha),
    codReconciled:
      r.cod_reconciled === undefined ? undefined : Boolean(r.cod_reconciled),
    courierPartner: r.courier_partner ?? undefined,
    courierTrackingId: r.courier_tracking_id ?? undefined,
    createdBy: r.created_by ?? 'system',
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function mapPaymentAttempt(r: Row): PaymentAttempt {
  return {
    id: r.id,
    orderId: r.order_id,
    method: r.method,
    amountPoisha: num(r.amount_poisha),
    status: r.status,
    gatewayPaymentId: r.gateway_payment_id ?? undefined,
    trxId: r.trx_id ?? undefined,
    failureReason: r.failure_reason ?? undefined,
    rawResponse: r.raw_response ?? undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function mapReservation(r: Row): StockReservation {
  return {
    id: r.id,
    orderId: r.order_id,
    outletId: r.outlet_id,
    items: jsonArray(r.items),
    expiresAt: num(r.expires_at),
    status: r.status,
  };
}

export function mapCoupon(r: Row): Coupon {
  const rawType = String(r.discount_type ?? 'PERCENT').toUpperCase();
  return {
    id: r.id,
    code: r.code,
    discountType: rawType === 'PERCENT' ? 'PERCENT' : 'FIXED_POISHA',
    value: num(r.value),
    minOrderPoisha: num(r.min_order_poisha),
    maxDiscountPoisha: numOrUndefined(r.max_discount_poisha),
    isActive: Boolean(r.is_active),
    expiresAt: toIsoOrUndefined(r.expires_at),
  };
}

export function mapFlashSale(r: Row): FlashSale {
  return {
    id: r.id,
    titleEn: r.title_en,
    titleBn: r.title_bn,
    discountPercent: num(r.discount_percent),
    startsAt: toIso(r.starts_at),
    endsAt: toIso(r.ends_at),
    productIds: jsonArray<string>(r.product_ids),
    isActive: Boolean(r.is_active),
  };
}

export function mapCampaign(r: Row): Campaign {
  return {
    id: r.id,
    nameEn: r.name_en,
    nameBn: r.name_bn,
    descriptionEn: r.description_en ?? null,
    descriptionBn: r.description_bn ?? null,
    imageUrl: r.image_url ?? '',
    ctaText: r.cta_text ?? 'Shop Now',
    ctaUrl: r.cta_url ?? '/',
    startDate: toIso(r.start_date),
    endDate: toIso(r.end_date),
    displayPriority: num(r.display_priority),
    displayFrequency: r.display_frequency ?? 'every_visit',
    autoplayEnabled: Boolean(r.autoplay_enabled),
    autoplayInterval: num(r.autoplay_interval),
    status: r.status ?? 'draft',
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function mapReview(r: Row): Review {
  return {
    id: r.id,
    productId: r.product_id,
    productName: r.product_name ? String(r.product_name) : undefined,
    productNameBn: r.product_name_bn ? String(r.product_name_bn) : undefined,
    customerId: r.customer_id,
    customerName: r.customer_name,
    rating: num(r.rating),
    comment: r.comment,
    photoUrls: jsonArray<string>(r.photo_urls),
    sellerReply: r.seller_reply ?? undefined,
    isApproved: Boolean(r.is_approved),
    verifiedPurchase: Boolean(r.verified_purchase),
    createdAt: toIso(r.created_at),
  };
}

export function mapReturnRequest(r: Row): ReturnRequest {
  return {
    id: r.id,
    orderId: r.order_id,
    orderNumber: r.order_number ?? undefined,
    customerId: r.customer_id,
    customerName: r.customer_name ?? undefined,
    type: r.request_type === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN',
    reason: r.reason,
    status: r.status,
    adminNotes: r.admin_notes ? String(r.admin_notes) : undefined,
    createdAt: toIso(r.created_at),
    updatedAt: r.updated_at ? toIso(r.updated_at) : undefined,
  };
}

export function mapWishlist(r: Row): Wishlist {
  return {
    id: r.id,
    userId: r.user_id,
    productId: r.product_id,
    createdAt: toIso(r.created_at),
  };
}

export function mapAuditLog(r: Row): AuditLog {
  return {
    id: r.id,
    actorId: r.actor_id,
    actorRole: (r.actor_role ?? 'admin') as UserRole,
    outletId: r.outlet_id ?? undefined,
    action: r.action,
    resource: r.resource ?? r.entity_type ?? '',
    resourceId: r.resource_id ?? r.entity_id ?? '',
    details: r.details ?? r.metadata ?? undefined,
    createdAt: toIso(r.created_at),
  };
}

export function mapRefund(r: Row): Refund {
  return {
    id: r.id,
    creditNoteNumber: r.credit_note_number,
    orderId: r.order_id,
    amountPoisha: num(r.amount_poisha),
    reason: r.reason,
    restockOutletId: r.restock_outlet_id ?? null,
    issuedBy: r.issued_by,
    createdAt: toIso(r.created_at),
  };
}

export function mapContactMessage(r: Row): ContactMessage {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    phone: r.phone ?? null,
    subject: r.subject ?? 'General inquiry',
    message: r.message,
    branchId: r.branch_id ?? null,
    branchNameEn: r.branch_name_en ?? null,
    branchNameBn: r.branch_name_bn ?? null,
    status: (r.status ?? 'NEW') as ContactMessageStatus,
    assignedTo: r.assigned_to ?? null,
    assignedToName: r.assigned_to_name ?? null,
    adminNotes: r.admin_notes ?? null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at ?? r.created_at),
  };
}
