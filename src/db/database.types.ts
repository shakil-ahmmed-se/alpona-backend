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
  'INITIATED' | 'PENDING_GATEWAY' | 'PAID' | 'FAILED' | 'CANCELLED' | 'EXPIRED';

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
  invoicePrefix?: string;
  nameEn: string;
  nameBn: string;
  city: string;
  division?: string;
  district?: string;
  address: string;
  phone: string;
  hours?: string;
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
  /** Parent category id for sub-categories (null/undefined for top-level categories). */
  parentId?: string;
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
  brand?: string;
  fabric?: string;
  tags?: string[];
  images: string[];
  isActive: boolean;
  createdAt: string;
}

export interface ProductVariant {
  id: string;
  productId: string;
  sku: string;
  color: string;
  colorHex?: string;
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
  beforeOnHand?: number;
  delta: number;
  afterOnHand?: number;
  reason:
    | 'ORDER_DEDUCT'
    | 'ORDER_RESTOCK'
    | 'ADJUSTMENT'
    | 'TRANSFER_OUT'
    | 'TRANSFER_IN'
    | 'STOCK_IN';
  referenceType?: 'order' | 'transfer' | 'adjustment' | 'purchase';
  referenceId: string;
  actorId: string;
  createdAt: string;
}

export interface StockTransferItemRecord {
  variantId: string;
  sku: string;
  quantity: number;
}

export interface StockTransfer {
  id: string;
  transferNumber?: string;
  fromOutletId: string;
  toOutletId: string;
  /** Present on records created via the multi-item API. */
  items?: StockTransferItemRecord[];
  /** Legacy single-item fields (kept in sync with the first item). */
  sku?: string;
  quantity?: number;
  status: TransferStatus;
  requestedBy: string;
  approvedBy?: string;
  receivedBy?: string;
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
  googleSub?: string;
  facebookSub?: string;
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
  tags?: string[];
  notes?: string;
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
  paymentStatus:
    'UNPAID' | 'PAID' | 'REFUNDED' | 'PARTIAL' | 'CANCELLED' | 'EXPIRED';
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
  deliveryMethod?: 'HOME_DELIVERY' | 'OUTLET_PICKUP';
  deliveryNotes?: string;
  utmSource?: string;
  createdByStaffId?: string;
  reservationExpiresAt?: number;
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
  failureReason?: string;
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

export interface Campaign {
  id: string;
  nameEn: string;
  nameBn: string;
  descriptionEn?: string | null;
  descriptionBn?: string | null;
  imageUrl: string;
  ctaText: string;
  ctaUrl: string;
  startDate: string;
  endDate: string;
  displayPriority: number;
  displayFrequency: 'every_visit' | 'once_per_session' | 'once_per_day';
  autoplayEnabled: boolean;
  autoplayInterval: number;
  status: 'draft' | 'published' | 'inactive';
  createdAt: string;
  updatedAt: string;
}

export const RETURN_REQUEST_STATUSES = [
  'REQUESTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'PICKUP_SCHEDULED',
  'RECEIVED',
  'REFUND_PENDING',
  'REFUNDED',
  'EXCHANGE_PENDING',
  'EXCHANGED',
  'CANCELLED',
] as const;

export type ReturnRequestStatus = (typeof RETURN_REQUEST_STATUSES)[number];

export type ReturnRequestType = 'RETURN' | 'EXCHANGE';

export interface Review {
  id: string;
  productId: string;
  productName?: string;
  productNameBn?: string;
  customerId: string;
  customerName: string;
  rating: number;
  comment: string;
  photoUrls: string[];
  sellerReply?: string;
  isApproved: boolean;
  verifiedPurchase: boolean;
  createdAt: string;
}

export interface ReturnRequest {
  id: string;
  orderId: string;
  orderNumber?: string;
  customerId: string;
  customerName?: string;
  type: ReturnRequestType;
  reason: string;
  status: ReturnRequestStatus;
  adminNotes?: string;
  createdAt: string;
  updatedAt?: string;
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
  outletId?: string;
  action: string;
  resource: string;
  resourceId: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export interface Refund {
  id: string;
  creditNoteNumber: string;
  orderId: string;
  amountPoisha: number;
  reason: string;
  restockOutletId: string | null;
  issuedBy: string;
  createdAt: string;
}

export const CONTACT_MESSAGE_STATUSES = [
  'NEW',
  'IN_PROGRESS',
  'RESOLVED',
  'CLOSED',
] as const;

export type ContactMessageStatus = (typeof CONTACT_MESSAGE_STATUSES)[number];

export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  branchId: string | null;
  branchNameEn?: string | null;
  branchNameBn?: string | null;
  status: ContactMessageStatus;
  assignedTo: string | null;
  assignedToName?: string | null;
  adminNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContactMessageSummary {
  total: number;
  new: number;
  inProgress: number;
  resolved: number;
  closed: number;
}
