import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import { mapProduct, mapVariant, mapWishlist } from '../../db/mappers';

@Injectable()
export class WishlistService {
  constructor(private readonly db: DatabaseService) {}

  async listForUser(userId: string) {
    const wishRows = await this.db.rows(
      'SELECT * FROM wishlists WHERE user_id = $1 ORDER BY created_at, id',
      [userId],
    );
    if (wishRows.length === 0) return [];

    const productIds = [
      ...new Set(wishRows.map((w) => w.product_id as string)),
    ];
    const [productRows, variantRows, inventoryRows] = await Promise.all([
      this.db.rows('SELECT * FROM products WHERE id = ANY($1::text[])', [
        productIds,
      ]),
      this.db.rows(
        'SELECT * FROM product_variants WHERE product_id = ANY($1::text[]) ORDER BY sku',
        [productIds],
      ),
      this.db.rows(
        `SELECT i.* FROM inventory i
         JOIN product_variants v ON v.id = i.variant_id
         WHERE v.product_id = ANY($1::text[])`,
        [productIds],
      ),
    ]);

    const products = new Map(
      productRows.map((r) => [r.id as string, mapProduct(r)]),
    );
    const variantsByProduct = new Map<
      string,
      ReturnType<typeof mapVariant>[]
    >();
    for (const row of variantRows) {
      const variant = mapVariant(row);
      const list = variantsByProduct.get(variant.productId) ?? [];
      list.push(variant);
      variantsByProduct.set(variant.productId, list);
    }
    const stockByVariant = new Map<string, number>();
    for (const inv of inventoryRows) {
      const available = Math.max(0, Number(inv.on_hand) - Number(inv.reserved));
      stockByVariant.set(
        inv.variant_id as string,
        (stockByVariant.get(inv.variant_id as string) ?? 0) + available,
      );
    }

    return wishRows.map((wRow) => {
      const wishlist = mapWishlist(wRow);
      const product = products.get(wishlist.productId);
      if (!product) throw new NotFoundException('Product not found');
      const { costPoisha: _cost, ...safeProduct } = product;
      const variants = (variantsByProduct.get(product.id) ?? []).map((v) => {
        const { costPoisha: _vc, ...safeVariant } = v;
        return {
          ...safeVariant,
          availableStock: stockByVariant.get(v.id) ?? 0,
        };
      });
      return {
        id: wishlist.id,
        productId: wishlist.productId,
        createdAt: wishlist.createdAt,
        product: { ...safeProduct, variants },
      };
    });
  }

  async add(userId: string, productId: string) {
    const productRow = await this.db.one(
      'SELECT id FROM products WHERE id = $1 AND is_active = TRUE',
      [productId],
    );
    if (!productRow) {
      throw new NotFoundException('Product not found');
    }

    const existing = await this.db.one(
      'SELECT * FROM wishlists WHERE user_id = $1 AND product_id = $2',
      [userId, productId],
    );
    if (existing) return mapWishlist(existing);

    const row = await this.db.one(
      `INSERT INTO wishlists (id, user_id, product_id, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, product_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING *`,
      [
        `wl-${randomUUID().slice(0, 8)}`,
        userId,
        productId,
        new Date().toISOString(),
      ],
    );
    return mapWishlist(row);
  }

  async remove(userId: string, productId: string) {
    const row = await this.db.one(
      `DELETE FROM wishlists WHERE user_id = $1 AND product_id = $2
       RETURNING id`,
      [userId, productId],
    );
    if (!row) {
      throw new NotFoundException('Wishlist item not found');
    }
    return { deleted: true, id: row.id };
  }

  async isWishlisted(userId: string, productId: string) {
    const row = await this.db.one(
      'SELECT id FROM wishlists WHERE user_id = $1 AND product_id = $2',
      [userId, productId],
    );
    return Boolean(row);
  }
}
