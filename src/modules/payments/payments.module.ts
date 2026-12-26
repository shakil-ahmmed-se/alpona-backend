import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { SslCommerzService } from './sslcommerz.service';

@Module({
  controllers: [PaymentsController],
  providers: [SslCommerzService],
  exports: [SslCommerzService],
})
export class PaymentsModule {}
