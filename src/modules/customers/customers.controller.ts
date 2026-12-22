import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { normalizeBdPhone } from '../../common/utils/phone.util';
import { DatabaseService } from '../../db/database.service';
import { CurrentUser, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';

@Controller()
export class CustomersController {
  constructor(private readonly db: DatabaseService) {}

  @RequirePermission('customers:read')
  @Get('customers')
  listCustomers() {
    return this.db.customers;
  }

  @RequirePermission('customers:read')
  @Get('customers/by-phone/:phone')
  getByPhone(@Param('phone') rawPhone: string) {
    const phone = normalizeBdPhone(rawPhone);
    const cust = this.db.customers.find((c) => c.phone === phone);
    if (!cust) throw new NotFoundException('Customer not found');
    return cust;
  }

  @RequirePermission('customers:read')
  @Get('customers/:id')
  getCustomer(@Param('id') id: string) {
    const cust = this.db.customers.find((c) => c.id === id);
    if (!cust) throw new NotFoundException('Customer not found');
    return cust;
  }

  @RequirePermission('customers:block')
  @Patch('customers/:id/block')
  blockCustomer(
    @Param('id') id: string,
    @Body() body: { isBlocked: boolean; blockReason?: string },
  ) {
    const cust = this.db.customers.find((c) => c.id === id);
    if (!cust) throw new NotFoundException('Customer not found');
    cust.isBlocked = body.isBlocked;
    cust.blockReason = body.blockReason;
    return cust;
  }

  @Get('addresses')
  listMyAddresses(@CurrentUser() user: AuthContext) {
    const cust = this.db.customers.find((c) => c.userId === user.userId);
    if (!cust) return [];
    return this.db.addresses.filter((a) => a.customerId === cust.id);
  }

  @Post('addresses')
  createAddress(@CurrentUser() user: AuthContext, @Body() body: any) {
    const cust = this.db.customers.find((c) => c.userId === user.userId);
    const customerId = cust?.id ?? user.userId;
    const address = {
      id: `addr-${randomUUID().slice(0, 8)}`,
      customerId,
      label: body.label || 'Home',
      division: body.division,
      district: body.district,
      upazila: body.upazila,
      streetAddress: body.streetAddress,
      phone: normalizeBdPhone(body.phone),
      isDefault: Boolean(body.isDefault),
    };
    this.db.addresses.push(address);
    return address;
  }

  @Delete('addresses/:id')
  deleteAddress(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    const cust = this.db.customers.find((c) => c.userId === user.userId);
    const idx = this.db.addresses.findIndex(
      (a) => a.id === id && a.customerId === (cust?.id ?? user.userId),
    );
    if (idx === -1) throw new NotFoundException('Address not found');
    this.db.addresses.splice(idx, 1);
    return { deleted: true };
  }

  @Get('loyalty/me')
  myLoyalty(@CurrentUser() user: AuthContext) {
    const cust = this.db.customers.find((c) => c.userId === user.userId);
    const entries = cust
      ? this.db.loyaltyLedger.filter((l) => l.customerId === cust.id)
      : [];
    const points = entries.reduce((s, e) => s + e.points, 0);
    return { points, entries };
  }
}
