'use client';

import { formatBRL } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { storeTz } from '@/lib/timezone';

export interface Invoice {
  id: string;
  tenantName: string;
  /** FREE_LIMIT = pagamento para passar do limite do plano grátis (1 ou 12 meses). */
  kind: 'MONTHLY' | 'FREE_LIMIT';
  coverMonths: number;
  month: string;
  salesCount: number;
  salesCents: number;
  amountCents: number;
  /** Mensalidade do plano dentro do total. */
  planFeeCents: number;
  planName: string | null;
  status: 'OPEN' | 'OVERDUE' | 'PAID' | 'CANCELLED';
  daysLate: number;
  dueDate: string;
  invoiceUrl: string | null;
  sent: boolean;
  billingError: string | null;
}
export interface InvoiceDetail {
  invoice: Invoice;
  orders: { number: number; createdAt: string; origin: string; payment: string; customer: string; totalCents: number; commissionCents: number }[];
}

export const INVOICE_STATUS: Record<Invoice['status'], { label: string; tone: 'zinc' | 'green' | 'amber' | 'red' }> = {
  OPEN: { label: 'Em aberto', tone: 'amber' },
  OVERDUE: { label: 'Em atraso', tone: 'red' },
  PAID: { label: 'Paga', tone: 'green' },
  CANCELLED: { label: 'Cancelada', tone: 'zinc' },
};
export const monthLabel = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;
export const invoiceTitle = (i: Invoice) => (i.kind === 'FREE_LIMIT' ? `Pedidos sem limite · ${i.coverMonths === 12 ? '12 meses à vista' : '1 mês'}` : `Restora360 · ${monthLabel(i.month)}`);
export const dayLabel = (d: string) => d.slice(0, 10).split('-').reverse().join('/');

/** Vendas consideradas na fatura (com a origem do pedido). */
export function InvoiceOrders({ detail }: { detail: InvoiceDetail }) {
  if (!detail.orders.length) return <p className="text-sm text-zinc-500">Nenhuma venda ligada a esta fatura.</p>;
  return (
    <div className="overflow-x-auto">
      <CardTable className="w-full text-sm">
        <thead className="text-left text-xs text-zinc-500">
          <tr>
            <th className="px-3 py-2">Pedido</th>
            <th className="px-3 py-2">Data</th>
            <th className="px-3 py-2">Origem</th>
            <th className="px-3 py-2">Pagamento</th>
            <th className="px-3 py-2 text-right">Venda</th>
            <th className="px-3 py-2 text-right">Comissão</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {detail.orders.map((o) => (
            <tr key={o.number}>
              <td className="px-3 py-2">#{o.number} <span className="text-zinc-400">{o.customer}</span></td>
              <td className="px-3 py-2">{new Date(o.createdAt).toLocaleDateString('pt-BR', { timeZone: storeTz() })}</td>
              <td className="px-3 py-2">{o.origin}</td>
              <td className="px-3 py-2">{o.payment}</td>
              <td className="px-3 py-2 text-right">{formatBRL(o.totalCents)}</td>
              <td className="px-3 py-2 text-right">{formatBRL(o.commissionCents)}</td>
            </tr>
          ))}
        </tbody>
      </CardTable>
    </div>
  );
}

