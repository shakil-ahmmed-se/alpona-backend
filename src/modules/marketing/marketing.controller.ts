import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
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
  mapCampaign,
  mapCoupon,
  mapFlashSale,
  mapReturnRequest,
  mapReview,
} from '../../db/mappers';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import type { Campaign } from '../../db/database.types';

@Controller()
export class MarketingController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('coupons')
  async listCoupons() {
    const rows = await this.db.rows(
      'SELECT * FROM coupons WHERE is_active = TRUE ORDER BY id',
    );
    return rows.map(mapCoupon);
  }

  /** Staff view includes paused/expired coupons, unlike the public list. */
  @RequirePermission('coupons:write')
  @Get('coupons/admin')
  async listAllCoupons() {
    const rows = await this.db.rows(
      'SELECT * FROM coupons ORDER BY is_active DESC, code',
    );
    return rows.map(mapCoupon);
  }

  @RequirePermission('coupons:write')
  @Post('coupons')
  async createCoupon(@Body() body: any) {
    const code = String(body?.code ?? '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (code.length < 3) {
      throw new BadRequestException(
        'Coupon code must be at least 3 letters/numbers',
      );
    }
    const existing = await this.db.one(
      'SELECT id FROM coupons WHERE UPPER(code) = UPPER($1) LIMIT 1',
      [code],
    );
    if (existing) {
      throw new ConflictException(`Coupon "${code}" already exists`);
    }
    const rawType = String(body?.discountType ?? 'PERCENT').toUpperCase();
    const discountType: 'PERCENT' | 'FIXED_POISHA' =
      rawType === 'FIXED' ||
      rawType === 'FIXED_POISHA' ||
      rawType === 'FIXED_AMOUNT'
        ? 'FIXED_POISHA'
        : 'PERCENT';
    const value = Number(body?.value ?? body?.discountValue ?? 0);
    if (!Number.isFinite(value) || value <= 0) {
      throw new BadRequestException('Discount value must be a positive number');
    }
    if (discountType === 'PERCENT' && value > 90) {
      throw new BadRequestException('Percentage discount cannot exceed 90%');
    }
    const minOrderPoisha = Number(
      body?.minOrderPoisha ?? body?.minCartPoisha ?? 0,
    );
    if (!Number.isFinite(minOrderPoisha) || minOrderPoisha < 0) {
      throw new BadRequestException('Minimum order cannot be negative');
    }
    const maxDiscountPoisha =
      body?.maxDiscountPoisha !== undefined && body?.maxDiscountPoisha !== null
        ? Number(body.maxDiscountPoisha)
        : undefined;
    if (
      maxDiscountPoisha !== undefined &&
      (!Number.isFinite(maxDiscountPoisha) || maxDiscountPoisha < 0)
    ) {
      throw new BadRequestException('Max discount cannot be negative');
    }
    const expiresAt =
      typeof body?.expiresAt === 'string' && body.expiresAt
        ? body.expiresAt
        : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    if (Number.isNaN(new Date(expiresAt).getTime())) {
      throw new BadRequestException('Invalid expiry date');
    }
    const row = await this.db.one(
      `INSERT INTO coupons
         (id, code, discount_type, value, min_order_poisha, max_discount_poisha, is_active, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
       RETURNING *`,
      [
        `coup-${randomUUID().slice(0, 8)}`,
        code,
        discountType,
        Math.round(value),
        Math.round(minOrderPoisha),
        maxDiscountPoisha !== undefined ? Math.round(maxDiscountPoisha) : null,
        expiresAt,
      ],
    );
    return mapCoupon(row);
  }

  @RequirePermission('coupons:write')
  @Patch('coupons/:id')
  async updateCoupon(
    @Param('id') id: string,
    @Body() body: { isActive?: boolean },
  ) {
    if (typeof body?.isActive !== 'boolean') {
      throw new BadRequestException('isActive must be a boolean');
    }
    const row = await this.db.one(
      'UPDATE coupons SET is_active = $1 WHERE id = $2 RETURNING *',
      [body.isActive, id],
    );
    if (!row) throw new NotFoundException('Coupon not found');
    return mapCoupon(row);
  }

  @RequirePermission('coupons:write')
  @Delete('coupons/:id')
  async deleteCoupon(@Param('id') id: string) {
    const row = await this.db.one(
      'DELETE FROM coupons WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('Coupon not found');
    return { deleted: true };
  }

  @Public()
  @Get('flash-sales/active')
  async activeFlashSales() {
    const rows = await this.db.rows(
      `SELECT * FROM flash_sales
       WHERE is_active = TRUE AND starts_at <= NOW() AND ends_at >= NOW()
       ORDER BY starts_at`,
    );
    return rows.map(mapFlashSale);
  }

  /** Staff view includes paused/expired flash sales. */
  @RequirePermission('coupons:write')
  @Get('flash-sales/admin')
  async listAllFlashSales() {
    const rows = await this.db.rows(
      'SELECT * FROM flash_sales ORDER BY is_active DESC, starts_at DESC',
    );
    return rows.map(mapFlashSale);
  }

  @RequirePermission('coupons:write')
  @Post('flash-sales')
  async createFlashSale(@Body() body: any) {
    const title = String(body?.title ?? '').trim();
    if (!title) throw new BadRequestException('Title is required');
    const discountPercent = Number(body?.discountPercent ?? 0);
    if (
      !Number.isFinite(discountPercent) ||
      discountPercent <= 0 ||
      discountPercent > 90
    ) {
      throw new BadRequestException(
        'Discount percent must be between 1 and 90',
      );
    }
    const startsAt = body?.startsAt ? new Date(body.startsAt) : new Date();
    const endsAt = body?.endsAt
      ? new Date(body.endsAt)
      : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      throw new BadRequestException('Invalid date');
    }
    if (endsAt <= startsAt) {
      throw new BadRequestException('End must be after start');
    }
    const titleBn = String(body?.titleBn ?? title).trim();
    const row = await this.db.one(
      `INSERT INTO flash_sales (id, title_en, title_bn, discount_percent, product_ids, starts_at, ends_at, is_active)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, TRUE)
       RETURNING *`,
      [
        `fs-${randomUUID().slice(0, 8)}`,
        title,
        titleBn,
        Math.round(discountPercent),
        '[]',
        startsAt.toISOString(),
        endsAt.toISOString(),
      ],
    );
    return mapFlashSale(row);
  }

  @RequirePermission('coupons:write')
  @Patch('flash-sales/:id')
  async updateFlashSale(@Param('id') id: string, @Body() body: any) {
    const sets: string[] = [];
    const params: any[] = [];
    let i = 1;
    if (typeof body?.isActive === 'boolean') {
      sets.push(`is_active = $${i++}`);
      params.push(body.isActive);
    }
    if (typeof body?.title === 'string') {
      const trimmed = body.title.trim();
      sets.push(`title_en = $${i++}`, `title_bn = $${i++}`);
      params.push(trimmed, trimmed);
    }
    if (body?.endsAt) {
      const d = new Date(body.endsAt);
      if (Number.isNaN(d.getTime()))
        throw new BadRequestException('Invalid end date');
      sets.push(`ends_at = $${i++}`);
      params.push(d.toISOString());
    }
    if (sets.length === 0) throw new BadRequestException('Nothing to update');
    params.push(id);
    const row = await this.db.one(
      `UPDATE flash_sales SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`,
      params,
    );
    if (!row) throw new NotFoundException('Flash sale not found');
    return mapFlashSale(row);
  }

  @RequirePermission('coupons:write')
  @Delete('flash-sales/:id')
  async deleteFlashSale(@Param('id') id: string) {
    const row = await this.db.one(
      'DELETE FROM flash_sales WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('Flash sale not found');
    return { deleted: true };
  }

  /* ================= Promotional Campaigns ================= */

  @RequirePermission('coupons:write')
  @Get('campaigns/admin')
  async listAdminCampaigns() {
    const rows = await this.db.rows(
      'SELECT * FROM promotional_campaigns ORDER BY display_priority DESC, created_at DESC',
    );
    return rows.map(mapCampaign);
  }

  @Public()
  @Get('storefront/campaigns/active')
  async listActiveStorefrontCampaigns() {
    const now = new Date().toISOString();
    const rows = await this.db.rows(
      `SELECT * FROM promotional_campaigns
       WHERE status = 'published'
         AND start_date <= $1
         AND end_date >= $1
       ORDER BY display_priority DESC, created_at DESC`,
      [now],
    );
    return rows.map(mapCampaign);
  }

  @RequirePermission('coupons:write')
  @Get('campaigns/:id')
  async getCampaign(@Param('id') id: string) {
    const row = await this.db.one(
      'SELECT * FROM promotional_campaigns WHERE id = $1',
      [id],
    );
    if (!row) throw new NotFoundException('Campaign not found');
    return mapCampaign(row);
  }

  @RequirePermission('coupons:write')
  @Post('campaigns')
  async createCampaign(@Body() body: any) {
    const nameEn = String(body?.nameEn ?? body?.name ?? '').trim();
    const nameBn = String(body?.nameBn ?? nameEn).trim();
    if (!nameEn) {
      throw new BadRequestException('Campaign name is required');
    }
    const imageUrl = String(body?.imageUrl ?? '').trim();
    if (!imageUrl) {
      throw new BadRequestException('Campaign banner image is required');
    }
    const startDate = body?.startDate ? new Date(body.startDate) : new Date();
    const endDate = body?.endDate ? new Date(body.endDate) : null;
    if (Number.isNaN(startDate.getTime())) {
      throw new BadRequestException('Invalid start date');
    }
    if (!endDate || Number.isNaN(endDate.getTime())) {
      throw new BadRequestException('Invalid end date');
    }
    if (endDate <= startDate) {
      throw new BadRequestException('End date must be after start date');
    }
    const status =
      body?.status === 'published'
        ? 'published'
        : body?.status === 'inactive'
          ? 'inactive'
          : 'draft';
    const frequency =
      body?.displayFrequency === 'once_per_session' ||
      body?.displayFrequency === 'once_per_day'
        ? body.displayFrequency
        : 'every_visit';
    const priority = Number.isFinite(Number(body?.displayPriority))
      ? Number(body.displayPriority)
      : 0;
    const autoplayEnabled = body?.autoplayEnabled !== false;
    const autoplayInterval =
      Number.isFinite(Number(body?.autoplayInterval)) &&
      Number(body.autoplayInterval) > 0
        ? Number(body.autoplayInterval)
        : 5000;

    const row = await this.db.one(
      `INSERT INTO promotional_campaigns
         (id, name_en, name_bn, description_en, description_bn, image_url, cta_text, cta_url,
          start_date, end_date, display_priority, display_frequency, autoplay_enabled, autoplay_interval, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        `cmp-${randomUUID().slice(0, 8)}`,
        nameEn,
        nameBn,
        String(body?.descriptionEn ?? ''),
        String(body?.descriptionBn ?? ''),
        imageUrl,
        String(body?.ctaText ?? 'Shop Now'),
        String(body?.ctaUrl ?? '/'),
        startDate.toISOString(),
        endDate.toISOString(),
        priority,
        frequency,
        autoplayEnabled,
        autoplayInterval,
        status,
      ],
    );
    return mapCampaign(row);
  }

  @RequirePermission('coupons:write')
  @Patch('campaigns/:id')
  async updateCampaign(@Param('id') id: string, @Body() body: any) {
    const row = await this.db.one(
      'SELECT * FROM promotional_campaigns WHERE id = $1',
      [id],
    );
    if (!row) throw new NotFoundException('Campaign not found');

    const sets: string[] = [];
    const params: any[] = [];
    let i = 1;

    const maybeString = (key: string, col: string) => {
      if (typeof body?.[key] === 'string') {
        sets.push(`${col} = $${i++}`);
        params.push(body[key].trim());
      }
    };
    const maybeNumber = (key: string, col: string) => {
      if (
        body?.[key] !== undefined &&
        body?.[key] !== null &&
        Number.isFinite(Number(body[key]))
      ) {
        sets.push(`${col} = $${i++}`);
        params.push(Number(body[key]));
      }
    };
    const maybeBoolean = (key: string, col: string) => {
      if (typeof body?.[key] === 'boolean') {
        sets.push(`${col} = $${i++}`);
        params.push(body[key]);
      }
    };

    maybeString('nameEn', 'name_en');
    maybeString('nameBn', 'name_bn');
    maybeString('descriptionEn', 'description_en');
    maybeString('descriptionBn', 'description_bn');
    maybeString('imageUrl', 'image_url');
    maybeString('ctaText', 'cta_text');
    maybeString('ctaUrl', 'cta_url');
    if (body?.startDate) {
      const d = new Date(body.startDate);
      if (Number.isNaN(d.getTime()))
        throw new BadRequestException('Invalid start date');
      sets.push(`start_date = $${i++}`);
      params.push(d.toISOString());
    }
    if (body?.endDate) {
      const d = new Date(body.endDate);
      if (Number.isNaN(d.getTime()))
        throw new BadRequestException('Invalid end date');
      sets.push(`end_date = $${i++}`);
      params.push(d.toISOString());
    }
    maybeNumber('displayPriority', 'display_priority');
    maybeNumber('autoplayInterval', 'autoplay_interval');
    maybeBoolean('autoplayEnabled', 'autoplay_enabled');
    if (
      body?.status === 'draft' ||
      body?.status === 'published' ||
      body?.status === 'inactive'
    ) {
      sets.push(`status = $${i++}`);
      params.push(body.status);
    }
    if (
      body?.displayFrequency === 'every_visit' ||
      body?.displayFrequency === 'once_per_session' ||
      body?.displayFrequency === 'once_per_day'
    ) {
      sets.push(`display_frequency = $${i++}`);
      params.push(body.displayFrequency);
    }
    sets.push(`updated_at = NOW()`);

    if (sets.length <= 1) throw new BadRequestException('Nothing to update');

    params.push(id);
    const updated = await this.db.one(
      `UPDATE promotional_campaigns SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`,
      params,
    );
    return mapCampaign(updated);
  }

  @RequirePermission('coupons:write')
  @Patch('campaigns/:id/status')
  async setCampaignStatus(
    @Param('id') id: string,
    @Body() body: { status: string },
  ) {
    if (
      body?.status !== 'draft' &&
      body?.status !== 'published' &&
      body?.status !== 'inactive'
    ) {
      throw new BadRequestException('Invalid status');
    }
    const row = await this.db.one(
      'UPDATE promotional_campaigns SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [body.status, id],
    );
    if (!row) throw new NotFoundException('Campaign not found');
    return mapCampaign(row);
  }

  @RequirePermission('coupons:write')
  @Delete('campaigns/:id')
  async deleteCampaign(@Param('id') id: string) {
    const row = await this.db.one(
      'DELETE FROM promotional_campaigns WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('Campaign not found');
    return { deleted: true };
  }

  @Public()
  @Get('reviews')
  async listReviews(@Query('productId') productId?: string) {
    const rows = productId
      ? await this.db.rows(
          'SELECT * FROM reviews WHERE is_approved = TRUE AND product_id = $1 ORDER BY created_at DESC',
          [productId],
        )
      : await this.db.rows(
          'SELECT * FROM reviews WHERE is_approved = TRUE ORDER BY created_at DESC',
        );
    return rows.map(mapReview);
  }

  @Post('reviews')
  async createReview(@CurrentUser() user: AuthContext, @Body() body: any) {
    const row = await this.db.one(
      `INSERT INTO reviews
         (id, product_id, customer_id, customer_name, rating, comment, photo_urls, is_approved, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, TRUE, $8)
       RETURNING *`,
      [
        `rev-${randomUUID().slice(0, 8)}`,
        body.productId,
        user.userId,
        body.customerName || 'Verified Buyer',
        Math.min(5, Math.max(1, Number(body.rating) || 5)),
        String(body.comment || ''),
        JSON.stringify(Array.isArray(body.photoUrls) ? body.photoUrls : []),
        new Date().toISOString(),
      ],
    );
    return mapReview(row);
  }

  @RequirePermission('reviews:moderate')
  @Post('reviews/:id/reply')
  async replyReview(@Param('id') id: string, @Body() body: { reply: string }) {
    const row = await this.db.one(
      'UPDATE reviews SET seller_reply = $1 WHERE id = $2 RETURNING *',
      [body.reply, id],
    );
    if (!row) throw new NotFoundException('Review not found');
    return mapReview(row);
  }

  @RequirePermission('reviews:moderate')
  @Delete('reviews/:id')
  async deleteReview(@Param('id') id: string) {
    const row = await this.db.one(
      'DELETE FROM reviews WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('Review not found');
    return { deleted: true };
  }

  @Post('returns')
  async createReturn(@CurrentUser() user: AuthContext, @Body() body: any) {
    const row = await this.db.one(
      `INSERT INTO return_requests (id, order_id, customer_id, reason, status, created_at)
       VALUES ($1, $2, $3, $4, 'REQUESTED', $5)
       RETURNING *`,
      [
        `ret-${randomUUID().slice(0, 8)}`,
        body.orderId,
        user.userId,
        body.reason,
        new Date().toISOString(),
      ],
    );
    return mapReturnRequest(row);
  }

  @Get('returns')
  async listReturns(@CurrentUser() user: AuthContext) {
    const rows =
      user.role === 'customer'
        ? await this.db.rows(
            'SELECT * FROM return_requests WHERE customer_id = $1 ORDER BY created_at DESC',
            [user.userId],
          )
        : await this.db.rows(
            'SELECT * FROM return_requests ORDER BY created_at DESC',
          );
    return rows.map(mapReturnRequest);
  }

  @RequirePermission('order:update:status')
  @Patch('returns/:id/status')
  async updateReturnStatus(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { status: string; adminNotes?: string },
  ) {
    const allowed = new Set([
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
    ]);
    const status = String(body?.status ?? '')
      .trim()
      .toUpperCase();
    if (!allowed.has(status)) {
      throw new BadRequestException('Invalid return status');
    }
    const row = await this.db.one(
      `UPDATE return_requests
       SET status = $2,
           admin_notes = COALESCE($3, admin_notes),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, status, body?.adminNotes ?? null],
    );
    if (!row) throw new NotFoundException('Return request not found');
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'RETURN_STATUS_UPDATE', 'return_request', $4, $5::jsonb)`,
      [
        `aud-${randomUUID()}`,
        user.userId,
        user.role,
        id,
        JSON.stringify({ status }),
      ],
    );
    return mapReturnRequest(row);
  }

  @Public()
  @Post('newsletter')
  async subscribeNewsletter(@Body() body: { email: string }) {
    const email = String(body?.email ?? '')
      .trim()
      .toLowerCase();
    if (!email) {
      throw new BadRequestException('Email is required');
    }
    const now = new Date().toISOString();
    const row = await this.db.one(
      `INSERT INTO newsletter_subscribers (id, email, created_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
       RETURNING *`,
      [`sub-${randomUUID().slice(0, 8)}`, email, now],
    );
    return {
      id: row!.id,
      email: row!.email,
      createdAt:
        row!.created_at instanceof Date
          ? row!.created_at.toISOString()
          : String(row!.created_at ?? now),
    };
  }

  @Public()
  @Get('fcommerce/share-link')
  shareLink(@Query('sku') sku: string, @Query('outletId') outletId?: string) {
    const base = process.env.FRONTEND_ORIGIN || 'http://localhost:3000';
    return {
      url: `${base}/p?sku=${encodeURIComponent(sku || '')}&outlet=${encodeURIComponent(outletId || 'out-dhanmondi')}`,
    };
  }
}
