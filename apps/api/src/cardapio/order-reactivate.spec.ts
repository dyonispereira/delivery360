import { reactivationPlan, REACTIVATED_NOTE, type ReactivateInput } from './order-reactivate';

const t = (min: number) => new Date(Date.UTC(2026, 11, 16, 22, 0) + min * 60_000);
const base = (over: Partial<ReactivateInput> = {}): ReactivateInput => ({
  status: 'CANCELLED',
  type: 'DELIVERY',
  channel: 'LOJA',
  paidOnline: false,
  now: t(30),
  history: [
    { status: 'PAID', createdAt: t(0), note: 'Pedido por telefone' },
    { status: 'IN_PREPARATION', createdAt: t(1), note: null },
    { status: 'READY', createdAt: t(10), note: null },
    { status: 'CANCELLED', createdAt: t(20), note: null },
  ],
  ...over,
});

describe('reactivationPlan', () => {
  it('pedido pronto e cancelado volta como Pronto (para mandar ao motoboy)', () => {
    expect(reactivationPlan(base())).toEqual({ ok: true, to: 'READY' });
  });

  it('pedido que já estava na rua volta como Pronto, sem motoboy', () => {
    const h = base().history;
    h.splice(3, 0, { status: 'OUT_FOR_DELIVERY', createdAt: t(15), note: null });
    expect(reactivationPlan(base({ history: h }))).toEqual({ ok: true, to: 'READY' });
  });

  it('em preparo volta para Em preparo; recebido volta para Recebido', () => {
    const prep = base().history.filter((h) => h.status !== 'READY');
    expect(reactivationPlan(base({ history: prep }))).toEqual({ ok: true, to: 'IN_PREPARATION' });
    const paid = base().history.filter((h) => h.status === 'PAID' || h.status === 'CANCELLED');
    expect(reactivationPlan(base({ history: paid }))).toEqual({ ok: true, to: 'PAID' });
  });

  it('retirada também pode voltar', () => {
    expect(reactivationPlan(base({ type: 'PICKUP', channel: null }))).toEqual({ ok: true, to: 'READY' });
  });

  it('recusa o que não pode voltar', () => {
    expect(reactivationPlan(base({ status: 'READY' })).ok).toBe(false);
    expect(reactivationPlan(base({ type: 'COUNTER' })).ok).toBe(false);
    expect(reactivationPlan(base({ type: 'DINE_IN' })).ok).toBe(false);
    expect(reactivationPlan(base({ channel: 'IFOOD' })).ok).toBe(false);
    expect(reactivationPlan(base({ paidOnline: true })).ok).toBe(false);
    expect(reactivationPlan(base({ now: t(20 + 24 * 60 + 1) })).ok).toBe(false);
  });

  it('pix não pago (nunca confirmado) não volta', () => {
    const h: ReactivateInput['history'] = [
      { status: 'AWAITING_PAYMENT', createdAt: t(0), note: null },
      { status: 'CANCELLED', createdAt: t(15), note: 'PIX não pago no prazo' },
    ];
    expect(reactivationPlan(base({ history: h })).ok).toBe(false);
  });

  it('só uma vez por pedido', () => {
    const h = [
      ...base().history,
      { status: 'READY' as const, createdAt: t(22), note: `${REACTIVATED_NOTE} por Dono` },
      { status: 'CANCELLED' as const, createdAt: t(25), note: null },
    ];
    expect(reactivationPlan(base({ history: h }))).toEqual({ ok: false, reason: expect.stringContaining('já foi reativado') });
  });
});
