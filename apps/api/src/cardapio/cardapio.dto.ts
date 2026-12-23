import { BR_TIMEZONES, formatBRL, PRINTER_MODEL_IDS, TIP_MAX_CENTS, TIP_MIN_CENTS } from '@delivery360/shared';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  type ValidationOptions,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested, ValidateIf } from 'class-validator';

/** Imagem: link completo (https://...) ou arquivo do próprio site (/vitrine/...), como as fotos da loja modelo. */
const IsImageUrl = (opts?: ValidationOptions) =>
  Matches(/^(https?:\/\/[\w-]+(\.[\w-]+)*(:\d+)?(\/[^\s"'()<>\\]*)?|\/(?!\/)[\w\-./]+)$/, { message: 'Informe o link da imagem (https://...).', ...opts });

export const PAYMENT_METHODS = ['PIX', 'CREDIT_CARD', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY'] as const;
/** Código PDV: letras, números, ponto, hífen e sublinhado (vazio apaga). */
const PDV = /^[A-Za-z0-9._-]{0,40}$/;
const PDV_MSG = { message: 'Código PDV: use até 40 letras, números, ponto, hífen ou sublinhado.' };
const MAX_CENTS = 10_000_000; // R$ 100 mil
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class OpeningIntervalDto {
  @IsInt() @Min(0) @Max(6) weekday: number;
  @Matches(HHMM, { message: 'Horário: use HH:MM (ex.: 18:00).' }) opens: string;
  @Matches(HHMM, { message: 'Horário: use HH:MM (ex.: 23:00).' }) closes: string;
}

export class HoursExceptionDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Data inválida.' }) date: string;
  @IsOptional() @IsBoolean() closed?: boolean;
  @IsOptional() @Matches(HHMM, { message: 'Horário: use HH:MM (ex.: 10:00).' }) opens?: string;
  @IsOptional() @Matches(HHMM, { message: 'Horário: use HH:MM (ex.: 16:00).' }) closes?: string;
}

/** Botão da Home: true fecha o cardápio digital, false abre. */
export class DigitalMenuDto {
  @IsBoolean() paused!: boolean;
}

export class UpdateStoreDto {
  @IsOptional() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: 'Link da loja: use só letras minúsculas, números e hífen (ex.: pizzaria-do-ze).' }) @MinLength(3, { message: 'Link da loja: use pelo menos 3 caracteres.' }) @MaxLength(60, { message: 'Link da loja: use no máximo 60 caracteres.' })
  slug?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) displayName?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsImageUrl() logoUrl?: string;
  @IsOptional() @IsImageUrl() coverUrl?: string;
  @IsOptional() @Matches(/^\d{10,13}$/, { message: 'WhatsApp: só números, com DDD.' }) whatsapp?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  /** Fuso da loja. Vazio = automático pela UF da cidade. */
  @IsOptional() @IsIn(['', ...BR_TIMEZONES.map((t) => t.id)], { message: 'Fuso horário inválido.' }) timezone?: string;
  @IsOptional() @IsBoolean() isOpen?: boolean;
  @IsOptional() @IsBoolean() hoursEnabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(28) @ValidateNested({ each: true }) @Type(() => OpeningIntervalDto) openingHours?: OpeningIntervalDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => HoursExceptionDto) hoursExceptions?: HoursExceptionDto[];
  /** Estoque: parar de vender o que não tem insumo (desligado = vende e avisa). */
  @IsOptional() @IsBoolean() blockOutOfStock?: boolean;
  @IsOptional() @IsBoolean() acceptsDelivery?: boolean;
  @IsOptional() @IsBoolean() acceptsPickup?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) minOrderCents?: number;
  @IsOptional() @IsArray() @IsIn(PAYMENT_METHODS, { each: true }) paymentMethods?: (typeof PAYMENT_METHODS)[number][];
  @IsOptional() @IsInt() @Min(5) @Max(240) estimatedMinutes?: number;
  // Pedido agendado
  @IsOptional() @IsBoolean() schedulingEnabled?: boolean;
  @IsOptional() @Matches(HHMM, { message: 'Horário: use HH:MM (ex.: 18:00).' }) scheduleOpensAt?: string;
  @IsOptional() @Matches(HHMM, { message: 'Horário: use HH:MM (ex.: 23:00).' }) scheduleClosesAt?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) scheduleWeekdays?: number[];
  @IsOptional() @IsInt() @Min(0) @Max(48 * 60) scheduleLeadMinutes?: number;
  @IsOptional() @IsInt() @Min(0, { message: 'Dias à frente: de 0 a 30.' }) @Max(30, { message: 'Dias à frente: de 0 a 30.' }) scheduleMaxDays?: number;
  @IsOptional() @IsIn([15, 20, 30, 60], { message: 'Intervalo: 15, 20, 30 ou 60 minutos.' }) scheduleSlotMinutes?: number;
  /** Impressoras térmicas: papel de 58 ou 80 mm. */
  @IsOptional() @IsIn([58, 80], { message: 'Papel: 58 ou 80 mm.' }) receiptWidthMm?: number;
  @IsOptional() @IsIn([58, 80], { message: 'Papel: 58 ou 80 mm.' }) kitchenWidthMm?: number;
  /** Modelo da lista pronta de impressoras (vazio = nenhum). A largura do papel segue o modelo. */
  @IsOptional() @IsIn(['', ...PRINTER_MODEL_IDS], { message: 'Modelo de impressora desconhecido.' }) receiptPrinterModel?: string;
  @IsOptional() @IsIn(['', ...PRINTER_MODEL_IDS], { message: 'Modelo de impressora desconhecido.' }) kitchenPrinterModel?: string;
  @IsOptional() @IsBoolean() receiptAutoPrint?: boolean;
  @IsOptional() @IsInt() @Min(1, { message: 'Vias: de 1 a 3.' }) @Max(3, { message: 'Vias: de 1 a 3.' }) receiptCopies?: number;
  @IsOptional() @IsString() @MaxLength(200) receiptFooter?: string;
  /** Meta Pixel da loja online: só números (vazio desliga). */
  @IsOptional() @Matches(/^(\d{10,20})?$/, { message: 'Meta Pixel: cole só o número do pixel (10 a 20 dígitos).' }) metaPixelId?: string;
  /** Google Analytics 4: G-XXXXXXX (vazio desliga). */
  @IsOptional() @Matches(/^(G-[A-Z0-9]{4,15})?$/, { message: 'Google Analytics: use o ID que começa com G- (ex.: G-AB12CD34EF).' }) gaMeasurementId?: string;
  /** Taxa de entrega: por bairro (ZONE), por distância (DISTANCE) ou os dois (BOTH: bairro da lista, senão distância). */
  @IsOptional() @IsIn(['ZONE', 'DISTANCE', 'BOTH'], { message: 'Escolha cobrar por bairro, por distância ou pelos dois.' }) deliveryFeeMode?: 'ZONE' | 'DISTANCE' | 'BOTH';
  @IsOptional() @IsNumber({}, { message: 'Latitude inválida.' }) @Min(-90) @Max(90) storeLat?: number;
  @IsOptional() @IsNumber({}, { message: 'Longitude inválida.' }) @Min(-180) @Max(180) storeLng?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(20, { message: 'Use no máximo 20 faixas.' }) @ValidateNested({ each: true }) @Type(() => DistanceTierDto)
  deliveryDistanceTiers?: DistanceTierDto[];
}

