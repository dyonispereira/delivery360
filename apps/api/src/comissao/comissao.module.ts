import { Global, Module } from '@nestjs/common';
import { CommissionBillingService } from './commission-billing.service';
import { CommissionInvoicesController } from './commission-invoices.controller';
import { PlatformFinanceService } from './platform-finance.service';

/** Fatura mensal da comissão da Restora360 (vendas sem split) e relatório financeiro da plataforma. */
@Global()
@Module({ controllers: [CommissionInvoicesController], providers: [CommissionBillingService, PlatformFinanceService], exports: [CommissionBillingService, PlatformFinanceService] })
export class ComissaoModule {}
