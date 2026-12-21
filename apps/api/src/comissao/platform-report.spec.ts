import { addOrder, bucketMode, bucketOf, buckets, emptyFinance, sumFinance, type ReportOrder } from './platform-report';

const rate = { bps: 289, fixedCents: 0 };
const base: ReportOrder = { tenantId: 't', createdAt: new Date('2026-11-10T15:00:00Z'), channel: 'LOJA', totalCents: 10000, platformFeeCents: 0, offlineCommissionCents: 0, invoiced: false, paidOnline: false };

describe('relatório financeiro da plataforma', () => {
  it('split já separado conta como recebido', () => {
    const r = addOrder(emptyFinance(), { ...base, paidOnline: true, platformFeeCents: 289 }, rate);
    expect(r).toMatchObject({ onlineCount: 1, onlineCents: 10000, splitCents: 289, toInvoiceCents: 0, commissionCents: 289 });
  });

  it('venda online sem split vai para a fatura (comissão prevista, não zero)', () => {
    const r = addOrder(emptyFinance(), { ...base, paidOnline: true }, rate);
    expect(r).toMatchObject({ splitCents: 0, toInvoiceCents: 289, commissionCents: 289 });
  });

  it('venda fora do Asaas não tem comissão; a que já entrou numa fatura antiga continua contando', () => {
    const acc = addOrder(emptyFinance(), base, rate);
    addOrder(acc, { ...base, invoiced: true, offlineCommissionCents: 200 }, rate);
    expect(acc).toMatchObject({ offlineCount: 2, offlineCents: 20000, toInvoiceCents: 0, invoicedCents: 200, commissionCents: 200 });
  });

  it('iFood/99/Keeta entram no faturamento, sem comissão', () => {
    const r = addOrder(emptyFinance(), { ...base, channel: 'IFOOD' }, rate);
    expect(r).toMatchObject({ revenueCents: 10000, appsCount: 1, appsCents: 10000, commissionCents: 0 });
  });

  it('soma restaurantes', () => {
    const a = addOrder(emptyFinance(), { ...base, paidOnline: true }, rate);
    const b = addOrder(emptyFinance(), { ...base, channel: 'KEETA' }, rate);
    expect(sumFinance([a, b])).toMatchObject({ orders: 2, revenueCents: 20000, commissionCents: 289 });
  });

  it('agrupa por dia em Brasília ou por mês', () => {
    expect(bucketOf(new Date('2026-12-01T02:00:00Z'), 'day')).toBe('2026-11-30');
    expect(bucketOf(new Date('2026-12-01T02:00:00Z'), 'month')).toBe('2026-11');
    expect(bucketMode('2026-11-01', '2026-11-30')).toBe('day');
    expect(bucketMode('2026-01-01', '2026-11-30')).toBe('month');
    expect(buckets('2026-11-29', '2026-12-01', 'day')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
    expect(buckets('2026-11-15', '2027-02-03', 'month')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
});
