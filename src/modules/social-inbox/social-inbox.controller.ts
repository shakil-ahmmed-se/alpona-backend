import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import {
  AddNoteDto,
  CreateConversationDto,
  ListConversationsQueryDto,
  ReplyDto,
  SearchProductsQueryDto,
  UpdateConversationDto,
} from './dto/social-inbox.dto';
import { SocialInboxService } from './social-inbox.service';

@Controller('social-inbox')
export class SocialInboxController {
  constructor(private readonly socialInbox: SocialInboxService) {}

  @RequirePermission('contact:read')
  @Get('status')
  status() {
    return this.socialInbox.getStatus();
  }

  @RequirePermission('contact:read')
  @Get('accounts')
  accounts(@CurrentUser() user: AuthContext) {
    return this.socialInbox.listAccounts(user);
  }

  @RequirePermission('social:manage')
  @Post('accounts/sync')
  syncAccounts(@CurrentUser() user: AuthContext) {
    return this.socialInbox.syncAccounts(user);
  }

  // Static route must stay above `:id` so Nest matches it first.
  @RequirePermission('contact:read')
  @Get('products')
  searchProducts(
    @CurrentUser() user: AuthContext,
    @Query() query: SearchProductsQueryDto,
  ) {
    return this.socialInbox.searchProducts(user, query);
  }

  @RequirePermission('contact:read')
  @Get()
  list(
    @CurrentUser() user: AuthContext,
    @Query() query: ListConversationsQueryDto,
  ) {
    return this.socialInbox.listConversations(user, query);
  }

  @RequirePermission('contact:update')
  @Post()
  create(
    @CurrentUser() user: AuthContext,
    @Body() dto: CreateConversationDto,
  ) {
    return this.socialInbox.createConversation(user, dto);
  }

  @RequirePermission('contact:read')
  @Get(':id')
  detail(@CurrentUser() user: AuthContext, @Param('id') id: string) {
    return this.socialInbox.getConversation(user, id);
  }

  @RequirePermission('contact:update')
  @Patch(':id')
  update(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateConversationDto,
  ) {
    return this.socialInbox.updateConversation(user, id, dto);
  }

  @RequirePermission('contact:update')
  @Post(':id/notes')
  addNote(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() dto: AddNoteDto,
  ) {
    return this.socialInbox.addNote(user, id, dto);
  }

  @RequirePermission('contact:update')
  @Post(':id/reply')
  reply(
    @CurrentUser() user: AuthContext,
    @Param('id') id: string,
    @Body() dto: ReplyDto,
  ) {
    return this.socialInbox.reply(user, id, dto);
  }
}
