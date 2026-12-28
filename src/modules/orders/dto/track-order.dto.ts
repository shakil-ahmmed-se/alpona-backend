import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const ORDER_NUMBER_PATTERN = /^[A-Za-z0-9-]{4,40}$/;
const PHONE_INPUT_PATTERN = /^[0-9+\-() ]{6,22}$/;

export class TrackOrderQueryDto {
  @Transform(trimString)
  @IsString()
  @Matches(ORDER_NUMBER_PATTERN, {
    message:
      'orderNumber must be 4-40 characters of letters, digits, or dashes',
  })
  orderNumber!: string;

  @Transform(trimString)
  @IsString()
  @Matches(PHONE_INPUT_PATTERN, {
    message: 'phone must be a valid phone number',
  })
  phone!: string;
}

export class CancelTrackedOrderDto {
  @Transform(trimString)
  @IsString()
  @Matches(ORDER_NUMBER_PATTERN, {
    message:
      'orderNumber must be 4-40 characters of letters, digits, or dashes',
  })
  orderNumber!: string;

  @Transform(trimString)
  @IsString()
  @Matches(PHONE_INPUT_PATTERN, {
    message: 'phone must be a valid phone number',
  })
  phone!: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(300)
  reason?: string;
}
