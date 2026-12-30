import { Global, Module } from '@nestjs/common';
import { LoyaltyService } from './loyalty.service';
import { MailService } from './mail.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

/**
 * Global so order, payment, auth and marketing workflows can emit email
 * notifications and loyalty ledger entries without circular module imports.
 */
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [MailService, NotificationsService, LoyaltyService],
  exports: [MailService, NotificationsService, LoyaltyService],
})
export class NotificationsModule {}
