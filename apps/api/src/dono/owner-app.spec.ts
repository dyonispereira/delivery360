import { changeBps, isStuckOrder, ownerAlerts, waitLabel, type OwnerAlertFacts, type OwnerOpenOrder } from '@delivery360/shared';

const calm: OwnerAlertFacts = {
  prepMinutes: 40,
  openOrders: [],
  deliveryIssues: [],
  pendingCalls: 0,
  whatsappDown: false,
  staleCash: false,
  cancelled: { orders: 0, cents: 0 },
  lowRatings: [],
  lowStock: [],
  payables: { overdueCount: 0, overdueCents: 0, todayCount: 0, todayCents: 0 },
  platformInvoiceOverdue: false,
  missingCost: 0,
};
const order = (number: number, status: OwnerOpenOrder['status'], minutes: number, type: OwnerOpenOrder['type'] = 'DELIVERY'): OwnerOpenOrder => ({ number, status, type, minutes });

describe('App do dono: alertas', () => {
  it('dia tranquilo não tem alerta', () => {
    expect(ownerAlerts({ ...calm, openOrders: [order(1, 'PAID', 3), order(2, 'IN_PREPARATION', 30), order(3, 'READY', 5)] })).toEqual([]);
  });

  it('limite de cada etapa; pronto só conta em entrega', () => {
    expect(isStuckOrder(order(1, 'PAID', 9), 40)).toBe(false);
    expect(isStuckOrder(order(1, 'PAID', 10), 40)).toBe(true);
    expect(isStuckOrder(order(1, 'IN_PREPARATION', 39), 40)).toBe(false);
    expect(isStuckOrder(order(1, 'IN_PREPARATION', 40), 40)).toBe(true);
    expect(isStuckOrder(order(1, 'READY', 20), 40)).toBe(true);
    expect(isStuckOrder(order(1, 'READY', 90, 'DINE_IN'), 40)).toBe(false);
    expect(isStuckOrder(order(1, 'OUT_FOR_DELIVERY', 60), 40)).toBe(true);
  });

  it('conta de pagamento sem acesso é urgente', () => {
    expect(ownerAlerts({ ...calm, paymentDown: true })).toEqual([expect.objectContaining({ key: 'pagamento', level: 'URGENTE', href: '/app/cardapio?aba=loja' })]);
  });

  it('junta os pedidos da mesma etapa e mostra o que espera há mais tempo', () => {
    const [a] = ownerAlerts({ ...calm, openOrders: [order(7, 'PAID', 12), order(5, 'PAID', 65), order(8, 'PAID', 11), order(9, 'PAID', 10)] });
    expect(a).toMatchObject({ level: 'URGENTE', title: '4 pedidos novos sem ninguém aceitar' });
    expect(a.text).toBe('#5, #7, #8 e mais 1. O mais antigo está assim há 1 h 05.');
    expect(ownerAlerts({ ...calm, openOrders: [order(7, 'PAID', 12)] })[0]).toMatchObject({ title: '1 pedido novo sem ninguém aceitar', text: '#7 está assim há 12 min.' });
  });

  it('urgente vem primeiro e informação por último', () => {
    const list = ownerAlerts({
      ...calm,
      cancelled: { orders: 1, cents: 4500 },
      lowStock: ['Bacon'],
      payables: { overdueCount: 1, overdueCents: 12000, todayCount: 2, todayCents: 5000 },
      whatsappDown: true,
    });
    expect(list.map((a) => a.key)).toEqual(['whatsapp', 'contas-vencidas', 'contas-hoje', 'estoque', 'cancelados']);
    expect(list[1].title).toBe('1 conta vencida');
    expect(list[4].title).toBe('1 pedido cancelado hoje');
  });

  it('tempo de espera e variação', () => {
    expect(waitLabel(8.9)).toBe('8 min');
    expect(waitLabel(1440)).toBe('1 dia');
    expect(waitLabel(3000)).toBe('2 dias');
    expect(changeBps(1500, 1000)).toBe(5000);
    expect(changeBps(1500, 0)).toBeNull();
  });
});
