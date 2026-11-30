import { Module } from '@nestjs/common';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappPilotController } from './whatsapp-pilot.controller';
import { WhatsappService } from './whatsapp.service';
import { MarketingController, OptOutController } from './marketing.controller';
import { MarketingService } from './marketing.service';

@Module({
  controllers: [WhatsappController, WhatsappPilotController, MarketingController, OptOutController],
  providers: [WhatsappService, MarketingService],
  exports: [WhatsappService, MarketingService],
})
export class WhatsappModule {}
