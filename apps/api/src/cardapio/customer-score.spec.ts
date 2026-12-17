import { causeFromDeliveryIssue, customerScore, DEFAULT_SCORE_WEIGHTS, scoreBand, scoreWeights } from '@delivery360/shared';

const base = { completedOrders: 0, customerCancels: 0, storeCancels: 0, complaints: 0, praises: 0, fiadoOverdueCents: 0, daysSinceLastOrder: null };

describe('score da carteira de clientes', () => {
  it('cliente fiel sobe, com teto dos pedidos', () => {
    expect(customerScore({ ...base, completedOrders: 4, daysSinceLastOrder: 3 }).score).toBe(62);
    expect(customerScore({ ...base, completedOrders: 50, praises: 5, daysSinceLastOrder: 1 })).toMatchObject({ score: 85, band: 'OTIMO' });
  });

  it('cancelamento do cliente, reclamação, fiado vencido e sumiço tiram; cancelamento da loja não', () => {
    const r = customerScore({ ...base, completedOrders: 2, customerCancels: 2, storeCancels: 3, complaints: 1, fiadoOverdueCents: 100, daysSinceLastOrder: 90 });
    expect(r.score).toBe(50 + 6 - 20 - 5 - 15 - 10);
    expect(r.band).toBe('RISCO');
    expect(r.factors.find((f) => f.label.includes('da loja'))).toEqual({ label: '3 cancelamento(s) da loja (não conta)', points: 0 });
  });

  it('pesos da loja: completa com o padrão e ignora valor inválido', () => {
    expect(scoreWeights({ customerCancel: 30, complaint: -1, praise: 'x' })).toEqual({ ...DEFAULT_SCORE_WEIGHTS, customerCancel: 30 });
    expect(customerScore({ ...base, customerCancels: 1 }, scoreWeights({ customerCancel: 30 })).score).toBe(20);
    expect(customerScore({ ...base, customerCancels: 9 }).score).toBe(0);
  });

  it('faixas e causa pela ocorrência do motoboy', () => {
    expect([75, 74, 50, 49, 30, 29].map(scoreBand)).toEqual(['OTIMO', 'BOM', 'BOM', 'ATENCAO', 'ATENCAO', 'RISCO']);
    expect(causeFromDeliveryIssue('CUSTOMER_ABSENT')).toBe('CUSTOMER');
    expect(causeFromDeliveryIssue('OTHER')).toBeNull();
  });
});
