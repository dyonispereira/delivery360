import { dailyReportPng } from './daily-report-image';
import { dailyRanking, maskPhone, sendOutcome } from './daily-report';
import { WhatsappError } from './whatsapp.provider';

describe('Informe diário: ranking', () => {
  const catalog = [
    { id: 'a', name: 'X-Bacon' }, { id: 'b', name: 'X-Salada' }, { id: 'c', name: 'Batata' },
    { id: 'd', name: 'Água' }, { id: 'e', name: 'Coca' },
  ];
  const sold = [
    { key: 'a', name: 'X-Bacon', quantity: 5, revenueCents: 15000 },
    { key: 'b', name: 'X-Salada', quantity: 5, revenueCents: 12500 },
    { key: 'c', name: 'Batata', quantity: 2, revenueCents: 3000 },
    { key: 'velho', name: 'Produto desativado', quantity: 1, revenueCents: 1000 },
  ];

  it('ordena por unidades e desempata por faturamento e nome', () => {
    const { top } = dailyRanking(sold, catalog);
    expect(top.map((p) => p.name)).toEqual(['X-Bacon', 'X-Salada', 'Batata', 'Produto desativado']);
  });

  it('menos vendidos inclui produtos ativos com zero venda e só os do cardápio', () => {
    const { bottom } = dailyRanking(sold, catalog);
    expect(bottom.map((p) => [p.name, p.quantity])).toEqual([['Água', 0], ['Coca', 0], ['Batata', 2], ['X-Salada', 5], ['X-Bacon', 5]]);
  });

  it('dia sem movimento: top vazio e cardápio inteiro com zero', () => {
    const { top, bottom } = dailyRanking([], catalog);
    expect(top).toEqual([]);
    expect(bottom).toHaveLength(5);
    expect(bottom.every((p) => p.quantity === 0)).toBe(true);
  });

  it('limita a 10 itens', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ id: `p${i}`, name: `P${String(i).padStart(2, '0')}` }));
    const r = dailyRanking(many.map((p, i) => ({ key: p.id, name: p.name, quantity: i + 1, revenueCents: 100 })), many);
    expect(r.top).toHaveLength(10);
    expect(r.bottom).toHaveLength(10);
    expect(r.top[0].name).toBe('P14');
  });
});

describe('Informe diário: envio', () => {
  it('recusa do servidor = falha confirmada; sem resposta ou 5xx = incerto', () => {
    expect(sendOutcome(new WhatsappError('recusado', 400))).toBe('FAILED');
    expect(sendOutcome(new WhatsappError('sem rede', 503, true))).toBe('UNCERTAIN');
    expect(sendOutcome(new WhatsappError('erro', 500))).toBe('UNCERTAIN');
    expect(sendOutcome(new Error('?'))).toBe('UNCERTAIN');
  });

  it('não mostra o telefone completo', () => {
    expect(maskPhone('5565999990000')).toBe('…0000');
  });

  it('gera PNG também em dia sem vendas', () => {
    const png = dailyReportPng({ store: 'Lobão Burger', date: '2026-12-04', revenueCents: 0, orders: 0, netProfitCents: 0, top: [], bottom: [] });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });
});
