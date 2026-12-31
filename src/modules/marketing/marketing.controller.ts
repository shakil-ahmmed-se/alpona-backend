import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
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
import {
  assertOutletAccess,
  outletScopeIds,
  type AuthContext,
} from '../auth/auth.types';
import type {
  Campaign,
  ReturnRequestStatus,
  ReturnRequestType,
} from '../../db/database.types';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateReturnDto,
  CreateReviewDto,
  ReviewReplyDto,
  SubscribeNewsletterDto,
  UpdateReturnStatusDto,
  UpdateReviewApprovalDto,
} from './dto/marketing.dto';
import {
  ACTIVE_RETURN_STATUSES,
  isReturnTransitionAllowed,
} from './returns/return-transition.util';

@Controller()
export class MarketingController {
  constructor(
    private readonly db: DatabaseService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Resolves the customers row linked to an authenticated user. Older records
   * stored user ids directly in reviews/returns, so callers also accept
   * `user.userId` as a legacy identifier.
   */
  private async resolveCustomerRow(user: AuthContext) {
    const byUser = await this.db.one(
      'SELECT * FROM customers WHERE user_id = $1 LIMIT 1',
      [user.userId],
    );
    if (byUser) return byUser;
    return this.db.one('SELECT * FROM customers WHERE id = $1 LIMIT 1', [
      user.userId,
    ]);
  }

  private mapNewsletterSubscriber(
    row: {
      id: unknown;
      email: unknown;
      created_at?: unknown;
    },
    alreadySubscribed?: boolean,
  ) {
    const created = row.created_at;
    return {
      id: String(row.id ?? ''),
      email: String(row.email ?? ''),
      createdAt:
        created instanceof Date ? created.toISOString() : String(created ?? ''),
      ...(alreadySubscribed === undefined ? {} : { alreadySubscribed }),
    };
  }

  private async getReturnRequestRow(id: string) {
    return this.db.one(
      `SELECT r.*, o.order_number, o.outlet_id AS order_outlet_id,
              c.name AS customer_name
       FROM return_requests r
       LEFT JOIN orders o ON o.id = r.order_id
       LEFT JOIN customers c ON c.id = r.customer_id
       WHERE r.id = $1`,
      [id],
    );
  }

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
          'SELECT * FROM reviews WHERE is_approved = TRUE AND product_id = $1 ORDER BY created_at DESC, id DESC',
          [productId],
        )
      : await this.db.rows(
          'SELECT * FROM reviews WHERE is_approved = TRUE ORDER BY created_at DESC, id DESC LIMIT 200',
        );
    return rows.map(mapReview);
  }

  /** Staff moderation list: includes pending (unapproved) reviews and product names. */
  @RequirePermission('reviews:moderate')
  @Get('reviews/admin')
  async listReviewsAdmin(
    @Query('status') status?: string,
    @Query('productId') productId?: string,
  ) {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const normalized = String(status ?? '')
      .trim()
      .toLowerCase();
    if (normalized === 'pending' || normalized === 'unapproved') {
      conditions.push('r.is_approved = FALSE');
    } else if (normalized === 'approved') {
      conditions.push('r.is_approved = TRUE');
    }
    if (productId) {
      params.push(productId);
      conditions.push(`r.product_id = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await this.db.rows(
      `SELECT r.*, p.name_en AS product_name, p.name_bn AS product_name_bn
       FROM reviews r
       LEFT JOIN products p ON p.id = r.product_id
       ${where}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 500`,
      params,
    );
    return rows.map(mapReview);
  }

  @Post('reviews')
  async createReview(
    @CurrentUser() user: AuthContext,
    @Body() body: CreateReviewDto,
  ) {
    const product = await this.db.one(
      'SELECT id FROM products WHERE id = $1 LIMIT 1',
      [body.productId],
    );
    if (!product) throw new NotFoundException('Product not found');

    const customer = await this.resolveCustomerRow(user);
    const customerId = customer?.id ? String(customer.id) : user.userId;
    const fallbackName =
      (customer?.name ? String(customer.name) : '') ||
      (user.email ? user.email.split('@')[0] : '') ||
      'Verified Buyer';
    const customerName = body.customerName?.trim() || fallbackName;
    const comment = body.comment.trim();

    const duplicate = await this.db.one(
      'SELECT id FROM reviews WHERE product_id = $1 AND customer_id = $2 LIMIT 1',
      [body.productId, customerId],
    );
    if (duplicate) {
      throw new ConflictException(
        'You have already reviewed this product. Please edit or wait for moderation.',
      );
    }

    let verifiedPurchase = false;
    if (customer?.id) {
      const purchased = await this.db.one(
        `SELECT 1 AS found
         FROM orders o
         JOIN order_items oi ON oi.order_id = o.id
         WHERE o.customer_id = $1 AND oi.product_id = $2
           AND (o.status = 'DELIVERED' OR o.payment_status = 'PAID')
         LIMIT 1`,
        [String(customer.id), body.productId],
      );
      verifiedPurchase = Boolean(purchased);
    }

    const photoUrls = Array.isArray(body.photoUrls)
      ? body.photoUrls.map((url) => url.trim()).filter(Boolean)
      : [];
    const row = await this.db.one(
      `INSERT INTO reviews
         (id, product_id, customer_id, customer_name, rating, comment,
          photo_urls, is_approved, verified_purchase, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, TRUE, $8, $9)
       RETURNING *`,
      [
        `rev-${randomUUID().slice(0, 8)}`,
        body.productId,
        customerId,
        customerName,
        body.rating,
        comment,
        JSON.stringify(photoUrls),
        verifiedPurchase,
        new Date().toISOString(),
      ],
    );
    return mapReview(row);
  }

  @RequirePermission('reviews:moderate')
  @Patch('reviews/:id/approval')
  async setReviewApproval(
    @Param('id') id: string,
    @Body() body: UpdateReviewApprovalDto,
  ) {
    const row = await this.db.one(
      'UPDATE reviews SET is_approved = $2 WHERE id = $1 RETURNING *',
      [id, body.isApproved],
    );
    if (!row) throw new NotFoundException('Review not found');
    return mapReview(row);
  }

  @RequirePermission('reviews:moderate')
  @Post('reviews/:id/reply')
  async replyReview(@Param('id') id: string, @Body() body: ReviewReplyDto) {
    const reply = body.reply.trim();
    if (!reply) throw new BadRequestException('Reply cannot be empty');
    const row = await this.db.one(
      'UPDATE reviews SET seller_reply = $1 WHERE id = $2 RETURNING *',
      [reply, id],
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
  async createReturn(
    @CurrentUser() user: AuthContext,
    @Body() body: CreateReturnDto,
  ) {
    const orderRow = await this.db.one(
      'SELECT * FROM orders WHERE id = $1 LIMIT 1',
      [body.orderId],
    );
    if (!orderRow) throw new NotFoundException('Order not found');
    const customer = await this.resolveCustomerRow(user);
    const ownerIds = [customer?.id, user.userId]
      .filter((value): value is string => typeof value === 'string' && !!value)
      .map(String);
    if (!ownerIds.includes(String(orderRow.customer_id ?? ''))) {
      throw new ForbiddenException(
        'You can only request a return or exchange for your own orders',
      );
    }
    if (String(orderRow.status ?? '').toUpperCase() !== 'DELIVERED') {
      throw new BadRequestException(
        'Only delivered orders are eligible for return or exchange',
      );
    }
    const active = await this.db.one(
      `SELECT id FROM return_requests
       WHERE order_id = $1 AND status = ANY($2::text[])
       LIMIT 1`,
      [body.orderId, ACTIVE_RETURN_STATUSES],
    );
    if (active) {
      throw new ConflictException(
        'An active return or exchange request already exists for this order',
      );
    }
    const requestType: ReturnRequestType =
      body.requestType === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN';
    const id = `ret-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const customerId = customer?.id ? String(customer.id) : user.userId;
    await this.db.query(
      `INSERT INTO return_requests
         (id, order_id, customer_id, request_type, reason, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'REQUESTED', $6, $6)`,
      [id, body.orderId, customerId, requestType, body.reason.trim(), now],
    );
    const row = await this.getReturnRequestRow(id);
    return mapReturnRequest(row);
  }

  @Get('returns')
  async listReturns(@CurrentUser() user: AuthContext) {
    const baseSelect = `SELECT r.*, o.order_number, o.outlet_id AS order_outlet_id,
                               c.name AS customer_name
                        FROM return_requests r
                        LEFT JOIN orders o ON o.id = r.order_id
                        LEFT JOIN customers c ON c.id = r.customer_id`;
    if (user.role === 'customer') {
      const customer = await this.resolveCustomerRow(user);
      const ids = [customer?.id, user.userId]
        .filter(
          (value): value is string => typeof value === 'string' && !!value,
        )
        .map(String);
      if (ids.length === 0) return [];
      const rows = await this.db.rows(
        `${baseSelect}
         WHERE r.customer_id = ANY($1::text[])
         ORDER BY r.created_at DESC, r.id DESC`,
        [ids],
      );
      return rows.map(mapReturnRequest);
    }
    const outlets = outletScopeIds(user);
    const rows = outlets
      ? outlets.length === 0
        ? []
        : await this.db.rows(
            `${baseSelect}
             WHERE o.outlet_id = ANY($1::text[])
             ORDER BY r.created_at DESC, r.id DESC`,
            [outlets],
          )
      : await this.db.rows(
          `${baseSelect} ORDER BY r.created_at DESC, r.id DESC LIMIT 500`,
        );
    return rows.map(mapReturnRequest);
  }

  @RequirePermission('order:update:status')
  @Patch('returns/:id/status')
  async updateReturnStatus(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: UpdateReturnStatusDto,
  ) {
    const existing = await this.getReturnRequestRow(id);
    if (!existing) throw new NotFoundException('Return request not found');
    assertOutletAccess(user, String(existing.order_outlet_id ?? ''));
    const currentStatus = String(existing.status ?? '')
      .trim()
      .toUpperCase() as ReturnRequestStatus;
    const currentType: ReturnRequestType =
      existing.request_type === 'EXCHANGE' ? 'EXCHANGE' : 'RETURN';
    const nextStatus = body.status;
    if (!isReturnTransitionAllowed(currentType, currentStatus, nextStatus)) {
      throw new BadRequestException(
        `Cannot transition ${currentType.toLowerCase()} request from ${currentStatus} to ${nextStatus}`,
      );
    }
    const notes = body.adminNotes === undefined ? null : body.adminNotes.trim();
    await this.db.query(
      `UPDATE return_requests
       SET status = $2,
           admin_notes = COALESCE($3, admin_notes),
           updated_at = NOW()
       WHERE id = $1`,
      [id, nextStatus, notes],
    );
    await this.db.query(
      `INSERT INTO audit_logs
         (id, actor_id, actor_role, outlet_id, action, resource, resource_id, details)
       VALUES ($1, $2, $3, $4, 'RETURN_STATUS_UPDATE', 'return_request', $5, $6::jsonb)`,
      [
        `aud-${randomUUID()}`,
        user.userId,
        user.role,
        existing.order_outlet_id ?? null,
        id,
        JSON.stringify({
          from: currentStatus,
          to: nextStatus,
          type: currentType,
        }),
      ],
    );
    const row = await this.getReturnRequestRow(id);
    const mapped = mapReturnRequest(row);
    void this.notifications.sendReturnStatusChanged(mapped);
    return mapped;
  }

  @Public()
  @Post('newsletter')
  async subscribeNewsletter(@Body() body: SubscribeNewsletterDto) {
    const email = body.email.trim().toLowerCase();
    const existing = await this.db.one(
      'SELECT * FROM newsletter_subscribers WHERE email = $1 LIMIT 1',
      [email],
    );
    if (existing) return this.mapNewsletterSubscriber(existing, true);
    const now = new Date().toISOString();
    const inserted = await this.db.one(
      `INSERT INTO newsletter_subscribers (id, email, created_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING
       RETURNING *`,
      [`sub-${randomUUID().slice(0, 8)}`, email, now],
    );
    if (!inserted) {
      const raced = await this.db.one(
        'SELECT * FROM newsletter_subscribers WHERE email = $1 LIMIT 1',
        [email],
      );
      return this.mapNewsletterSubscriber(
        raced ?? {
          id: `sub-${randomUUID().slice(0, 8)}`,
          email,
          created_at: now,
        },
        true,
      );
    }
    void this.notifications.sendNewsletterWelcome(email);
    return this.mapNewsletterSubscriber(inserted, false);
  }

  @RequirePermission('coupons:write')
  @Get('newsletter/admin')
  async listNewsletterSubscribers() {
    const rows = await this.db.rows(
      'SELECT * FROM newsletter_subscribers ORDER BY created_at DESC, id DESC LIMIT 1000',
    );
    return rows.map((row) => this.mapNewsletterSubscriber(row));
  }

  @RequirePermission('coupons:write')
  @Delete('newsletter/admin/:id')
  async deleteNewsletterSubscriber(@Param('id') id: string) {
    const row = await this.db.one(
      'DELETE FROM newsletter_subscribers WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('Subscriber not found');
    return { deleted: true };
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
