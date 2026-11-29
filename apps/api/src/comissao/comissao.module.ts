import { Global, Module } from '@nestjs/common';
import { CommissionBillingService } from './commission-billing.service';
import { CommissionInvoicesController } from './commission-invoices.controller';

/** Fatura mensal da comissão da Delivery360 (vendas fora do Asaas). */
@Global()
@Module({ controllers: [CommissionInvoicesController], providers: [CommissionBillingService], exports: [CommissionBillingService] })
export class ComissaoModule {}
