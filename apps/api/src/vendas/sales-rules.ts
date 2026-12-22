/**
 * Regras puras do portal de vendas: montar o pacote, limite de desconto, valor do fechamento,
 * início da cobrança mensal e preenchimento do contrato.
 */
import { annualQuote, bpsLabel, formatBRL, freePlanRule, packagePrice, type BillingMode } from '@delivery360/shared';

export interface CatalogModule {
  code: string;
  name: string;
  monthlyCents: number;
  setupCents: number;
  active: boolean;
}
export interface CatalogPlan {
  id: string;
  name: string;
  monthlyCents: number;
  setupCents: number;
  modules: string[];
  active: boolean;
  /** Plano grátis com limite de pedidos por mês e o preço de 1 mês sem limite depois dele. */
  freeOrdersPerMonth?: number | null;
  overLimitCents?: number;
}

export interface ProposalItem {
  kind: 'plan' | 'module';
  ref: string;
  name: string;
  monthlyCents: number;
  setupCents: number;
  /** Plano grátis: regra do limite congelada na proposta (vai no contrato). */
  free?: { orders: number; monthCents: number; annualBps: number };
}

export interface BuiltProposal {
  items: ProposalItem[];
  /** Todos os módulos que o restaurante vai ter ligados (do plano + avulsos). */
  moduleCodes: string[];
  monthlyCents: number;
  setupCents: number;
}

export class SalesRuleError extends Error {}

/**
 * Pacote = plano (opcional) + módulos avulsos. Módulo avulso que já vem no plano não é cobrado de novo.
 * Preços saem do cadastro e ficam congelados na proposta.
 */
export function buildProposal(
  catalog: { plans: CatalogPlan[]; modules: CatalogModule[] },
  pick: { planId?: string | null; moduleCodes?: string[] },
  annualBps = 3500,
): BuiltProposal {
  const plan = pick.planId ? catalog.plans.find((p) => p.id === pick.planId) : null;
  if (pick.planId && (!plan || !plan.active)) throw new SalesRuleError('Plano não encontrado ou fora de venda.');
  const inPlan = new Set(plan?.modules ?? []);
  const extras: CatalogModule[] = [];
  for (const code of new Set(pick.moduleCodes ?? [])) {
    if (inPlan.has(code)) continue;
    const m = catalog.modules.find((x) => x.code === code);
    if (!m || !m.active) throw new SalesRuleError(`Módulo "${code}" não está à venda.`);
    extras.push(m);
  }
  if (!plan && extras.length === 0) throw new SalesRuleError('Escolha um plano ou pelo menos um módulo.');

  const price = packagePrice(plan ? { name: plan.name, monthlyCents: plan.monthlyCents, modules: plan.modules } : null, extras);
  const free = plan?.freeOrdersPerMonth && plan.overLimitCents ? { orders: plan.freeOrdersPerMonth, monthCents: plan.overLimitCents, annualBps } : undefined;
  const items: ProposalItem[] = [
    ...(plan ? [{ kind: 'plan' as const, ref: plan.id, name: plan.name, monthlyCents: plan.monthlyCents, setupCents: plan.setupCents, ...(free ? { free } : {}) }] : []),
    ...extras.map((m) => ({ kind: 'module' as const, ref: m.code, name: m.name, monthlyCents: m.monthlyCents, setupCents: m.setupCents })),
  ];
  return {
    items,
    moduleCodes: [...new Set([...(plan?.modules ?? []), ...extras.map((m) => m.code)])],
    monthlyCents: price.monthlyCents,
    setupCents: items.reduce((s, i) => s + Math.max(0, i.setupCents), 0),
  };
}

/**
 * Desconto do vendedor: até o limite (em pontos-base sobre cada valor). O super admin não tem limite.
 * Desconto nunca deixa valor negativo.
 */
