import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { RateLimit } from '../../common/guards/rate-limit.guard';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import { ContactService } from './contact.service';
import {
  AssignContactMessageDto,
  ListContactMessagesQueryDto,
  SubmitContactMessageDto,
  UpdateContactNotesDto,
  UpdateContactStatusDto,
} from './dto/contact-message.dto';

@Controller()
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  /** Public customer submission (rate limited to curb spam/abuse). */
  @Public()
  @RateLimit(8, 60_000)
  @Post('contact-messages')
  submit(@Body() dto: SubmitContactMessageDto) {
    return this.contact.submit(dto);
  }

  /** Legacy route kept as a validated alias of the public submission endpoint. */
  @Public()
  @RateLimit(8, 60_000)
  @Post('support/contact')
  legacySubmit(@Body() dto: SubmitContactMessageDto) {
    return this.contact.submit(dto);
  }

  @RequirePermission('contact:read')
  @Get('contact-messages/assignees')
  listAssignees(@CurrentUser() auth: AuthContext) {
    return this.contact.listAssignees(auth);
  }

  @RequirePermission('contact:read')
  @Get('contact-messages')
  list(
    @CurrentUser() auth: AuthContext,
    @Query() query: ListContactMessagesQueryDto,
  ) {
    return this.contact.list(auth, query);
  }

  @RequirePermission('contact:read')
  @Get('contact-messages/:id')
  getOne(@CurrentUser() auth: AuthContext, @Param('id') id: string) {
    return this.contact.getById(auth, id);
  }

  @RequirePermission('contact:update')
  @Patch('contact-messages/:id/status')
  updateStatus(
    @CurrentUser() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateContactStatusDto,
  ) {
    return this.contact.updateStatus(auth, id, dto.status);
  }

  @RequirePermission('contact:assign')
  @Patch('contact-messages/:id/assign')
  assign(
    @CurrentUser() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: AssignContactMessageDto,
  ) {
    return this.contact.assign(auth, id, dto);
  }

  @RequirePermission('contact:update')
  @Patch('contact-messages/:id/notes')
  updateNotes(
    @CurrentUser() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateContactNotesDto,
  ) {
    return this.contact.updateNotes(auth, id, dto);
  }
}
