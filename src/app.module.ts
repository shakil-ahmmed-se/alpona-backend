import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RateLimitGuard } from './common/guards/rate-limit.guard';
import { SecurityHeadersMiddleware } from './common/middleware/security-headers.middleware';
import { DatabaseModule } from './db/database.module';
import { AdminModule } from './modules/admin/admin.module';
import { JwtAuthGuard } from './modules/auth/auth.guard';
import { AuthModule } from './modules/auth/auth.module';
import { CartModule } from './modules/cart/cart.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { CmsModule } from './modules/cms/cms.module';
import { ContactModule } from './modules/contact/contact.module';
import { CustomersModule } from './modules/customers/customers.module';
import { EventsModule } from './modules/events/events.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { MarketingModule } from './modules/marketing/marketing.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { SocialInboxModule } from './modules/social-inbox/social-inbox.module';
import { WishlistModule } from './modules/wishlist/wishlist.module';

@Module({
  imports: [
    DatabaseModule,
    EventsModule,
    AuthModule,
    CatalogModule,
    CmsModule,
    ContactModule,
    CartModule,
    OrdersModule,
    PaymentsModule,
    NotificationsModule,
    InventoryModule,
    CustomersModule,
    MarketingModule,
    AdminModule,
    SocialInboxModule,
    WishlistModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SecurityHeadersMiddleware).forRoutes('*');
  }
}