export function checkDiscount(
  built: { monthlyCents: number; setupCents: number },
  discount: { monthlyCents: number; setupCents: number },
  maxBps: number,
  unlimited: boolean,
) {
  const { monthlyCents: dm, setupCents: ds } = discount;
  if (dm < 0 || ds < 0) throw new SalesRuleError('Desconto não pode ser negativo.');
  if (dm > built.monthlyCents || ds > built.setupCents) throw new SalesRuleError('Desconto maior que o valor.');
  if (unlimited) return;
  const limit = (v: number) => Math.floor((v * maxBps) / 10_000);
  if (dm > limit(built.monthlyCents) || ds > limit(built.setupCents)) {
    throw new SalesRuleError(`Desconto acima do permitido (${(maxBps / 100).toLocaleString('pt-BR')}%). Peça aprovação ao admin.`);
  }
}

/** Fechamento = implantação + 1ª mensalidade (já com desconto). Da 2ª em diante, vai na fatura mensal. */
export function closingChargeCents(p: { monthlyCents: number; setupCents: number; discountMonthlyCents: number; discountSetupCents: number }) {
  return Math.max(0, p.setupCents - p.discountSetupCents) + Math.max(0, p.monthlyCents - p.discountMonthlyCents);
}

/** A 1ª mensalidade cobre um mês a partir do pagamento; a fatura mensal cobra a partir do dia seguinte a esse mês. */
export function billingStartsAt(paidAt: Date, months = 1) {
  // Conta no fuso da fatura (Brasília, UTC−3 fixo): pago às 23h de 30/03 em Brasília vence em 30/04, não em 29/04.
  const local = new Date(paidAt.getTime() - BRT_OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth() + months;
  // 31/01 + 1 mês não pode virar 03/03: fica no último dia do mês de destino.
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const target = Date.UTC(y, m, Math.min(local.getUTCDate(), lastDay), local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds(), local.getUTCMilliseconds());
  return new Date(target + BRT_OFFSET_MS);
}

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Meses cobertos pelo pagamento do fechamento: 1 no mensal, 12 no anual à vista. */
export const paidMonths = (mode: BillingMode) => (mode === 'ANNUAL' ? 12 : 1);

export interface AnnualLimits {
  annualDefaultBps: number;
  annualSellerMaxBps: number;
  annualAdminMaxBps: number;
}

/** Ordem obrigatória: oferta padrão ≤ limite do vendedor ≤ limite do super admin ≤ 90%. */
export function checkAnnualLimits(l: AnnualLimits) {
  const vals = [l.annualDefaultBps, l.annualSellerMaxBps, l.annualAdminMaxBps];
  if (vals.some((v) => !Number.isInteger(v) || v < 0 || v > 9_000)) throw new SalesRuleError('Os descontos anuais precisam ficar entre 0% e 90%.');
  if (l.annualDefaultBps > l.annualSellerMaxBps) throw new SalesRuleError('A oferta anual padrão não pode passar do limite do vendedor.');
  if (l.annualSellerMaxBps > l.annualAdminMaxBps) throw new SalesRuleError('O limite do vendedor não pode passar do limite do super admin.');
}

/** Desconto anual: o vendedor vai até o limite dele; acima disso, só o super admin (até o limite excepcional). */
export function checkAnnualDiscount(bps: number, l: AnnualLimits, superAdmin: boolean) {
  if (!Number.isInteger(bps) || bps < 0) throw new SalesRuleError('Desconto anual inválido.');
  if (bps > l.annualAdminMaxBps) throw new SalesRuleError(`O desconto anual vai até ${bpsLabel(l.annualAdminMaxBps)}.`);
  if (!superAdmin && bps > l.annualSellerMaxBps) {
    throw new SalesRuleError(`Desconto anual acima de ${bpsLabel(l.annualSellerMaxBps)} só com o super admin.`);
  }
}

/** Valor do fechamento conforme a modalidade congelada na proposta. */
export function closingFor(p: {
  billingMode: BillingMode; monthlyCents: number; setupCents: number; discountMonthlyCents: number; discountSetupCents: number; annualTotalCents: number;
}) {
  if (p.billingMode === 'ANNUAL') return p.annualTotalCents + Math.max(0, p.setupCents - p.discountSetupCents);
  return closingChargeCents(p);
}

/** CNPJ (14) ou CPF (11), só números. */
export const onlyDigits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

export interface ContractData {
  legalName: string;
  cnpj: string;
  responsibleName: string;
  responsibleCpf: string;
  address: string;
  items: ProposalItem[];
  monthlyCents: number;
  setupCents: number;
  discountMonthlyCents: number;
  discountSetupCents: number;
  seller: string;
  date: string;
  /** Ausente = mensal (propostas antigas). */
  billingMode?: BillingMode;
  annualDiscountBps?: number;
  annualListCents?: number;
  annualTotalCents?: number;
}

/** Regra do plano grátis dentro da proposta (vazio = o pacote não tem plano grátis). */
export const freeRuleOf = (items: ProposalItem[]) => items.find((i) => i.free)?.free ?? null;

/** Condição do plano grátis: o que é grátis, quando cobra, quanto, como paga e o que acontece sem pagar. */
function freeCondition(free: NonNullable<ProposalItem['free']>) {
  return [
    freePlanRule(free.orders, free.monthCents, free.annualBps),
    'Contam no limite os pedidos de entrega e retirada feitos no cardápio digital (site e WhatsApp), no mês, menos os cancelados. Pedidos de iFood e outros aplicativos, balcão, telefone, salão e totem não contam.',
    'Ao chegar no limite, a cobrança é gerada automaticamente pelo valor de 1 mês, e a CONTRATANTE pode trocar pelos 12 meses à vista. Até a confirmação do pagamento, o cardápio digital não recebe pedidos novos; os pedidos já feitos seguem normais. O pagamento vale por 1 mês ou 12 meses corridos a partir da confirmação e depois volta a regra do grátis. No mês seguinte, a contagem recomeça do zero.',
    'A comissão sobre as vendas pagas online pelo site vale desde o primeiro pedido.',
  ];
}

/** Texto da condição de pagamento (vai no contrato e no PDF assinado). */
export function paymentCondition(c: ContractData) {
  const free = freeRuleOf(c.items);
  if (free && closingChargeCents(c) === 0 && c.monthlyCents === 0) {
    return ['Modalidade: plano grátis, sem mensalidade e sem implantação. Nada a pagar na assinatura.', ...freeCondition(free)].join('\n');
  }
  const setup = formatBRL(Math.max(0, c.setupCents - c.discountSetupCents));
  if (c.billingMode !== 'ANNUAL') {
    return [
      'Modalidade: mensal.',
      `Mensalidade: ${formatBRL(Math.max(0, c.monthlyCents - c.discountMonthlyCents))}. Implantação: ${setup}.`,
      'A implantação e a 1ª mensalidade são pagas na assinatura deste contrato. As mensalidades seguintes vêm na fatura mensal da Restora360, junto com a comissão sobre as vendas pagas online pelo site, quando houver.',
      ...(free ? ['Plano grátis (a mensalidade acima é só dos módulos avulsos):', ...freeCondition(free)] : []),
    ].join('\n');
  }
  const total = c.annualTotalCents ?? 0;
  const list = c.annualListCents ?? c.monthlyCents * 12;
  const setupNet = Math.max(0, c.setupCents - c.discountSetupCents);
  return [
    'Modalidade: anual à vista (12 meses pagos em uma única cobrança, por Pix ou cartão em uma vez).',
    `Mensalidade de referência: ${formatBRL(c.monthlyCents)} (12 meses = ${formatBRL(list)}).`,
    `Desconto anual: ${bpsLabel(c.annualDiscountBps ?? 0)}, economia de ${formatBRL(list - total)}.`,
    `Valor do plano anual: ${formatBRL(total)}, que cobre 12 meses de uso a partir da confirmação do pagamento.`,
    `Implantação: ${setup} (cobrada à parte, sem o desconto anual).`,
    `Total a pagar na assinatura: ${formatBRL(total + setupNet)}.`,
    'Durante os 12 meses pagos, a fatura mensal da Restora360 não cobra a mensalidade nem os módulos contratados aqui; cobra só a comissão sobre as vendas pagas online pelo site, quando houver, e módulos ligados depois. Ao fim do período, a mensalidade volta na fatura mensal.',
  ].join('\n');
}

const fmtDoc = (d: string) =>
  d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
  : d;

/** Troca {{campo}} do modelo pelos dados da proposta. Campo desconhecido fica como está (para o admin notar). */
export function fillContract(template: string, c: ContractData) {
  const items = c.items
    .map((i) => `- ${i.kind === 'plan' ? 'Plano' : 'Módulo'} ${i.name}: ${formatBRL(i.monthlyCents)}/mês${i.setupCents ? ` + implantação ${formatBRL(i.setupCents)}` : ''}`)
    .join('\n');
  const values: Record<string, string> = {
    contratante: c.legalName,
    cnpj: fmtDoc(c.cnpj),
    responsavel: c.responsibleName,
    cpf: fmtDoc(c.responsibleCpf),
    endereco: c.address,
    itens: items,
    mensalidade: formatBRL(Math.max(0, c.monthlyCents - c.discountMonthlyCents)),
    implantacao: formatBRL(Math.max(0, c.setupCents - c.discountSetupCents)),
    desconto_mensal: formatBRL(c.discountMonthlyCents),
    desconto_implantacao: formatBRL(c.discountSetupCents),
    vendedor: c.seller,
    data: c.date,
    modalidade: c.billingMode === 'ANNUAL' ? 'anual à vista (12 meses)' : 'mensal',
    condicao: paymentCondition(c),
  };
  const filled = template.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key: string) => values[key] ?? all);
  // Modelo próprio sem {{condicao}}: a condição de pagamento entra no fim, para o contrato sempre dizer o que foi vendido.
  return /\{\{\s*condicao\s*\}\}/.test(template) ? filled : `${filled}\n\nCONDIÇÃO DE PAGAMENTO\n${values.condicao}`;
}

