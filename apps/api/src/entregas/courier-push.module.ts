import { Module } from '@nestjs/common';
import { CourierPushService } from './courier-push.service';

/** Avisos no celular do motoboy. Separado das Entregas porque o cardápio (gorjeta paga) também avisa. */
@Module({ providers: [CourierPushService], exports: [CourierPushService] })
export class CourierPushModule {}
