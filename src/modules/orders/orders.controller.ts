import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { RateLimit } from '../../common/guards/rate-limit.guard';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import { CheckoutDto, StaffOrderDto } from './dto/checkout.dto';
import {
  CancelTrackedOrderDto,
  TrackOrderQueryDto,
} from './dto/track-order.dto';
import { OrdersService } from './orders.service';
import { verifyPaymentResultToken } from '../../common/utils/payment-result-token.util';

@Controller()
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Public()
  @RateLimit(20, 60_000)
  @Post('checkout')
  checkout(
    @Body() body: CheckoutDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request & { user?: AuthContext },
  ) {
    // Public checkout: guests have no token, but a signed-in customer's JWT
    // (populated by the guard on public routes) links the order to their account.
    return this.ordersService.checkout(body, idempotencyKey, req.user);
  }

  @Get('orders')
  listOrders(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    return this.ordersService.listOrders(user, outletId);
  }

  @RequirePermission('order:create:social')
  @Post('orders/staff')
  createStaffOrder(
    @CurrentUser() user: AuthContext,
    @Body() body: StaffOrderDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.ordersService.createStaffOrder(user, body, idempotencyKey);
  }

  @Public()
  @RateLimit(20, 60_000)
  @Get('orders/track')
  trackOrder(@Query() query: TrackOrderQueryDto) {
    return this.ordersService.trackOrder(query.orderNumber, query.phone);
  }

  @Public()
  @RateLimit(10, 60_000)
  @Post('orders/track/cancel')
  cancelTrackedOrder(@Body() body: CancelTrackedOrderDto) {
    return this.ordersService.cancelTrackedOrder(
      body.orderNumber,
      body.phone,
      body.reason,
    );
  }

  // NOTE: keep this static route ABOVE `orders/:id` so Nest matches it before
  // the parameterised `:id` route (which requires a bearer token).
  @Public()
  @RateLimit(30, 60_000)
  @Get('orders/payment-result')
  getPaidPaymentResult(@Query('token') token?: string) {
    const id = token ? verifyPaymentResultToken(token) : null;
    if (!id) throw new NotFoundException('Payment result expired or invalid');
    return this.ordersService.getPaidOrderForPaymentResult(id);
  }

  @Get('orders/:id')
  getOrder(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    return this.ordersService.getOrderWithItems(user, id);
  }

  @Get('orders/:id/bundle')
  getOrderBundle(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    return this.ordersService.getOrderBundle(user, id);
  }

  @RequirePermission('order:update:status')
  @Patch('orders/:id/status')
  updateStatus(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { status: string },
  ) {
    return this.ordersService.updateStatus(user, id, body.status);
  }

  @RequirePermission('payment:collect_cod')
  @Post('orders/:id/collect-cod')
  collectCod(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { amountPoisha?: number },
  ) {
    return this.ordersService.collectCod(user, id, body?.amountPoisha);
  }

  @RequirePermission('courier:book')
  @Post('orders/:id/courier')
  assignCourier(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body()
    body: { partner?: string; courierPartner?: string; trackingId?: string },
  ) {
    return this.ordersService.assignCourier(
      user,
      id,
      body.partner ?? body.courierPartner ?? '',
      body.trackingId,
    );
  }

  @RequirePermission('payment:collect_cod')
  @Post('orders/:id/reconcile-cod')
  reconcileCod(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    return this.ordersService.reconcileCod(user, id);
  }

  @RequirePermission('order:refund')
  @Post('orders/:id/refund')
  refundOrder(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { amountPoisha: number; reason: string; restock?: boolean },
  ) {
    return this.ordersService.refundOrder(
      user,
      id,
      body.amountPoisha,
      body.reason,
      body.restock !== false,
    );
  }

  @RequirePermission('order:read:outlet')
  @Get('shipments')
  async listShipments(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    const orders = await this.ordersService.listOrders(user, outletId);
    return orders.filter((o) => Boolean(o.courierPartner));
  }

  @Get('invoices/:orderId')
  getInvoice(
    @CurrentUser() user: AuthContext,
    @Param('orderId') orderId: string,
  ) {
    return this.ordersService.getInvoice(user, orderId);
  }
}
