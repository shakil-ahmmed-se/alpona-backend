import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { RateLimit } from '../../common/guards/rate-limit.guard';
import { Public } from '../auth/auth.guard';
import {
  getMetaSocialConfig,
  getWebhookMissingEnv,
} from './social-inbox.config';
import { verifyMetaSignature } from './meta-signature';
import { SocialInboxService } from './social-inbox.service';

type RawBodyRequest = Request & { rawBody?: Buffer };

/**
 * Meta webhook endpoint for Facebook Page comments, Messenger, Instagram
 * comments/DMs and WhatsApp Cloud API messages. Configure this URL in the Meta
 * app dashboard: `<BACKEND_URL>/api/v1/webhooks/meta`.
 */
@Controller('webhooks/meta')
export class MetaWebhookController {
  constructor(private readonly socialInbox: SocialInboxService) {}

  @Public()
  @Get()
  verify(
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') token?: string,
    @Query('hub.challenge') challenge?: string,
  ) {
    const config = getMetaSocialConfig();
    if (!config.webhookVerifyToken) {
      throw new ServiceUnavailableException(
        'Meta webhook verification is not configured. Set META_WEBHOOK_VERIFY_TOKEN on the server.',
      );
    }
    if (
      mode === 'subscribe' &&
      token === config.webhookVerifyToken &&
      typeof challenge === 'string' &&
      challenge.length > 0
    ) {
      return challenge;
    }
    throw new ForbiddenException('Meta webhook verification failed');
  }

  @Public()
  @HttpCode(200)
  @RateLimit(600, 60_000)
  @Post()
  async receive(
    @Req() req: RawBodyRequest,
    @Headers('x-hub-signature-256') signature?: string,
  ) {
    const config = getMetaSocialConfig();
    if (config.appSecret) {
      const rawBody =
        req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
      if (!verifyMetaSignature(rawBody, signature, config.appSecret)) {
        throw new UnauthorizedException('Invalid Meta webhook signature');
      }
    } else if (process.env.NODE_ENV === 'production') {
      throw new ServiceUnavailableException(
        'META_APP_SECRET must be configured to accept Meta webhooks in production.',
      );
    } else if (getWebhookMissingEnv(config).length > 0) {
      // Local development can still receive unsigned test payloads, but the
      // response makes the missing configuration visible to the operator.
      req.res?.setHeader('X-Alpona-Webhook-Warning', 'unsigned-dev-delivery');
    }

    return this.socialInbox.handleMetaWebhook(req.body);
  }
}
