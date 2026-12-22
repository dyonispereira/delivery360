/**
 * Preço do pacote do restaurante (planos e módulos avulsos).
 * Regra: mensalidade = plano + módulos ligados que NÃO estão no plano (cada um pelo preço avulso).
 * Sem plano = soma dos módulos ligados. Serve para a fatura mensal e para a página de vendas.
 */
export interface PricedModule {
  code: string;
  name: string;
  monthlyCents: number;
}
export interface PricedPlan {
  name: string;
  monthlyCents: number;
  modules: string[];
}

export interface PackagePrice {
  monthlyCents: number;
  /** Módulos cobrados por fora do plano. */
  extras: PricedModule[];
  /** "Gestão 360 + Redes sociais", "Cardápio e pedidos + Entregas" ou "" (nada cobrado). */
  label: string;
}

export function packagePrice(plan: PricedPlan | null, active: PricedModule[]): PackagePrice {
  const inPlan = new Set(plan?.modules ?? []);
  const extras = active.filter((m) => !inPlan.has(m.code) && m.monthlyCents > 0);
  const monthlyCents = Math.max(0, plan?.monthlyCents ?? 0) + extras.reduce((s, m) => s + m.monthlyCents, 0);
  const label = [plan && plan.monthlyCents > 0 ? plan.name : '', ...extras.map((m) => m.name)].filter(Boolean).join(' + ');
  return { monthlyCents, extras, label };
}

/** Quanto o cliente economiza no plano em relação a comprar os mesmos módulos avulsos (0 se não economiza). */
export function planSavingsCents(plan: PricedPlan, catalog: PricedModule[]) {
  const sum = catalog.filter((m) => plan.modules.includes(m.code)).reduce((s, m) => s + m.monthlyCents, 0);
  return Math.max(0, sum - plan.monthlyCents);
}

/** Modalidade de pagamento da venda: mensal (fluxo de sempre) ou anual à vista (12 meses numa cobrança só). */
export type BillingMode = 'MONTHLY' | 'ANNUAL';

export interface AnnualQuote {
  /** 12 × mensalidade do pacote (plano + módulos avulsos da proposta), sem desconto. */
  listCents: number;
  /** Total anual à vista, com o desconto aplicado uma única vez sobre o total. */
  totalCents: number;
  savingsCents: number;
  /** Só para mostrar: quanto o anual dá por mês. */
  perMonthCents: number;
  /** Implantação (fora da base do desconto anual). */
  setupCents: number;
  /** Total a pagar hoje = anual + implantação. */
  dueTodayCents: number;
}

/**
 * Anual à vista. Base do desconto = 12 × mensalidade do pacote; a implantação fica separada.
 * Tudo em centavos, arredondado uma vez sobre o total anual (ex.: R$ 99,90 × 12 = R$ 1.198,80; 35% → R$ 779,22).
 */
export function annualQuote(monthlyCents: number, discountBps: number, setupCents = 0): AnnualQuote {
  const monthly = Math.max(0, Math.round(monthlyCents));
  const bps = Math.min(10_000, Math.max(0, Math.round(discountBps)));
  const listCents = monthly * 12;
  const totalCents = Math.round((listCents * (10_000 - bps)) / 10_000);
  const setup = Math.max(0, Math.round(setupCents));
  return {
    listCents,
    totalCents,
    savingsCents: listCents - totalCents,
    perMonthCents: Math.round(totalCents / 12),
    setupCents: setup,
    dueTodayCents: totalCents + setup,
  };
}

/** "35%" / "37,5%" */
export const bpsLabel = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
