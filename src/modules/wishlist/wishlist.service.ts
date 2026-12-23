import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import { Product } from '../../db/database.types';

@Injectable()
export class WishlistService {
  constructor(private readonly db: DatabaseService) {}

  listForUser(userId: string) {
    const entries = this.db.wishlists.filter((w) => w.userId === userId);
    return entries.map((w) => {
      const product = this.db.products.find((p) => p.id === w.productId);
      if (!product) throw new NotFoundException('Product not found');
      const { costPoisha: _cost, ...safeProduct } = product;
      const variants = this.db.variants
        .filter((v) => v.productId === product.id)
        .map((v) => {
          const { costPoisha: _vc, ...safeVariant } = v;
          return {
            ...safeVariant,
            availableStock: this.db.inventory
              .filter((i) => i.variantId === v.id)
              .reduce((s, r) => s + Math.max(0, r.onHand - r.reserved), 0),
          };
        });
      return {
        id: w.id,
        productId: w.productId,
        createdAt: w.createdAt,
        product: { ...safeProduct, variants },
      };
    });
  }

  async add(userId: string, productId: string) {
    const product = this.db.products.find((p) => p.id === productId && p.isActive);
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const existing = this.db.wishlists.find(
      (w) => w.userId === userId && w.productId === productId,
    );
    if (existing) {
      return existing;
    }

    const entry = {
      id: `wl-${randomUUID().slice(0, 8)}`,
      userId,
      productId,
      createdAt: new Date().toISOString(),
    };
    this.db.wishlists.push(entry);
    return entry;
  }

  remove(userId: string, productId: string) {
    const idx = this.db.wishlists.findIndex(
      (w) => w.userId === userId && w.productId === productId,
    );
    if (idx === -1) {
      throw new NotFoundException('Wishlist item not found');
    }
    const removed = this.db.wishlists.splice(idx, 1)[0];
    return { deleted: true, id: removed.id };
  }

  isWishlisted(userId: string, productId: string) {
    return this.db.wishlists.some(
      (w) => w.userId === userId && w.productId === productId,
    );
  }
}
