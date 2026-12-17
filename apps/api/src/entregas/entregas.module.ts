import { Module } from '@nestjs/common';
import { CourierNoticeService } from './courier-notice.service';
import { DeliveryCallService } from './delivery-call.service';
import { CourierPublicController, EntregasManageController } from './entregas.controller';
import { GeocodingService } from './geocoding.service';
import { EntregasService } from './entregas.service';
import { WhatsappModule } from '../whatsapp/whatsapp.module';

@Module({
  imports: [WhatsappModule],
  controllers: [EntregasManageController, CourierPublicController],
  providers: [EntregasService, GeocodingService, CourierNoticeService, DeliveryCallService],
  exports: [EntregasService, DeliveryCallService],
})
export class EntregasModule {}
