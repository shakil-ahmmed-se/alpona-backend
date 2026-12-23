import { Injectable } from '@nestjs/common';
import { hashPassword } from '../common/utils/crypto.util';
import {
  AuditLog,
  Category,
  Coupon,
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
  ReturnRequest,
  Review,
  StockMovement,
  StockReservation,
  StockTransfer,
  User,
  Wishlist,
} from './database.types';

export interface OtpRecord {
  phone: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
}

@Injectable()
export class DatabaseService {
  private readonly locks = new Map<string, Promise<unknown>>();

  public outlets: Outlet[] = [];
  public deliveryZones: DeliveryZone[] = [];
  public categories: Category[] = [];
  public products: Product[] = [];
  public variants: ProductVariant[] = [];
  public inventory: InventoryRecord[] = [];
  public stockMovements: StockMovement[] = [];
  public stockTransfers: StockTransfer[] = [];
  public users: User[] = [];
  public customers: Customer[] = [];
  public addresses: CustomerAddress[] = [];
  public orders: Order[] = [];
  public orderItems: OrderItem[] = [];
  public paymentAttempts: PaymentAttempt[] = [];
  public stockReservations: StockReservation[] = [];
  public coupons: Coupon[] = [];
  public flashSales: FlashSale[] = [];
  public reviews: Review[] = [];
  public returnRequests: ReturnRequest[] = [];
  public contactMessages: Array<{
    id: string;
    name: string;
    email: string;
    phone?: string;
    message: string;
    createdAt: string;
  }> = [];
  public newsletterSubscribers: Array<{ id: string; email: string; createdAt: string }> = [];
  public loyaltyLedger: Array<{
    id: string;
    customerId: string;
    points: number;
    reason: string;
    createdAt: string;
  }> = [];
  public auditLogs: AuditLog[] = [];
  public wishlists: Wishlist[] = [];
  public idempotencyKeys = new Map<string, { statusCode: number; body: unknown }>();
  public otpRecords = new Map<string, OtpRecord>();
  public settings: Record<string, unknown> = {
    storeName: 'Alpona',
    vatRateBps: 750,
    reservationMinutes: 15,
    codEnabled: true,
  };

  constructor() {
    this.seed();
  }

