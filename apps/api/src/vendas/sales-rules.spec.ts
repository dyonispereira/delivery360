import { annualQuote } from '@delivery360/shared';
import { checkAnnualDiscount, checkAnnualLimits, closingFor, paymentCondition, billingStartsAt, buildProposal, checkDiscount, closingChargeCents, fillContract, SalesRuleError } from './sales-rules';

const catalog = {
  plans: [
    { id: 'p1', name: 'Essencial', monthlyCents: 28_900, setupCents: 50_000, modules: ['cardapio', 'entregas'], active: true },
    { id: 'p0', name: 'Antigo', monthlyCents: 10_000, setupCents: 0, modules: ['cardapio'], active: false },
  ],
  modules: [
    { code: 'cardapio', name: 'Cardápio', monthlyCents: 14_900, setupCents: 20_000, active: true },
    { code: 'entregas', name: 'Entregas', monthlyCents: 9_900, setupCents: 0, active: true },
    { code: 'gestao', name: 'Gestão', monthlyCents: 19_900, setupCents: 30_000, active: true },
    { code: 'trafego', name: 'Tráfego', monthlyCents: 50_000, setupCents: 0, active: false },
  ],
};

describe('portal de vendas: regras', () => {
  it('plano + avulso fora do plano (avulso que já vem no plano não cobra de novo)', () => {
    const b = buildProposal(catalog, { planId: 'p1', moduleCodes: ['cardapio', 'gestao'] });
    expect(b.monthlyCents).toBe(28_900 + 19_900);
    expect(b.setupCents).toBe(50_000 + 30_000);
    expect(b.moduleCodes.sort()).toEqual(['cardapio', 'entregas', 'gestao']);
    expect(b.items.map((i) => i.name)).toEqual(['Essencial', 'Gestão']);
  });

  it('plano grátis: nada a pagar e o contrato diz limite, preço depois dele, Pix ou cartão e o que acontece sem pagar', () => {
    const free = { id: 'g', name: 'Grátis', monthlyCents: 0, setupCents: 0, modules: ['cardapio'], active: true, freeOrdersPerMonth: 30, overLimitCents: 9_990 };
    const base = { legalName: 'X', cnpj: '1', responsibleName: 'Y', responsibleCpf: '2', address: 'Z', discountMonthlyCents: 0, discountSetupCents: 0, seller: 'V', date: '22/12/2026' };
    const b = buildProposal({ ...catalog, plans: [free] }, { planId: 'g' }, 3_500);
    expect(b).toMatchObject({ monthlyCents: 0, setupCents: 0, moduleCodes: ['cardapio'], items: [{ free: { orders: 30, monthCents: 9_990, annualBps: 3_500 } }] });
    const text = paymentCondition({ ...base, ...b }).replace(/\u00a0/g, ' ');
    for (const part of ['Nada a pagar na assinatura', 'até 30 pedidos por mês', 'R$ 779,22', 'R$ 99,90', 'Só Pix ou cartão', 'não recebe pedidos novos', 'telefone, salão e totem não contam']) expect(text).toContain(part);
    // Com módulo avulso: cobra o avulso normal e mantém a regra do grátis.
    const extra = buildProposal({ ...catalog, plans: [free] }, { planId: 'g', moduleCodes: ['gestao'] });
    expect(closingChargeCents({ ...extra, discountMonthlyCents: 0, discountSetupCents: 0 })).toBe(19_900 + 30_000);
    expect(paymentCondition({ ...base, ...extra })).toContain('até 30 pedidos por mês');
  });

  it('só módulos avulsos', () => {
    const b = buildProposal(catalog, { moduleCodes: ['cardapio'] });
    expect(b).toMatchObject({ monthlyCents: 14_900, setupCents: 20_000, moduleCodes: ['cardapio'] });
  });

  it('recusa vazio, plano fora de venda e módulo fora de venda', () => {
    expect(() => buildProposal(catalog, {})).toThrow(SalesRuleError);
    expect(() => buildProposal(catalog, { planId: 'p0' })).toThrow('fora de venda');
    expect(() => buildProposal(catalog, { moduleCodes: ['trafego'] })).toThrow('não está à venda');
  });

  it('desconto até o limite; admin sem limite; nunca maior que o valor', () => {
    const built = { monthlyCents: 10_000, setupCents: 50_000 };
    expect(() => checkDiscount(built, { monthlyCents: 1_000, setupCents: 5_000 }, 1_000, false)).not.toThrow();
    expect(() => checkDiscount(built, { monthlyCents: 1_001, setupCents: 0 }, 1_000, false)).toThrow('acima do permitido');
    expect(() => checkDiscount(built, { monthlyCents: 0, setupCents: 1 }, 0, false)).toThrow('acima do permitido');
    expect(() => checkDiscount(built, { monthlyCents: 9_000, setupCents: 50_000 }, 0, true)).not.toThrow();
    expect(() => checkDiscount(built, { monthlyCents: 10_001, setupCents: 0 }, 0, true)).toThrow('maior que o valor');
  });

  it('fechamento = implantação + 1ª mensalidade, com desconto', () => {
    expect(closingChargeCents({ monthlyCents: 28_900, setupCents: 50_000, discountMonthlyCents: 900, discountSetupCents: 10_000 })).toBe(68_000);
  });

  it('cobrança mensal começa 1 mês depois do pagamento (fim de mês não pula)', () => {
    expect(billingStartsAt(new Date('2026-11-30T15:00:00Z')).toISOString()).toBe('2026-12-30T15:00:00.000Z');
    expect(billingStartsAt(new Date('2027-01-31T15:00:00Z')).toISOString()).toBe('2027-02-28T15:00:00.000Z');
  });

  it('preenche o contrato e deixa campo desconhecido visível', () => {
    const text = fillContract('{{contratante}} {{cnpj}} {{cpf}}\n{{itens}}\n{{mensalidade}} {{xyz}}', {
      legalName: 'Fornalha LTDA', cnpj: '12345678000190', responsibleName: 'Ana', responsibleCpf: '12345678901', address: 'Rua A',
      items: [{ kind: 'plan', ref: 'p1', name: 'Essencial', monthlyCents: 28_900, setupCents: 0 }],
      monthlyCents: 28_900, setupCents: 0, discountMonthlyCents: 900, discountSetupCents: 0, seller: 'Bia', date: '30/11/2026',
    });
    expect(text).toContain('Fornalha LTDA 12.345.678/0001-90 123.456.789-01');
    expect(text).toMatch(/- Plano Essencial: R\$\s289,00\/mês/);
    expect(text).toMatch(/R\$\s280,00 /);
    expect(text).toContain('{{xyz}}');
  });

  describe('anual à vista', () => {
    const limits = { annualDefaultBps: 3500, annualSellerMaxBps: 4000, annualAdminMaxBps: 4500 };

    it('bate com a tabela do exemplo (Cardápio Digital R$ 149, sem implantação)', () => {
      expect(annualQuote(14_900, 3500)).toMatchObject({ listCents: 178_800, totalCents: 116_220, savingsCents: 62_580, perMonthCents: 9_685, dueTodayCents: 116_220 });
      expect(annualQuote(14_900, 4000)).toMatchObject({ totalCents: 107_280, savingsCents: 71_520 });
      expect(annualQuote(14_900, 4500)).toMatchObject({ totalCents: 98_340, savingsCents: 80_460 });
    });

    it('implantação fica fora da base e soma no total de hoje; arredonda uma vez no total', () => {
      const q = annualQuote(28_900 + 24_900, 3333, 50_000);
      expect(q.listCents).toBe(645_600);
      expect(q.totalCents).toBe(Math.round((645_600 * 6667) / 10_000));
      expect(q.dueTodayCents).toBe(q.totalCents + 50_000);
    });

    it('limites em ordem e permissão de quem aplica', () => {
      expect(() => checkAnnualLimits(limits)).not.toThrow();
      expect(() => checkAnnualLimits({ ...limits, annualDefaultBps: 4100 })).toThrow('limite do vendedor');
      expect(() => checkAnnualLimits({ ...limits, annualSellerMaxBps: 4600 })).toThrow('super admin');
      expect(() => checkAnnualLimits({ ...limits, annualAdminMaxBps: 9500 })).toThrow('90%');
      expect(() => checkAnnualDiscount(4000, limits, false)).not.toThrow();
      expect(() => checkAnnualDiscount(4001, limits, false)).toThrow('só com o super admin');
      expect(() => checkAnnualDiscount(4500, limits, true)).not.toThrow();
      expect(() => checkAnnualDiscount(4501, limits, true)).toThrow('vai até 45%');
    });

    it('fechamento do anual = total anual + implantação; mensal segue igual', () => {
      const base = { monthlyCents: 14_900, setupCents: 30_000, discountMonthlyCents: 0, discountSetupCents: 5_000, annualTotalCents: 116_220 };
      expect(closingFor({ ...base, billingMode: 'ANNUAL' })).toBe(116_220 + 25_000);
      expect(closingFor({ ...base, billingMode: 'MONTHLY' })).toBe(14_900 + 25_000);
    });

    it('próxima mensalidade 12 meses depois, contando no fuso de Brasília', () => {
      expect(billingStartsAt(new Date('2026-11-30T15:00:00Z'), 12).toISOString()).toBe('2027-11-30T15:00:00.000Z');
      // 29/02/2028 + 12 meses = 28/02/2029
      expect(billingStartsAt(new Date('2028-02-29T15:00:00Z'), 12).toISOString()).toBe('2029-02-28T15:00:00.000Z');
      // 30/03 às 23h em Brasília (já 31/03 em UTC) → 30/04 em Brasília.
      expect(billingStartsAt(new Date('2026-03-31T02:00:00Z'), 1).toISOString()).toBe('2026-05-01T02:00:00.000Z');
    });

    it('contrato do anual diz modalidade, referência, desconto, economia, 12 meses e total', () => {
      const text = paymentCondition({
        legalName: 'X', cnpj: '1', responsibleName: 'A', responsibleCpf: '1', address: 'R', items: [], seller: 'B', date: 'hoje',
        monthlyCents: 14_900, setupCents: 0, discountMonthlyCents: 0, discountSetupCents: 0,
        billingMode: 'ANNUAL', annualDiscountBps: 3500, annualListCents: 178_800, annualTotalCents: 116_220,
      }).replace(/\u00a0/g, ' ');
      expect(text).toContain('anual à vista');
      expect(text).toContain('R$ 149,00');
      expect(text).toContain('35%');
      expect(text).toContain('economia de R$ 625,80');
      expect(text).toContain('R$ 1.162,20, que cobre 12 meses');
      expect(text).toContain('Total a pagar na assinatura: R$ 1.162,20');
    });

    it('modelo próprio sem {{condicao}} recebe a condição no fim', () => {
      const c = { legalName: 'X', cnpj: '1', responsibleName: 'A', responsibleCpf: '1', address: 'R', items: [], seller: 'B', date: 'hoje',
        monthlyCents: 100, setupCents: 0, discountMonthlyCents: 0, discountSetupCents: 0 };
      expect(fillContract('Contrato {{contratante}}', c)).toContain('CONDIÇÃO DE PAGAMENTO\nModalidade: mensal.');
      expect(fillContract('A {{condicao}} B', c)).not.toContain('CONDIÇÃO DE PAGAMENTO');
    });
  });
});

