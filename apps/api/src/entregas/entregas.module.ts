import { Module } from '@nestjs/common';
import { CourierNoticeService } from './courier-notice.service';
import { CourierPushModule } from './courier-push.module';
import { CourierWalletService } from './courier-wallet.service';
import { DeliveryCallService } from './delivery-call.service';
import { CourierPublicController, EntregasManageController } from './entregas.controller';
import { GeocodingService } from './geocoding.service';
import { EntregasService } from './entregas.service';
import { DeliveryChatCourierController, DeliveryChatCustomerController, DeliveryChatStoreController } from './delivery-chat.controller';
import { DeliveryChatService } from './delivery-chat.service';
import { CourierSettlementController } from './courier-settlement.controller';
import { CourierSettlementService } from './courier-settlement.service';
import { CardapioModule } from '../cardapio/cardapio.module';
import { GestaoModule } from '../gestao/gestao.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';

@Module({
  imports: [CourierPushModule, CardapioModule, GestaoModule, WhatsappModule],
  controllers: [CourierSettlementController, EntregasManageController, CourierPublicController, DeliveryChatStoreController, DeliveryChatCourierController, DeliveryChatCustomerController],
  providers: [EntregasService, GeocodingService, CourierNoticeService, DeliveryCallService, DeliveryChatService, CourierSettlementService, CourierWalletService],
  exports: [EntregasService, CourierPushModule, CourierWalletService, DeliveryCallService, DeliveryChatService],
})
export class EntregasModule {}
