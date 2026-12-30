import { Injectable, Logger } from '@nestjs/common';
import {
  getPublicMailStatus,
  readMailConfig,
  type MailMode,
  type PublicMailStatus,
} from './mail.config';
import { escapeHtml } from './mail.templates';

export interface OutboundMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailSendResult {
  ok: boolean;
  mode: MailMode;
  id?: string;
  error?: string;
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  /** Safe status for admin UI / health checks; credentials are never exposed. */
  getStatus(): PublicMailStatus {
    return getPublicMailStatus(readMailConfig());
  }

  /**
   * Sends an email when a provider is configured. Never throws: notification
   * failures must never block checkout, payment or status workflows.
   */
  async send(message: OutboundMail): Promise<MailSendResult> {
    const config = readMailConfig();
    if (!message.to || !message.subject) {
      return {
        ok: false,
        mode: config.mode,
        error: 'Recipient and subject are required',
      };
    }
    if (config.mode === 'disabled') {
      this.logger.debug(
        `Email skipped (delivery not configured): "${message.subject}" -> ${message.to}`,
      );
      return {
        ok: false,
        mode: 'disabled',
        error:
          'Email delivery is not configured. Set MAIL_PROVIDER / RESEND_API_KEY and MAIL_FROM.',
      };
    }
    if (config.mode === 'log') {
      this.logger.log(
        `[mail:log] to=${message.to} subject="${message.subject}"\n${message.text}`,
      );
      return { ok: true, mode: 'log' };
    }

    try {
      const res = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html ?? `<pre>${escapeHtml(message.text)}</pre>`,
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        this.logger.warn(
          `Email delivery failed (${res.status}) for "${message.subject}": ${detail}`,
        );
        return {
          ok: false,
          mode: 'resend',
          error: `Provider responded ${res.status}`,
        };
      }
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      return { ok: true, mode: 'resend', id: data?.id };
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown error';
      this.logger.warn(
        `Email delivery error for "${message.subject}": ${detail}`,
      );
      return { ok: false, mode: 'resend', error: detail };
    }
  }
}