export class DistanceTierDto {
  @IsNumber({}, { message: 'Distância inválida.' }) @Min(0.1, { message: 'A distância começa em 0,1 km.' }) @Max(100, { message: 'Distância até 100 km.' }) upToKm: number;
  @IsInt() @Min(0) @Max(MAX_CENTS) feeCents: number;
}

/** Localização do cliente: pelo celular (lat/lng) ou pelo endereço digitado. */
export class DeliveryFeeDto {
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
  @IsOptional() @IsString() @MaxLength(120) street?: string;
  @IsOptional() @IsString() @MaxLength(20) number?: string;
  @IsOptional() @IsString() @MaxLength(80) neighborhood?: string;
  @IsOptional() @Matches(/^\d{5}-?\d{3}$/) postalCode?: string;
}

export class ZoneDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  /** Cidade e UF do bairro (ex.: "Sinop - MT"). Vazio = a cidade da loja. */
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsInt() @Min(0) @Max(MAX_CENTS) feeCents: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
export class UpdateZoneDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) feeCents?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class CategoryDto {
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsOptional() @IsInt() position?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
export class UpdateCategoryDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsInt() position?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

/** Nova ordem: a lista completa de ids, do primeiro ao último. */
export class ReorderDto {
  @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) ids: string[];
}

export class CostItemDto {
  @IsString() @MinLength(1, { message: 'Dê um nome a cada item da ficha técnica.' }) @MaxLength(80) name: string;
  @IsIn(['INGREDIENT', 'PRODUCT', 'PACKAGING', 'OTHER']) kind: 'INGREDIENT' | 'PRODUCT' | 'PACKAGING' | 'OTHER';
  @IsInt() @Min(0) @Max(MAX_CENTS) costCents: number;
  /** Item que vem de um preparo: o custo é recalculado pelo preparo. */
  @IsOptional() @IsUUID() prepId?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1000) prepQty?: number;
  /** Item do estoque: o custo é o custo médio × quantidade, e a venda dá baixa. */
  @IsOptional() @IsUUID() stockItemId?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(100_000) stockQty?: number;
}

export class PrepInputDto {
  @IsString() @MinLength(1, { message: 'Dê um nome a cada matéria-prima.' }) @MaxLength(80) name: string;
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Quantidade inválida.' }) @Min(0.001, { message: 'A quantidade precisa ser maior que zero.' }) @Max(100_000) qty: number;
  @IsIn(['KG', 'G', 'L', 'ML', 'UN']) unit: 'KG' | 'G' | 'L' | 'ML' | 'UN';
  /** Preço de 1 medida. Do estoque pode ter fração de centavo (custo por g/ml). */
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(MAX_CENTS) priceCents: number;
  /** Item do estoque: o preço vem do custo médio e a produção dá baixa. */
  @IsOptional() @IsUUID() stockItemId?: string;
  /** Blend por percentual: quanto este corte representa da mistura (ex.: 40 = 40%). */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }, { message: 'Percentual inválido (use até 1 casa, ex.: 33,3).' }) @Min(0.1) @Max(100) pct?: number;
}

/** Preparo (hambúrguer, molho...): matéria-prima de uma receita e quantas unidades ela rende. */
export class PrepDto {
  @IsString() @MinLength(1, { message: 'Dê um nome ao preparo.' }) @MaxLength(80) name: string;
  @IsInt({ message: 'O rendimento é um número inteiro (ex.: 100).' }) @Min(1, { message: 'O rendimento precisa ser pelo menos 1.' }) @Max(1_000_000) yieldQty: number;
  @IsOptional() @IsString() @MaxLength(60) yieldLabel?: string;
  /** Blend por percentual: peso cru de 1 unidade em gramas. Vazio = receita em quantidades. */
  @IsOptional() @IsInt({ message: 'O peso de 1 unidade é em gramas inteiros (ex.: 120).' }) @Min(1) @Max(100_000) blendUnitGrams?: number | null;
  @IsArray() @ArrayMinSize(1, { message: 'Cadastre pelo menos uma matéria-prima.' }) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => PrepInputDto) inputs: PrepInputDto[];
}

/** Preço em cada app, em centavos. Sem valor = mesmo preço da loja. */
export class ChannelPricesDto {
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) IFOOD?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) FOOD99?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) KEETA?: number;
}

export class ProductDto {
  @IsUUID() categoryId: string;
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsInt() @Min(0) @Max(MAX_CENTS) priceCents: number;
  @IsOptional() @IsImageUrl() imageUrl?: string;
  @IsOptional() @IsInt() position?: number;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsBoolean() available?: boolean;
  @IsOptional() @IsBoolean() manageStock?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => CostItemDto) costItems?: CostItemDto[];
  /** Outras despesas variáveis do produto, em pontos-base (100 = 1%). */
  @IsOptional() @IsInt() @Min(0) @Max(9000, { message: 'Outras despesas do produto vão de 0% a 90% do preço de venda.' }) extraCostBps?: number;
  @IsOptional() @IsString() @Matches(PDV, PDV_MSG) pdvCode?: string;
  /** Nota fiscal: NCM (8 números) e CFOP (4 números). Vazio = o padrão da loja. */
  @IsOptional() @Matches(/^(\d{8})?$/, { message: 'NCM: 8 números (ex.: 21069090), ou deixe vazio para usar o padrão.' }) ncm?: string;
  @IsOptional() @Matches(/^([5-7]\d{3})?$/, { message: 'CFOP: 4 números começando com 5, 6 ou 7 (ex.: 5102).' }) cfop?: string;
  @IsOptional() @ValidateNested() @Type(() => ChannelPricesDto) channelPrices?: ChannelPricesDto;
  /** Preço de/por (null tira a promoção). */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) promoPriceCents?: number | null;
  @IsOptional() @IsISO8601({}, { message: 'Início da promoção: data inválida.' }) promoStartsAt?: string | null;
  @IsOptional() @IsISO8601({}, { message: 'Fim da promoção: data inválida.' }) promoEndsAt?: string | null;
}
export class UpdateProductDto {
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) priceCents?: number;
  @IsOptional() @IsImageUrl() imageUrl?: string;
  @IsOptional() @IsInt() position?: number;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsBoolean() available?: boolean;
  @IsOptional() @IsBoolean() manageStock?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => CostItemDto) costItems?: CostItemDto[];
  @IsOptional() @IsInt() @Min(0) @Max(9000, { message: 'Outras despesas do produto vão de 0% a 90% do preço de venda.' }) extraCostBps?: number;
  @IsOptional() @IsString() @Matches(PDV, PDV_MSG) pdvCode?: string;
  /** Nota fiscal: NCM (8 números) e CFOP (4 números). Vazio = o padrão da loja. */
  @IsOptional() @Matches(/^(\d{8})?$/, { message: 'NCM: 8 números (ex.: 21069090), ou deixe vazio para usar o padrão.' }) ncm?: string;
  @IsOptional() @Matches(/^([5-7]\d{3})?$/, { message: 'CFOP: 4 números começando com 5, 6 ou 7 (ex.: 5102).' }) cfop?: string;
  @IsOptional() @ValidateNested() @Type(() => ChannelPricesDto) channelPrices?: ChannelPricesDto;
  /** Preço de/por (null tira a promoção). */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) promoPriceCents?: number | null;
  @IsOptional() @IsISO8601({}, { message: 'Início da promoção: data inválida.' }) promoStartsAt?: string | null;
  @IsOptional() @IsISO8601({}, { message: 'Fim da promoção: data inválida.' }) promoEndsAt?: string | null;
}

