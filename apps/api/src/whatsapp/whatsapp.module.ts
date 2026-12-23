import { OrderBotController } from './order-bot.controller';
import { OrderBotCheckoutService } from './order-bot-checkout.service';
import { OrderBotService } from './order-bot.service';
import { ProfitAssistantController } from './profit-assistant.controller';
import { ProfitMenuService } from './profit-menu.service';
import { Module } from '@nestjs/common';
import { CardapioModule } from '../cardapio/cardapio.module';
import { EstoqueModule } from '../estoque/estoque.module';
import { GestaoModule } from '../gestao/gestao.module';
import { DailyReportController } from './daily-report.controller';
import { WhatsappDailyReportService } from './whatsapp-daily-report.service';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappPilotController } from './whatsapp-pilot.controller';
import { WhatsappService } from './whatsapp.service';
import { MarketingController, OptOutController } from './marketing.controller';
import { MarketingService } from './marketing.service';
import { CustomerAccountController } from './customer-account.controller';
import { CustomerAccountService } from './customer-account.service';

@Module({
  imports: [GestaoModule, EstoqueModule, CardapioModule],
  controllers: [WhatsappController, OrderBotController, ProfitAssistantController, DailyReportController, WhatsappPilotController, MarketingController, OptOutController, CustomerAccountController],
  providers: [ProfitMenuService, OrderBotService, OrderBotCheckoutService, WhatsappService, MarketingService, WhatsappDailyReportService, CustomerAccountService],
  exports: [WhatsappService, MarketingService],
})
export class WhatsappModule {}
