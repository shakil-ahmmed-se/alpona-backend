import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  CONTACT_MESSAGE_STATUSES,
  type ContactMessageStatus,
} from '../../../db/database.types';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const normalizePhoneInput = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/[\s\-()]/g, '') : value;

/** Bangladesh mobile number, accepting local (01…) or +880/880 prefixed input. */
const BD_MOBILE_PATTERN = /^(?:\+?880|0)1[3-9]\d{8}$/;

export class SubmitContactMessageDto {
  @Transform(trimString)
  @IsString()
  @MinLength(2, { message: 'Name must be at least 2 characters' })
  @MaxLength(100)
  name!: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'A valid email address is required' })
  @MaxLength(254)
  email!: string;

  @Transform(normalizePhoneInput)
  @IsString()
  @Matches(BD_MOBILE_PATTERN, {
    message: 'Phone must be a valid Bangladesh mobile number (01XXXXXXXXX)',
  })
  phone!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(2, { message: 'Subject must be at least 2 characters' })
  @MaxLength(150)
  subject!: string;

  @Transform(trimString)
  @IsString()
  @MinLength(10, { message: 'Message must be at least 10 characters' })
  @MaxLength(2000)
  message!: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  })
  @IsString()
  @MaxLength(64)
  branchId?: string;
}

export class ListContactMessagesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(24)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  branchId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  assignedTo?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  query?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}/, {
    message: 'from must be an ISO date (YYYY-MM-DD)',
  })
  from?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}/, {
    message: 'to must be an ISO date (YYYY-MM-DD)',
  })
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class UpdateContactStatusDto {
  @IsIn(CONTACT_MESSAGE_STATUSES, {
    message: `status must be one of: ${CONTACT_MESSAGE_STATUSES.join(', ')}`,
  })
  status!: ContactMessageStatus;
}

export class AssignContactMessageDto {
  /** Staff user id, or null to return the message to the unassigned queue. */
  @ValidateIf((_obj, value) => value !== null)
  @IsString()
  @MaxLength(64)
  assignedTo!: string | null;
}

export class UpdateContactNotesDto {
  @Transform(trimString)
  @IsString()
  @MaxLength(4000)
  adminNotes!: string;
}
