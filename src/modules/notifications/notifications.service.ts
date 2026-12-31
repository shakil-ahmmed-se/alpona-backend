import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../db/database.service';
import type { ReturnRequest } from '../../db/database.types';
import { readMailConfig } from './mail.config';
import { MailService, type MailSendResult } from './mail.service';
import {
  newsletterWelcomeEmail,
  orderConfirmationEmail,
  orderStatusEmail,
  paymentReceivedEmail,
  returnStatusEmail,
  testEmail,
  welcomeEmail,
} from './mail.templates';

export interface OrderEmailSubject {
  id: string;
  orderNumber: string;
  customerId?: string;
  grandTotalPoisha: number;
  paymentMethod: string;
  paymentStatus: string;
}

interface OrderRecipient {
  email: string;
  name: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
  ) {}

  private async resolveOrderRecipient(
    order: OrderEmailSubject,
  ): Promise<OrderRecipient | null> {
    const row = await this.db.one(
      `SELECT COALESCE(NULLIF(TRIM(c.email), ''), NULLIF(TRIM(u.email), '')) AS email,
              COALESCE(NULLIF(TRIM(c.name), ''), NULLIF(TRIM(u.name), ''), $2) AS name
       FROM orders o
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN users u ON u.id = c.user_id
       WHERE o.id = $1`,
      [order.id, 'Customer'],
    );
    const email = typeof row?.email === 'string' ? row.email.trim() : '';
    if (!email) return null;
    return {
      email,
      name: String(row?.name ?? 'Customer'),
    };
  }

  private async deliver(
    recipient: string,
    content: { subject: string; text: string; html: string },
  ): Promise<MailSendResult> {
    try {
      return await this.mail.send({
        to: recipient,
        subject: content.subject,
        text: content.text,
        html: content.html,
      });
    } catch (err) {
      this.logger.warn(
        `Notification failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ok: false, mode: 'disabled', error: 'Notification failed' };
    }
  }

  async sendWelcomeEmail(user: {
    name?: string;
    email?: string;
  }): Promise<void> {
    try {
      const email = user.email?.trim();
      if (!email) return;
      const config = readMailConfig();
      const content = welcomeEmail({
        name: user.name?.trim() || email.split('@')[0],
        appName: config.appName,
        frontendUrl: config.frontendUrl,
      });
      await this.deliver(email, content);
    } catch (err) {
      this.logger.warn(
        `Welcome email skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async sendOrderConfirmation(order: OrderEmailSubject): Promise<void> {
    try {
      const recipient = await this.resolveOrderRecipient(order);
      if (!recipient) return;
      const config = readMailConfig();
      const content = orderConfirmationEmail({
        orderNumber: order.orderNumber,
        customerName: recipient.name,
        grandTotalPoisha: order.grandTotalPoisha,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        appName: config.appName,
        frontendUrl: config.frontendUrl,
      });
      await this.deliver(recipient.email, content);
    } catch (err) {
      this.logger.warn(
        `Order confirmation email skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async sendPaymentReceived(
    order: OrderEmailSubject,
    trxId?: string,
  ): Promise<void> {
    try {
      const recipient = await this.resolveOrderRecipient(order);
      if (!recipient) return;
      const config = readMailConfig();
      const content = paymentReceivedEmail({
        orderNumber: order.orderNumber,
        customerName: recipient.name,
        grandTotalPoisha: order.grandTotalPoisha,
        trxId,
        appName: config.appName,
        frontendUrl: config.frontendUrl,
      });
      await this.deliver(recipient.email, content);
    } catch (err) {
      this.logger.warn(
        `Payment email skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async sendOrderStatusChanged(
    order: OrderEmailSubject,
    fromStatus: string,
    toStatus: string,
  ): Promise<void> {
    try {
      const recipient = await this.resolveOrderRecipient(order);
      if (!recipient) return;
      const config = readMailConfig();
      const content = orderStatusEmail({
        orderNumber: order.orderNumber,
        customerName: recipient.name,
        fromStatus,
        toStatus,
        appName: config.appName,
        frontendUrl: config.frontendUrl,
      });
      await this.deliver(recipient.email, content);
    } catch (err) {
      this.logger.warn(
        `Order status email skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async sendReturnStatusChanged(ret: ReturnRequest): Promise<void> {
    try {
      const row = await this.db.one(
        `SELECT COALESCE(NULLIF(TRIM(c.email), ''), NULLIF(TRIM(u.email), '')) AS email,
                COALESCE(NULLIF(TRIM(c.name), ''), NULLIF(TRIM(u.name), ''), 'Customer') AS name,
                o.order_number
         FROM return_requests r
         JOIN orders o ON o.id = r.order_id
         LEFT JOIN customers c ON c.id = o.customer_id
         LEFT JOIN users u ON u.id = c.user_id
         WHERE r.id = $1`,
        [ret.id],
      );
      const email = typeof row?.email === 'string' ? row.email.trim() : '';
      if (!email) return;
      const config = readMailConfig();
      const content = returnStatusEmail({
        returnId: ret.id,
        orderNumber: row?.order_number
          ? String(row.order_number)
          : ret.orderNumber,
        customerName: String(row?.name ?? 'Customer'),
        type: ret.type,
        status: ret.status,
        adminNotes: ret.adminNotes,
        appName: config.appName,
      });
      await this.deliver(email, content);
    } catch (err) {
      this.logger.warn(
        `Return status email skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async sendNewsletterWelcome(email: string): Promise<void> {
    try {
      const config = readMailConfig();
      const content = newsletterWelcomeEmail({
        email,
        appName: config.appName,
        frontendUrl: config.frontendUrl,
      });
      await this.deliver(email, content);
    } catch (err) {
      this.logger.warn(
        `Newsletter email skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async sendTest(to: string): Promise<MailSendResult> {
    const config = readMailConfig();
    const content = testEmail({
      appName: config.appName,
      frontendUrl: config.frontendUrl,
    });
    return this.deliver(to.trim(), content);
  }
}
