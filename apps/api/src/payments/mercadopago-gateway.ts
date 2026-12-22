import { createHash, randomUUID } from 'node:crypto';
import { declinedMessage, isPixBlocked, MercadoPagoError, type MercadoPagoClient, type MpPayment } from './mercadopago.client';
import { expirationFor, type ChargeResult, type ChargeStatus, type CreateChargeInput, type PayCardInput, type PayCardResult, type PaymentGateway } from './payment-gateway';

/** Referência nossa do cartão: no Mercado Pago o pagamento só nasce quando o cliente paga. */
const CARD_REF = 'mpcard_';
/** O Mercado Pago não aceita Pix com menos de 30 minutos; o prazo curto da loja é cumprido cancelando a cobrança. */
const PIX_MIN_MS = 31 * 60_000;
/** Mensagem para o cliente (e para o caixa) quando a conta da loja ainda não aceita Pix. */
export const PIX_BLOCKED = 'A loja ainda não está pronta para receber Pix por aqui. Escolha outra forma de pagamento ou fale com a loja.';
const ANALYSIS = ['in_process', 'pending', 'authorized'];

/** Data no formato do Mercado Pago (horário de Brasília). */
export const mpDate = (d: Date) => `${new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 23)}-03:00`;

/** Taxa do Mercado Pago paga pela loja (sem a comissão da Restora360) e a comissão separada de fato, em centavos. */
export function mpFees(p: MpPayment): { feeCents?: number; platformFeeCents?: number } {
  if (!p.fee_details?.length) return {};
  const sum = (own: boolean) =>
    p.fee_details!.filter((f) => (f.type === 'application_fee') === own && f.fee_payer !== 'payer').reduce((s, f) => s + Math.round(f.amount * 100), 0);
  return { feeCents: sum(false), platformFeeCents: sum(true) };
}

const identification = (document?: string | null) => (document ? { identification: { type: document.length === 14 ? 'CNPJ' : 'CPF', number: document } } : {});

/** Pix e cartão pela conta Mercado Pago do próprio restaurante; a comissão sai pelo application_fee. */
export class MercadoPagoGateway implements PaymentGateway {
  readonly name = 'mercadopago';
  readonly requiresDocument = true;
  readonly canSplit = true;
  /** Cartões sendo pagos agora: dois cliques não viram duas cobranças. */
  private static readonly paying = new Set<string>();

  constructor(
    private readonly client: MercadoPagoClient,
    private readonly notificationUrl: string | null,
    private readonly onSplitError: (message: string) => void = () => {},
    private readonly onSplitOk: () => void = () => {},
    /** Pix recusado por falta de chave ou de verificação na conta (true) ou Pix gerado normalmente (false). */
    private readonly onPixBlocked: (blocked: boolean) => Promise<void> = async () => {},
  ) {}

  /** Cria com a comissão; se o Mercado Pago recusar a comissão, cria sem ela: a venda da loja nunca para por nossa causa. */
  private async create(body: Record<string, unknown>, feeCents: number, key: string) {
    const base = { ...body, ...(this.notificationUrl ? { notification_url: this.notificationUrl } : {}) };
    if (feeCents <= 0) return { payment: await this.client.createPayment(base, key), feeCents: 0 };
    try {
      const payment = await this.client.createPayment({ ...base, application_fee: feeCents / 100 }, key);
      this.onSplitOk();
      return { payment, feeCents };
    } catch (e) {
      if (!(e instanceof MercadoPagoError) || e.status >= 500 || !/application_fee|marketplace|collector/i.test(e.message)) throw e;
      this.onSplitError(e.message);
      return { payment: await this.client.createPayment(base, `${key}-sem`), feeCents: 0 };
    }
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    const feeCents = input.platformFeeCents ?? 0;
    if (input.method === 'CREDIT_CARD') {
      return { externalId: `${CARD_REF}${randomUUID()}`, expiresAt: expirationFor('CREDIT_CARD'), platformFeeCents: feeCents };
    }
    const key = randomUUID();
    const [first, ...rest] = input.customer.name.trim().split(/\s+/);
    const created = await this.create(
      {
        transaction_amount: input.amountCents / 100,
        description: input.description.slice(0, 200),
        payment_method_id: 'pix',
        date_of_expiration: mpDate(new Date(Date.now() + PIX_MIN_MS)),
        // O Mercado Pago exige e-mail no Pix e a loja não pede: vai um endereço nosso, sem dado do cliente.
        payer: { email: `pedido-${key.slice(0, 13)}@restora360.com.br`, first_name: first, last_name: rest.join(' ') || first, ...identification(input.customer.document) },
      },
      feeCents,
      key,
    ).catch(async (e) => {
      if (!(e instanceof MercadoPagoError) || e.status === 401 || e.status === 503) throw e;
      const detail = `${e.message} ${e.detail ?? ''}`.trim();
      if (isPixBlocked(e)) {
        await this.onPixBlocked(true);
        throw new MercadoPagoError(PIX_BLOCKED, 400, detail);
      }
      // A resposta deles vem em inglês e técnica: o cliente vê um texto simples e o original fica no registro.
      throw new MercadoPagoError('O Mercado Pago não aceitou esta cobrança. Tente de novo ou escolha outra forma de pagamento.', 400, detail);
    });
    await this.onPixBlocked(false);
    const qr = created.payment.point_of_interaction?.transaction_data;
    if (!qr?.qr_code) throw new MercadoPagoError('O Mercado Pago não devolveu o código Pix. Confira se a conta da loja tem chave Pix cadastrada.', 502);
    return {
      externalId: String(created.payment.id),
      expiresAt: expirationFor('PIX'),
      pixCopyPaste: qr.qr_code,
      pixQrImage: qr.qr_code_base64,
      platformFeeCents: created.feeCents,
    };
  }

