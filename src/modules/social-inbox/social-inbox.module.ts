import { Module } from '@nestjs/common';
import { MetaWebhookController } from './meta-webhook.controller';
import { MetaGraphService } from './meta-graph.service';
import { SocialInboxController } from './social-inbox.controller';
import { SocialInboxService } from './social-inbox.service';

@Module({
  controllers: [SocialInboxController, MetaWebhookController],
  providers: [SocialInboxService, MetaGraphService],
  exports: [SocialInboxService],
})
export class SocialInboxModule {}
