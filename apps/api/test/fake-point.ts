import type { FetchLike } from '../src/payments/asaas.client';

interface Order { id: string; status: string; status_detail: string; external_reference: string; type: string; config: { point: { terminal_id: string }; payment_method: { default_type: string } }; transactions: { payments: Record<string, unknown>[] } }

/** Mercado Pago de mentira para a maquininha, seguindo a documentação da Point (terminal virtual SBX0000001). */
export function fakePoint() {
  const TERMINAL = 'NEWLAND_N950__SBX0000001';
  const orders = new Map<string, Order>();
  const byKey = new Map<string, Order>();
  const refunds = new Set<string>();
  const stores: Record<string, unknown>[] = [];
  const pos: Record<string, unknown>[] = [];
  const state = { terminal: null as null | { pos: number; mode: string }, failPos: false, dropNextOrder: false, refundDown: false };
  const reply = (status: number, json?: unknown) => ({ ok: status < 300, status, text: async () => (json === undefined ? '' : JSON.stringify(json)) });
  const error = (status: number, code: string) => reply(status, { errors: [{ code, message: code }] });

  const fetchImpl: FetchLike = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    const headers = init.headers as Record<string, string>;
    const key = headers['x-idempotency-key'];
    if (u.pathname === '/users/555/stores') return stores.push(body), reply(201, { id: 7000 + stores.length });
    if (u.pathname === '/v2/pos') {
      if (state.failPos) return error(500, 'internal_error');
      return pos.push(body), reply(201, { id: 8000 + pos.length });
    }
    if (u.pathname === '/terminals/v1/list') {
      return reply(200, { data: { terminals: state.terminal ? [{ id: TERMINAL, pos_id: state.terminal.pos, store_id: 7001, operating_mode: state.terminal.mode }] : [] }, paging: {} });
    }
    if (u.pathname === '/terminals/v1/setup') return (state.terminal!.mode = body.terminals[0].operating_mode), reply(200, body);
    if (u.pathname === '/v1/orders') {
      let o = byKey.get(key);
      if (!o) {
        if ([...orders.values()].some((x) => ['created', 'at_terminal'].includes(x.status))) return error(409, 'already_queued_order_for_terminal');
        o = { ...body, id: `ORD01TESTE${orders.size + 1}`, status: 'created', status_detail: 'created' } as Order;
        orders.set(o.id, o);
        byKey.set(key, o);
      }
      if (state.dropNextOrder) {
        state.dropNextOrder = false;
        return error(500, 'internal_error');
      }
      return reply(201, o);
    }
    const [, , , id, action] = u.pathname.split('/');
    const o = orders.get(id);
    if (!o) return error(404, 'order_not_found');
    if (action === 'cancel') {
      if (!['created', 'at_terminal'].includes(o.status) || (o.status === 'at_terminal' && headers['x-allow-cancelable-status'] !== 'at_terminal')) return error(409, 'cannot_cancel_order');
      if (o.status === 'at_terminal') return reply(202);
      set(o.id, 'canceled');
    }
    if (action === 'refund') {
      if (state.refundDown) return error(500, 'internal_error');
      if (!refunds.has(key) && o.status !== 'processed') return error(409, 'cannot_refund_order');
      refunds.add(key);
      set(o.id, 'refunded');
    }
    return reply(200, o);
  };
  /** O que acontece na máquina: aprovado, recusado, cancelado nela... */
  function set(id: string, status: string, payment: Record<string, unknown> = {}) {
    const o = orders.get(id)!;
    o.status = status;
    o.status_detail = status === 'processed' ? 'accredited' : status;
    Object.assign(o.transactions.payments[0], payment);
  }
  const last = () => [...orders.values()].at(-1)!;
  return { TERMINAL, fetchImpl, orders, refunds, stores, pos, state, set, last };
}
