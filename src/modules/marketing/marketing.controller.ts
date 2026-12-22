import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';

@Controller()
export class MarketingController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get('coupons')
  listCoupons() {
    return this.db.coupons.filter((c) => c.isActive);
  }

  @RequirePermission('coupons:write')
  @Post('coupons')
  createCoupon(@Body() body: any) {
    const coupon = {
      id: `coup-${randomUUID().slice(0, 8)}`,
      code: String(body.code).trim().toUpperCase(),
      discountType: body.discountType || 'PERCENT',
      value: Number(body.value),
      minOrderPoisha: Number(body.minOrderPoisha ?? 0),
      maxDiscountPoisha: body.maxDiscountPoisha
        ? Number(body.maxDiscountPoisha)
        : undefined,
      isActive: true,
      expiresAt: body.expiresAt,
    };
    this.db.coupons.push(coupon);
    return coupon;
  }

  @RequirePermission('coupons:write')
  @Delete('coupons/:id')
  deleteCoupon(@Param('id') id: string) {
    const idx = this.db.coupons.findIndex((c) => c.id === id);
    if (idx === -1) throw new NotFoundException('Coupon not found');
    this.db.coupons.splice(idx, 1);
    return { deleted: true };
  }

  @Public()
  @Get('flash-sales/active')
  activeFlashSales() {
    const now = Date.now();
    return this.db.flashSales.filter(
      (fs) =>
        fs.isActive &&
        new Date(fs.startsAt).getTime() <= now &&
        new Date(fs.endsAt).getTime() >= now,
    );
  }

  @Public()
  @Get('reviews')
  listReviews(@Query('productId') productId?: string) {
    return this.db.reviews.filter(
      (r) => r.isApproved && (!productId || r.productId === productId),
    );
  }

  @Post('reviews')
  createReview(@CurrentUser() user: AuthContext, @Body() body: any) {
    const review = {
      id: `rev-${randomUUID().slice(0, 8)}`,
      productId: body.productId,
      customerId: user.userId,
      customerName: body.customerName || 'Verified Buyer',
      rating: Math.min(5, Math.max(1, Number(body.rating))),
      comment: String(body.comment || ''),
      photoUrls: Array.isArray(body.photoUrls) ? body.photoUrls : [],
      isApproved: true,
      createdAt: new Date().toISOString(),
    };
    this.db.reviews.push(review);
    return review;
  }

  @RequirePermission('reviews:moderate')
  @Post('reviews/:id/reply')
  replyReview(@Param('id') id: string, @Body() body: { reply: string }) {
    const rev = this.db.reviews.find((r) => r.id === id);
    if (!rev) throw new NotFoundException('Review not found');
    rev.sellerReply = body.reply;
    return rev;
  }

  @RequirePermission('reviews:moderate')
  @Delete('reviews/:id')
  deleteReview(@Param('id') id: string) {
    const idx = this.db.reviews.findIndex((r) => r.id === id);
    if (idx === -1) throw new NotFoundException('Review not found');
    this.db.reviews.splice(idx, 1);
    return { deleted: true };
  }

  @Post('returns')
  createReturn(@CurrentUser() user: AuthContext, @Body() body: any) {
    const ret = {
      id: `ret-${randomUUID().slice(0, 8)}`,
      orderId: body.orderId,
      customerId: user.userId,
      reason: body.reason,
      status: 'REQUESTED' as const,
      createdAt: new Date().toISOString(),
    };
    this.db.returnRequests.push(ret);
    return ret;
  }

  @Get('returns')
  listReturns(@CurrentUser() user: AuthContext) {
    if (user.role === 'customer') {
      return this.db.returnRequests.filter((r) => r.customerId === user.userId);
    }
    return this.db.returnRequests;
  }

  @Public()
  @Post('support/contact')
  contactSupport(@Body() body: any) {
    const msg = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      name: body.name,
      email: body.email,
      phone: body.phone,
      message: body.message,
      createdAt: new Date().toISOString(),
    };
    this.db.contactMessages.push(msg);
    return msg;
  }

  @Public()
  @Post('newsletter')
  subscribeNewsletter(@Body() body: { email: string }) {
    const sub = {
      id: `sub-${randomUUID().slice(0, 8)}`,
      email: body.email,
      createdAt: new Date().toISOString(),
    };
    this.db.newsletterSubscribers.push(sub);
    return sub;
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
