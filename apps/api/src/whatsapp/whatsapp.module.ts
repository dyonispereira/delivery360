import { Module } from '@nestjs/common';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappPilotController } from './whatsapp-pilot.controller';
import { WhatsappService } from './whatsapp.service';

@Module({
  controllers: [WhatsappController, WhatsappPilotController],
  providers: [WhatsappService],
  exports: [WhatsappService],
})
export class WhatsappModule {}
