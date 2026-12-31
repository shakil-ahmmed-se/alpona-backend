import { Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'crypto';
import {
  getMetaSocialConfig,
  type MetaSocialConfig,
  type SocialChannel,
} from './social-inbox.config';

export interface MetaSendResult {
  providerMessageId: string;
}

export class MetaGraphError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'MetaGraphError';
  }
}

/**
 * Thin Graph API client for Social Inbox replies. Only outbound calls needed by
 * staff replies are implemented, so the storefront app never needs to hold Meta
 * credentials. Endpoint/version/base URL come from server env at call time.
 */
@Injectable()
export class MetaGraphService {
  private readonly logger = new Logger(MetaGraphService.name);

  private proof(token: string, appSecret: string): string | null {
    if (!appSecret) return null;
    return createHmac('sha256', appSecret).update(token).digest('hex');
  }

  private async post(
    path: string,
    body: Record<string, unknown>,
    token: string,
    config: MetaSocialConfig,
    actionLabel: string,
  ): Promise<MetaSendResult> {
    const url = `${config.graphBaseUrl}/${config.graphVersion}/${path}`;
    const proof = this.proof(token, config.appSecret);
    const payload: Record<string, unknown> = {
      ...body,
      access_token: token,
      ...(proof ? { appsecret_proof: proof } : {}),
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'network error';
      throw new MetaGraphError(
        `Unable to reach Meta while ${actionLabel}: ${detail}`,
      );
    }

    const data = (await response.json().catch(() => ({}))) as {
      id?: string;
      message_id?: string;
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number; error_subcode?: number };
    };

    if (!response.ok || data.error) {
      const detail =
        data.error?.message ??
        `HTTP ${response.status} ${response.statusText}`.trim();
      throw new MetaGraphError(
        `Meta rejected the ${actionLabel}: ${detail}`,
        response.status,
      );
    }

    const id =
      data.id ??
      data.message_id ??
      (Array.isArray(data.messages) ? data.messages[0]?.id : undefined) ??
      '';
    if (!id) {
      this.logger.warn(`Meta ${actionLabel} succeeded without a message id`);
    }
    return { providerMessageId: String(id || '') };
  }

  async replyToFacebookComment(
    commentId: string,
    message: string,
  ): Promise<MetaSendResult> {
    const config = getMetaSocialConfig();
    return this.post(
      `${encodeURIComponent(commentId)}/comments`,
      { message },
      config.pageAccessToken,
      config,
      'Facebook comment reply',
    );
  }

  async replyToInstagramComment(
    commentId: string,
    message: string,
  ): Promise<MetaSendResult> {
    const config = getMetaSocialConfig();
    return this.post(
      `${encodeURIComponent(commentId)}/replies`,
      { message },
      config.igAccessToken,
      config,
      'Instagram comment reply',
    );
  }

  async sendMessengerMessage(
    recipientId: string,
    message: string,
  ): Promise<MetaSendResult> {
    const config = getMetaSocialConfig();
    return this.post(
      `${encodeURIComponent(config.pageId)}/messages`,
      {
        recipient: { id: recipientId },
        messaging_type: 'RESPONSE',
        message: { text: message },
      },
      config.pageAccessToken,
      config,
      'Messenger message',
    );
  }

  async sendInstagramMessage(
    recipientId: string,
    message: string,
  ): Promise<MetaSendResult> {
    const config = getMetaSocialConfig();
    return this.post(
      `${encodeURIComponent(config.igBusinessAccountId)}/messages`,
      {
        recipient: { id: recipientId },
        message: { text: message },
      },
      config.igAccessToken,
      config,
      'Instagram message',
    );
  }

  async sendWhatsAppMessage(
    recipientId: string,
    message: string,
  ): Promise<MetaSendResult> {
    const config = getMetaSocialConfig();
    return this.post(
      `${encodeURIComponent(config.whatsappPhoneNumberId)}/messages`,
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipientId,
        type: 'text',
        text: { preview_url: false, body: message },
      },
      config.whatsappAccessToken,
      config,
      'WhatsApp message',
    );
  }

  async sendReply(input: {
    channel: SocialChannel;
    recipientExternalId: string;
    replyToCommentId?: string;
    message: string;
  }): Promise<MetaSendResult> {
    switch (input.channel) {
      case 'FACEBOOK_COMMENT':
        return this.replyToFacebookComment(
          input.replyToCommentId || input.recipientExternalId,
          input.message,
        );
      case 'INSTAGRAM_COMMENT':
        return this.replyToInstagramComment(
          input.replyToCommentId || input.recipientExternalId,
          input.message,
        );
      case 'MESSENGER':
        return this.sendMessengerMessage(
          input.recipientExternalId,
          input.message,
        );
      case 'INSTAGRAM_DM':
        return this.sendInstagramMessage(
          input.recipientExternalId,
          input.message,
        );
      case 'WHATSAPP':
        return this.sendWhatsAppMessage(
          input.recipientExternalId,
          input.message,
        );
      default:
        throw new MetaGraphError(
          `Replies are not supported for ${input.channel}`,
        );
    }
  }
}
