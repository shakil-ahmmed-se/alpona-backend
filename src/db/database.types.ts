export type UserRole = 'customer' | 'sales' | 'manager' | 'admin';

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'CONFIRMED'
  | 'PACKED'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'RETURNED'
  | 'REFUNDED';

export type PaymentMethod = 'BKASH' | 'SSLCOMMERZ' | 'COD';
export type PaymentAttemptStatus =
  | 'INITIATED'
  | 'PENDING_GATEWAY'
  | 'PAID'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED';

export type TransferStatus =
  | 'REQUESTED'
  | 'APPROVED'
  | 'IN_TRANSIT'
  | 'RECEIVED'
  | 'REJECTED'
  | 'CANCELLED';

export interface Outlet {
  id: string;
  code: string;
  nameEn: string;
  nameBn: string;
  city: string;
  address: string;
  phone: string;
  isActive: boolean;
}

export interface DeliveryZone {
  id: string;
  nameEn: string;
  nameBn: string;
  feePoisha: number;
  freeThresholdPoisha: number;
  estimatedDays: string;
  isActive: boolean;
}

export interface Category {
  id: string;
  slug: string;
  nameEn: string;
  nameBn: string;
  isActive: boolean;
}

export interface Product {
  id: string;
  slug: string;
  categoryId: string;
  nameEn: string;
  nameBn: string;
  descriptionEn: string;
  descriptionBn: string;
  basePricePoisha: number;
  salePricePoisha?: number;
  costPoisha: number; // NEVER expose in public/customer responses
  images: string[];
  isActive: boolean;
  createdAt: string;
}

export interface ProductVariant {
  id: string;
  productId: string;
  sku: string;
  color: string;
  size: string;
  pricePoisha: number;
  salePricePoisha?: number;
  costPoisha: number; // NEVER expose in public/customer responses
  imageUrl?: string;
}

export interface InventoryRecord {
  id: string;
  variantId: string;
  sku: string;
  outletId: string;
  onHand: number;
  reserved: number;
  updatedAt: string;
}

export interface StockMovement {
  id: string;
  variantId: string;
  sku: string;
  outletId: string;
  delta: number;
  reason: 'ORDER_DEDUCT' | 'ORDER_RESTOCK' | 'ADJUSTMENT' | 'TRANSFER_OUT' | 'TRANSFER_IN';
  referenceId: string;
  actorId: string;
  createdAt: string;
}

export interface StockTransfer {
  id: string;
  fromOutletId: string;
  toOutletId: string;
  sku: string;
  quantity: number;
  status: TransferStatus;
  requestedBy: string;
  approvedBy?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface User {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  passwordHash?: string;
  role: UserRole;
  outletIds: string[];
  isActive: boolean;
  createdAt: string;
}

export interface Customer {
  id: string;
  userId?: string;
  name: string;
  phone: string;
  email?: string;
  codRiskScore: number;
  isBlocked: boolean;
  blockReason?: string;
  totalOrders: number;
  totalSpentPoisha: number;
  createdAt: string;
}

export interface CustomerAddress {
  id: string;
  customerId: string;
  label: string;
  division: string;
  district: string;
  upazila: string;
  streetAddress: string;
  phone: string;
  isDefault: boolean;
}

export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  variantId: string;
  sku: string;
  productNameEn: string;
  color: string;
  size: string;
  quantity: number;
  unitPricePoisha: number;
  lineTotalPoisha: number;
}

export interface Order {
  id: string;
  orderNumber: string;
  customerId: string;
  outletId: string;
  channel: 'WEB' | 'POS' | 'SOCIAL';
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: 'UNPAID' | 'PAID' | 'REFUNDED' | 'PARTIAL';
  subtotalPoisha: number;
  discountPoisha: number;
  vatPoisha: number;
  deliveryFeePoisha: number;
  grandTotalPoisha: number;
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
  codCollectedPoisha?: number;
  codReconciled?: boolean;
  courierPartner?: string;
  courierTrackingId?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentAttempt {
  id: string;
  orderId: string;
  method: PaymentMethod;
  amountPoisha: number;
  status: PaymentAttemptStatus;
  gatewayPaymentId?: string;
  trxId?: string;
  rawResponse?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface StockReservation {
  id: string;
  orderId: string;
  outletId: string;
  items: Array<{ variantId: string; sku: string; quantity: number }>;
  expiresAt: number;
  status: 'ACTIVE' | 'COMMITTED' | 'RELEASED' | 'EXPIRED';
}

export interface Coupon {
  id: string;
  code: string;
  discountType: 'PERCENT' | 'FIXED_POISHA';
  value: number;
  minOrderPoisha: number;
  maxDiscountPoisha?: number;
  isActive: boolean;
  expiresAt?: string;
}

export interface FlashSale {
  id: string;
  titleEn: string;
  titleBn: string;
  discountPercent: number;
  startsAt: string;
  endsAt: string;
  productIds: string[];
  isActive: boolean;
}

export interface Review {
  id: string;
  productId: string;
  customerId: string;
  customerName: string;
  rating: number;
  comment: string;
  photoUrls: string[];
  sellerReply?: string;
  isApproved: boolean;
  createdAt: string;
}

export interface ReturnRequest {
  id: string;
  orderId: string;
  customerId: string;
  reason: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'COMPLETED';
  createdAt: string;
}

export interface Wishlist {
  id: string;
  userId: string;
  productId: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorId: string;
  actorRole: UserRole;
  action: string;
  resource: string;
  resourceId: string;
  details?: Record<string, unknown>;
  createdAt: string;
}
