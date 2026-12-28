import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import {
  mapCategory,
  mapInventory,
  mapOutlet,
  mapProduct,
  mapVariant,
  mapZone,
} from '../../db/mappers';
import {
  Category,
  DeliveryZone,
  InventoryRecord,
  Outlet,
  Product,
  ProductVariant,
} from '../../db/database.types';
import { Public, RequirePermission } from '../auth/auth.guard';

type CatalogSnapshot = {
  outlets: Outlet[];
  deliveryZones: DeliveryZone[];
  categories: Category[];
  products: Product[];
  variants: ProductVariant[];
  inventory: InventoryRecord[];
};

/**
 * Storefront collection groups. `GET /products?category=women|men|kids`
 * expands to every category that belongs to the group so header navigation
 * and homepage edits work against the seeded catalog without extra requests.
 */
const CATEGORY_GROUPS: Record<string, string[]> = {
  women: ['kurti', 'saree', 'salwar-kamiz', 'shawl', 'jute-bag', 'jamdani'],
  men: ['panjabi', 'shirt', 'fatua'],
  kids: ['kids-wear'],
};

@Controller()
export class CatalogController {
  constructor(private readonly db: DatabaseService) {}

  private sanitizeProduct(p: Product) {
    const { costPoisha: _cost, ...safe } = p;
    return safe;
  }

  private sanitizeVariant(v: ProductVariant) {
    const { costPoisha: _cost, ...safe } = v;
    return safe;
  }

  private async loadSnapshot(): Promise<CatalogSnapshot> {
    const [outlets, zones, categories, products, variants, inventory] =
      await Promise.all([
        this.db.rows('SELECT * FROM outlets ORDER BY name_en'),
        this.db.rows('SELECT * FROM delivery_zones ORDER BY fee_poisha'),
        this.db.rows('SELECT * FROM categories ORDER BY name_en'),
        this.db.rows('SELECT * FROM products ORDER BY created_at, id'),
        this.db.rows('SELECT * FROM product_variants ORDER BY sku'),
        this.db.rows('SELECT * FROM inventory ORDER BY id'),
      ]);
    return {
      outlets: outlets.map(mapOutlet),
      deliveryZones: zones.map(mapZone),
      categories: categories.map(mapCategory),
      products: products.map(mapProduct),
      variants: variants.map(mapVariant),
      inventory: inventory.map(mapInventory),
    };
  }

  @Public()
  @Get('outlets')
  async listOutlets() {
    const rows = await this.db.rows(
      'SELECT * FROM outlets WHERE is_active = TRUE ORDER BY name_en',
    );
    return rows.map(mapOutlet);
  }

  @RequirePermission('settings:outlets:manage')
  @Post('outlets')
  async createOutlet(@Body() body: any) {
    if (!body?.code || !body?.nameEn || !body?.address) {
      throw new BadRequestException('code, nameEn and address are required');
    }
    const id = `out-${randomUUID().slice(0, 8)}`;
    const code = String(body.code).trim().toUpperCase();
    const city = body.city || body.district || body.division || '';
    const row = await this.db.one(
      `INSERT INTO outlets
         (id, code, invoice_prefix, name_en, name_bn, city, division, district, address, phone, hours, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE)
       RETURNING *`,
      [
        id,
        code,
        body.invoicePrefix || code,
        body.nameEn,
        body.nameBn || body.nameEn,
        city,
        body.division || city,
        body.district || city,
        body.address,
        body.phone || '',
        body.hours || '10:00 AM – 9:00 PM',
      ],
    );
    return mapOutlet(row);
  }

