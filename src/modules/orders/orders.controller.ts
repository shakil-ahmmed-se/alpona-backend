import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { RateLimit } from '../../common/guards/rate-limit.guard';
import { OrderStatus, PaymentMethod } from '../../db/database.types';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import { OrdersService } from './orders.service';

@Controller()
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Public()
  @RateLimit(20, 60_000)
  @Post('checkout')
  checkout(
    @Body() body: any,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.ordersService.checkout(body, idempotencyKey);
  }

  @Get('orders')
  listOrders(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    return this.ordersService.listOrders(user, outletId);
  }

  @RequirePermission('orders:write')
  @Post('orders/staff')
  createStaffOrder(
    @CurrentUser() user: AuthContext,
    @Body()
    body: {
      outletId: string;
      channel: 'POS' | 'SOCIAL';
      customerName: string;
      customerPhone: string;
      items: Array<{ sku: string; quantity: number }>;
      discountPercent?: number;
      paymentMethod: PaymentMethod;
    },
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.ordersService.createStaffOrder(user, body, idempotencyKey);
  }

  @Public()
  @Get('orders/track')
  trackOrder(
    @Query('orderNumber') orderNumber: string,
    @Query('phone') phone: string,
  ) {
    return this.ordersService.trackOrder(orderNumber, phone);
  }

  @Public()
  @Post('orders/track/cancel')
  cancelTrackedOrder(@Body() body: { orderNumber: string; phone: string }) {
    return this.ordersService.cancelTrackedOrder(body.orderNumber, body.phone);
  }

  @Get('orders/:id')
  getOrder(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    return this.ordersService.getOrder(user, id);
  }

  @Get('orders/:id/bundle')
  getOrderBundle(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    return this.ordersService.getOrderBundle(user, id);
  }

  @RequirePermission('orders:write')
  @Patch('orders/:id/status')
  updateStatus(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { status: OrderStatus },
  ) {
    return this.ordersService.updateStatus(user, id, body.status);
  }

  @RequirePermission('orders:write')
  @Post('orders/:id/collect-cod')
  collectCod(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { amountPoisha: number },
  ) {
    return this.ordersService.collectCod(user, id, body.amountPoisha);
  }

  @RequirePermission('orders:write')
  @Post('orders/:id/courier')
  assignCourier(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { partner: string; trackingId?: string },
  ) {
    return this.ordersService.assignCourier(
      user,
      id,
      body.partner,
      body.trackingId,
    );
  }

  @RequirePermission('orders:reconcile_cod')
  @Post('orders/:id/reconcile-cod')
  reconcileCod(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    return this.ordersService.reconcileCod(user, id);
  }

  @RequirePermission('orders:refund')
  @Post('orders/:id/refund')
  refundOrder(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() body: { amountPoisha: number; reason: string },
  ) {
    return this.ordersService.refundOrder(
      user,
      id,
      body.amountPoisha,
      body.reason,
    );
  }

  @RequirePermission('orders:read')
  @Get('shipments')
  listShipments(@CurrentUser() user: AuthContext) {
    return this.ordersService
      .listOrders(user)
      .filter((o) => Boolean(o.courierPartner));
  }

  @Get('invoices/:orderId')
  getInvoice(
    @CurrentUser() user: AuthContext,
    @Param('orderId') orderId: string,
  ) {
    return this.ordersService.getInvoice(user, orderId);
  }
}