export class OptionGroupDto {
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsInt() @Min(0) @Max(50) minSelect: number;
  @IsInt() @Min(1) @Max(50) maxSelect: number;
  @IsOptional() @IsInt() position?: number;
}
/** Copiar um grupo de adicionais de outro produto (cópia independente). */
export class CopyOptionGroupDto {
  @IsUUID() groupId: string;
}
export class UpdateOptionGroupDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsInt() @Min(0) @Max(50) minSelect?: number;
  @IsOptional() @IsInt() @Min(1) @Max(50) maxSelect?: number;
  @IsOptional() @IsInt() position?: number;
}

export class OptionDto {
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsInt() @Min(0) @Max(MAX_CENTS) priceCents: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) costCents?: number;
  @IsOptional() @IsString() @Matches(PDV, PDV_MSG) pdvCode?: string;
  @IsOptional() @IsBoolean() available?: boolean;
  @IsOptional() @IsInt() position?: number;
  /** Porção do estoque ou do preparo (ex.: 50 g de bacon). O custo é calculado e a venda baixa do estoque. Vazio = custo digitado. */
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => CostItemDto) costItems?: CostItemDto[];
  /** Foto do adicional. null apaga. */
  @IsOptional() @IsImageUrl() imageUrl?: string | null;
}
export class UpdateOptionDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) priceCents?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) costCents?: number;
  @IsOptional() @IsString() @Matches(PDV, PDV_MSG) pdvCode?: string;
  @IsOptional() @IsBoolean() available?: boolean;
  @IsOptional() @IsInt() position?: number;
  /** Porção do estoque ou do preparo (ex.: 50 g de bacon). O custo é calculado e a venda baixa do estoque. Vazio = custo digitado. */
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => CostItemDto) costItems?: CostItemDto[];
  /** Foto do adicional. null apaga. */
  @IsOptional() @IsImageUrl() imageUrl?: string | null;
}

// ---------- Pedido público (loja online) ----------

export class OrderItemInputDto {
  @IsUUID() productId: string;
  @IsInt() @Min(1) @Max(50) quantity: number;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) optionIds?: string[];
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

export class CustomerInputDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsString() @MaxLength(20) phone: string;
  /** CPF ou CNPJ: exigido pelo Asaas para o Pix. */
  @IsOptional() @IsString() @MaxLength(20) document?: string;
  /** Aniversário sem o ano (para a mensagem de parabéns no WhatsApp). */
  @IsOptional() @IsInt() @Min(1) @Max(31) birthDay?: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) birthMonth?: number;
  /** Marcou "Quero receber ofertas...". Vazio = não tocou (mantém a escolha anterior). */
  @IsOptional() @IsBoolean() marketingOptIn?: boolean;
  /** Chave do cliente que confirmou o WhatsApp (sem ela, um cadastro que já existe não muda). */
  @IsOptional() @IsString() @MaxLength(400) token?: string;
}

export class AddressInputDto {
  /** Bairro da lista (taxa por bairro). Na taxa por distância pode vir vazio, com lat/lng. */
  @IsOptional() @IsUUID() zoneId?: string;
  /** Bairro digitado (taxa por distância). */
  @IsOptional() @IsString() @MaxLength(80) neighborhood?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
  @IsOptional() @Matches(/^\d{5}-?\d{3}$/) postalCode?: string;
  @IsString() @MinLength(2) @MaxLength(120) street: string;
  @IsString() @MinLength(1) @MaxLength(20) number: string;
  @IsOptional() @IsString() @MaxLength(80) complement?: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
  /** Cidade/UF (pedido por telefone). Vazio = a cidade da loja. */
  @IsOptional() @IsString() @MaxLength(80) city?: string;
}

export class CreateOrderDto {
  @IsIn(['DELIVERY', 'PICKUP']) type: 'DELIVERY' | 'PICKUP';
  /** Chave do checkout para este pedido: mandar de novo (resposta perdida, duplo toque) devolve o mesmo pedido e o mesmo Pix. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(64) requestKey?: string;
  @ValidateNested() @Type(() => CustomerInputDto) customer: CustomerInputDto;
  @IsOptional() @ValidateNested() @Type(() => AddressInputDto) address?: AddressInputDto;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OrderItemInputDto) items: OrderItemInputDto[];
  /** O site aceita só PAYMENT_METHODS; FIADO chega só pelo pedido por telefone (atendente). */
  @IsIn(PAYMENT_METHODS) paymentMethod: (typeof PAYMENT_METHODS)[number] | 'FIADO';
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) changeForCents?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsString() @MaxLength(100) utmSource?: string;
  @IsOptional() @IsString() @MaxLength(100) utmCampaign?: string;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
  /** Pedido agendado: horário escolhido (ISO). Vazio = o quanto antes. */
  @IsOptional() @IsISO8601() scheduledFor?: string;
  /** Prêmio da fidelidade trocado por pontos. */
  @IsOptional() @IsUUID() rewardId?: string;
  /** O cliente quer usar o saldo de cashback neste pedido. */
  @IsOptional() @IsBoolean() useCashback?: boolean;
  /** Indique e Ganhe: código de quem indicou (vem do link ?indicacao=). */
  @IsOptional() @IsString() @MaxLength(20) referralCode?: string;
}

/** Prévia da conta no carrinho (sem criar pedido). */
export class QuoteOrderDto {
  @IsIn(['DELIVERY', 'PICKUP']) type: 'DELIVERY' | 'PICKUP';
  @IsOptional() @IsUUID() zoneId?: string;
  /** Taxa por distância: localização do cliente. */
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OrderItemInputDto) items: OrderItemInputDto[];
  @IsOptional() @IsIn(PAYMENT_METHODS) paymentMethod?: (typeof PAYMENT_METHODS)[number];
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
  @IsOptional() @IsUUID() rewardId?: string;
  /** O cliente quer usar o saldo de cashback neste pedido. */
  @IsOptional() @IsBoolean() useCashback?: boolean;
  @IsOptional() @IsString() @MaxLength(20) referralCode?: string;
  @IsOptional() @IsISO8601() scheduledFor?: string;
}

