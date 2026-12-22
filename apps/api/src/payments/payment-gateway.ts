import { randomBytes } from 'node:crypto';
import { AsaasClient, AsaasError, type CardData, type CardHolder } from './asaas.client';

export interface CreateChargeInput {
  amountCents: number;
  method: 'PIX' | 'CREDIT_CARD';
  description: string;
  allowPixInvoiceFallback?: boolean;
  /** Comissão da Restora360 nesta venda (centavos), separada pelo split do gateway. */
  platformFeeCents?: number;
  customer: {
    name: string;
    phone: string;
    /** CPF ou CNPJ, só dígitos (o Asaas exige). */
    document?: string | null;
    /** Id do cliente já cadastrado no gateway, para não cadastrar de novo. */
    gatewayCustomerId?: string | null;
  };
}

export interface ChargeResult {
  externalId: string;
  pixCopyPaste?: string;
  /** PNG em base64. */
  pixQrImage?: string;
  /** Página do gateway para concluir o pagamento se necessário. */
  checkoutUrl?: string;
  expiresAt?: Date;
  gatewayCustomerId?: string;
  /** Comissão que ficou de fato na cobrança (0 se o split não foi enviado). */
  platformFeeCents: number;
}

/**
 * Contrato de cada gateway. A confirmação do pagamento chega sempre pelo servidor (webhook), nunca pelo navegador.
 */
export interface PaymentGateway {
  readonly name: string;
  /** O gateway exige CPF/CNPJ do pagador. */
  readonly requiresDocument: boolean;
  /** Consegue separar a comissão da Restora360 na cobrança (split). */
  readonly canSplit: boolean;
  createCharge(input: CreateChargeInput): Promise<ChargeResult>;
  /** Cancela a cobrança que venceu sem pagamento, para ninguém pagar um pedido já cancelado. */
  cancelCharge(externalId: string): Promise<void>;
  /**
   * Checkout transparente: paga a cobrança de cartão com os dados digitados na loja.
   * Os dados do cartão só passam pela memória do servidor a caminho do gateway: nunca são gravados nem logados.
   */
  payCard(externalId: string, input: PayCardInput): Promise<PayCardResult>;
  /** Busca de novo o QR Code de um Pix que saiu sem ele (ex.: a conta não tinha chave Pix na hora). null = ainda sem código. */
  pixCode?(externalId: string): Promise<{ pixCopyPaste: string; pixQrImage: string | null } | null>;
  /** Consulta a cobrança no gateway (reserva para quando o aviso do webhook atrasa ou não chega). */
  chargeStatus(externalId: string): Promise<ChargeStatus>;
}

/** paid: já caiu (feeCents = taxa do gateway, quando informada). pending: cartão ainda em análise antifraude. */
export type ChargeStatus = {
  paid: boolean;
  feeCents?: number;
  pending?: boolean;
  /** Comissão que o gateway separou de fato, quando ele informa (0 = não saiu: vai para a fatura mensal). */
  platformFeeCents?: number;
};

export interface PayCardInput {
  /** Asaas: dados do cartão. Mercado Pago: só o `token` gerado no navegador (o número nem passa pelo servidor). */
  card?: CardData;
  token?: string;
  paymentMethodId?: string;
  amountCents: number;
  description: string;
  platformFeeCents: number;
  holder: CardHolder;
  remoteIp: string;
}

/** paid: aprovado na hora. pending: em análise no gateway (a confirmação chega pelo webhook). */
export type PayCardResult = { outcome: 'paid' | 'pending'; feeCents?: number; platformFeeCents?: number };

/** Cartões de recusa do sandbox do Asaas; o gateway de teste recusa os mesmos. */
export const TEST_DECLINED_CARDS = ['5184019740373151', '4916561358240741'];
const PAID_STATUSES = ['CONFIRMED', 'RECEIVED'];

export const PIX_EXPIRATION_MINUTES = 15;
/** O cartão leva mais tempo (digitar os dados, autenticação do banco). */
export const CARD_EXPIRATION_MINUTES = 30;

