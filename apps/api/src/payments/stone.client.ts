import type { FetchLike } from './asaas.client';
import { GatewayError } from './gateway-error';

/** Erro devolvido pela Stone (API Pagar.me). status 503 = sem resposta: a cobrança pode ou não ter saído. */
export class StoneError extends GatewayError {}

const API = 'https://api.pagar.me/core/v5';

/** Uma passada de cartão dentro do pedido. Bandeira, forma e autorização vêm no `metadata`. */
export interface StoneCharge {
  id: string;
  /** NSU. */
  code?: string | null;
  amount?: number;
  paid_amount?: number | null;
  canceled_amount?: number | null;
  status?: string;
  payment_method?: string;
  metadata?: Record<string, unknown> | null;
}

export interface StoneOrder {
  id: string;
  /** O id da nossa cobrança (`PointCharge`). */
  code?: string;
  amount?: number;
  closed?: boolean;
  status?: string;
  charges?: StoneCharge[] | null;
}

export interface StoneOrderInput {
  code: string;
  items: { amount: number; description: string; quantity: number; code: string }[];
  customer: { name: string };
  closed: false;
  poi_payment_settings: {
    visible: boolean;
    display_name: string;
    print_order_receipt: boolean;
    devices_serial_number: string[];
    /** Só no pedido direto: abre a tela de pagamento na máquina. */
    payment_setup?: { type: 'credit' | 'debit'; installments: number; installment_type: 'merchant' };
  };
}

/** Connect Stone 2.0: pedidos na maquininha, com a chave secreta da conta da loja. Não há rota de estorno. */
export class StoneClient {
  constructor(
    private readonly secretKey: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    let res;
    try {
      res = await this.fetchImpl(`${API}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Basic ${Buffer.from(`${this.secretKey}:`).toString('base64')}`,
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new StoneError('A Stone não respondeu. Tente de novo em instantes.', 503);
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* resposta que não é JSON: cai na mensagem geral */
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new StoneError('A Stone não aceitou a chave da loja. Confira a chave secreta em Balcão, Nota e maquininha.', res.status);
      throw new StoneError('A Stone recusou o pedido.', res.status, text.slice(0, 500));
    }
    // Resposta cortada: não dá para saber o que aconteceu.
    if (!json) throw new StoneError('A Stone respondeu de forma incompleta. Tente de novo em instantes.', 503);
    return json as T;
  }

  /** Consulta simples para saber se a chave vale. */
  async check() {
    await this.call('GET', '/orders?page=1&size=1');
  }

  createOrder(input: StoneOrderInput, idempotencyKey: string) {
    return this.call<StoneOrder>('POST', '/orders', input, idempotencyKey);
  }

  /** Pedido com as cobranças. Se a consulta do pedido não trouxer as cobranças, busca à parte. */
  async getOrder(id: string): Promise<StoneOrder> {
    const order = await this.call<StoneOrder>('GET', `/orders/${encodeURIComponent(id)}`);
    if (Array.isArray(order.charges)) return order;
    const list = await this.call<{ data?: StoneCharge[] }>('GET', `/charges?order_id=${encodeURIComponent(id)}&size=30`);
    return { ...order, charges: list.data ?? [] };
  }

  /** Acha o pedido pela nossa referência (quando a resposta da criação se perdeu). */
  async findByCode(code: string): Promise<StoneOrder | null> {
    const list = await this.call<{ data?: StoneOrder[] }>('GET', `/orders?code=${encodeURIComponent(code)}&size=10`);
    const found = list.data?.find((o) => o.code === code);
    return found ? this.getOrder(found.id) : null;
  }

  /** Tira o pedido da máquina. Não mexe em cobrança já aprovada. */
  closeOrder(id: string, status: 'paid' | 'canceled') {
    return this.call<StoneOrder>('PATCH', `/orders/${encodeURIComponent(id)}/closed`, { status });
  }
}
