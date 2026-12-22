import { freePlanNotice, freePlanPrice, freePlanRule, freePlanState, freePlanWarnAt, ownerAlerts } from '@delivery360/shared';

const plain = (s: string) => s.replace(/\u00a0/g, ' ');

describe('plano grátis com limite de pedidos', () => {
  it('avisa com dois terços do limite, trava no limite e fica livre depois de pago', () => {
    expect(freePlanWarnAt(30)).toBe(20);
    expect(freePlanState({ used: 19, limit: 30, covered: false })).toBe('OK');
    expect(freePlanState({ used: 20, limit: 30, covered: false })).toBe('WARN');
    expect(freePlanState({ used: 29, limit: 30, covered: false })).toBe('WARN');
    expect(freePlanState({ used: 30, limit: 30, covered: false })).toBe('LIMIT');
    expect(freePlanState({ used: 80, limit: 30, covered: true })).toBe('COVERED');
  });

  it('1 mês pelo preço cheio; 12 meses à vista com o desconto anual do portal de vendas', () => {
    expect(freePlanPrice(9_990, 3_500, 1)).toBe(9_990);
    expect(freePlanPrice(9_990, 3_500, 12)).toBe(77_922);
  });

  it('a regra diz o limite, os dois preços e que é só Pix ou cartão', () => {
    const text = plain(freePlanRule(30, 9_990, 3_500));
    for (const part of ['até 30 pedidos por mês', 'R$ 779,22', '35%', 'R$ 64,94', 'R$ 99,90', 'Só Pix ou cartão']) expect(text).toContain(part);
    expect(text).not.toMatch(/boleto/i);
  });

  it('aviso do painel: nada longe do limite; sem cobrança emitida não diz que parou', () => {
    expect(freePlanNotice({ state: 'OK', blocked: false, used: 3, limit: 30, remaining: 27 })).toBeNull();
    expect(freePlanNotice({ state: 'WARN', blocked: false, used: 24, limit: 30, remaining: 6 })?.text).toContain('Faltam 6');
    expect(freePlanNotice({ state: 'LIMIT', blocked: true, used: 30, limit: 30, remaining: 0 })?.text).toContain('não recebe pedidos novos');
    expect(freePlanNotice({ state: 'LIMIT', blocked: false, used: 30, limit: 30, remaining: 0 })?.text).not.toContain('não recebe');
  });

  it('app do dono: perto do limite é atenção, no limite é urgente', () => {
    const facts = {
      prepMinutes: 40, openOrders: [], deliveryIssues: [], pendingCalls: 0, whatsappDown: false, staleCash: false, cancelled: { orders: 0, cents: 0 },
      lowRatings: [], lowStock: [], payables: { overdueCount: 0, overdueCents: 0, todayCount: 0, todayCents: 0 }, platformInvoiceOverdue: false, missingCost: 0,
    };
    expect(ownerAlerts({ ...facts, freePlan: null })).toEqual([]);
    expect(ownerAlerts({ ...facts, freePlan: { state: 'WARN', blocked: false, used: 20, limit: 30, remaining: 10 } })[0]).toMatchObject({ key: 'plano-gratis', level: 'ATENCAO', href: '/app/faturas' });
    expect(ownerAlerts({ ...facts, freePlan: { state: 'LIMIT', blocked: true, used: 30, limit: 30, remaining: 0 } })[0]).toMatchObject({ level: 'URGENTE' });
  });
});
