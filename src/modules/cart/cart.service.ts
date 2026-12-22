import { BadRequestException, Injectable } from '@nestjs/common';
import {
  calculatePercentPoisha,
  calculateVatPoisha,
} from '../../common/utils/money.util';
import { DatabaseService } from '../../db/database.service';

export interface CartItemInput {
  sku: string;
  quantity: number;
}

export interface ValidateCartInput {
  outletId: string;
  items: CartItemInput[];
  couponCode?: string;
  deliveryZoneId?: string;
}

@Injectable()
export class CartService {
  constructor(private readonly db: DatabaseService) {}

  validateCart(input: ValidateCartInput) {
    if (!input.items || input.items.length === 0) {
      throw new BadRequestException('Cart cannot be empty');
    }

    const outlet = this.db.outlets.find(
      (o) => o.id === input.outletId && o.isActive,
    );
    if (!outlet) {
      throw new BadRequestException('Invalid or inactive outlet');
    }

    const now = Date.now();
    const activeFlashSales = this.db.flashSales.filter(
      (fs) =>
        fs.isActive &&
        new Date(fs.startsAt).getTime() <= now &&
        new Date(fs.endsAt).getTime() >= now,
    );

    let subtotalPoisha = 0;
    const validatedItems = input.items.map((item) => {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new BadRequestException(`Invalid quantity for SKU ${item.sku}`);
      }
      const variant = this.db.variants.find((v) => v.sku === item.sku);
      if (!variant) {
        throw new BadRequestException(`Unknown SKU: ${item.sku}`);
      }
      const product = this.db.products.find((p) => p.id === variant.productId);
      if (!product || !product.isActive) {
        throw new BadRequestException(`Product unavailable for SKU ${item.sku}`);
      }

      const inv = this.db.inventory.find(
        (i) => i.variantId === variant.id && i.outletId === outlet.id,
      );
      const available = inv ? Math.max(0, inv.onHand - inv.reserved) : 0;
      if (available < item.quantity) {
        throw new BadRequestException(
          `Insufficient stock for ${item.sku} at ${outlet.nameEn}. Available: ${available}`,
        );
      }

      let unitPricePoisha = variant.salePricePoisha ?? variant.pricePoisha;
      const flash = activeFlashSales.find((fs) =>
        fs.productIds.includes(product.id),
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
        productId: product.id,
        variantId: variant.id,
        sku: variant.sku,
        productNameEn: product.nameEn,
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
      const coupon = this.db.coupons.find(
        (c) =>
          c.isActive &&
          c.code.toUpperCase() === input.couponCode!.trim().toUpperCase(),
      );
      if (!coupon) {
        throw new BadRequestException('Invalid or inactive coupon code');
      }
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
      Number(this.db.settings.vatRateBps ?? 750),
    );

    let deliveryFeePoisha = 0;
    if (input.deliveryZoneId) {
      const zone = this.db.deliveryZones.find(
        (z) => z.id === input.deliveryZoneId && z.isActive,
      );
      if (!zone) {
        throw new BadRequestException('Invalid delivery zone');
      }
      deliveryFeePoisha =
        zone.freeThresholdPoisha > 0 && subtotalPoisha >= zone.freeThresholdPoisha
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