  @RequirePermission('settings:outlets:manage')
  @Patch('outlets/:id')
  async updateOutlet(@Param('id') id: string, @Body() body: any) {
    const existing = await this.db.one('SELECT * FROM outlets WHERE id = $1', [
      id,
    ]);
    if (!existing) throw new NotFoundException('Outlet not found');

    const columnMap: Record<string, string> = {
      code: 'code',
      invoicePrefix: 'invoice_prefix',
      nameEn: 'name_en',
      nameBn: 'name_bn',
      city: 'city',
      division: 'division',
      district: 'district',
      address: 'address',
      phone: 'phone',
      hours: 'hours',
      isActive: 'is_active',
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries(columnMap)) {
      if (body?.[key] !== undefined) {
        values.push(body[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }
    if (sets.length === 0) return mapOutlet(existing);
    values.push(id);
    const row = await this.db.one(
      `UPDATE outlets SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING *`,
      values,
    );
    return mapOutlet(row);
  }

  @Public()
  @Get('delivery-zones')
  async listDeliveryZones() {
    const rows = await this.db.rows(
      'SELECT * FROM delivery_zones WHERE is_active = TRUE ORDER BY fee_poisha',
    );
    return rows.map(mapZone);
  }

  @RequirePermission('settings:payments:manage')
  @Post('delivery-zones')
  async createZone(@Body() body: any) {
    if (!body?.nameEn) {
      throw new BadRequestException('nameEn is required');
    }
    const id = `zone-${randomUUID().slice(0, 8)}`;
    const row = await this.db.one(
      `INSERT INTO delivery_zones
         (id, code, name_en, name_bn, fee_poisha, free_threshold_poisha, estimated_days, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
       RETURNING *`,
      [
        id,
        body.code || id.replace(/^zone-/, '').toUpperCase(),
        body.nameEn,
        body.nameBn || body.nameEn,
        Math.max(0, Number(body.feePoisha) || 0),
        Math.max(
          0,
          Number(body.freeThresholdPoisha ?? body.freeAbovePoisha ?? 0) || 0,
        ),
        body.estimatedDays || '2-4 days',
      ],
    );
    return mapZone(row);
  }

  @RequirePermission('settings:payments:manage')
  @Patch('delivery-zones/:id')
  async updateZone(@Param('id') id: string, @Body() body: any) {
    const existing = await this.db.one(
      'SELECT * FROM delivery_zones WHERE id = $1',
      [id],
    );
    if (!existing) throw new NotFoundException('Delivery zone not found');

    const patch: Record<string, unknown> = { ...(body ?? {}) };
    if (patch.freeAbovePoisha !== undefined) {
      const v = Number(patch.freeAbovePoisha);
      patch.freeThresholdPoisha = Number.isFinite(v) && v > 0 ? v : 0;
      delete patch.freeAbovePoisha;
    }
    if (patch.freeThresholdPoisha !== undefined) {
      patch.freeThresholdPoisha = Math.max(
        0,
        Number(patch.freeThresholdPoisha) || 0,
      );
    }
    if (patch.feePoisha !== undefined) {
      patch.feePoisha = Math.max(0, Number(patch.feePoisha) || 0);
    }

    const columnMap: Record<string, string> = {
      code: 'code',
      nameEn: 'name_en',
      nameBn: 'name_bn',
      feePoisha: 'fee_poisha',
      freeThresholdPoisha: 'free_threshold_poisha',
      estimatedDays: 'estimated_days',
      isActive: 'is_active',
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries(columnMap)) {
      if (patch[key] !== undefined) {
        values.push(patch[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }
    if (sets.length === 0) return mapZone(existing);
    values.push(id);
    const row = await this.db.one(
      `UPDATE delivery_zones SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING *`,
      values,
    );
    return mapZone(row);
  }

  @Public()
  @Get('categories')
  async listCategories() {
    const rows = await this.db.rows(
      'SELECT * FROM categories WHERE is_active = TRUE ORDER BY display_order ASC, name_en ASC',
    );
    return rows.map(mapCategory);
  }

  @RequirePermission('catalog:update')
  @Post('admin/categories')
  async createCategory(
    @Body()
    body: {
      slug: string;
      nameEn: string;
      nameBn?: string;
      parentId?: string | null;
      displayOrder?: number;
    },
  ) {
    if (!body?.slug || !body?.nameEn) {
      throw new BadRequestException('slug and nameEn are required');
    }
    const id = `cat-${randomUUID().slice(0, 8)}`;
    const row = await this.db.one(
      `INSERT INTO categories (id, slug, name_en, name_bn, parent_id, display_order, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE)
       RETURNING *`,
      [
        id,
        body.slug.trim(),
        body.nameEn.trim(),
        body.nameBn ?? body.nameEn.trim(),
        body.parentId ?? null,
        body.displayOrder ?? 0,
      ],
    );
    return mapCategory(row);
  }

  @RequirePermission('catalog:update')
  @Patch('admin/categories/reorder')
  async reorderCategories(
    @Body() body: { items: Array<{ id: string; displayOrder: number }> },
  ) {
    if (!Array.isArray(body?.items)) {
      throw new BadRequestException('items array is required');
    }
    for (const item of body.items) {
      await this.db.query(
        'UPDATE categories SET display_order = $2 WHERE id = $1',
        [item.id, item.displayOrder],
      );
    }
    return { updated: body.items.length };
  }

  @Public()
  @Get('catalog/index')
  async catalogIndex() {
    const snap = await this.loadSnapshot();
    return {
      categories: snap.categories.filter((c) => c.isActive),
      outlets: snap.outlets.filter((o) => o.isActive),
      products: snap.products
        .filter((p) => p.isActive)
        .map((p) => this.sanitizeProduct(p)),
      variants: snap.variants.map((v) => this.sanitizeVariant(v)),
      colors: [...new Set(snap.variants.map((v) => v.color))],
      sizes: [...new Set(snap.variants.map((v) => v.size))],
    };
  }

  @Public()
  @Get('products')
  async listProducts(
    @Query('category') category?: string,
    @Query('color') color?: string,
    @Query('size') size?: string,
    @Query('inStockOnly') inStockOnly?: string,
    @Query('discountedOnly') discountedOnly?: string,
    @Query('minPricePoisha') minPricePoisha?: string,
    @Query('maxPricePoisha') maxPricePoisha?: string,
    @Query('outletId') outletId?: string,
    @Query('q') q?: string,
    @Query('sort') sort?: string,
    @Query('page') page = '1',
    @Query('pageSize') pageSize = '20',
  ) {
    const snap = await this.loadSnapshot();
    let items = snap.products.filter((p) => p.isActive);

    if (category) {
      const requested = category.trim().toLowerCase();
      const groupSlugs = CATEGORY_GROUPS[requested];
      if (groupSlugs) {
        const groupCategoryIds = new Set<string>();
        for (const c of snap.categories) {
          if (groupSlugs.includes(c.slug) || groupSlugs.includes(c.id)) {
            groupCategoryIds.add(c.id);
          }
        }
        let added = true;
        while (added) {
          added = false;
          for (const c of snap.categories) {
            if (
              c.parentId &&
              groupCategoryIds.has(c.parentId) &&
              !groupCategoryIds.has(c.id)
            ) {
              groupCategoryIds.add(c.id);
              added = true;
            }
          }
        }
        items = items.filter((p) => groupCategoryIds.has(p.categoryId));
      } else {
        const cat = snap.categories.find(
          (c) => c.id === category || c.slug === requested,
        );
        if (cat) {
          const familyIds = new Set<string>([cat.id]);
          let added = true;
          while (added) {
            added = false;
            for (const c of snap.categories) {
              if (
                c.parentId &&
                familyIds.has(c.parentId) &&
                !familyIds.has(c.id)
              ) {
                familyIds.add(c.id);
                added = true;
              }
            }
          }
          items = items.filter((p) => familyIds.has(p.categoryId));
        } else {
          items = items.filter((p) => p.categoryId === category);
        }
      }
    }

    if (q) {
      const query = q.trim().toLowerCase();
      items = items.filter(
        (p) =>
          p.nameEn.toLowerCase().includes(query) ||
          p.nameBn.toLowerCase().includes(query) ||
          p.descriptionEn.toLowerCase().includes(query),
      );
    }

    if (discountedOnly === 'true') {
      items = items.filter(
        (p) =>
          typeof p.salePricePoisha === 'number' &&
          p.salePricePoisha < p.basePricePoisha,
      );
    }

    if (minPricePoisha) {
      const min = Number(minPricePoisha);
      items = items.filter(
        (p) => (p.salePricePoisha ?? p.basePricePoisha) >= min,
      );
    }

    if (maxPricePoisha) {
      const max = Number(maxPricePoisha);
      items = items.filter(
        (p) => (p.salePricePoisha ?? p.basePricePoisha) <= max,
      );
    }

    const enriched = items
      .map((p) => {
        let vars = snap.variants.filter((v) => v.productId === p.id);
        if (color) {
          vars = vars.filter(
            (v) => v.color.toLowerCase() === color.toLowerCase(),
          );
        }
        if (size) {
          vars = vars.filter(
            (v) => v.size.toLowerCase() === size.toLowerCase(),
          );
        }
        const variantsWithStock = vars.map((v) => {
          const invRows = snap.inventory.filter(
            (inv) =>
              inv.variantId === v.id &&
              (!outletId || outletId === 'ALL' || inv.outletId === outletId),
          );
          const available = invRows.reduce(
            (sum, r) => sum + Math.max(0, r.onHand - r.reserved),
            0,
          );
          return { ...this.sanitizeVariant(v), availableStock: available };
        });

        return {
          ...this.sanitizeProduct(p),
          variants: variantsWithStock,
        };
      })
      .filter((p) => {
        if ((color || size) && p.variants.length === 0) return false;
        if (
          inStockOnly === 'true' &&
          p.variants.every((v) => v.availableStock <= 0)
        ) {
          return false;
        }
        return true;
      });

    if (sort === 'price_asc') {
      enriched.sort(
        (a, b) =>
          (a.salePricePoisha ?? a.basePricePoisha) -
          (b.salePricePoisha ?? b.basePricePoisha),
      );
    } else if (sort === 'price_desc') {
      enriched.sort(
        (a, b) =>
          (b.salePricePoisha ?? b.basePricePoisha) -
          (a.salePricePoisha ?? a.basePricePoisha),
      );
    } else if (sort === 'newest') {
      enriched.sort(
        (a, b) =>
          Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
          b.id.localeCompare(a.id),
      );
    } else if (sort === 'popular') {
      const rank = (p: { tags?: string[] }) =>
        (p.tags?.includes('bestseller') ? 2 : 0) +
        (p.tags?.includes('festive') ? 1 : 0);
      enriched.sort((a, b) => rank(b) - rank(a));
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const sizeNum = Math.min(100, Math.max(1, Number(pageSize) || 20));
    const total = enriched.length;
    const data = enriched.slice((pageNum - 1) * sizeNum, pageNum * sizeNum);

    return { data, total, page: pageNum, pageSize: sizeNum };
  }

  @Public()
  @Get('products/batch')
  async getProductsBatch(@Query('ids') ids?: string) {
    const requested = (ids ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (requested.length === 0) return [];
    const snap = await this.loadSnapshot();
    const found = snap.products.filter(
      (p) => p.isActive && requested.includes(p.id),
    );
    return found.map((product) => {
      const sourceVariants = snap.variants.filter(
        (v) => v.productId === product.id,
      );
      const variantIds = new Set(sourceVariants.map((v) => v.id));
      const inventory = snap.inventory.filter((inv) =>
        variantIds.has(inv.variantId),
      );
      const variants = sourceVariants.map((v) => ({
        ...this.sanitizeVariant(v),
        availableStock: inventory
          .filter((i) => i.variantId === v.id)
          .reduce((s, r) => s + Math.max(0, r.onHand - r.reserved), 0),
      }));
      return { ...this.sanitizeProduct(product), variants, inventory };
    });
  }

  @Public()
  @Get('products/:slug/related')
  async getRelatedProducts(
    @Param('slug') slug: string,
    @Query('limit') limitRaw?: string,
  ) {
    const snap = await this.loadSnapshot();
    const product = snap.products.find((p) => p.isActive && p.slug === slug);
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    const parsedLimit = Number(limitRaw);
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.floor(parsedLimit), 12)
        : 3;
    return snap.products
      .filter(
        (p) =>
          p.isActive &&
          p.categoryId === product.categoryId &&
          p.id !== product.id,
      )
      .slice(0, limit)
      .map((p) => this.sanitizeProduct(p));
  }

  @Public()
  @Get('products/:slug')
  async getProductBySlug(@Param('slug') slug: string) {
    const snap = await this.loadSnapshot();
    const product = snap.products.find((p) => p.isActive && p.slug === slug);
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    const rawVariants = snap.variants.filter((v) => v.productId === product.id);
    const variantIds = new Set(rawVariants.map((v) => v.id));
    const inventory = snap.inventory.filter((inv) =>
      variantIds.has(inv.variantId),
    );
    const variants = rawVariants.map((v) => ({
      ...this.sanitizeVariant(v),
      availableStock: inventory
        .filter((i) => i.variantId === v.id)
        .reduce((s, r) => s + Math.max(0, r.onHand - r.reserved), 0),
    }));
    return {
      product: this.sanitizeProduct(product),
      variants,
      inventory,
    };
  }

  /**
   * Creates a product with its variants and optional opening stock in one
   * transaction. Accepts either explicit `variants` or a `colors` × `sizes`
   * matrix (the admin form's shape).
   */
  @RequirePermission('catalog:create')
  @Post('products/with-variants')
  async createProductWithVariants(@Body() body: any) {
    if (!body?.nameEn || !body?.categoryId) {
      throw new BadRequestException('nameEn and categoryId are required');
    }
    const now = new Date().toISOString();
    const salePriceRaw = body.discountPricePoisha ?? body.salePricePoisha;
    const salePrice =
      salePriceRaw !== undefined &&
      salePriceRaw !== null &&
      Number(salePriceRaw) > 0
        ? Number(salePriceRaw)
        : undefined;
    const productId = `prod-${randomUUID().slice(0, 8)}`;
    const slug = body.slug || `product-${Date.now()}`;
    const product: Product = {
      id: productId,
      slug,
      categoryId: body.categoryId,
      nameEn: body.nameEn,
      nameBn: body.nameBn || body.nameEn,
      descriptionEn: body.descriptionEn || '',
      descriptionBn: body.descriptionBn || '',
      basePricePoisha: Number(body.basePricePoisha),
      salePricePoisha: salePrice,
      costPoisha: Number(body.costPoisha ?? 0),
      brand: body.brand || 'Alpona',
      fabric: body.fabric || '',
      tags: Array.isArray(body.tags) ? body.tags : [],
      images: Array.isArray(body.images)
        ? body.images.filter((img: unknown) => typeof img === 'string')
        : [],
      isActive: body.isPublished ?? body.isActive ?? true,
      createdAt: now,
    };

    let variantInputs: any[] = Array.isArray(body.variants)
      ? body.variants
      : [];
    if (variantInputs.length === 0) {
      const colors: any[] = Array.isArray(body.colors) ? body.colors : [];
      const sizes: string[] = Array.isArray(body.sizes) ? body.sizes : [];
      const prefix = product.slug
        .split('-')
        .map((part) => part.slice(0, 3).toUpperCase())
        .slice(0, 3)
        .join('-');
      for (const color of colors) {
        for (const size of sizes) {
          const colorCode = String(color.colorName ?? '')
            .replace(/[^A-Za-z0-9]/g, '')
            .slice(0, 3)
            .toUpperCase();
          variantInputs.push({
            sku: `${prefix}-${colorCode || 'CLR'}-${String(size).toUpperCase()}`,
            color: color.colorName,
            colorHex: color.colorHex,
            size,
          });
        }
      }
    }
    if (variantInputs.length === 0) {
      variantInputs = [
        {
          sku: `${product.slug.toUpperCase().slice(0, 8)}-OS`,
          color: body.colors?.[0]?.colorName ?? 'Default',
          colorHex: body.colors?.[0]?.colorHex,
          size: body.sizes?.[0] ?? 'OS',
        },
      ];
    }

    const createdVariants: ProductVariant[] = variantInputs.map((v: any) => ({
      id: `var-${randomUUID().slice(0, 8)}`,
      productId,
      sku: v.sku,
      color: v.color,
      colorHex: v.colorHex,
      size: v.size,
      pricePoisha: Number(v.pricePoisha ?? product.basePricePoisha),
      salePricePoisha:
        v.salePricePoisha !== undefined
          ? Number(v.salePricePoisha)
          : product.salePricePoisha,
      costPoisha: Number(v.costPoisha ?? product.costPoisha),
      imageUrl: v.imageUrl,
    }));

    const initialStock = Math.max(
      0,
      Math.min(500, Number(body.initialStockPerOutlet ?? 0) || 0),
    );

    const { createdInventory, category } = await this.db.tx(async (client) => {
      await client.query(
        `INSERT INTO products
           (id, slug, category_id, name_en, name_bn, description_en, description_bn,
            base_price_poisha, sale_price_poisha, cost_poisha, brand, fabric, tags, images,
            is_active, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16)`,
        [
          product.id,
          product.slug,
          product.categoryId,
          product.nameEn,
          product.nameBn,
          product.descriptionEn,
          product.descriptionBn,
          product.basePricePoisha,
          product.salePricePoisha ?? null,
          product.costPoisha,
          product.brand ?? null,
          product.fabric ?? null,
          JSON.stringify(product.tags ?? []),
          JSON.stringify(product.images),
          product.isActive,
          now,
        ],
      );

      for (const variant of createdVariants) {
        await client.query(
          `INSERT INTO product_variants
             (id, product_id, sku, color, color_hex, size, price_poisha, sale_price_poisha, cost_poisha, image_url)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            variant.id,
            variant.productId,
            variant.sku,
            variant.color,
            variant.colorHex ?? null,
            variant.size,
            variant.pricePoisha,
            variant.salePricePoisha ?? null,
            variant.costPoisha,
            variant.imageUrl ?? null,
          ],
        );
      }

      const createdInventory: InventoryRecord[] = [];
      if (initialStock > 0) {
        const outletRes = await client.query(
          'SELECT id FROM outlets WHERE is_active = TRUE',
        );
        for (const outletRow of outletRes.rows) {
          for (const variant of createdVariants) {
            const record: InventoryRecord = {
              id: `inv-${randomUUID().slice(0, 8)}`,
              variantId: variant.id,
              sku: variant.sku,
              outletId: outletRow.id,
              onHand: initialStock,
              reserved: 0,
              updatedAt: now,
            };
            await client.query(
              `INSERT INTO inventory (id, variant_id, sku, outlet_id, on_hand, reserved, updated_at)
               VALUES ($1,$2,$3,$4,$5,0,$6)`,
              [
                record.id,
                record.variantId,
                record.sku,
                record.outletId,
                record.onHand,
                now,
              ],
            );
            await client.query(
              `INSERT INTO stock_movements
                 (id, variant_id, sku, outlet_id, before_on_hand, delta, after_on_hand, reason, reference_type, reference_id, actor_id, created_at)
               VALUES ($1,$2,$3,$4,0,$5,$5,'STOCK_IN','purchase',$6,'system',$7)`,
              [
                `sm-${randomUUID().slice(0, 8)}`,
                variant.id,
                variant.sku,
                outletRow.id,
                initialStock,
                product.id,
                now,
              ],
            );
            createdInventory.push(record);
          }
        }
      }

      const categoryRow = await client.query(
        'SELECT * FROM categories WHERE id = $1',
        [product.categoryId],
      );
      return {
        createdInventory,
        category: categoryRow.rows[0] ? mapCategory(categoryRow.rows[0]) : null,
      };
    });

    return {
      product: this.sanitizeProduct(product),
      category,
      variants: createdVariants.map((v) => this.sanitizeVariant(v)),
      inventory: createdInventory,
    };
  }

  /** Legacy simple create endpoint used by older admin clients. */
  @RequirePermission('catalog:create')
  @Post('products')
  async createProduct(@Body() body: any) {
    return this.createProductWithVariants({
      ...body,
      initialStockPerOutlet:
        body?.initialStockPerOutlet ?? body?.initialStock ?? 0,
    });
  }

  @Public()
  @Get('products/:idOrSlug')
  async getProduct(@Param('idOrSlug') idOrSlug: string) {
    const snap = await this.loadSnapshot();
    const product = snap.products.find(
      (p) => p.id === idOrSlug || p.slug === idOrSlug,
    );
    if (!product) throw new NotFoundException('Product not found');
    const variants = snap.variants
      .filter((v) => v.productId === product.id)
      .map((v) => ({
        ...this.sanitizeVariant(v),
        availableStock: snap.inventory
          .filter((i) => i.variantId === v.id)
          .reduce((s, r) => s + Math.max(0, r.onHand - r.reserved), 0),
      }));
    return { ...this.sanitizeProduct(product), variants };
  }

  @RequirePermission('catalog:update')
  @Patch('products/:id')
  async updateProduct(@Param('id') id: string, @Body() body: any) {
    const existing = await this.db.one('SELECT * FROM products WHERE id = $1', [
      id,
    ]);
    if (!existing) throw new NotFoundException('Product not found');

    const patch: Record<string, unknown> = { ...(body ?? {}) };
    if (
      patch.discountPricePoisha !== undefined &&
      patch.salePricePoisha === undefined
    ) {
      patch.salePricePoisha = patch.discountPricePoisha;
    }
    if (patch.isPublished !== undefined && patch.isActive === undefined) {
      patch.isActive = patch.isPublished;
    }

    const columnMap: Record<string, { column: string; json?: boolean }> = {
      slug: { column: 'slug' },
      categoryId: { column: 'category_id' },
      nameEn: { column: 'name_en' },
      nameBn: { column: 'name_bn' },
      descriptionEn: { column: 'description_en' },
      descriptionBn: { column: 'description_bn' },
      basePricePoisha: { column: 'base_price_poisha' },
      salePricePoisha: { column: 'sale_price_poisha' },
      costPoisha: { column: 'cost_poisha' },
      brand: { column: 'brand' },
      fabric: { column: 'fabric' },
      tags: { column: 'tags', json: true },
      images: { column: 'images', json: true },
      isActive: { column: 'is_active' },
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, spec] of Object.entries(columnMap)) {
      if (patch[key] !== undefined) {
        values.push(
          spec.json
            ? JSON.stringify(Array.isArray(patch[key]) ? patch[key] : [])
            : patch[key] === null && key === 'salePricePoisha'
              ? null
              : patch[key],
        );
        const placeholder = spec.json
          ? `$${values.length}::jsonb`
          : `$${values.length}`;
        sets.push(`${spec.column} = ${placeholder}`);
      }
    }
    if (sets.length === 0) return this.sanitizeProduct(mapProduct(existing));
    values.push(id);
    const row = await this.db.one(
      `UPDATE products SET ${sets.join(', ')} WHERE id = $${values.length} RETURNING *`,
      values,
    );
    return this.sanitizeProduct(mapProduct(row));
  }
}
