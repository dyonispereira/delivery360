import { Module } from '@nestjs/common';
import { SalesAdminController, SalesController, SalesPublicController } from './vendas.controller';
import { DiagnosticoController } from './diagnostico.controller';
import { VendasService } from './vendas.service';
import { VisitasService } from './visitas.service';
import { CompanyLookupService } from './company-lookup.service';
import { CarteiraService } from './carteira.service';
import { SellerCommissionService } from './seller-commission.service';

/** Portal de vendas da GestorPec (leads, propostas, contrato com assinatura digital, cobrança e criação do acesso). */
@Module({ controllers: [DiagnosticoController, SalesController, SalesAdminController, SalesPublicController], providers: [VendasService, CompanyLookupService, VisitasService, SellerCommissionService, CarteiraService], exports: [VendasService, SellerCommissionService] })
export class VendasModule {}
