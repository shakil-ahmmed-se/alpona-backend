import {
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
import { Product, ProductVariant } from '../../db/database.types';
import { Public, RequirePermission } from '../auth/auth.guard';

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

  @Public()
  @Get('outlets')
  listOutlets() {
    return this.db.outlets.filter((o) => o.isActive);
  }

  @RequirePermission('outlets:write')
  @Post('outlets')
  createOutlet(@Body() body: any) {
    const outlet = {
      id: `out-${randomUUID().slice(0, 8)}`,
      code: body.code,
      nameEn: body.nameEn,
      nameBn: body.nameBn || body.nameEn,
      city: body.city,
      address: body.address,
      phone: body.phone,
      isActive: true,
    };
    this.db.outlets.push(outlet);
    return outlet;
  }

  @RequirePermission('outlets:write')
  @Patch('outlets/:id')
  updateOutlet(@Param('id') id: string, @Body() body: any) {
    const outlet = this.db.outlets.find((o) => o.id === id);
    if (!outlet) throw new NotFoundException('Outlet not found');
    Object.assign(outlet, body);
    return outlet;
  }

  @Public()
  @Get('delivery-zones')
  listDeliveryZones() {
    return this.db.deliveryZones.filter((z) => z.isActive);
  }

  @RequirePermission('zones:write')
  @Post('delivery-zones')
  createZone(@Body() body: any) {
    const zone = {
      id: `zone-${randomUUID().slice(0, 8)}`,
      nameEn: body.nameEn,
      nameBn: body.nameBn || body.nameEn,
      feePoisha: Number(body.feePoisha),
      freeThresholdPoisha: Number(body.freeThresholdPoisha ?? 0),
      estimatedDays: body.estimatedDays || '2-4 days',
      isActive: true,
    };
    this.db.deliveryZones.push(zone);
    return zone;
  }

  @RequirePermission('zones:write')
  @Patch('delivery-zones/:id')
  updateZone(@Param('id') id: string, @Body() body: any) {
    const zone = this.db.deliveryZones.find((z) => z.id === id);
    if (!zone) throw new NotFoundException('Delivery zone not found');
    Object.assign(zone, body);
    return zone;
  }

  @Public()
  @Get('categories')
  listCategories() {
    return this.db.categories.filter((c) => c.isActive);
  }

  @Public()
  @Get('catalog/index')
  catalogIndex() {
    return {
      categories: this.db.categories.filter((c) => c.isActive),
      outlets: this.db.outlets.filter((o) => o.isActive),
      products: this.db.products
        .filter((p) => p.isActive)
        .map((p) => this.sanitizeProduct(p)),
      variants: this.db.variants.map((v) => this.sanitizeVariant(v)),
      colors: [...new Set(this.db.variants.map((v) => v.color))],
      sizes: [...new Set(this.db.variants.map((v) => v.size))],
    };
  }

  @Public()
  @Get('products')
  listProducts(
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
    let items = this.db.products.filter((p) => p.isActive);

    if (category) {
      const cat = this.db.categories.find(
        (c) => c.id === category || c.slug === category,
      );
      items = items.filter((p) => p.categoryId === (cat?.id ?? category));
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
        let vars = this.db.variants.filter((v) => v.productId === p.id);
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
          const invRows = this.db.inventory.filter(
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
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const sizeNum = Math.min(100, Math.max(1, Number(pageSize) || 20));
    const total = enriched.length;
    const data = enriched.slice((pageNum - 1) * sizeNum, pageNum * sizeNum);

    return { data, total, page: pageNum, pageSize: sizeNum };
  }

  @Public()
  @Get('products/batch')
  getProductsBatch(@Query('ids') ids?: string) {
    const requested = (ids ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (requested.length === 0) return [];
    const found = this.db.products.filter(
      (p) => p.isActive && requested.includes(p.id),
    );
    return found.map((product) => {
      const variants = this.db.variants
        .filter((v) => v.productId === product.id)
        .map((v) => ({
          ...this.sanitizeVariant(v),
          availableStock: this.db.inventory
            .filter((i) => i.variantId === v.id)
            .reduce((s, r) => s + Math.max(0, r.onHand - r.reserved), 0),
        }));
      return { ...this.sanitizeProduct(product), variants };
    });
  }

  @Public()
  @Get('products/:slug/related')
  getRelatedProducts(
    @Param('slug') slug: string,
    @Query('limit') limitRaw?: string,
  ) {
    const product = this.db.products.find(
      (p) => p.isActive && p.slug === slug,
    );
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    const parsedLimit = Number(limitRaw);
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.floor(parsedLimit), 12)
        : 3;
    return this.db.products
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
  getProductBySlug(@Param('slug') slug: string) {
    const product = this.db.products.find(
      (p) => p.isActive && p.slug === slug,
    );
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    const variants = this.db.variants
      .filter((v) => v.productId === product.id)
      .map((v) => this.sanitizeVariant(v));
    const variantIds = new Set(variants.map((v) => v.id));
    const inventory = this.db.inventory.filter((inv) =>
      variantIds.has(inv.variantId),
    );
    return {
      product: this.sanitizeProduct(product),
      variants,
      inventory,
    };
  }

  @RequirePermission('catalog:write')
  @Post('products/with-variants')
  createProductWithVariants(@Body() body: any) {
    const now = new Date().toISOString();
    const product: Product = {
      id: `prod-${randomUUID().slice(0, 8)}`,
      slug: body.slug || `product-${Date.now()}`,
      categoryId: body.categoryId,
      nameEn: body.nameEn,
      nameBn: body.nameBn || body.nameEn,
      descriptionEn: body.descriptionEn || '',
      descriptionBn: body.descriptionBn || '',
      basePricePoisha: Number(body.basePricePoisha),
      salePricePoisha: body.salePricePoisha
        ? Number(body.salePricePoisha)
        : undefined,
      costPoisha: Number(body.costPoisha ?? 0),
      images: Array.isArray(body.images) ? body.images : [],
      isActive: true,
      createdAt: now,
    };
    this.db.products.push(product);

    const createdVariants: ProductVariant[] = (body.variants || []).map(
      (v: any) => {
        const variant: ProductVariant = {
          id: `var-${randomUUID().slice(0, 8)}`,
          productId: product.id,
          sku: v.sku,
          color: v.color,
          size: v.size,
          pricePoisha: Number(v.pricePoisha ?? product.basePricePoisha),
          salePricePoisha: v.salePricePoisha
            ? Number(v.salePricePoisha)
            : product.salePricePoisha,
          costPoisha: Number(v.costPoisha ?? product.costPoisha),
          imageUrl: v.imageUrl,
        };
        this.db.variants.push(variant);
        return variant;
      },
    );

    return {
      ...this.sanitizeProduct(product),
      variants: createdVariants.map((v) => this.sanitizeVariant(v)),
    };
  }

  @Public()
  @Get('products/:idOrSlug')
  getProduct(@Param('idOrSlug') idOrSlug: string) {
    const product = this.db.products.find(
      (p) => p.id === idOrSlug || p.slug === idOrSlug,
    );
    if (!product) throw new NotFoundException('Product not found');
    const variants = this.db.variants
      .filter((v) => v.productId === product.id)
      .map((v) => ({
        ...this.sanitizeVariant(v),
        availableStock: this.db.inventory
          .filter((i) => i.variantId === v.id)
          .reduce((s, r) => s + Math.max(0, r.onHand - r.reserved), 0),
      }));
    return { ...this.sanitizeProduct(product), variants };
  }

  @RequirePermission('catalog:write')
  @Patch('products/:id')
  updateProduct(@Param('id') id: string, @Body() body: any) {
    const product = this.db.products.find((p) => p.id === id);
    if (!product) throw new NotFoundException('Product not found');
    Object.assign(product, body);
    return this.sanitizeProduct(product);
  }
}
