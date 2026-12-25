import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { PaymentMethod } from '../../../db/database.types';

export class CheckoutItemDto {
  @IsString()
  @IsNotEmpty()
  sku!: string;

  @IsInt()
  @Min(1)
  @Max(100)
  quantity!: number;
}

export class ShippingAddressDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  phone!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  division!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  district!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  upazila!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(240)
  streetAddress!: string;
}

export class CheckoutDto {
  @IsString()
  @IsNotEmpty()
  outletId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  items!: CheckoutItemDto[];

  @IsIn(['BKASH', 'SSLCOMMERZ', 'COD'])
  paymentMethod!: PaymentMethod;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  couponCode?: string;

  @IsOptional()
  @IsString()
  deliveryZoneId?: string;

  @IsOptional()
  @IsIn(['home_delivery', 'outlet_pickup', 'HOME_DELIVERY', 'OUTLET_PICKUP'])
  deliveryMethod?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryNotes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmSource?: string;

  @IsOptional()
  @IsIn(['WEB', 'POS', 'SOCIAL'])
  channel?: 'WEB' | 'POS' | 'SOCIAL';

  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress!: ShippingAddressDto;
}

export class StaffOrderDto {
  @IsString()
  @IsNotEmpty()
  outletId!: string;

  @IsIn(['POS', 'SOCIAL'])
  channel!: 'POS' | 'SOCIAL';

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  customerName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  customerPhone!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  items!: CheckoutItemDto[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @IsIn(['BKASH', 'SSLCOMMERZ', 'COD'])
  paymentMethod!: PaymentMethod;

  @IsOptional()
  @IsIn(['home_delivery', 'outlet_pickup', 'HOME_DELIVERY', 'OUTLET_PICKUP'])
  deliveryMethod?: string;

  @IsOptional()
  @IsString()
  deliveryZoneId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  deliveryNotes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmSource?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress?: Partial<ShippingAddressDto>;
}
