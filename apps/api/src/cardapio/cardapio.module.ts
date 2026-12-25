import { Module } from '@nestjs/common';
import { IfoodSavingsController } from './ifood-savings.controller';
import { IfoodSavingsService } from './ifood-savings.service';
import { OrderReturnService } from './order-return.service';
import { SharedLocationService } from './shared-location.service';
import { PublicController } from '../public/public.controller';
import { CardapioManageController } from './cardapio.controller';
import { CatalogService } from './catalog.service';
import { OrdersService } from './orders.service';
import { ChannelsController } from './channels.controller';
import { ChannelOrdersService } from './channel-orders.service';
import { ChannelHubService } from './channel-hub.service';
import { IfoodCatalogService } from './ifood-catalog.service';
import { IfoodWebhookController } from './ifood-webhook.controller';
import { IfoodPollingService } from './ifood-polling.service';
import { KeetaPollingService } from './keeta-polling.service';
import { CouponsService } from './coupons.service';
import { CombosService } from './combos.service';
import { PrepsService } from './preps.service';
import { EstoqueModule } from '../estoque/estoque.module';
import { CampaignsService } from './campaigns.service';
import { CampaignsController } from './campaigns.controller';
import { SalaoController } from './salao.controller';
import { SalaoService } from './salao.service';
import { LoyaltyController } from './loyalty.controller';
import { LoyaltyService } from './loyalty.service';
import { PdvController } from './pdv.controller';
import { TotemService } from './totem.service';
import { PdvPhoneService } from './pdv-phone.service';
import { PdvService } from './pdv.service';
import { SalesLockService } from './sales-lock.service';
import { FiadoService } from './fiado.service';
import { CustomerWalletService } from './customer-wallet.service';
import { CustomerWalletController } from './customer-wallet.controller';
import { PdvPixService } from './pdv-pix.service';
import { TableQrPixService } from './table-qr-pix.service';
import { PdvPointService } from './pdv-point.service';
import { PdvStoneService } from './pdv-stone.service';
import { FiscalService } from '../fiscal/fiscal.service';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';
import { CourierPushModule } from '../entregas/courier-push.module';

@Module({
  imports: [EstoqueModule, CourierPushModule],
  controllers: [CardapioManageController, ChannelsController, IfoodWebhookController, PublicController, CampaignsController, SalaoController, LoyaltyController, PdvController, ProductionController, CustomerWalletController, IfoodSavingsController],
  providers: [CatalogService, OrdersService, ChannelOrdersService, ChannelHubService, IfoodPollingService, KeetaPollingService, IfoodCatalogService, CouponsService, CombosService, PrepsService, CampaignsService, SalaoService, LoyaltyService, PdvService, FiadoService, CustomerWalletService, PdvPhoneService, PdvPixService, TableQrPixService, PdvPointService, PdvStoneService, FiscalService, TotemService, ProductionService, OrderReturnService, SharedLocationService, IfoodSavingsService, SalesLockService],
  exports: [OrdersService, PdvService, PdvPhoneService],
})
export class CardapioModule {}
