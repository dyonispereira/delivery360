import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, Equals, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, MinLength, ValidateBy, ValidateNested } from 'class-validator';

import { CONTACT_SITUATION_CODES, type ContactSituation, isValidBrPhone, isValidCnpj, isValidCpf, normalizeCnpj, PAYMENT_PROVIDERS, SEGMENT_MAX, type PaymentProviderChoice } from '@delivery360/shared';

export const LEAD_STATUSES = ['NEW', 'CONTACT', 'PROPOSAL', 'WON', 'LOST'] as const;

export class LeadDto {
  @IsString()
  @Length(2, 120, { message: 'Informe o nome do restaurante.' })
  restaurantName: string;

  @IsString()
  @Length(2, 120, { message: 'Informe o nome do contato.' })
  contactName: string;

  @IsString()
  @Matches(/^[\d\s()+-]{10,20}$/, { message: 'WhatsApp inválido.' })
  phone: string;

  @IsOptional()
  @IsEmail({}, { message: 'E-mail inválido.' })
  email?: string;

  @IsOptional() @IsString() @MaxLength(SEGMENT_MAX) segment?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) source?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}

export class UpdateLeadDto extends LeadDto {
  @IsIn(LEAD_STATUSES)
  status: (typeof LEAD_STATUSES)[number];

  @IsOptional() @IsString() @MaxLength(300) lostReason?: string;
}

/** Acompanhamento do lead: o que aconteceu no contato (códigos em CONTACT_SITUATIONS). */
export class FollowUpDto {
  @IsIn(CONTACT_SITUATION_CODES, { message: 'Escolha a situação do contato.' }) situation: ContactSituation;
  /** Dia (AAAA-MM-DD) até quando o decisor pediu para esperar, ou o da reunião. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Data inválida.' }) until?: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class TransferLeadDto {
  @IsUUID('all', { message: 'Escolha o vendedor.' }) sellerId: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

/** Prazo do lead "Em contato" e repasse automático. Sem `contactHours` = desligado. */
export class LeadRulesDto {
  @IsOptional() @IsInt({ message: 'Prazo inválido.' }) @Min(1, { message: 'O prazo mínimo é de 1 hora.' }) @Max(8_760, { message: 'O prazo máximo é de 365 dias.' }) contactHours?: number | null;
  @IsInt({ message: 'Informe os dias de espera.' }) @Min(0) @Max(180, { message: 'A espera máxima é de 180 dias.' }) waitMaxDays: number;
  @IsInt({ message: 'Informe o mínimo de leads decididos.' }) @Min(1, { message: 'O mínimo é 1 lead decidido.' }) @Max(1000) minDecided: number;
  @IsInt({ message: 'Informe o limite de leads.' }) @Min(0) @Max(10_000) maxOpen: number;
}

export class ProposalDto {
  @IsOptional()
  @IsUUID()
  planId?: string;

  @IsArray()
  @IsString({ each: true })
  moduleCodes: string[];

  @IsInt() @Min(0) discountMonthlyCents: number;
  @IsInt() @Min(0) discountSetupCents: number;

  /** Sem valor = mensal (como sempre foi). */
  @IsOptional() @IsIn(['MONTHLY', 'ANNUAL']) billingMode?: 'MONTHLY' | 'ANNUAL';

  /** Anual à vista: desconto em pontos-base (3500 = 35%). Sem valor = oferta padrão do admin. */
  @IsOptional() @IsInt() @Min(0) @Max(9_000) annualDiscountBps?: number;

  /** Visita que originou a proposta (conversão). */
  @IsOptional() @IsUUID() visitId?: string;

  /** Chave gerada pela tela a cada confirmação: repetir o pedido devolve a mesma proposta. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) requestKey?: string;

  /** Por onde o restaurante quer receber as vendas online (o vendedor pergunta no fechamento). */
  @IsOptional() @IsIn(PAYMENT_PROVIDERS, { message: 'Escolha Asaas ou Mercado Pago.' }) paymentProvider?: PaymentProviderChoice;

