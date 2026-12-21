import { Module } from '@nestjs/common';
import { SalesAdminController, SalesController, SalesPublicController } from './vendas.controller';
import { VendasService } from './vendas.service';
import { VisitasService } from './visitas.service';
import { SellerCommissionService } from './seller-commission.service';

/** Portal de vendas da GestorPec (leads, propostas, contrato com assinatura digital, cobrança e criação do acesso). */
@Module({ controllers: [SalesController, SalesAdminController, SalesPublicController], providers: [VendasService, VisitasService, SellerCommissionService], exports: [VendasService, SellerCommissionService] })
export class VendasModule {}
