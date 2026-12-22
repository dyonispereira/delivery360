import { annualQuote, bpsLabel, type AnnualQuote } from './plans';
import { formatBRL } from './orders';

/**
 * Plano grátis com limite de pedidos (decisão do Dyonis, 22/12/2026): até N pedidos por mês do cardápio digital
 * a loja não paga mensalidade, só a comissão do que vende online. Chegou no limite, a cobrança sai sozinha
 * (só Pix ou cartão) e o cardápio digital não recebe pedido novo até o pagamento.
 * Contam os pedidos de entrega e retirada feitos no cardápio digital (site e robô do WhatsApp) que não foram
 * cancelados nem estão aguardando pagamento. iFood e outros apps, balcão, telefone, salão e totem não contam.
 */
export const FREE_PLAN_NAME = 'Cardápio Digital Grátis';
export const FREE_PLAN_ORDERS = 30;
/** Meses que o pagamento cobre: 1 mês corrido ou 12 meses à vista (com o desconto anual do portal de vendas). */
export const FREE_PLAN_MONTHS = [12, 1] as const;
export type FreePlanMonths = (typeof FREE_PLAN_MONTHS)[number];
export type FreePlanMethod = 'PIX' | 'CREDIT_CARD';

/** A partir de quantos pedidos a loja é avisada (dois terços do limite: 20 de 30). */
export const freePlanWarnAt = (limit: number) => Math.max(1, Math.ceil((limit * 2) / 3));

/**
 * OK = longe do limite; WARN = perto, avisar; LIMIT = chegou no limite, precisa pagar;
 * COVERED = já pagou, sem limite até o fim do período.
 */
export type FreePlanState = 'OK' | 'WARN' | 'LIMIT' | 'COVERED';

export function freePlanState(f: { used: number; limit: number; covered: boolean }): FreePlanState {
  if (f.covered) return 'COVERED';
  if (f.used >= f.limit) return 'LIMIT';
  return f.used >= freePlanWarnAt(f.limit) ? 'WARN' : 'OK';
}

/** Quanto custa liberar: 1 mês pelo preço cheio ou 12 meses à vista com o desconto anual. */
export function freePlanPrice(monthCents: number, annualBps: number, months: FreePlanMonths) {
  return months === 12 ? annualQuote(monthCents, annualBps).totalCents : monthCents;
}

export interface FreePlanStatus {
  planName: string;
  limit: number;
  used: number;
  remaining: number;
  state: FreePlanState;
  /** Limite atingido e cobrança emitida sem pagamento: o cardápio digital não recebe pedido novo. */
  blocked: boolean;
  /** Pago até quando (ISO). Vazio = no grátis. */
  coveredUntil: string | null;
  monthCents: number;
  annualBps: number;
  annual: AnnualQuote;
  /** Cobrança em aberto. `issued` = já está no Asaas (dá para pagar); `error` = por que não saiu. */
  charge: { id: string; months: FreePlanMonths; method: FreePlanMethod; amountCents: number; issued: boolean; error: string | null } | null;
}

/** Aviso curto do topo do painel e do app do dono. Vazio = nada a avisar. */
export function freePlanNotice(s: Pick<FreePlanStatus, 'state' | 'blocked' | 'used' | 'limit' | 'remaining'>): { title: string; text: string } | null {
  if (s.state === 'WARN') {
    return {
      title: `${s.used} de ${s.limit} pedidos grátis usados neste mês`,
      text: `Faltam ${s.remaining} para o limite. Libere antes para o cardápio digital não parar.`,
    };
  }
  if (s.state !== 'LIMIT') return null;
  return {
    title: `Você chegou aos ${s.limit} pedidos grátis do mês`,
    text: s.blocked
      ? 'O cardápio digital não recebe pedidos novos até o pagamento. Os pedidos já feitos seguem normais.'
      : 'Pague no Pix ou cartão para continuar recebendo pedidos pelo cardápio digital.',
  };
}

/** Regra do plano grátis em uma frase, igual na proposta, no portal de vendas e na página do cliente. */
export function freePlanRule(limit: number, monthCents: number, annualBps: number) {
  const q = annualQuote(monthCents, annualBps);
  return (
    `Grátis até ${limit} pedidos por mês pelo cardápio digital. Ao chegar no limite, libere pedidos sem limite por 12 meses à vista, ` +
    `${formatBRL(q.totalCents)} (${bpsLabel(annualBps)} de desconto, sai a ${formatBRL(q.perMonthCents)} por mês), ou por 1 mês, ${formatBRL(monthCents)}. Só Pix ou cartão.`
  );
}
