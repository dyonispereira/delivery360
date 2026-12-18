import { Module } from '@nestjs/common';
import { CourierNoticeService } from './courier-notice.service';
import { DeliveryCallService } from './delivery-call.service';
import { CourierPublicController, EntregasManageController } from './entregas.controller';
import { GeocodingService } from './geocoding.service';
import { EntregasService } from './entregas.service';
import { DeliveryChatCourierController, DeliveryChatCustomerController, DeliveryChatStoreController } from './delivery-chat.controller';
import { DeliveryChatService } from './delivery-chat.service';
import { WhatsappModule } from '../whatsapp/whatsapp.module';

@Module({
  imports: [WhatsappModule],
  controllers: [EntregasManageController, CourierPublicController, DeliveryChatStoreController, DeliveryChatCourierController, DeliveryChatCustomerController],
  providers: [EntregasService, GeocodingService, CourierNoticeService, DeliveryCallService, DeliveryChatService],
  exports: [EntregasService, DeliveryCallService, DeliveryChatService],
})
export class EntregasModule {}