  private async find(externalId: string): Promise<MpPayment | null> {
    if (!externalId.startsWith(CARD_REF)) return this.client.getPayment(externalId);
    const all = await this.client.findByReference(externalId);
    return all.find((p) => p.status === 'approved') ?? all.find((p) => ANALYSIS.includes(p.status)) ?? all[0] ?? null;
  }

  async cancelCharge(externalId: string) {
    const p = await this.find(externalId);
    if (!p || ['cancelled', 'rejected'].includes(p.status)) return;
    await this.client.cancelPayment(String(p.id));
  }

  async chargeStatus(externalId: string): Promise<ChargeStatus> {
    const p = await this.find(externalId);
    if (!p) return { paid: false };
    if (p.status === 'approved') return { paid: true, ...mpFees(p) };
    return { paid: false, pending: externalId.startsWith(CARD_REF) && ANALYSIS.includes(p.status) };
  }

  async payCard(externalId: string, input: PayCardInput): Promise<PayCardResult> {
    if (!input.token || !input.paymentMethodId) throw new MercadoPagoError('Atualize a página e digite o cartão de novo.', 400);
    if (MercadoPagoGateway.paying.has(externalId)) throw new MercadoPagoError('O pagamento já está sendo processado. Aguarde.', 409);
    MercadoPagoGateway.paying.add(externalId);
    try {
      // Já aprovado ou em análise (clique repetido, resposta perdida): não cobra de novo.
      const before = await this.chargeStatus(externalId);
      if (before.paid) return { outcome: 'paid', feeCents: before.feeCents, platformFeeCents: before.platformFeeCents };
      if (before.pending) return { outcome: 'pending' };

      const body = {
        transaction_amount: input.amountCents / 100,
        token: input.token,
        description: input.description.slice(0, 200),
        installments: 1,
        payment_method_id: input.paymentMethodId,
        external_reference: externalId,
        payer: { email: input.holder.email, ...identification(input.holder.cpfCnpj) },
      };
      const key = createHash('sha256').update(`${externalId}:${input.token}`).digest('hex').slice(0, 48);
      const send = () => this.create(body, input.platformFeeCents, key);
      // Sem resposta: repete com a mesma chave, que devolve o mesmo pagamento em vez de cobrar outra vez.
      const { payment, feeCents } = await send().catch((e) => {
        if (e instanceof MercadoPagoError && e.status === 503) return send();
        throw e;
      });
      if (payment.status === 'approved') return { outcome: 'paid', platformFeeCents: feeCents, ...mpFees(payment) };
      if (ANALYSIS.includes(payment.status)) return { outcome: 'pending', platformFeeCents: feeCents };
      throw new MercadoPagoError(declinedMessage(payment.status_detail), 400);
    } finally {
      MercadoPagoGateway.paying.delete(externalId);
    }
  }
}
