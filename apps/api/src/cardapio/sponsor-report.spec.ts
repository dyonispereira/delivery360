import { sponsorReportText, sponsorResult } from '@delivery360/shared';

describe('patrocínio de fornecedor nos banners', () => {
  const base = { views: 2000, clicks: 100, orders: 10, salesCents: 80_000, discountGivenCents: 8_000, platformCostCents: 8_000, feeCents: 50_000, stores: 3 };

  it('calcula toque, conversão, CPM, custo por pedido e o que sobra para a Restora360', () => {
    expect(sponsorResult(base)).toMatchObject({ ctrBps: 500, conversionBps: 1000, cpmCents: 25_000, feePerOrderCents: 5_000, netCents: 42_000 });
  });

  it('sem vistas nem pedidos não divide por zero', () => {
    expect(sponsorResult({ ...base, views: 0, clicks: 0, orders: 0 })).toMatchObject({ ctrBps: 0, conversionBps: 0, cpmCents: 0, feePerOrderCents: 0 });
  });

  it('texto do WhatsApp com alcance, vendas do cupom e investimento', () => {
    const t = sponsorReportText({ title: 'Verão gelado', sponsorName: 'Distribuidora Boa Bebida', couponCode: 'GELADA10', period: '01/12/2026 a 21/12/2026' }, sponsorResult(base));
    expect(t).toContain('*Distribuidora Boa Bebida*');
    expect(t).toContain('2.000 vezes que o banner apareceu, em 3 lojas');
    expect(t).toContain('100 toques no banner (5% de quem viu)');
    expect(t).toContain('*Vendas com o cupom GELADA10*');
    expect(t).toMatch(/R\$\s800,00 vendidos/);
    expect(t).toMatch(/R\$\s50,00 por pedido/);
    // Só banner, sem cupom: não fala de vendas.
    expect(sponsorReportText({ title: 'X', sponsorName: 'Y', couponCode: null, period: 'p' }, sponsorResult(base))).not.toContain('cupom');
  });
});
