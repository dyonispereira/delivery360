import { Module } from '@nestjs/common';
import { FinanceiroTravadoController } from './financeiro-travado.controller';
import { GestaoController } from './gestao.controller';
import { GestaoService } from './gestao.service';
import { GestaoSyncService } from './gestao-sync.service';
import { IndicadoresService } from './indicadores.service';
import { PessoasController } from './pessoas.controller';
import { PessoasService } from './pessoas.service';
import { CmvPanelService } from './cmv-panel.service';
import { PromocoesService } from './promocoes.service';
import { ProfitSectionsService } from './profit-sections.service';
import { ProfitAssistantService } from './profit-assistant.service';
import { EstoqueModule } from '../estoque/estoque.module';

/** Módulo Gestão: plano de contas, contas a pagar e receber, lançamentos automáticos, DRE, indicadores e pessoas (folha). */
@Module({
  imports: [EstoqueModule],
  controllers: [GestaoController, PessoasController, FinanceiroTravadoController],
  providers: [GestaoService, GestaoSyncService, IndicadoresService, PessoasService, PromocoesService, CmvPanelService, ProfitSectionsService, ProfitAssistantService],
  exports: [GestaoService, GestaoSyncService, IndicadoresService, ProfitAssistantService],
})
export class GestaoModule {}