export class UpdateOrderStatusDto {
  @IsIn(['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED', 'CANCELLED'])
  status: 'IN_PREPARATION' | 'READY' | 'OUT_FOR_DELIVERY' | 'COMPLETED' | 'CANCELLED';
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  /** Só no cancelamento: quem causou (cliente ou loja). Conta no score da carteira de clientes. */
  @IsOptional() @IsIn(['CUSTOMER', 'STORE']) cancelCause?: 'CUSTOMER' | 'STORE';
}

/** Pesos do score da carteira de clientes (0 a 100 cada). */
export class CustomerScoreWeightsDto {
  @IsOptional() @IsInt() @Min(0) @Max(100) base?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) perOrder?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) perOrderCap?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) customerCancel?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) complaint?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) praise?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) fiadoOverdue?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) inactive?: number;
}

export class RateOrderDto {
  @IsInt() @Min(1, { message: 'Escolha de 1 a 5 estrelas.' }) @Max(5, { message: 'Escolha de 1 a 5 estrelas.' }) store: number;
  @IsOptional() @IsInt() @Min(1, { message: 'Escolha de 1 a 5 estrelas.' }) @Max(5, { message: 'Escolha de 1 a 5 estrelas.' }) delivery?: number;
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class TipDto {
  @IsInt()
  @Min(TIP_MIN_CENTS, { message: `A gorjeta mínima é ${formatBRL(TIP_MIN_CENTS)}.` })
  @Max(TIP_MAX_CENTS, { message: `A gorjeta máxima é ${formatBRL(TIP_MAX_CENTS)}.` })
  amountCents: number;
  /** CPF de quem paga (quando a loja usa Asaas e o pedido ainda não tem). */
  @IsOptional() @IsString() @MaxLength(20) document?: string;
}

const withToken = (o: { cardToken?: string }) => !!o.cardToken;
const withoutToken = (o: { cardToken?: string }) => !o.cardToken;

/**
 * Cartão digitado no checkout da loja (checkout transparente). Vai direto para o gateway: nada disto é gravado.
 * As mensagens de erro não repetem o valor enviado.
 */
export class PayCardDto {
  @IsString() @MinLength(3, { message: 'Informe o nome impresso no cartão.' }) @MaxLength(80) holderName: string;
  /** Mercado Pago: o navegador troca o cartão por este token; número, validade e CVV não são enviados. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,100}$/, { message: 'Cartão inválido. Digite de novo.' }) cardToken?: string;
  @ValidateIf(withToken) @IsString() @Matches(/^[a-z_]{2,30}$/, { message: 'Bandeira do cartão não reconhecida.' }) paymentMethodId?: string;
  @ValidateIf(withoutToken) @IsString() @Matches(/^[\d ]{13,23}$/, { message: 'Número do cartão inválido.' }) number?: string;
  @ValidateIf(withoutToken) @IsString() @Matches(/^(0?[1-9]|1[0-2])$/, { message: 'Mês de validade inválido.' }) expiryMonth?: string;
  @ValidateIf(withoutToken) @IsString() @Matches(/^(\d{2}|\d{4})$/, { message: 'Ano de validade inválido.' }) expiryYear?: string;
  @ValidateIf(withoutToken) @IsString() @Matches(/^\d{3,4}$/, { message: 'Código de segurança (CVV) inválido.' }) ccv?: string;
  /** CPF/CNPJ do titular do cartão (se vazio, usa o do pedido). */
  @IsOptional() @IsString() @MaxLength(20) document?: string;
  @IsString() @Matches(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: 'Informe um e-mail válido.' }) @MaxLength(120) email: string;
  @IsString() @Matches(/^\d{5}-?\d{3}$/, { message: 'Informe um CEP válido.' }) postalCode: string;
  @IsString() @MinLength(1, { message: 'Informe o número do endereço.' }) @MaxLength(10) addressNumber: string;
}

// ---------- Canais de venda (iFood, 99Food, Keeta) ----------

export const MARKETPLACE_CODES = ['IFOOD', 'FOOD99', 'KEETA'] as const;
export type MarketplaceCode = (typeof MARKETPLACE_CODES)[number];

export class ChannelSettingDto {
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() @MaxLength(80) merchantId?: string;
  /** Comissão do app, em pontos-base (100 = 1%). */
  @IsOptional() @IsInt() @Min(0) @Max(5000) commissionBps?: number;
  @IsOptional() @IsInt() @Min(0) @Max(2000) paymentFeeBps?: number;
  @IsOptional() @IsInt() @Min(0) @Max(120) payoutDays?: number;
}

export class ChannelOrderOptionDto {
  @IsOptional() @IsString() @MaxLength(40) pdvCode?: string;
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(80) groupName?: string;
  /** Preço de uma unidade do adicional no app. */
  @IsInt() @Min(0) @Max(MAX_CENTS) priceCents: number;
  @IsOptional() @IsInt() @Min(1) @Max(50) quantity?: number;
}

export class ChannelOrderItemDto {
  /** Código PDV cadastrado no app: liga o item ao produto do cardápio (mesmo produto em todos os canais). */
  @IsOptional() @IsString() @MaxLength(40) pdvCode?: string;
  @IsString() @MinLength(1) @MaxLength(160) name: string;
  @IsInt() @Min(1) @Max(100) quantity: number;
  /** Preço de uma unidade no app, sem os adicionais. */
  @IsInt() @Min(0) @Max(MAX_CENTS) unitPriceCents: number;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ChannelOrderOptionDto) options?: ChannelOrderOptionDto[];
}

export class ChannelAddressDto {
  @IsString() @MinLength(2) @MaxLength(160) street: string;
  @IsString() @MinLength(1) @MaxLength(20) number: string;
  @IsOptional() @IsString() @MaxLength(80) complement?: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
  @IsOptional() @IsString() @MaxLength(80) neighborhood?: string;
}

/**
 * Pedido de app de delivery no formato único do sistema. Cada integração (iFood, 99Food, Keeta)
 * converte o pedido do app para este formato; o resto (cozinha, entregas, financeiro) é igual.
 */
