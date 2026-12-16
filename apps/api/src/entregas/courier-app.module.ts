import { Module } from '@nestjs/common';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { EntregasModule } from './entregas.module';
import { CourierAccessController, CourierAppController } from './courier-app.controller';
import { CourierAppService } from './courier-app.service';

/** App Restora360 Motoboy: CPF e senha, ao lado do link secreto (ver courier-app.service.ts). */
@Module({
  imports: [EntregasModule, WhatsappModule],
  controllers: [CourierAccessController, CourierAppController],
  providers: [CourierAppService],
})
export class CourierAppModule {}
