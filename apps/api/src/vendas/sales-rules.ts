/**
 * Regras puras do portal de vendas: montar o pacote, limite de desconto, valor do fechamento,
 * início da cobrança mensal e preenchimento do contrato.
 */
import { formatBRL, packagePrice } from '@delivery360/shared';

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
}

export interface ProposalItem {
  kind: 'plan' | 'module';
  ref: string;
  name: string;
  monthlyCents: number;
  setupCents: number;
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
  const items: ProposalItem[] = [
    ...(plan ? [{ kind: 'plan' as const, ref: plan.id, name: plan.name, monthlyCents: plan.monthlyCents, setupCents: plan.setupCents }] : []),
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
export function billingStartsAt(paidAt: Date) {
  const d = new Date(paidAt);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 1);
  // 31/01 + 1 mês não pode virar 03/03: fica no último dia do mês seguinte.
  if (d.getUTCDate() !== day) d.setUTCDate(0);
  return d;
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
  };
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key: string) => values[key] ?? all);
}

/** Modelo inicial. RASCUNHO: precisa da revisão do jurídico antes de usar com cliente de verdade. */
export const DEFAULT_CONTRACT_TEMPLATE = `CONTRATO DE LICENÇA DE USO DO SISTEMA RESTORA360 E PRESTAÇÃO DE SERVIÇOS

CONTRATADA: GestorPec, dona da marca Restora360.
CONTRATANTE: {{contratante}}, CNPJ {{cnpj}}, com endereço em {{endereco}}, representada por {{responsavel}}, CPF {{cpf}}.

1. OBJETO
A CONTRATADA libera à CONTRATANTE o uso do sistema Restora360 com os itens abaixo:
{{itens}}

2. VALORES
Mensalidade: {{mensalidade}}. Implantação: {{implantacao}}.
A implantação e a 1ª mensalidade são pagas na assinatura deste contrato. As mensalidades seguintes vêm na fatura mensal da Restora360, junto com a comissão sobre as vendas, quando houver.

3. IMPLANTAÇÃO
Depois do pagamento, a equipe da CONTRATADA configura o sistema. O acesso fica com o aviso "aguardando implantação" até a configuração terminar.

4. PRAZO E CANCELAMENTO
O contrato vale por prazo indeterminado e pode ser cancelado por qualquer parte com aviso de 30 dias. [A CONFIRMAR: fidelidade mínima e multa]

5. DADOS
Os dados do restaurante e dos clientes dele são da CONTRATANTE. A CONTRATADA trata esses dados só para prestar o serviço, conforme a LGPD.

6. FORO
Fica eleito o foro da comarca da sede da CONTRATADA. [A CONFIRMAR]

Vendedor: {{vendedor}}. Data: {{data}}.
As partes assinam eletronicamente, com validade conforme a MP 2.200-2/2001 e a Lei 14.063/2020.`;
