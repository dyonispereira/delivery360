import { Global, Module } from '@nestjs/common';
import { CommissionService } from './commission.service';
import { PaymentAccountsService } from './payment-accounts.service';
import { PaymentsController } from './payments.controller';

@Global()
@Module({
  controllers: [PaymentsController],
  providers: [PaymentAccountsService, CommissionService],
  exports: [PaymentAccountsService, CommissionService],
})
export class PaymentsModule {}