export class ChannelOrderDto {
  @IsIn(MARKETPLACE_CODES) channel: MarketplaceCode;
  @IsString() @MinLength(1) @MaxLength(80) externalId: string;
  @IsOptional() @IsString() @MaxLength(20) externalCode?: string;
  @IsIn(['DELIVERY', 'PICKUP']) type: 'DELIVERY' | 'PICKUP';
  @ValidateNested() @Type(() => CustomerInputDto) customer: CustomerInputDto;
  @IsOptional() @ValidateNested() @Type(() => ChannelAddressDto) address?: ChannelAddressDto;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ChannelOrderItemDto) items: ChannelOrderItemDto[];
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) deliveryFeeCents?: number;
  /** Desconto bancado pelo restaurante (cupom da loja). */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) discountCents?: number;
  @IsIn(['APP_ONLINE', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY']) paymentMethod: 'APP_ONLINE' | 'CASH_ON_DELIVERY' | 'CARD_ON_DELIVERY';
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) changeForCents?: number;
  /** Código de entrega que o app mostra ao cliente (4 dígitos). */
  @IsOptional() @Matches(/^\d{4}$/, { message: 'Código de entrega: 4 números.' }) deliveryCode?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

// ---------- Cupons da loja própria ----------

const COUPON_CODE = /^[A-Za-z0-9_-]{3,20}$/;

export class CouponDto {
  /** Obrigatório no cupom do restaurante; no impulso Restora360 é gerado. */
  @IsOptional() @IsString() @Matches(COUPON_CODE, { message: 'Código: de 3 a 20 letras ou números, sem espaços.' }) code?: string;
  @IsOptional() @IsString() @MaxLength(120) description?: string;
  @IsIn(['PERCENT', 'FIXED', 'FREE_DELIVERY']) type: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY';
  /** PERCENT: pontos-base (1000 = 10%). FIXED: centavos. */
  @IsInt() @Min(0) @Max(MAX_CENTS) value: number;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_CENTS) maxDiscountCents?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) minOrderCents?: number;
  @IsOptional() @IsISO8601() startsAt?: string | null;
  @IsOptional() @IsISO8601() endsAt?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) weekdays?: number[];
  @IsOptional() @IsInt() @Min(1) @Max(1_000_000) maxUses?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(1000) maxUsesPerCustomer?: number | null;
  @IsOptional() @IsBoolean() firstOrderOnly?: boolean;
  @IsOptional() @IsBoolean() combinesWithPromo?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) productIds?: string[];
  @IsOptional() @IsBoolean() public?: boolean;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateCouponDto {
  @IsOptional() @IsString() @Matches(COUPON_CODE, { message: 'Código: de 3 a 20 letras ou números, sem espaços.' }) code?: string;
  @IsOptional() @IsString() @MaxLength(120) description?: string;
  @IsOptional() @IsIn(['PERCENT', 'FIXED', 'FREE_DELIVERY']) type?: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY';
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) value?: number;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_CENTS) maxDiscountCents?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) minOrderCents?: number;
  @IsOptional() @IsISO8601() startsAt?: string | null;
  @IsOptional() @IsISO8601() endsAt?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) weekdays?: number[];
  @IsOptional() @IsInt() @Min(1) @Max(1_000_000) maxUses?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(1000) maxUsesPerCustomer?: number | null;
  @IsOptional() @IsBoolean() firstOrderOnly?: boolean;
  @IsOptional() @IsBoolean() combinesWithPromo?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) productIds?: string[];
  @IsOptional() @IsBoolean() public?: boolean;
  @IsOptional() @IsBoolean() active?: boolean;
}

// ---------- Combos ----------

export class ComboOptionDto {
  /** Opção já existente (na edição). */
  @IsOptional() @IsUUID() id?: string;
  /** Produto do cardápio que entra no combo. Sem ele, é um item só do combo (informe o nome). */
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  /** Acréscimo no preço do combo ao escolher esta opção (ex.: borda recheada +R$ 8). */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) priceCents?: number;
  /** Custo de um item só do combo (o de produto do cardápio vem da ficha técnica dele). */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) costCents?: number;
}

export class ComboStepDto {
  @IsOptional() @IsUUID() id?: string;
  /** "Escolha a pizza", "Bebida", "Inclui". */
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsInt() @Min(0) @Max(20) minSelect: number;
  @IsInt() @Min(1) @Max(20) maxSelect: number;
  @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => ComboOptionDto) options: ComboOptionDto[];
}

export class ComboDto {
  @IsUUID() categoryId: string;
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsImageUrl() imageUrl?: string;
  @IsInt() @Min(1) @Max(MAX_CENTS) priceCents: number;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => ComboStepDto) steps: ComboStepDto[];
}

// ---------- Campanhas da rede (equipe Restora360) ----------

export class CampaignDto {
  @IsString() @MaxLength(60) title: string;
  @IsOptional() @IsString() @MaxLength(120) subtitle?: string | null;
  @IsImageUrl({ message: 'Informe o link da imagem do banner (https://...).' }) imageUrl: string;
  /** Lojas da campanha. Vazio = todas. */
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) tenantIds?: string[];
  @IsOptional() @IsISO8601() startsAt?: string | null;
  @IsOptional() @IsISO8601() endsAt?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(1000) position?: number;
  /** A arte já tem o texto: a loja mostra a imagem inteira, sem título por cima. */
  @IsOptional() @IsBoolean() fullArt?: boolean;
  /** Sem código = só banner. */
  @IsOptional() @IsString() @Matches(COUPON_CODE, { message: 'Código: de 3 a 20 letras ou números, sem espaços.' }) couponCode?: string | null;
  @IsOptional() @IsIn(['PERCENT', 'FIXED', 'FREE_DELIVERY']) type?: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY';
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) value?: number;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_CENTS) maxDiscountCents?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) minOrderCents?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) weekdays?: number[];
  @IsOptional() @IsInt() @Min(1) @Max(1_000_000) maxUses?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(1000) maxUsesPerCustomer?: number | null;
  @IsOptional() @IsBoolean() firstOrderOnly?: boolean;
  @IsOptional() @IsBoolean() combinesWithPromo?: boolean;
  /** Parte do desconto bancada pela Restora360 (10000 = 100%; 0 = tudo do restaurante). */
  @IsOptional() @IsInt() @Min(0) @Max(10_000) platformShareBps?: number;
  /** Empresa de outro ramo (nunca alimentício) que patrocina o banner ("Oferecimento" na loja). */
  @IsOptional() @IsString() @MaxLength(60) sponsorName?: string | null;
  /** Ramo do patrocinador (ex.: academia). */
  @IsOptional() @IsString() @MaxLength(60) sponsorSegment?: string | null;
  /** Valor que o patrocinador paga pelo período (centavos). */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) sponsorFeeCents?: number;
}

/** Vistas e toque nos banners da loja (relatório do patrocinador). */
export class BannerTrackDto {
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsUUID('all', { each: true }) views?: string[];
  @IsOptional() @IsUUID() click?: string | null;
}

export class CampaignParticipationDto {
  @IsBoolean() participating: boolean;
}

// ---------- Salão (mesas e conta da mesa) ----------

export class TableDto {
  @IsString() @MinLength(1) @MaxLength(40) name: string;
  @IsOptional() @IsInt() @Min(0) @Max(10_000) position?: number;
  /** Lugares da mesa (referência). */
  @IsOptional() @IsInt() @Min(1) @Max(99) capacity?: number | null;
}

export class UpdateTableDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(40) name?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10_000) position?: number;
  @IsOptional() @IsBoolean() active?: boolean;
  /** Lugares da mesa; null apaga (volta a "não informado"). */
  @IsOptional() @IsInt() @Min(1) @Max(99) capacity?: number | null;
}

/** Cria várias mesas de uma vez: "Mesa 1" até "Mesa N" (as que já existem ficam como estão). */
export class BulkTablesDto {
  @IsInt() @Min(1) @Max(200) count: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(20) prefix?: string;
}

export class TabItemDto {
  @IsUUID() productId: string;
  @IsInt() @Min(1) @Max(50) quantity: number;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) optionIds?: string[];
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

