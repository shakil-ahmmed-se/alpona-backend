import { BadRequestException, Injectable } from '@nestjs/common';
import {
  calculatePercentPoisha,
  calculateVatPoisha,
} from '../../common/utils/money.util';
import { DatabaseService, Executor } from '../../db/database.service';
import { mapCoupon, mapFlashSale, mapOutlet, mapZone } from '../../db/mappers';

export interface CartItemInput {
  sku: string;
  quantity: number;
}

export interface ValidateCartInput {
  outletId: string;
  items: CartItemInput[];
  couponCode?: string;
  deliveryZoneId?: string;
  /** When set to outlet pickup the delivery fee is always zero. */
  deliveryMethod?: string;
}

/** Frontend-only synthetic zone id used for free outlet pickup. */
const PICKUP_ZONE_ID = 'zone-pickup';

@Injectable()
export class CartService {
  constructor(private readonly db: DatabaseService) {}

  async validateCart(
    input: ValidateCartInput,
    executor: Executor = this.db.pool,
  ) {
    if (!input.items || input.items.length === 0) {
      throw new BadRequestException('Cart cannot be empty');
    }

    const outletRow = await this.db.one(
      'SELECT * FROM outlets WHERE id = $1 AND is_active = TRUE',
      [input.outletId],
      executor,
    );
    if (!outletRow) {
      throw new BadRequestException('Invalid or inactive outlet');
    }
    const outlet = mapOutlet(outletRow);

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const [flashRows, settings] = await Promise.all([
      this.db.rows(
        `SELECT * FROM flash_sales
         WHERE is_active = TRUE AND starts_at <= $1 AND ends_at >= $1`,
        [nowIso],
        executor,
      ),
      this.db.getSettings(executor),
    ]);
    const activeFlashSales = flashRows.map(mapFlashSale);

    const maxPerVariant = Math.max(
      1,
      Number(settings.maxQtyPerVariantPerOrder ?? 5) || 5,
    );

    const skus = [...new Set(input.items.map((item) => item.sku))];
    const variantRows = await this.db.rows(
      `SELECT v.id AS variant_id, v.product_id, v.sku, v.color, v.size,
              v.price_poisha, v.sale_price_poisha,
              p.id AS product_row_id, p.is_active AS product_is_active,
              p.name_en AS product_name_en
       FROM product_variants v
       JOIN products p ON p.id = v.product_id
       WHERE v.sku = ANY($1::text[])`,
      [skus],
      executor,
    );
    const variantBySku = new Map<string, (typeof variantRows)[number]>();
    for (const row of variantRows) {
      variantBySku.set(row.sku, row);
    }

    const variantIds = variantRows.map((row) => row.variant_id);
    const inventoryRows =
      variantIds.length > 0
        ? await this.db.rows(
            `SELECT * FROM inventory
             WHERE outlet_id = $1 AND variant_id = ANY($2::text[])`,
            [outlet.id, variantIds],
            executor,
          )
        : [];
    const inventoryByVariant = new Map<
      string,
      { on_hand: number; reserved: number }
    >();
    for (const row of inventoryRows) {
      inventoryByVariant.set(row.variant_id, row);
    }

    let subtotalPoisha = 0;
    const validatedItems = input.items.map((item) => {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new BadRequestException(`Invalid quantity for SKU ${item.sku}`);
      }
      if (item.quantity > maxPerVariant) {
        throw new BadRequestException(
          `Maximum ${maxPerVariant} units allowed per variant for SKU ${item.sku}`,
        );
      }
      const variant = variantBySku.get(item.sku);
      if (!variant) {
        throw new BadRequestException(`Unknown SKU: ${item.sku}`);
      }
      if (!variant.product_is_active) {
        throw new BadRequestException(
          `Product unavailable for SKU ${item.sku}`,
        );
      }

      const inv = inventoryByVariant.get(variant.variant_id);
      const available = inv
        ? Math.max(0, Number(inv.on_hand) - Number(inv.reserved))
        : 0;
      if (available < item.quantity) {
        throw new BadRequestException(
          `Insufficient stock for ${item.sku} at ${outlet.nameEn}. Available: ${available}`,
        );
      }

      let unitPricePoisha =
        variant.sale_price_poisha !== null &&
        variant.sale_price_poisha !== undefined
          ? Number(variant.sale_price_poisha)
          : Number(variant.price_poisha);
      const flash = activeFlashSales.find((fs) =>
        fs.productIds.includes(variant.product_row_id),
      );
      if (flash) {
        const discounted =
          unitPricePoisha -
          calculatePercentPoisha(unitPricePoisha, flash.discountPercent);
        unitPricePoisha = Math.max(0, discounted);
      }

      const lineTotalPoisha = unitPricePoisha * item.quantity;
      subtotalPoisha += lineTotalPoisha;

      return {
        productId: variant.product_row_id,
        variantId: variant.variant_id,
        sku: variant.sku,
        productNameEn: variant.product_name_en,
        color: variant.color,
        size: variant.size,
        quantity: item.quantity,
        unitPricePoisha,
        lineTotalPoisha,
      };
    });

    let discountPoisha = 0;
    let appliedCoupon: string | undefined;
    if (input.couponCode) {
      const couponRow = await this.db.one(
        `SELECT * FROM coupons
         WHERE is_active = TRUE AND UPPER(code) = UPPER($1)
         LIMIT 1`,
        [input.couponCode.trim()],
        executor,
      );
      if (!couponRow) {
        throw new BadRequestException('Invalid or inactive coupon code');
      }
      const coupon = mapCoupon(couponRow);
      if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < now) {
        throw new BadRequestException('Coupon has expired');
      }
      if (subtotalPoisha < coupon.minOrderPoisha) {
        throw new BadRequestException(
          `Minimum order of ${coupon.minOrderPoisha} poisha required for this coupon`,
        );
      }
      discountPoisha =
        coupon.discountType === 'PERCENT'
          ? calculatePercentPoisha(subtotalPoisha, coupon.value)
          : coupon.value;
      if (coupon.maxDiscountPoisha) {
        discountPoisha = Math.min(discountPoisha, coupon.maxDiscountPoisha);
      }
      discountPoisha = Math.min(discountPoisha, subtotalPoisha);
      appliedCoupon = coupon.code;
    }

    const taxablePoisha = Math.max(0, subtotalPoisha - discountPoisha);
    const vatPoisha = calculateVatPoisha(
      taxablePoisha,
      Number(settings.vatRateBps ?? 750),
    );

    let deliveryFeePoisha = 0;
    const isPickup =
      String(input.deliveryMethod ?? '').toLowerCase() === 'outlet_pickup' ||
      input.deliveryZoneId === PICKUP_ZONE_ID;
    if (input.deliveryZoneId && !isPickup) {
      const zoneRow = await this.db.one(
        'SELECT * FROM delivery_zones WHERE id = $1 AND is_active = TRUE',
        [input.deliveryZoneId],
        executor,
      );
      if (!zoneRow) {
        throw new BadRequestException('Invalid delivery zone');
      }
      const zone = mapZone(zoneRow);
      deliveryFeePoisha =
        zone.freeThresholdPoisha > 0 &&
        subtotalPoisha >= zone.freeThresholdPoisha
          ? 0
          : zone.feePoisha;
    }

    const grandTotalPoisha = taxablePoisha + vatPoisha + deliveryFeePoisha;

    return {
      outletId: outlet.id,
      items: validatedItems,
      subtotalPoisha,
      discountPoisha,
      vatPoisha,
      deliveryFeePoisha,
      grandTotalPoisha,
      couponCode: appliedCoupon,
    };
  }
}
