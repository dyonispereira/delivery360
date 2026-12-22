import { Global, Module } from '@nestjs/common';
import { CommissionBillingService } from './commission-billing.service';
import { CommissionInvoicesController } from './commission-invoices.controller';
import { FreePlanService } from './free-plan.service';
import { PlatformFinanceService } from './platform-finance.service';

/** Fatura mensal da comissão da Restora360 (vendas sem split), limite do plano grátis e relatório financeiro da plataforma. */
@Global()
@Module({ controllers: [CommissionInvoicesController], providers: [CommissionBillingService, PlatformFinanceService, FreePlanService], exports: [CommissionBillingService, PlatformFinanceService, FreePlanService] })
export class ComissaoModule {}
