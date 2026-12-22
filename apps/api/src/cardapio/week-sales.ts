import { localAt, localDay } from '@delivery360/shared';

export interface WeekSalesDay {
  /** AAAA-MM-DD no fuso da loja. */
  day: string;
  cents: number;
  count: number;
}

/** Início (instante) do dia mais antigo da janela de 7 dias, no fuso da loja. */
export function weekStart(now: Date, tz: string | null | undefined): Date {
  const today = localDay(now, tz);
  const first = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
  return localAt(first, 0, tz);
}

/**
 * Vendas dos últimos 7 dias (hoje incluso), dia a dia no fuso da loja.
 * Recebe os pedidos já filtrados (sem cancelado nem aguardando pagamento); dias sem pedido saem zerados.
 */
export function weekSales(rows: { createdAt: Date; totalCents: number }[], now: Date, tz: string | null | undefined): WeekSalesDay[] {
  const today = Date.parse(`${localDay(now, tz)}T00:00:00Z`);
  const days: WeekSalesDay[] = Array.from({ length: 7 }, (_, k) => ({
    day: new Date(today - (6 - k) * 86_400_000).toISOString().slice(0, 10),
    cents: 0,
    count: 0,
  }));
  const byDay = new Map(days.map((d) => [d.day, d]));
  for (const r of rows) {
    const d = byDay.get(localDay(r.createdAt, tz));
    if (!d) continue;
    d.cents += r.totalCents;
    d.count += 1;
  }
  return days;
}
