import type { DailyProduct } from './daily-report-image';

/** Linha da curva ABC do dia (chave = id do produto). */
export interface SoldRow { key: string; name: string; quantity: number; revenueCents: number }

const byName = (a: DailyProduct, b: DailyProduct) => a.name.localeCompare(b.name, 'pt-BR');

/**
 * Top 10 mais e menos vendidos do dia, por unidades.
 * Desempate: faturamento e depois nome. No "menos vendidos" entram os produtos ativos e
 * disponíveis que não venderam nada (zero), mesmo em dia sem movimento.
 */
export function dailyRanking(sold: SoldRow[], catalog: { id: string; name: string }[], size = 10) {
  const top = sold
    .filter((p) => p.quantity > 0)
    .map((p) => ({ name: p.name, quantity: p.quantity, revenueCents: p.revenueCents }))
    .sort((a, b) => b.quantity - a.quantity || b.revenueCents - a.revenueCents || byName(a, b))
    .slice(0, size);
  const byId = new Map(sold.map((p) => [p.key, p]));
  const bottom = catalog
    .map((p) => ({ name: p.name, quantity: byId.get(p.id)?.quantity ?? 0, revenueCents: byId.get(p.id)?.revenueCents ?? 0 }))
    .sort((a, b) => a.quantity - b.quantity || a.revenueCents - b.revenueCents || byName(a, b))
    .slice(0, size);
  return { top, bottom };
}

export type DailyReportStatus = 'PENDING' | 'SENT' | 'FAILED' | 'UNCERTAIN';
/** Tentativas com falha confirmada antes de desistir do dia. */
export const DAILY_REPORT_MAX_ATTEMPTS = 3;
/** Espera entre uma falha confirmada e a nova tentativa. */
export const DAILY_REPORT_RETRY_MS = 10 * 60_000;

/**
 * Falha confirmada = o servidor de WhatsApp respondeu recusando (4xx): nada foi entregue e dá para tentar de novo.
 * Sem resposta (rede/tempo) ou erro 5xx = resultado incerto: pode ter chegado, então não repete sozinho.
 */
export function sendOutcome(error: unknown): DailyReportStatus {
  const e = error as { status?: number; network?: boolean } | null;
  if (!e || e.network || typeof e.status !== 'number' || e.status >= 500) return 'UNCERTAIN';
  return 'FAILED';
}

/** Telefone só com o final, para log e tela (nunca o número completo). */
export const maskPhone = (phone: string) => `…${phone.slice(-4)}`;
