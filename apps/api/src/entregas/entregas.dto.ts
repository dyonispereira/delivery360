import { IsEnum, IsIn, IsLatitude, IsLongitude, IsNumber, ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { COURIER_FEEDBACK_CODES, OUT_OF_ORDER_CODES, SETTLEMENT_PAYOUTS, type SettlementPayout, CASH_TIP_MAX_CENTS, CASH_TIP_MIN_CENTS, formatBRL } from '@delivery360/shared';

export class CourierDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsString() @MaxLength(20) phone: string;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) feeCents?: number;
  @IsOptional() @IsString() @MaxLength(10) plate?: string;
}

export class UpdateCourierDto {
  @IsOptional() @IsString() @MaxLength(10) plate?: string;
  /** Moto: modelo e cor (ex.: Honda CG 160 vermelha). */
  @IsOptional() @IsString() @MaxLength(60) vehicle?: string;
  /** Chave Pix para o repasse das entregas e gorjetas. */
  @IsOptional() @IsString() @MaxLength(80) pixKey?: string;
  /** Observações internas da loja (o motoboy não vê). */
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) feeCents?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class CreateBatchDto {
  @IsUUID() courierId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsUUID('all', { each: true }) orderIds: string[];
}

export class PickupDto {
  @IsArray() @ArrayMinSize(1, { message: 'Escolha os pedidos que você pegou.' }) @ArrayMaxSize(20) @IsUUID('all', { each: true }) orderIds: string[];
}

export class ReassignDto {
  @IsUUID() courierId: string;
}

export class DeliverDto {
  @IsString() @Matches(/^\D*(\d\D*){4}$/, { message: 'Digite os 4 números.' }) code: string;
  @IsString() @MinLength(2, { message: 'Informe o nome de quem recebeu.' }) @MaxLength(80) receiverName: string;
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsIn(COURIER_FEEDBACK_CODES, { each: true, message: 'Marcação inválida.' }) customerTags?: string[];
  @IsOptional() @IsString() @MaxLength(300) customerNote?: string;
  /** Item 07: entregar fora da ordem sugerida pelo GPS pede um motivo. */
  @IsOptional() @IsIn(OUT_OF_ORDER_CODES, { message: 'Motivo inválido.' }) outOfOrderReason?: string;
  @IsOptional() @IsString() @MaxLength(200) outOfOrderNote?: string;
}

/** Item 05/06: a loja chama um motoboy pelo app (com acréscimo opcional). */
export class DeliveryCallDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsUUID('all', { each: true }) orderIds: string[];
  @IsOptional() @IsInt() @Min(0) @Max(10000) bonusCents?: number;
}
export class DeliveryCallResendDto {
  @IsInt() @Min(0) @Max(10000) bonusCents: number;
}
export class CourierAvailableDto {
  @IsBoolean() available: boolean;
}

export const FAIL_REASONS = ['ADDRESS_NOT_FOUND', 'CUSTOMER_ABSENT', 'CUSTOMER_REFUSED', 'OTHER'] as const;
export type FailReason = (typeof FAIL_REASONS)[number];

export class FailDeliveryDto {
  @IsEnum(FAIL_REASONS, { message: 'Escolha o motivo.' }) reason: FailReason;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsIn(COURIER_FEEDBACK_CODES, { each: true, message: 'Marcação inválida.' }) customerTags?: string[];
  @IsOptional() @IsString() @MaxLength(300) customerNote?: string;
}

export class FixAttemptDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) receiverName?: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class LocationDto {
  @IsLatitude() lat: number;
  @IsLongitude() lng: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100_000) accuracy?: number;
}

export class DeliveryDestinationDto {
  @IsNumber() @IsLatitude() lat: number;
  @IsNumber() @IsLongitude() lng: number;
}

/** Aviso da loja para os motoboys. */
export class CourierNoticeDto {
  @IsIn(['AVISO', 'ORIENTACAO', 'INCENTIVO']) kind: 'AVISO' | 'ORIENTACAO' | 'INCENTIVO';
  @IsString() @MinLength(3, { message: 'Escreva um título.' }) @MaxLength(80) title: string;
  @IsString() @MinLength(3, { message: 'Escreva o aviso.' }) @MaxLength(1000) body: string;
  /** Só para um motoboy (vazio = todos). */
  @IsOptional() @IsUUID() courierId?: string;
  /** AAAA-MM-DD: some do app depois deste dia. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) expiresOn?: string;
  /** Mandar também no WhatsApp dos motoboys (pelo número da loja). */
  @IsOptional() @IsBoolean() whatsapp?: boolean;
}

/** Mensagem do chat da entrega (motoboy ou cliente). O texto é limpo e cortado na regra do shared. */
export class ChatMessageDto {
  @IsString() @MaxLength(1000) text: string;
}

/** Dar baixa no acerto do motoboy. Os valores são os que a tela mostrou: se mudaram, a API recusa e a tela recarrega. */
export class CourierSettlementDto {
  @IsInt() @Min(0) cashCents: number;
  @IsInt() netCents: number;
  @IsInt() @Min(0) deliveriesCount: number;
  /** A tela avisou que o caixa estava aberto (o dinheiro entra na gaveta) ou fechado. */
  @IsBoolean() cashOpen: boolean;
  /** Quando a loja é quem paga: em dinheiro ou por Pix. */
  @IsOptional() @IsIn(SETTLEMENT_PAYOUTS) payout?: SettlementPayout;
}

/** Celular que vai receber avisos com o app fechado (dados que o próprio navegador gera). */
export class PushDeviceDto {
  @IsString() @MaxLength(1000) endpoint: string;
  @IsString() @Matches(/^[\w-]{87}=?$/) p256dh: string;
  @IsString() @Matches(/^[\w-]{22}(==)?$/) auth: string;
}
export class PushEndpointDto {
  @IsString() @MaxLength(1000) endpoint: string;
}

/** Gorjeta em dinheiro que o motoboy anota na carteira dele. */
export class CourierCashTipDto {
  @IsUUID() orderId: string;
  @IsInt({ message: 'Informe o valor da gorjeta.' })
  @Min(CASH_TIP_MIN_CENTS, { message: `O valor mínimo é ${formatBRL(CASH_TIP_MIN_CENTS)}.` })
  @Max(CASH_TIP_MAX_CENTS, { message: `O valor máximo é ${formatBRL(CASH_TIP_MAX_CENTS)}.` })
  amountCents: number;
}
