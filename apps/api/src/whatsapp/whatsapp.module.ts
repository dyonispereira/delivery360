import { Module } from '@nestjs/common';
import { EstoqueModule } from '../estoque/estoque.module';
import { GestaoModule } from '../gestao/gestao.module';
import { DailyReportController } from './daily-report.controller';
import { WhatsappDailyReportService } from './whatsapp-daily-report.service';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappPilotController } from './whatsapp-pilot.controller';
import { WhatsappService } from './whatsapp.service';
import { MarketingController, OptOutController } from './marketing.controller';
import { MarketingService } from './marketing.service';

@Module({
  imports: [GestaoModule, EstoqueModule],
  controllers: [WhatsappController, DailyReportController, WhatsappPilotController, MarketingController, OptOutController],
  providers: [WhatsappService, MarketingService, WhatsappDailyReportService],
  exports: [WhatsappService, MarketingService],
})
export class WhatsappModule {}