/** Modelo inicial. RASCUNHO: precisa da revisão do jurídico antes de usar com cliente de verdade. */
export const DEFAULT_CONTRACT_TEMPLATE = `CONTRATO DE LICENÇA DE USO DO SISTEMA RESTORA360 E PRESTAÇÃO DE SERVIÇOS

CONTRATADA: GestorPec, dona da marca Restora360.
CONTRATANTE: {{contratante}}, CNPJ {{cnpj}}, com endereço em {{endereco}}, representada por {{responsavel}}, CPF {{cpf}}.

1. OBJETO
A CONTRATADA libera à CONTRATANTE o uso do sistema Restora360 com os itens abaixo:
{{itens}}

2. VALORES E PAGAMENTO
{{condicao}}

3. IMPLANTAÇÃO
Depois da assinatura e do pagamento, quando houver, a equipe da CONTRATADA configura o sistema. O acesso fica com o aviso "aguardando implantação" até a configuração terminar.

4. PRAZO E CANCELAMENTO
O contrato vale por prazo indeterminado e pode ser cancelado por qualquer parte com aviso de 30 dias. [A CONFIRMAR: fidelidade mínima e multa]

5. DADOS
Os dados do restaurante e dos clientes dele são da CONTRATANTE. A CONTRATADA trata esses dados só para prestar o serviço, conforme a LGPD.

6. FORO
Fica eleito o foro da comarca da sede da CONTRATADA. [A CONFIRMAR]

Vendedor: {{vendedor}}. Data: {{data}}.
As partes assinam eletronicamente, com validade conforme a MP 2.200-2/2001 e a Lei 14.063/2020.`;
