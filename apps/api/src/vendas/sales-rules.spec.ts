import { billingStartsAt, buildProposal, checkDiscount, closingChargeCents, fillContract, SalesRuleError } from './sales-rules';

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
});
