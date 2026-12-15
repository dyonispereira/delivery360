import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { CurrentTenant, RequireModule, TenantRoles } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { ChannelOrderDto, ChannelSettingDto, MARKETPLACE_CODES, type MarketplaceCode } from './cardapio.dto';
import { ChannelOrdersService } from './channel-orders.service';
import { IsBoolean, Matches } from 'class-validator';
import { IfoodCatalogService } from './ifood-catalog.service';
import { ChannelHubService } from './channel-hub.service';
import { IfoodPollingService } from './ifood-polling.service';
import { KeetaPollingService } from './keeta-polling.service';
import { KEETA_ORDER_ACTIONS, type KeetaOrderAction } from './keeta-api';

const KEETA_ACTION = new ParseEnumPipe(Object.fromEntries(KEETA_ORDER_ACTIONS.map((a) => [a, a])), {
  exceptionFactory: () => new BadRequestException('Ação inválida.'),
});
import { IFOOD_ORDER_ACTIONS, type IfoodOrderAction } from './ifood-api';

const IFOOD_ACTION = new ParseEnumPipe(Object.fromEntries(IFOOD_ORDER_ACTIONS.map((a) => [a, a])), {
  exceptionFactory: () => new BadRequestException('Ação inválida.'),
});

class IfoodImportDto {
  @Matches(/^[0-9a-f-]{36}$/i, { message: 'ID do pedido inválido (formato xxxxxxxx-xxxx-...).' })
  orderId!: string;
}

class IfoodCatalogPreviewDto {
  @IsBoolean()
  revised!: boolean;
}

class IfoodCatalogConfirmDto extends IfoodCatalogPreviewDto {
  @Matches(/^[a-f0-9]{64}$/)
  token!: string;
}

const CHANNEL = new ParseEnumPipe(Object.fromEntries(MARKETPLACE_CODES.map((c) => [c, c])), {
  exceptionFactory: () => new BadRequestException('Canal inválido.'),
});

/**
 * Canais de venda (iFood, 99Food, Keeta): configuração financeira de cada app e entrada de pedidos.
 * A entrada de pedidos recebe o formato único do sistema; os conectores de cada app usam o mesmo caminho.
 */
@RequireModule('cardapio')
@TenantRoles('OWNER', 'MANAGER')
@Controller('cardapio/canais')
export class ChannelsController {
  constructor(
    private readonly channels: ChannelOrdersService,
    private readonly hub: ChannelHubService,
    private readonly catalog: IfoodCatalogService,
    private readonly ifood: IfoodPollingService,
    private readonly keeta: KeetaPollingService,
  ) {}

  /** Keeta: login, busca desta loja e situação da busca automática. */
  @Post('keeta/testar-conexao')
  @HttpCode(200)
  testKeeta(@CurrentTenant() t: TenantContext) {
    return this.keeta.testConnection(t.tenantId);
  }

  /** Keeta: liga a loja da Keeta (número) a este restaurante (merchantOnboarding). */
  @Post('keeta/conectar')
  @HttpCode(200)
  connectKeeta(@CurrentTenant() t: TenantContext) {
    return this.keeta.connect(t.tenantId);
  }

  @Post('keeta/buscar-eventos')
  @HttpCode(200)
  pollKeeta(@CurrentTenant() t: TenantContext) {
    return this.keeta.pollTenant(t.tenantId);
  }

  @Get('keeta/eventos')
  keetaEvents(@CurrentTenant() t: TenantContext, @Query('status') status?: string) {
    return this.hub.listEvents(t.tenantId, status, 'KEETA');
  }

  @Post('keeta/pedidos/:orderId/:action')
  @HttpCode(200)
  keetaOrderAction(@CurrentTenant() t: TenantContext, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('action', KEETA_ACTION) action: KeetaOrderAction) {
    return this.keeta.orderAction(t.tenantId, orderId, action);
  }

  /** Testa a ligação real com o iFood: login com as chaves do ambiente e lojas que autorizaram o app. */
  @Post('ifood/testar-conexao')
  @HttpCode(200)
  testIfood(@CurrentTenant() t: TenantContext) {
    return this.ifood.testConnection(t.tenantId);
  }

  /** Busca agora os eventos do iFood (o mesmo que o polling automático faz a cada 30 s). */
  @Post('ifood/buscar-eventos')
  @HttpCode(200)
  pollIfood(@CurrentTenant() t: TenantContext) {
    return this.ifood.pollOnce(t.tenantId);
  }

  /** Traz um pedido do iFood pelo ID (quando o aviso automático não chegou). */
  @Post('ifood/pedidos/importar')
  @HttpCode(200)
  importIfoodOrder(@CurrentTenant() t: TenantContext, @Body() dto: IfoodImportDto) {
    return this.ifood.importById(t.tenantId, dto.orderId);
  }

  /** Avisa o iFood: confirm, startPreparation, readyToPickup ou dispatch. */
  @Post('ifood/pedidos/:orderId/:action')
  @HttpCode(200)
  ifoodOrderAction(@CurrentTenant() t: TenantContext, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('action', IFOOD_ACTION) action: IfoodOrderAction) {
    return this.ifood.orderAction(t.tenantId, orderId, action);
  }

  @Post('ifood/cardapio/previa')
  @HttpCode(200)
  previewIfoodCatalog(@CurrentTenant() t: TenantContext, @Body() dto: IfoodCatalogPreviewDto) {
    return this.catalog.preview(t.tenantId, dto.revised);
  }

  @Post('ifood/cardapio/confirmar')
  @HttpCode(200)
  confirmIfoodCatalog(@CurrentTenant() t: TenantContext, @Body() dto: IfoodCatalogConfirmDto) {
    return this.catalog.confirm(t.tenantId, dto.revised, dto.token);
  }

  /** Eventos recebidos do iFood (o que chegou, se entrou e o erro, quando houver). */
  @Get('ifood/eventos')
  ifoodEvents(@CurrentTenant() t: TenantContext, @Query('status') status?: string) {
    return this.hub.listEvents(t.tenantId, status);
  }

  /** Tenta de novo um evento do iFood que deu erro (ex.: depois de cadastrar o código PDV que faltava). */
  @Post('ifood/eventos/:id/reprocessar')
  @HttpCode(200)
  reprocess(@CurrentTenant() t: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.hub.reprocess(t.tenantId, id);
  }

  @Get()
  list(@CurrentTenant() t: TenantContext) {
    return this.channels.listSettings(t.tenantId);
  }

  @Put(':channel')
  update(@CurrentTenant() t: TenantContext, @Param('channel', CHANNEL) channel: MarketplaceCode, @Body() dto: ChannelSettingDto) {
    return this.channels.updateSetting(t.tenantId, channel, dto);
  }

  /** Entrada de um pedido de app (formato único). Repetir o mesmo pedido não duplica. */
  @Post('pedidos')
  @HttpCode(200)
  importOrder(@CurrentTenant() t: TenantContext, @Body() dto: ChannelOrderDto) {
    return this.channels.importOrder(t.tenantId, dto);
  }

  /** Pedido de teste do app (só em desenvolvimento e no link de teste). */
  @Post(':channel/simular')
  @HttpCode(200)
  simulate(@CurrentTenant() t: TenantContext, @Param('channel', CHANNEL) channel: MarketplaceCode) {
    return this.channels.simulate(t.tenantId, channel);
  }
}