  /** Total que o vendedor viu na tela. Se o servidor calcular outro, pede nova confirmação. */
  @IsOptional() @IsInt() @Min(0) expectedClosingCents?: number;
}

const Passes = (name: string, validate: (value: string) => boolean, message: string) =>
  ValidateBy({ name, validator: { validate: (v: unknown) => typeof v === 'string' && validate(v), defaultMessage: () => message } });
const IsCnpj = () => Passes('isCnpj', isValidCnpj, 'CNPJ inválido. Confira os números.');
const IsCpf = () => Passes('isCpf', isValidCpf, 'CPF inválido. Confira os números.');
const upperCnpj = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' && value.length <= 20 ? normalizeCnpj(value) : value));

/** Conferência enquanto o vendedor digita: o CPF é do dono do CNPJ? */
export class OwnerCheckDto {
  @upperCnpj() @IsCnpj() cnpj: string;
  @IsString() @Matches(/^\d{11}$/, { message: 'CPF precisa ter 11 números.' }) @IsCpf() cpf: string;
  @IsString() @MaxLength(120) name: string;
}

/** Dados do contratante, preenchidos pelo cliente na página da proposta. */
export class CustomerDataDto {
  @IsString() @Length(2, 160, { message: 'Informe a razão social.' }) legalName: string;
  @upperCnpj() @IsCnpj() cnpj: string;
  @IsString() @Length(2, 120, { message: 'Informe o nome do responsável.' }) responsibleName: string;
  @IsString() @Matches(/^\d{11}$/, { message: 'CPF precisa ter 11 números.' }) @IsCpf() responsibleCpf: string;
  @IsEmail({}, { message: 'E-mail inválido.' }) responsibleEmail: string;
  @IsString() @Matches(/^\d{10,13}$/, { message: 'WhatsApp inválido.' }) @Passes('isBrPhone', isValidBrPhone, 'WhatsApp inválido. Use DDD + número.') responsiblePhone: string;
  @IsString() @Length(5, 300, { message: 'Informe o endereço.' }) address: string;

  /** Senha de acesso ao sistema (o login é o e-mail acima). */
  @IsString()
  @MinLength(8, { message: 'A senha precisa ter pelo menos 8 caracteres.' })
  @MaxLength(72)
  password: string;
}

export class SalesSettingsDto {
  @IsInt() @Min(0) @Max(10_000) maxDiscountBps: number;
  /** Antigo (% sobre o fechamento). A comissão do vendedor agora fica em Vendedores. */
  @IsOptional() @IsInt() @Min(0) @Max(10_000) sellerCommissionBps?: number;
  @IsInt() @Min(1) @Max(90) proposalValidDays: number;
  @IsOptional() @IsString() @MaxLength(50_000) contractTemplate?: string;
  @IsOptional() @IsInt() @Min(0) @Max(9_000) annualDefaultBps?: number;
  @IsOptional() @IsInt() @Min(0) @Max(9_000) annualSellerMaxBps?: number;
  @IsOptional() @IsInt() @Min(0) @Max(9_000) annualAdminMaxBps?: number;
}

export class CardDto {
  @IsString() @Length(2, 80) holderName: string;
  @IsString() @Matches(/^\d{13,19}$/) number: string;
  @IsString() @Matches(/^\d{2}$/) expiryMonth: string;
  @IsString() @Matches(/^\d{4}$/) expiryYear: string;
  @IsString() @Matches(/^\d{3,4}$/) ccv: string;
}

export class PayCardDto {
  @ValidateNested()
  @Type(() => CardDto)
  card: CardDto;

  @IsString() @Matches(/^\d{8}$/, { message: 'CEP precisa ter 8 números.' }) postalCode: string;
  @IsString() @Length(1, 10) addressNumber: string;
}

export class InPersonSignatureDto extends CustomerDataDto {
  @Equals(true)
  accepted: boolean;

  @Matches(/^[a-f0-9]{64}$/)
  reviewHash: string;

  @IsArray()
  signature: unknown[];
}

/** Argumento de venda de um plano ou módulo. Tudo vazio = volta para o texto padrão. */
export class SalesPitchDto {
  @IsOptional() @IsString() @MaxLength(800)
  pitch?: string | null;

  @IsArray() @ArrayMaxSize(8, { message: 'Use até 8 resultados.' })
  @IsString({ each: true }) @MaxLength(200, { each: true, message: 'Cada resultado com até 200 letras.' })
  results: string[];