/** Uma rodada lançada pelo garçom: vai direto para a cozinha e soma na conta da mesa. */
export class TableOrderDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => TabItemDto) items: TabItemDto[];
  /** Chave da tela para esta rodada: mandar de novo (resposta perdida, duplo toque) devolve a mesma rodada. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(64) requestKey?: string;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
  @IsOptional() @IsInt() @Min(1) @Max(99) people?: number;
}

export class TableQrDto {
  @IsBoolean() enabled: boolean;
}
/** Pix antecipado do QR: com a mesa fechada, o cliente paga antes e o pedido só vai para a cozinha depois. */
export class TableQrPrepaidDto {
  @IsBoolean() prepaid: boolean;
}
/** Pedido da mesa fechada com Pix antecipado: os itens e, se o banco pedir, o CPF do cliente. */
export class TableQrPixDto extends TableOrderDto {
  @IsOptional() @IsString() @MaxLength(20) document?: string;
}
/** Cliente na mesa: pedir a conta (BILL). "Chamar garçom" saiu (13/12): o garçom passa na mesa e o pedido vai pelo QR/totem. */
export class TableCallDto {
  @IsIn(['BILL']) reason: 'BILL';
}

const TAB_METHODS = ['PIX', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY'] as const;
type TabMethod = (typeof TAB_METHODS)[number];

export class CloseTabDto {
  /** Atalho: sem pagamentos ainda, registra o total de uma vez nesta forma. */
  @IsOptional() @IsIn(TAB_METHODS) paymentMethod?: TabMethod;
  /** Cobrar a taxa de serviço da loja (o cliente pode recusar). */
  @IsOptional() @IsBoolean() serviceFee?: boolean;
  /**
   * Pedido ainda na cozinha ao liberar a mesa: FINISH finaliza junto (cliente foi embora);
   * KEEP deixa a cozinha terminar (sai como viagem ou entrega depois). Sem escolher, a API pergunta.
   */
  @IsOptional() @IsIn(['FINISH', 'KEEP']) kitchen?: 'FINISH' | 'KEEP';
  /** Recebimento externo (maquininha fora do sistema): registra o que falta como cartão e libera a mesa. */
  @IsOptional() @IsBoolean() external?: boolean;
  /** Sobrou crédito do Pix do QR (rodada paga e cancelada): libera a mesa e lança a devolução ao cliente. */
  @IsOptional() @IsBoolean() refundExcess?: boolean;
}

/** Um pagamento da conta da mesa (um cartão, um Pix, dinheiro). */
export class TabPaymentDto {
  @IsIn(TAB_METHODS) method: TabMethod;
  @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @IsString() @MaxLength(40) label?: string;
}

export class UpdateTabDto {
  @IsOptional() @IsBoolean() serviceFee?: boolean;
  /** Quantidade real de pessoas na mesa (corrige a do início do atendimento). */
  @IsOptional() @IsInt() @Min(1) @Max(99) people?: number;
}

export class ServiceFeeDto {
  @IsInt() @Min(0) @Max(2000) serviceFeeBps: number;
}

// ---------- Fidelidade ----------

export class LoyaltyProgramDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsInt() @Min(1, { message: 'Dê pelo menos 1 ponto por real.' }) @Max(100) pointsPerReal?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3650) expireDays?: number;
  @IsOptional() @IsBoolean() clubEnabled?: boolean;
  @IsOptional() @IsBoolean() referralEnabled?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) referralFriendCents?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) referralMinOrderCents?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000) referralReferrerPoints?: number;
  @IsOptional() @IsBoolean() cashbackEnabled?: boolean;
  /** Pontos-base: 500 = 5%. De 0,5% a 30%. */
  @IsOptional() @IsInt() @Min(50, { message: 'O cashback precisa ser de pelo menos 0,5%.' }) @Max(3000, { message: 'O cashback vai até 30%.' }) cashbackBps?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3650) cashbackExpireDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) cashbackMinOrderCents?: number;
}

export class LoyaltyRewardDto {
  @IsString() @MinLength(2, { message: 'Dê um nome ao prêmio.' }) @MaxLength(80) name: string;
  @IsInt() @Min(1, { message: 'O prêmio precisa custar pelo menos 1 ponto.' }) @Max(1_000_000) pointsCost: number;
  @IsIn(['FIXED', 'FREE_DELIVERY', 'PRODUCT']) type: 'FIXED' | 'FREE_DELIVERY' | 'PRODUCT';
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) valueCents?: number;
  @IsOptional() @IsUUID() productId?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) minOrderCents?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class ClubLevelDto {
  @IsString() @MinLength(2, { message: 'Dê um nome ao nível.' }) @MaxLength(40) name: string;
  @IsInt() @Min(0) @Max(10_000_000) minPoints: number;
  /** Pontos-base: 500 = 5%. Até 50%. */
  @IsOptional() @IsInt() @Min(0) @Max(5000, { message: 'O desconto do nível vai até 50%.' }) discountBps?: number;
  @IsOptional() @IsBoolean() freeDelivery?: boolean;
}

export class LoyaltyAdjustDto {
  @IsInt() @Min(-1_000_000) @Max(1_000_000) points: number;
  @IsString() @MinLength(2, { message: 'Diga o motivo do ajuste.' }) @MaxLength(120) note: string;
}

// ---------- PDV (balcão), caixa e nota fiscal ----------

export class OpenCashDto {
  @IsInt() @Min(0) @Max(MAX_CENTS) openingCents: number;
}

export class CashMovementDto {
  @IsIn(['SANGRIA', 'SUPRIMENTO']) kind: 'SANGRIA' | 'SUPRIMENTO';
  @IsInt() @Min(1, { message: 'Informe o valor.' }) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @IsString() @MaxLength(120) reason?: string;
}

export class CloseCashDto {
  /** Quanto tem de dinheiro na gaveta, contado na hora. */
  @IsInt() @Min(0) @Max(MAX_CENTS) countedCents: number;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}

export class PdvPaymentDto {
  @IsIn(['CASH', 'PIX', 'DEBIT', 'CREDIT', 'FIADO']) key: 'CASH' | 'PIX' | 'DEBIT' | 'CREDIT' | 'FIADO';
  /** Zero só na cortesia (desconto de 100%); nas outras vendas a conferência dos pagamentos recusa. */
  @IsInt() @Min(0) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) receivedCents?: number;
  @IsOptional() @IsString() @MaxLength(40) label?: string;
}

