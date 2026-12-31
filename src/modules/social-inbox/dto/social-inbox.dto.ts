import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  SOCIAL_CHANNELS,
  SOCIAL_STATUSES,
  type SocialChannel,
  type SocialConversationStatus,
} from '../social-inbox.config';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ListConversationsQueryDto {
  @IsOptional()
  @IsIn(SOCIAL_CHANNELS)
  channel?: SocialChannel;

  @IsOptional()
  @IsIn(SOCIAL_STATUSES)
  status?: SocialConversationStatus;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(64)
  assignedTo?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  query?: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  awaitingReply?: boolean;
}

export class CreateConversationDto {
  @IsIn(SOCIAL_CHANNELS)
  channel!: SocialChannel;

  @Transform(trimString)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  customerName!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  subject!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  message!: string;

  @IsOptional()
  @ValidateIf(
    (_, value) => value !== undefined && value !== null && value !== '',
  )
  @Transform(trimString)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2000)
  postUrl?: string;
}

export class UpdateConversationDto {
  @IsOptional()
  @IsIn(SOCIAL_STATUSES)
  status?: SocialConversationStatus;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(64)
  assignedTo?: string | null;
}

export class AddNoteDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(3000)
  note!: string;
}

export class ReplyDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  message!: string;

  /**
   * AUTO (default): send through Meta Graph API for webhook conversations and
   * log manually otherwise. LOG_ONLY: always record the reply as manually
   * delivered (`LOGGED`), e.g. when Meta is not configured yet or the channel
   * has no send API.
   */
  @IsOptional()
  @IsIn(['AUTO', 'LOG_ONLY'])
  deliveryMode?: 'AUTO' | 'LOG_ONLY';
}

export class CreateCannedReplyDto {
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  title!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  body!: string;
}

export class UpdateCannedReplyDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  title?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  body?: string;
}

export class SearchProductsQueryDto {
  @Transform(trimString)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  query!: string;

  @IsOptional()
  @IsIn(['en', 'bn'])
  locale?: 'en' | 'bn';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}
