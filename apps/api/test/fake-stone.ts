import type { FetchLike } from '../src/payments/asaas.client';
import type { StoneCharge, StoneOrder, StoneOrderInput } from '../src/payments/stone.client';

type Order = StoneOrder & Omit<StoneOrderInput, 'closed'> & { key: string; charges: StoneCharge[]; closed: boolean };

/** Stone de mentira (Connect 2.0 / API Pagar.me), uma conta por chave secreta, seguindo a documentação. */
export function fakeStone(keys: string[]) {
  const accounts = new Map(keys.map((k) => [`Basic ${Buffer.from(`${k}:`).toString('base64')}`, new Map<string, Order>()]));
  const state = { down: false, dropCreate: false, failClose: false, reject: false, hideCharges: false, payOnClose: false };
  let n = 0;
  const reply = (status: number, json?: unknown) => ({ ok: status < 300, status, text: async () => (json === undefined ? '' : JSON.stringify(json)) });

  const fetchImpl: FetchLike = async (url, init) => {
    const u = new URL(url);
    if (state.down) throw new Error('sem rede');
    const orders = accounts.get(init.headers.authorization);
    if (!orders) return reply(401, { message: 'Authorization has been denied for this request.' });
    const body = init.body ? JSON.parse(init.body) : {};
    const path = u.pathname.replace('/core/v5', '');
    if (path === '/orders' && init.method === 'POST') {
      if (state.reject) return reply(422, { message: 'The request is invalid.' });
      const key = init.headers['idempotency-key'];
      let o = [...orders.values()].find((x) => x.key === key);
      if (!o) {
        o = { ...body, id: `or_Teste${++n}`, key, status: 'pending', charges: [], amount: body.items[0].amount } as Order;
        orders.set(o.id, o);
      }
      if (state.dropCreate) return reply(500, { message: 'internal error' });
      return reply(200, o);
    }
    if (path === '/orders') return reply(200, { data: [...orders.values()].filter((o) => !u.searchParams.get('code') || o.code === u.searchParams.get('code')) });
    if (path === '/charges') return reply(200, { data: orders.get(u.searchParams.get('order_id')!)?.charges ?? [] });
    const [, , id, action] = path.split('/');
    const o = orders.get(id);
    if (!o) return reply(404, { message: 'Order not found.' });
    if (action === 'closed') {
      if (state.failClose) return reply(500, {});
      if (state.payOnClose) pay(o.id, o.amount!);
      o.closed = true;
      // A documentação mostra "paid" mesmo no cancelamento: o sistema não pode confiar neste campo.
      o.status = 'paid';
    }
    if (!state.hideCharges) return reply(200, o);
    const { charges: _c, ...rest } = o;
    return reply(200, rest);
  };
  const all = () => [...accounts.values()].flatMap((m) => [...m.values()]);
  const get = (id: string) => all().find((o) => o.id === id)!;
  /** Cartão aprovado na máquina. */
  function pay(orderId: string, amount: number, funding = 'Credit') {
    const c: StoneCharge = { id: `ch_Teste${++n}`, code: `1163130${n}`, amount, paid_amount: amount, status: 'paid', metadata: { account_funding_source: funding, scheme_name: 'Visa', authorization_code: `A${n}`, installment_quantity: null } };
    get(orderId).charges.push(c);
    return c;
  }
  /** Estorno feito na própria máquina. */
  function refund(orderId: string, chargeId: string) {
    const c = get(orderId).charges.find((x) => x.id === chargeId)!;
    Object.assign(c, { status: 'canceled', canceled_amount: c.amount });
  }
  return { fetchImpl, state, all, get, pay, refund, last: () => all().at(-1)! };
}
