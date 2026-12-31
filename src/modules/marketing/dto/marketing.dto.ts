import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  RETURN_REQUEST_STATUSES,
  type ReturnRequestStatus,
} from '../../../db/database.types';

export class CreateReviewDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  productId!: string;

  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  comment!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  customerName?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @IsString({ each: true })
  @MaxLength(100_000, { each: true })
  photoUrls?: string[];
}

export class ReviewReplyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reply!: string;
}

export class UpdateReviewApprovalDto {
  @IsBoolean()
  isApproved!: boolean;
}

export class CreateReturnDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  orderId!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;

  @IsOptional()
  @IsIn(['RETURN', 'EXCHANGE'])
  requestType?: 'RETURN' | 'EXCHANGE';
}

export class UpdateReturnStatusDto {
  @IsIn(RETURN_REQUEST_STATUSES)
  status!: ReturnRequestStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNotes?: string;
}

export class SubscribeNewsletterDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;
}
