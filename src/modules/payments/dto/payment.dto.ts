import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import type { PaymentMethod } from '../../../db/database.types';

export class InitiatePaymentDto {
  @IsString()
  @IsNotEmpty()
  orderId!: string;
}

export class VerifyPaymentDto {
  @IsOptional()
  @IsString()
  orderId?: string;

  @IsString()
  @IsNotEmpty()
  paymentAttemptId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trxId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  amountPoisha?: number;

  /** Simulated gateway outcome (ignored when the simulator is disabled). */
  @IsOptional()
  @IsIn([
    'success',
    'insufficient_balance',
    'wrong_pin',
    'timeout',
    'user_cancelled',
    'network_error',
  ])
  outcome?: string;
}

export class RetryPaymentDto {
  @IsString()
  @IsNotEmpty()
  orderId!: string;

  @IsOptional()
  @IsIn(['BKASH', 'SSLCOMMERZ', 'COD'])
  paymentMethod?: PaymentMethod;
}

/** SSLCommerz posts the gateway validation identifier to our callback. */
export class SslCommerzCallbackDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  val_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  tran_id?: string;

  // Keep unknown gateway fields allowed; SSLCommerz adds provider metadata.
  [key: string]: unknown;
}
