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