export class PdvFiadoDto {
  @IsString() @MaxLength(20) phone: string;
  @IsString() @MinLength(2, { message: 'Informe o nome do cliente.' }) @MaxLength(60) name: string;
  /** AAAA-MM-DD. Vazio = 30 dias. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Data de vencimento inválida.' }) dueDate?: string;
}

export class PdvSaleDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => TabItemDto) items: TabItemDto[];
  /** Chave da tela para esta venda: mandar de novo (resposta perdida, duplo clique) devolve a mesma venda. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(64) requestKey?: string;
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PdvPaymentDto) payments: PdvPaymentDto[];
  @IsOptional() @IsString() @MaxLength(60) customerName?: string;
  /** CPF ou CNPJ na nota. */
  @IsOptional() @IsString() @MaxLength(20) document?: string;
  /** Desconto dado no balcão, em centavos. */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) discountCents?: number;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
  /** Mandar para a cozinha (lanche feito na hora) ou entregar na hora (bebida, sobremesa pronta). */
  @IsBoolean() kitchen: boolean;
  /** Cupom não fiscal ou NFC-e. */
  @IsIn(['NAO_FISCAL', 'NFCE']) receipt: 'NAO_FISCAL' | 'NFCE';
  /** Pix gerados na tela do caixa (QR Code) e já pagos, para prender a esta venda. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('4', { each: true }) pixChargeIds?: string[];
  /** Cobranças pagas na maquininha Point, para prender a esta venda. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('4', { each: true }) pointChargeIds?: string[];
  /** Venda fiada: de quem é a dívida e quando vence (obrigatório se algum pagamento for Fiado). */
  @IsOptional() @ValidateNested() @Type(() => PdvFiadoDto) fiado?: PdvFiadoDto;
}

/** Recebimento do fiado (parcial ou total). */
export class FiadoPaymentDto {
  @IsInt() @Min(1, { message: 'Informe o valor recebido.' }) @Max(MAX_CENTS) amountCents: number;
  @IsIn(['CASH', 'PIX', 'DEBIT', 'CREDIT']) key: 'CASH' | 'PIX' | 'DEBIT' | 'CREDIT';
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsString() @MinLength(8) @MaxLength(64) requestKey: string;
}

/** Limite do fiado do cliente, em centavos. null = sem limite. */
export class FiadoLimitDto {
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) creditLimitCents?: number | null;
}

/** Pix do balcão: valor a cobrar e, se o cliente quiser, o CPF/CNPJ dele. */
export class PdvPixDto {
  @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @IsString() @MaxLength(20) document?: string;
  /** Recebendo um pedido do totem que já existe. */
  @IsOptional() @IsUUID('4') totemOrderId?: string;
}

/** Caixa da maquininha no Mercado Pago: o endereço só é usado no primeiro (cria a loja). */
export class PointRegisterDto {
  @IsString() @MinLength(2, { message: 'Dê um nome ao caixa.' }) @MaxLength(40) name: string;
  @IsOptional() @IsString() @MaxLength(100) street?: string;
  @IsOptional() @IsString() @MaxLength(10) number?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Matches(/^[A-Z]{2}$/, { message: 'Escolha o estado.' }) uf?: string;
  /** Link do Google Maps ou coordenadas da loja (dispensado se a loja já tem o ponto no mapa). */
  @IsOptional() @IsString() @MaxLength(1000) location?: string;
}

export class PointLinkDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{3,80}$/, { message: 'Maquininha inválida.' }) terminalId: string;
}

export class PointChargeDto {
  @IsUUID('4') machineId: string;
  @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsIn(['DEBIT', 'CREDIT']) kind: 'DEBIT' | 'CREDIT';
  /** Mandar de novo com a mesma chave devolve a mesma cobrança. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9-]{16,80}$/) requestKey?: string;
  /** Recebendo um pedido do totem que já existe. */
  @IsOptional() @IsUUID('4') totemOrderId?: string;
}

/** Conta Stone da loja (Connect). A chave só é enviada para trocar; nunca volta para a tela. */
export class StoneSettingsDto {
  @IsOptional() @Matches(/^\s*sk_[A-Za-z0-9_]{8,200}\s*$/, { message: 'A chave secreta da Stone começa com sk_. Confira se copiou a chave certa.' }) secretKey?: string;
  @IsOptional() @Matches(/^\s*\d{0,20}\s*$/, { message: 'O StoneCode tem só números.' }) stoneCode?: string;
  @IsOptional() @IsIn(['LIST', 'DIRECT']) mode?: 'LIST' | 'DIRECT';
  @IsOptional() @IsIn(['DISABLED', 'TESTING', 'ACTIVE']) status?: 'DISABLED' | 'TESTING' | 'ACTIVE';
}

export class StoneMachineDto {
  @IsString() @MinLength(2, { message: 'Dê um nome à maquininha.' }) @MaxLength(40) name: string;
  @IsString() @Matches(/^\s*[A-Za-z0-9-]{5,40}\s*$/, { message: 'Número de série inválido. Ele fica na etiqueta atrás da maquininha.' }) serial: string;
}

export class CancelSaleDto {
  @IsString() @MinLength(15, { message: 'Explique o motivo com pelo menos 15 letras (vai para a SEFAZ se tiver nota).' }) @MaxLength(255) reason: string;
  /** Devolver também, no cartão, o que foi pago na maquininha Point. */
  @IsOptional() @IsBoolean() refundCard?: boolean;
}

export class EmitNfceDto {
  @IsOptional() @IsString() @MaxLength(20) document?: string;
}

export class FiscalSettingsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsIn(['HOMOLOGACAO', 'PRODUCAO']) environment?: 'HOMOLOGACAO' | 'PRODUCAO';
  /** Emissor: simulado (teste) ou Focus NFe (real). */
  @IsOptional() @IsIn(['simulado', 'focus'], { message: 'Emissor inválido.' }) provider?: 'simulado' | 'focus';
  /** Tokens da empresa na Focus NFe (só se for trocar; guardados cifrados). */
  @IsOptional() @IsString() @MinLength(10, { message: 'Token da Focus muito curto.' }) @MaxLength(120) focusTokenHomolog?: string;
  @IsOptional() @IsString() @MinLength(10, { message: 'Token da Focus muito curto.' }) @MaxLength(120) focusTokenProd?: string;
  @IsOptional() @Matches(/^\d{14}$/, { message: 'CNPJ: 14 números.' }) cnpj?: string;
  @IsOptional() @Matches(/^(\d{2,14}|ISENTO)$/, { message: 'Inscrição estadual: só números (ou ISENTO).' }) stateRegistration?: string;
  @IsOptional() @IsString() @MaxLength(120) legalName?: string;
  @IsOptional() @IsIn(['RO', 'AC', 'AM', 'RR', 'PA', 'AP', 'TO', 'MA', 'PI', 'CE', 'RN', 'PB', 'PE', 'AL', 'SE', 'BA', 'MG', 'ES', 'RJ', 'SP', 'PR', 'SC', 'RS', 'MS', 'MT', 'GO', 'DF'], { message: 'UF inválida.' }) uf?: string;
  @IsOptional() @IsIn([1, 2, 3]) taxRegime?: number;
  @IsOptional() @Matches(/^\d{1,6}$/, { message: 'ID do CSC: só números (ex.: 000001).' }) cscId?: string;
  /** Token do CSC (só se for trocar; guardado cifrado). */
  @IsOptional() @IsString() @MinLength(16, { message: 'O CSC tem de 16 a 36 caracteres.' }) @MaxLength(36) cscToken?: string;
  @IsOptional() @IsInt() @Min(1) @Max(999) series?: number;
  @IsOptional() @IsInt() @Min(1) @Max(999_999_999) nextNumber?: number;
  @IsOptional() @Matches(/^\d{8}$/, { message: 'NCM: 8 números.' }) defaultNcm?: string;
  @IsOptional() @Matches(/^[5-7]\d{3}$/, { message: 'CFOP: 4 números (ex.: 5102).' }) defaultCfop?: string;
  @IsOptional() @Matches(/^\d{2,3}$/, { message: 'CSOSN/CST: 2 ou 3 números (ex.: 102).' }) defaultCsosn?: string;
  @IsOptional() @IsIn(['NAO_FISCAL', 'NFCE']) pdvReceipt?: 'NAO_FISCAL' | 'NFCE';
}