  @IsOptional() @IsString() @MaxLength(200)
  hook?: string | null;
}

export const VISIT_RESULT_VALUES = [
  'SCHEDULED', 'PLACE_CLOSED', 'OWNER_ABSENT', 'FIRST_CONTACT', 'DEMO_DONE', 'QUOTE_REQUESTED', 'QUOTE_LEFT', 'WILL_ANALYZE',
  'WAITING_PARTNER', 'RETURN_SCHEDULED', 'NEGOTIATING', 'POSTPONED', 'REFUSED', 'COMPETITOR', 'ACCEPTED',
] as const;

/** Visita ao estabelecimento. Pode vir ligada a um lead ou só com os dados do contato (vincula depois). */
export class VisitDto {
  @IsString() @Length(2, 120, { message: 'Informe o estabelecimento.' }) restaurantName: string;
  @IsString() @Length(2, 120, { message: 'Informe o nome do contato.' }) contactName: string;
  @IsString() @Matches(/^[\d\s()+-]{10,20}$/, { message: 'WhatsApp inválido.' }) phone: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsISO8601({}, { message: 'Informe a data e a hora da visita.' }) visitedAt: string;
  @IsIn(VISIT_RESULT_VALUES, { message: 'Escolha o resultado da visita.' }) result: (typeof VISIT_RESULT_VALUES)[number];
  @IsOptional() @IsString() @MaxLength(4000) notes?: string;
  @IsOptional() @IsISO8601({}, { message: 'Data do retorno inválida.' }) returnAt?: string | null;
  @IsOptional() @IsUUID() leadId?: string | null;
  /** Só o super admin escolhe outro vendedor; o vendedor fica sempre como responsável. */
  @IsOptional() @IsUUID() sellerId?: string;
}

/** Proposta pelo montador central: cliente escolhido (leadId) ou cadastrado agora (lead). */
export class DirectProposalDto extends ProposalDto {
  @IsOptional() @IsUUID() leadId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => LeadDto)
  lead?: LeadDto;
}

// ---------- Comissões e metas do vendedor ----------

export class PlanRateDto {
  @IsUUID() planId: string;
  /** null = usar padrão (herdar). 0 = regra explícita de 0%. */
  @IsOptional() @IsInt() @Min(0) @Max(10_000) bps: number | null;
}

export class CommissionConfigDto {
  @IsOptional() @IsInt() @Min(0) @Max(10_000) defaultBps: number | null;
  @IsBoolean() ruleApproved: boolean;
  @IsOptional() @IsString() timezone?: string;
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PlanRateDto) plans: PlanRateDto[];
}

export class SellerRatesDto {
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PlanRateDto) rates: PlanRateDto[];
}

export class GoalDto {
  @IsOptional() @IsInt() @Min(0) @Max(100_000) qualifiedVisits: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) contracts: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000_00) revenueCents: number | null;
}

export class SuggestGoalDto {
  @IsOptional() @IsInt() @Min(0) @Max(10_000) fullContracts?: number;
  @IsOptional() @IsInt() @Min(1) @Max(10_000) conversionBps?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000_00) avgTicketCents?: number | null;
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsInt({ each: true }) @Min(0, { each: true }) @Max(100, { each: true }) ramp?: number[];
}

export class ApproveEntriesDto {
  @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) entryIds: string[];
}

export class PayoutDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Informe a data do repasse.' }) paidOn: string;
  @IsString() @Length(2, 200, { message: 'Informe a referência do repasse.' }) reference: string;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) entryIds?: string[];
}

export class ReviewRateDto {
  @IsInt() @Min(0) @Max(10_000) bps: number;
}

export class ReversalDto {
  @IsInt() @Min(1) refundedCents: number;
  @IsString() @Length(3, 300, { message: 'Explique o motivo do estorno.' }) reason: string;
  @IsOptional() @IsString() @MaxLength(80) requestKey?: string;
}

export class RetroactiveDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) from: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) to: string;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) proposalIds?: string[];
}

export class SellerDto {
  @IsString() @Length(2, 120, { message: 'Informe o nome do vendedor.' }) name: string;
  @IsBoolean() active: boolean;
}

/** LINK = aplicar o contrato no restaurante que já existe; END_COVERAGE = acabar com o período pago; DONE = resolvido por fora. */
export class ResolvePaymentIssueDto {
  @IsIn(['LINK', 'END_COVERAGE', 'DONE'])
  action: 'LINK' | 'END_COVERAGE' | 'DONE';
}