describe('argumento de venda', () => {
  const { MODULE_CODES, MODULE_PITCH_DEFAULTS, PLAN_PITCH_DEFAULTS, resolvePitch } = jest.requireActual('@delivery360/shared');

  it('todo plano do seed e todo módulo tem texto padrão, sem prometer número', () => {
    for (const name of ['Cardápio Digital', 'Essencial', 'Gestão 360', 'Crescimento', 'Marketing 360', 'Resultado 360']) expect(PLAN_PITCH_DEFAULTS[name]?.results.length).toBeGreaterThan(2);
    for (const code of MODULE_CODES) expect(MODULE_PITCH_DEFAULTS[code]?.pitch).toBeTruthy();
    const all = [...Object.values(PLAN_PITCH_DEFAULTS), ...Object.values(MODULE_PITCH_DEFAULTS)] as { pitch: string; results: string[]; hook?: string }[];
    // Nada de "dobra o faturamento", "30% a mais" etc.: resultado depende do restaurante.
    for (const p of all) expect(`${p.pitch} ${p.results.join(' ')}`).not.toMatch(/%|\bdobr|\btriplic|garant|\d+ ?(x|vezes)\b/i);
  });

  it('texto do admin vence campo a campo; vazio volta ao padrão', () => {
    const def = { pitch: 'Padrão', results: ['a', 'b'], hook: 'Pergunta?' };
    expect(resolvePitch({}, def)).toEqual({ ...def, custom: false });
    expect(resolvePitch({ salesPitch: 'Meu texto', salesResults: [' ', ''] }, def)).toEqual({ pitch: 'Meu texto', results: ['a', 'b'], hook: 'Pergunta?', custom: true });
    expect(resolvePitch({ salesResults: ['x'] }, undefined)).toEqual({ pitch: '', results: ['x'], hook: undefined, custom: true });
  });
});