export const expirationFor = (method: CreateChargeInput['method']) =>
  new Date(Date.now() + (method === 'CREDIT_CARD' ? CARD_EXPIRATION_MINUTES : PIX_EXPIRATION_MINUTES) * 60_000);

/**
 * Gateway de desenvolvimento: gera um PIX de mentira e permite "simular o pagamento".
 * Só fica ligado com PAYMENTS_FAKE_ENABLED=true, para lojas sem conta Asaas conectada.
 */
export class FakePaymentGateway implements PaymentGateway {
  readonly name = 'fake';
  readonly requiresDocument = false;
  /** Teste: a comissão fica registrada no pedido, mas nenhum dinheiro é separado. */
  readonly canSplit = true;

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    const externalId = `fake_${randomBytes(8).toString('hex')}`;
    const platformFeeCents = input.platformFeeCents ?? 0;
    // Cartão de teste: não há página de pagamento; a página do pedido mostra "simular pagamento".
    if (input.method === 'CREDIT_CARD') return { externalId, expiresAt: expirationFor('CREDIT_CARD'), platformFeeCents };
    return {
      externalId,
      platformFeeCents,
      pixCopyPaste: `00020126580014BR.GOV.BCB.PIX0136${externalId}5204000053039865406${(input.amountCents / 100).toFixed(2)}5802BR5913RESTORA360 TESTE6009SAO PAULO`,
      expiresAt: expirationFor('PIX'),
    };
  }

  async cancelCharge() {}

  /** No teste o pagamento só cai pelo "simular pagamento". */
  async chargeStatus(): Promise<ChargeStatus> {
    return { paid: false };
  }

  async payCard(_externalId: string, input: PayCardInput): Promise<PayCardResult> {
    if (input.card && TEST_DECLINED_CARDS.includes(input.card.number)) throw new AsaasError('Transação não autorizada. Verifique os dados do cartão ou use outro cartão.', 400);
    return { outcome: 'paid' };
  }
}

/** Erro do Asaas quando o código do cliente não existe nesta conta. */
const isInvalidCustomer = (e: unknown) => e instanceof AsaasError && e.status >= 400 && e.status < 500 && /customer|cliente/i.test(e.message);

/** Data de hoje em Brasília (AAAA-MM-DD), que é o vencimento da cobrança Pix. */
export const todayInBrazil = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);

/** Pix e cartão pela conta Asaas do próprio restaurante: o dinheiro cai direto nela. */
export class AsaasGateway implements PaymentGateway {
  readonly name = 'asaas';
  readonly requiresDocument = true;

  /** walletId: carteira da Restora360 que recebe a comissão (null = não cobra comissão). */
  constructor(
    private readonly client: AsaasClient,
    private readonly walletId: string | null = null,
    private readonly onSplitError: (message: string) => void = () => {},
    /** Split aceito: apaga o aviso de split recusado da loja. */
    private readonly onSplitOk: () => void = () => {},
  ) {}

  get canSplit() {
    return !!this.walletId;
  }

