import { Body, Controller, Get, Post } from '@nestjs/common';
import { RequirePermission } from '../auth/auth.guard';
import { SendTestEmailDto } from './dto/notifications.dto';
import { MailService } from './mail.service';
import { NotificationsService } from './notifications.service';

@Controller('notifications/email')
export class NotificationsController {
  constructor(
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Reports whether order/account emails will be delivered, without secrets. */
  @RequirePermission('settings:payments:manage')
  @Get('status')
  status() {
    return this.mail.getStatus();
  }

  /** Sends a test email to verify provider credentials (admin only). */
  @RequirePermission('settings:payments:manage')
  @Post('test')
  sendTest(@Body() body: SendTestEmailDto) {
    return this.notifications.sendTest(body.to);
  }
}
