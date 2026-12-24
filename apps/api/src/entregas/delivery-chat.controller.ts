import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentTenant, Public, OpenTo, RequireModule } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { ChatMessageDto } from './entregas.dto';
import { DeliveryChatService } from './delivery-chat.service';

const UUID = new ParseUUIDPipe();
const test = process.env.NODE_ENV === 'test';

/** Loja: lê a conversa do motoboy com o cliente no detalhe do pedido. */
@RequireModule('entregas')
@OpenTo('CASHIER')
@Controller('entregas/orders')
export class DeliveryChatStoreController {
  constructor(private readonly chat: DeliveryChatService) {}

  @Get(':id/chat')
  messages(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.chat.storeMessages(t.tenantId, id);
  }
}

/** Motoboy pelo link secreto (/entregador/<token>). */
@Public()
@Controller('public/courier')
export class DeliveryChatCourierController {
  constructor(private readonly chat: DeliveryChatService) {}

  @Get(':token/orders/:id/chat')
  messages(@Param('token') token: string, @Param('id', UUID) id: string) {
    return this.chat.courierMessages(token, id);
  }

  @Throttle({ default: { limit: test ? 1000 : 20, ttl: 60_000 } })
  @Post(':token/orders/:id/chat')
  @HttpCode(200)
  send(@Param('token') token: string, @Param('id', UUID) id: string, @Body() dto: ChatMessageDto) {
    return this.chat.courierSend(token, id, dto.text);
  }
}

/** Cliente pela página do pedido (/pedido/<código>). */
@Public()
@Controller('public/orders')
export class DeliveryChatCustomerController {
  constructor(private readonly chat: DeliveryChatService) {}

  @Throttle({ default: { limit: test ? 1000 : 60, ttl: 60_000 } })
  @Get(':code/chat')
  messages(@Param('code') code: string) {
    return this.chat.customerMessages(code);
  }

  @Throttle({ default: { limit: test ? 1000 : 15, ttl: 60_000 } })
  @Post(':code/chat')
  @HttpCode(200)
  send(@Param('code') code: string, @Body() dto: ChatMessageDto) {
    return this.chat.customerSend(code, dto.text);
  }
}
