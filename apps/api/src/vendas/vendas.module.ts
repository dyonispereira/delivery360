import { Module } from '@nestjs/common';
import { SalesAdminController, SalesController, SalesPublicController } from './vendas.controller';
import { VendasService } from './vendas.service';

/** Portal de vendas da GestorPec (leads, propostas, contrato com assinatura digital, cobrança e criação do acesso). */
@Module({ controllers: [SalesController, SalesAdminController, SalesPublicController], providers: [VendasService], exports: [VendasService] })
export class VendasModule {}
