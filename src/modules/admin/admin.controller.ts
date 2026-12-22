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
import { hashPassword } from '../../common/utils/crypto.util';
import { DatabaseService } from '../../db/database.service';
import { UserRole } from '../../db/database.types';
import { CurrentUser, RequirePermission } from '../auth/auth.guard';
import { type AuthContext, scopeByOutlets } from '../auth/auth.types';

@Controller()
export class AdminController {
  constructor(private readonly db: DatabaseService) {}

  @RequirePermission('settings:manage')
  @Get('settings')
  getSettings() {
    return this.db.settings;
  }

  @RequirePermission('settings:manage')
  @Patch('settings')
  updateSettings(@Body() body: Record<string, unknown>) {
    Object.assign(this.db.settings, body);
    return this.db.settings;
  }

  @RequirePermission('staff:manage')
  @Get('staff')
  listStaff() {
    return this.db.users
      .filter((u) => u.role !== 'customer')
      .map(({ passwordHash: _pw, ...safe }) => safe);
  }

  @RequirePermission('staff:manage')
  @Post('staff')
  createStaff(
    @Body()
    body: {
      name: string;
      email: string;
      phone?: string;
      password: string;
      role: UserRole;
      outletIds: string[];
    },
  ) {
    const user = {
      id: `usr-${randomUUID().slice(0, 8)}`,
      name: body.name,
      email: body.email,
      phone: body.phone,
      passwordHash: hashPassword(body.password),
      role: body.role,
      outletIds: body.outletIds || [],
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    this.db.users.push(user);
    const { passwordHash: _pw, ...safe } = user;
    return safe;
  }

  @RequirePermission('staff:manage')
  @Patch('staff/:id')
  updateStaff(@Param('id') id: string, @Body() body: any) {
    const user = this.db.users.find((u) => u.id === id);
    if (!user) throw new NotFoundException('Staff user not found');
    if (body.password) {
      user.passwordHash = hashPassword(body.password);
    }
    const { password: _pw, ...rest } = body;
    Object.assign(user, rest);
    const { passwordHash: _hash, ...safe } = user;
    return safe;
  }

  @RequirePermission('reports:read')
  @Get('reports/summary')
  reportsSummary(
    @CurrentUser() user: AuthContext,
    @Query('outletId') outletId?: string,
  ) {
    let orders = scopeByOutlets(user, this.db.orders);
    if (outletId && outletId !== 'ALL') {
      orders = orders.filter((o) => o.outletId === outletId);
    }
    const totalRevenuePoisha = orders
      .filter((o) => o.status !== 'CANCELLED' && o.status !== 'REFUNDED')
      .reduce((s, o) => s + o.grandTotalPoisha, 0);
    return {
      totalOrders: orders.length,
      totalRevenuePoisha,
      paidOrders: orders.filter((o) => o.paymentStatus === 'PAID').length,
      pendingCodOrders: orders.filter(
        (o) => o.paymentMethod === 'COD' && o.paymentStatus === 'UNPAID',
      ).length,
    };
  }

  @RequirePermission('audit:read')
  @Get('audit-logs')
  listAuditLogs() {
    return this.db.auditLogs;
  }
}