  /**
   * Cria a cobrança com o split da comissão. Se o Asaas recusar o split (ex.: carteira errada no ambiente),
   * cria sem comissão: a venda do restaurante nunca para por causa da Restora360.
   */
  private async createWithSplit(base: Parameters<AsaasClient['createPayment']>[0], feeCents: number) {
    if (!this.walletId || feeCents <= 0) return { payment: await this.client.createPayment(base), feeCents: 0 };
    try {
      const split = [{ walletId: this.walletId, fixedValue: feeCents / 100, description: 'Comissão Restora360' }];
      const payment = await this.client.createPayment({ ...base, split });
      this.onSplitOk();
      return { payment, feeCents };
    } catch (e) {
      if (!(e instanceof AsaasError) || e.status >= 500 || !/split|wallet|carteira/i.test(e.message)) throw e;
      this.onSplitError(e.message);
      return { payment: await this.client.createPayment(base), feeCents: 0 };
    }
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    const document = input.customer.document;
    if (!document) throw new Error('CPF obrigatório para pagar pelo Asaas.');
    const resolveCustomer = async () =>
      (await this.client.findCustomerByDocument(document)) ??
      (await this.client.createCustomer({ name: input.customer.name, cpfCnpj: document, mobilePhone: input.customer.phone || undefined }));
    let customer = input.customer.gatewayCustomerId ?? (await resolveCustomer());
    const create = () =>
      this.createWithSplit(
        {
          customer,
          billingType: input.method,
          value: Math.round(input.amountCents) / 100,
          dueDate: todayInBrazil(),
          description: input.description.slice(0, 500),
        },
        input.platformFeeCents ?? 0,
      );
    let created;
    try {
      created = await create();
    } catch (e) {
      // O cadastro guardado pode ser de outra conta Asaas (ex.: a loja trocou do sandbox para a produção
      // ou de conta). Aí o Asaas responde "Customer inválido": busca ou cadastra o cliente na conta atual e tenta de novo.
      if (!input.customer.gatewayCustomerId || !isInvalidCustomer(e)) throw e;
      customer = await resolveCustomer();
      created = await create();
    }
    const { payment, feeCents } = created;
    if (input.method === 'CREDIT_CARD') {
      // A cobrança fica aberta e é paga pelo checkout transparente (payCard). A fatura do Asaas fica só de reserva.
      // O split vai junto na cobrança, então vale também para o pagamento com cartão.
      if (!payment.invoiceUrl) throw new AsaasError('O Asaas não devolveu a página de pagamento do cartão.', 502);
      return { externalId: payment.id, checkoutUrl: payment.invoiceUrl, expiresAt: expirationFor('CREDIT_CARD'), gatewayCustomerId: customer, platformFeeCents: feeCents };
    }
    // O prazo da loja é curto; depois disso a cobrança pendente é cancelada no Asaas.
    const charge = { externalId: payment.id, expiresAt: expirationFor('PIX'), gatewayCustomerId: customer, platformFeeCents: feeCents };
    try {
      const qr = await this.client.pixQrCode(payment.id);
      if (!qr?.payload) throw new AsaasError('O Asaas não devolveu o código Pix.', 502);
      return { ...charge, pixCopyPaste: qr.payload, pixQrImage: qr.encodedImage };
    } catch (error) {
      if (!(error instanceof AsaasError) || !input.allowPixInvoiceFallback || !payment.invoiceUrl) throw error;
      return { ...charge, checkoutUrl: payment.invoiceUrl };
    }
  }

  async pixCode(externalId: string) {
    const qr = await this.client.pixQrCode(externalId);
    return qr?.payload ? { pixCopyPaste: qr.payload, pixQrImage: qr.encodedImage || null } : null;
  }

  async cancelCharge(externalId: string) {
    await this.client.deletePayment(externalId);
  }

  async chargeStatus(externalId: string): Promise<ChargeStatus> {
    const p = await this.client.getPayment(externalId);
    if (!PAID_STATUSES.includes(p.status)) return { paid: false, pending: p.status === 'AWAITING_RISK_ANALYSIS' };
    return { paid: true, feeCents: p.netValue != null ? Math.max(0, Math.round((p.value - p.netValue) * 100)) : 0 };
  }

  async payCard(externalId: string, input: PayCardInput): Promise<PayCardResult> {
    if (!input.card) throw new AsaasError('Informe os dados do cartão.', 400);
    let payment;
    try {
      payment = await this.client.payWithCreditCard(externalId, { creditCard: input.card, creditCardHolderInfo: input.holder, remoteIp: input.remoteIp });
    } catch (e) {
      // Sem resposta (rede): a cobrança pode ter sido paga. Consulta antes de devolver erro, para o cliente não pagar duas vezes.
      if (e instanceof AsaasError && e.status === 503) payment = await this.client.getPayment(externalId).catch(() => null);
      if (!payment) throw e;
    }
    if (PAID_STATUSES.includes(payment.status)) {
      const fee = payment.netValue != null ? Math.max(0, Math.round((payment.value - payment.netValue) * 100)) : 0;
      return { outcome: 'paid', feeCents: fee };
    }
    if (payment.status === 'PENDING' || payment.status === 'AWAITING_RISK_ANALYSIS') return { outcome: 'pending' };
    throw new AsaasError('Pagamento não aprovado. Verifique os dados do cartão ou use outro cartão.', 400);
  }
}