  /**
   * Serializes async operations per lock key (e.g. 'inventory' or 'order:123')
   * to prevent race conditions during stock reservation/deduction.
   */
  async withLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === next) {
        this.locks.delete(key);
      }
    }
  }

  private seed(): void {
    const now = new Date().toISOString();

    this.outlets = [
      {
        id: 'out-dhanmondi',
        code: 'DHN',
        nameEn: 'Dhanmondi Flagship',
        nameBn: 'ধানমন্ডি ফ্ল্যাগশিপ',
        city: 'Dhaka',
        address: 'Road 27, Dhanmondi, Dhaka',
        phone: '01711000001',
        isActive: true,
      },
      {
        id: 'out-gulshan',
        code: 'GLS',
        nameEn: 'Gulshan Avenue',
        nameBn: 'গুলশান এভিনিউ',
        city: 'Dhaka',
        address: 'Gulshan 2, Dhaka',
        phone: '01711000002',
        isActive: true,
      },
      {
        id: 'out-ctg',
        code: 'CTG',
        nameEn: 'Chattogram GEC',
        nameBn: 'চট্টগ্রাম জিইসি',
        city: 'Chattogram',
        address: 'GEC Circle, Chattogram',
        phone: '01711000003',
        isActive: true,
      },
    ];

    this.deliveryZones = [
      {
        id: 'zone-dhaka',
        nameEn: 'Inside Dhaka',
        nameBn: 'ঢাকার ভেতরে',
        feePoisha: 6000,
        freeThresholdPoisha: 300000,
        estimatedDays: '1-2 days',
        isActive: true,
      },
      {
        id: 'zone-suburb',
        nameEn: 'Dhaka Suburbs',
        nameBn: 'ঢাকার আশেপাশে',
        feePoisha: 10000,
        freeThresholdPoisha: 400000,
        estimatedDays: '2-3 days',
        isActive: true,
      },
      {
        id: 'zone-outside',
        nameEn: 'Outside Dhaka',
        nameBn: 'ঢাকার বাইরে',
        feePoisha: 13000,
        freeThresholdPoisha: 500000,
        estimatedDays: '3-5 days',
        isActive: true,
      },
    ];

    this.categories = [
      {
        id: 'cat-panjabi',
        slug: 'panjabi',
        nameEn: 'Panjabi',
        nameBn: 'পাঞ্জাবি',
        isActive: true,
      },
      {
        id: 'cat-saree',
        slug: 'saree',
        nameEn: 'Saree',
        nameBn: 'শাড়ি',
        isActive: true,
      },
      {
        id: 'cat-kurti',
        slug: 'kurti',
        nameEn: 'Kurti',
        nameBn: 'কুর্তি',
        isActive: true,
      },
    ];

    this.products = [
      {
        id: 'prod-1',
        slug: 'jamdani-cotton-panjabi',
        categoryId: 'cat-panjabi',
        nameEn: 'Jamdani Cotton Panjabi',
        nameBn: 'জামদানি কটন পাঞ্জাবি',
        descriptionEn: 'Breathable handloom cotton panjabi with subtle jamdani motifs.',
        descriptionBn: 'আরামদায়ক হ্যান্ডলুম কটন পাঞ্জাবি।',
        basePricePoisha: 245000,
        salePricePoisha: 215000,
        costPoisha: 130000,
        images: ['https://cdn.alpona.example/products/panjabi-1.webp'],
        isActive: true,
        createdAt: now,
      },
      {
        id: 'prod-2',
        slug: 'tangail-tant-saree',
        categoryId: 'cat-saree',
        nameEn: 'Tangail Tant Saree',
        nameBn: 'টাঙ্গাইল তাঁত শাড়ি',
        descriptionEn: 'Classic Tangail handloom saree with traditional border.',
        descriptionBn: 'ঐতিহ্যবাহী টাঙ্গাইল তাঁতের শাড়ি।',
        basePricePoisha: 320000,
        costPoisha: 185000,
        images: ['https://cdn.alpona.example/products/saree-1.webp'],
        isActive: true,
        createdAt: now,
      },
    ];

    this.variants = [
      {
        id: 'var-1',
        productId: 'prod-1',
        sku: 'PAN-JAM-NVY-M',
        color: 'Navy',
        size: 'M',
        pricePoisha: 245000,
        salePricePoisha: 215000,
        costPoisha: 130000,
      },
      {
        id: 'var-2',
        productId: 'prod-1',
        sku: 'PAN-JAM-NVY-L',
        color: 'Navy',
        size: 'L',
        pricePoisha: 245000,
        salePricePoisha: 215000,
        costPoisha: 130000,
      },
      {
        id: 'var-3',
        productId: 'prod-2',
        sku: 'SAR-TAN-RED-OS',
        color: 'Crimson',
        size: 'Free',
        pricePoisha: 320000,
        costPoisha: 185000,
      },
    ];

    this.inventory = [
      {
        id: 'inv-1',
        variantId: 'var-1',
        sku: 'PAN-JAM-NVY-M',
        outletId: 'out-dhanmondi',
        onHand: 25,
        reserved: 0,
        updatedAt: now,
      },
      {
        id: 'inv-2',
        variantId: 'var-2',
        sku: 'PAN-JAM-NVY-L',
        outletId: 'out-dhanmondi',
        onHand: 18,
        reserved: 0,
        updatedAt: now,
      },
      {
        id: 'inv-3',
        variantId: 'var-3',
        sku: 'SAR-TAN-RED-OS',
        outletId: 'out-dhanmondi',
        onHand: 12,
        reserved: 0,
        updatedAt: now,
      },
      {
        id: 'inv-4',
        variantId: 'var-1',
        sku: 'PAN-JAM-NVY-M',
        outletId: 'out-gulshan',
        onHand: 10,
        reserved: 0,
        updatedAt: now,
      },
    ];

    this.users = [
      {
        id: 'usr-admin',
        name: 'System Admin',
        email: 'admin@alpona.com',
        phone: '01700000001',
        passwordHash: hashPassword('Admin@1234'),
        role: 'admin',
        outletIds: ['out-dhanmondi', 'out-gulshan', 'out-ctg'],
        isActive: true,
        createdAt: now,
      },
      {
        id: 'usr-manager',
        name: 'Dhanmondi Manager',
        email: 'manager@alpona.com',
        phone: '01700000002',
        passwordHash: hashPassword('Manager@1234'),
        role: 'manager',
        outletIds: ['out-dhanmondi'],
        isActive: true,
        createdAt: now,
      },
      {
        id: 'usr-sales',
        name: 'Sales Associate',
        email: 'sales@alpona.com',
        phone: '01700000003',
        passwordHash: hashPassword('Sales@1234'),
        role: 'sales',
        outletIds: ['out-dhanmondi'],
        isActive: true,
        createdAt: now,
      },
      {
        id: 'usr-customer',
        name: 'Rahim Uddin',
        email: 'rahim@example.com',
        phone: '01712345678',
        passwordHash: hashPassword('Customer@1234'),
        role: 'customer',
        outletIds: [],
        isActive: true,
        createdAt: now,
      },
    ];

    this.customers = [
      {
        id: 'cust-1',
        userId: 'usr-customer',
        name: 'Rahim Uddin',
        phone: '01712345678',
        email: 'rahim@example.com',
        codRiskScore: 0,
        isBlocked: false,
        totalOrders: 0,
        totalSpentPoisha: 0,
        createdAt: now,
      },
    ];

    this.coupons = [
      {
        id: 'coup-1',
        code: 'ALPONA10',
        discountType: 'PERCENT',
        value: 10,
        minOrderPoisha: 100000,
        maxDiscountPoisha: 50000,
        isActive: true,
      },
    ];

    this.flashSales = [
      {
        id: 'fs-1',
        titleEn: 'Pohela Boishakh Flash Sale',
        titleBn: 'পহেলা বৈশাখ ফ্ল্যাশ সেল',
        discountPercent: 15,
        startsAt: new Date(Date.now() - 3600_000).toISOString(),
        endsAt: new Date(Date.now() + 86400_000 * 7).toISOString(),
        productIds: ['prod-1'],
        isActive: true,
      },
    ];
  }
}