// ---------- Totem de autoatendimento ----------

export class TotemDto {
  @IsString() @MinLength(2) @MaxLength(40) name: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsBoolean() eatIn?: boolean;
  @IsOptional() @IsBoolean() takeaway?: boolean;
}

export class UpdateTotemDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) name?: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsBoolean() eatIn?: boolean;
  @IsOptional() @IsBoolean() takeaway?: boolean;
}

/** Pedido feito no totem. O preço quem calcula é o servidor. */
export class TotemOrderDto {
  /** Chave gerada pela tela para este pedido: mandar de novo (internet caiu) não duplica. */
  @IsString() @MinLength(8) @MaxLength(64) requestKey: string;
  @IsIn(['EAT_IN', 'TAKEAWAY']) consumption: 'EAT_IN' | 'TAKEAWAY';
  @IsIn(['CARD', 'PIX', 'CASH']) payHint: 'CARD' | 'PIX' | 'CASH';
  @IsArray() @ArrayMinSize(1, { message: 'Adicione pelo menos um item.' }) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => TabItemDto) items: TabItemDto[];
  @IsOptional() @IsString() @MaxLength(40) customerName?: string;
}

/** O caixa confirma o pagamento do pedido do totem (o que entrou de fato) e escolhe o cupom. */
export class TotemPayDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PdvPaymentDto) payments: PdvPaymentDto[];
  @IsIn(['NAO_FISCAL', 'NFCE']) receipt: 'NAO_FISCAL' | 'NFCE';
  @IsOptional() @IsString() @MaxLength(20) document?: string;
  /** Pix gerados na tela do caixa (QR Code) e já pagos, para prender a esta venda. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('4', { each: true }) pixChargeIds?: string[];
  /** Cobranças pagas na maquininha Point, para prender a esta venda. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('4', { each: true }) pointChargeIds?: string[];
}

// ---------- Pedido por telefone no PDV (retirada ou entrega) ----------

export class PhoneCustomerDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsString() @MaxLength(20) phone: string;
  /** CPF ou CNPJ: opcional; conferido quando preenchido e exigido pelo Pix/cartão online quando o Asaas pede. */
  @IsOptional() @IsString() @MaxLength(20) document?: string;
}

/** Endereço ainda sendo digitado (prévia): tudo opcional. */
export class PhoneAddressDto {
  @IsOptional() @IsUUID() zoneId?: string;
  @IsOptional() @IsString() @MaxLength(80) neighborhood?: string;
  @IsOptional() @IsString() @MaxLength(120) street?: string;
  @IsOptional() @IsString() @MaxLength(20) number?: string;
  @IsOptional() @Matches(/^\d{5}-?\d{3}$/) postalCode?: string;
  /** Cidade/UF digitada: mostra e confere só os bairros dessa cidade. */
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  /** Localização que o cliente mandou no WhatsApp: a taxa por distância sai deste ponto. */
  @IsOptional() @IsNumber() @Min(-90) @Max(90) lat?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) lng?: number;
}

/** Prévia da conta: muda a modalidade, o bairro ou o endereço e o total é recalculado. */
export class PhoneQuoteDto {
  @IsIn(['DELIVERY', 'PICKUP']) type: 'DELIVERY' | 'PICKUP';
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OrderItemInputDto) items: OrderItemInputDto[];
  @IsOptional() @ValidateNested() @Type(() => PhoneAddressDto) address?: PhoneAddressDto;
  @IsOptional() @IsIn([...PAYMENT_METHODS, 'FIADO']) paymentMethod?: (typeof PAYMENT_METHODS)[number] | 'FIADO';
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
}

export class PhoneOrderDto {
  @IsIn(['DELIVERY', 'PICKUP']) type: 'DELIVERY' | 'PICKUP';
  /** Chave da tela: mandar de novo (duplo clique, resposta perdida) devolve o mesmo pedido e a mesma cobrança. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(64) requestKey?: string;
  @ValidateNested() @Type(() => PhoneCustomerDto) customer: PhoneCustomerDto;
  @IsOptional() @ValidateNested() @Type(() => AddressInputDto) address?: AddressInputDto;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OrderItemInputDto) items: OrderItemInputDto[];
  /** Pagar agora: PIX ou CREDIT_CARD (link seguro). Pagar no local: CASH_ON_DELIVERY ou CARD_ON_DELIVERY. FIADO = na conta do cliente. */
  @IsIn(['PIX', 'CREDIT_CARD', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY', 'FIADO']) paymentMethod: 'PIX' | 'CREDIT_CARD' | 'CASH_ON_DELIVERY' | 'CARD_ON_DELIVERY' | 'FIADO';
  /** Fiado: vencimento (AAAA-MM-DD). Vazio = 30 dias. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) fiadoDueDate?: string;
  /** Dinheiro: troco para quanto. */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) changeForCents?: number;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

/** Recebimento no local (retirada ou prestação de contas do motoboy). */
export class PhoneReceiveDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PdvPaymentDto) payments: PdvPaymentDto[];
  @IsOptional() @IsIn(['NAO_FISCAL', 'NFCE']) receipt?: 'NAO_FISCAL' | 'NFCE';
  @IsOptional() @IsString() @MaxLength(20) document?: string;
  /** Parte em fiado: vencimento (AAAA-MM-DD). Vazio = 30 dias. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) fiadoDueDate?: string;
}

/** Trocar Pix/link não pago por pagar no local. */
export class PhoneSwitchDto {
  @IsIn(['CASH_ON_DELIVERY', 'CARD_ON_DELIVERY']) method: 'CASH_ON_DELIVERY' | 'CARD_ON_DELIVERY';
  @IsOptional() @IsInt() @Min(0) @Max(MAX_CENTS) changeForCents?: number;
}

/** Devolução de entrega que não volta para a venda: perda ou uso e consumo. */
export class ReturnTreatmentDto {
  @IsIn(['PERDA', 'USO_CONSUMO'], { message: 'Escolha Perda ou Uso e consumo.' }) kind: 'PERDA' | 'USO_CONSUMO';
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

/** Localização colada do WhatsApp (link do Google Maps, coordenadas ou geo:). */
export class SharedLocationDto {
  @IsString() @MinLength(3, { message: 'Cole a localização.' }) @MaxLength(2000) text: string;
}
