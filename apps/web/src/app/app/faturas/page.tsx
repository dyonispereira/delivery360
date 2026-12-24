'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { Popup } from '@/components/popup';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { dayLabel, INVOICE_STATUS, InvoiceOrders, invoiceTitle, type Invoice, type InvoiceDetail } from './invoice-parts';
import { FreePlanPanel } from './plano-gratis';

/** Dono: faturas mensais da Restora360 (mensalidade e comissão das vendas online sem split). */
export default function InvoicesPage() {
  const [data, setData] = useState<{ invoices: Invoice[]; blocked: boolean; blockAfterDays: number | null } | null>(null);
  const [open, setOpen] = useState<InvoiceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<typeof data>('/commission-invoices', { tenant: true }).then(setData).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function show(id: string) {
    if (open?.invoice.id === id) return setOpen(null);
    try {
      setOpen(await api<InvoiceDetail>(`/commission-invoices/${id}`, { tenant: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao abrir a fatura.');
    }
  }

  // A cobrança em aberto do plano grátis já aparece no quadro de pagamento (o valor muda com a opção escolhida).
  const invoices = data?.invoices.filter((i) => !(i.kind === 'FREE_LIMIT' && i.status === 'OPEN')) ?? [];
  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Faturas Restora360</h1>
        <p className="text-sm text-zinc-500">
          Mensalidade do plano e, quando houver, a comissão das vendas pagas pelo site em que a comissão não foi separada na hora. Balcão, salão,
          totem, dinheiro e maquininha não pagam comissão. Pague a fatura mensal pelo link dela. No financeiro, ela aparece em contas a pagar.
        </p>
      </div>
      <FreePlanPanel onPaid={load} />
      {data.blockAfterDays != null && (
        <p className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-600">Fatura com mais de {data.blockAfterDays} dias de atraso pausa os pedidos pela loja online.</p>
      )}
      <ErrorBox message={error} />
      {invoices.length === 0 ? (
        <p className="card text-sm text-zinc-500">Nenhuma fatura ainda.</p>
      ) : (
        <div className="space-y-3">
          {invoices.map((i) => (
            <div key={i.id} className="card space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="mr-auto">
                  <div className="font-semibold">{invoiceTitle(i)}</div>
                  {i.kind === 'FREE_LIMIT' ? (
                    <div className="text-xs text-zinc-500">{`Plano ${i.planName ?? 'grátis'}.`}</div>
                  ) : <div className="text-xs text-zinc-500">
                    {i.planFeeCents > 0 && `Mensalidade ${i.planName ?? ''} ${formatBRL(i.planFeeCents)} · `}
                    Comissão {formatBRL(i.amountCents - i.planFeeCents)} ({i.salesCount} vendas online sem split, {formatBRL(i.salesCents)}) · vence {dayLabel(i.dueDate)}
                    {i.daysLate > 0 && ` · ${i.daysLate} dias de atraso`}
                  </div>}
                </div>
                <div className="text-lg font-semibold">{formatBRL(i.amountCents)}</div>
                <Badge tone={INVOICE_STATUS[i.status].tone}>{INVOICE_STATUS[i.status].label}</Badge>
                {i.kind === 'MONTHLY' && i.invoiceUrl && (i.status === 'OPEN' || i.status === 'OVERDUE') && (
                  <a className="btn-primary" href={i.invoiceUrl} target="_blank" rel="noreferrer">Pagar</a>
                )}
                {i.kind === 'MONTHLY' && <button className="btn-ghost" onClick={() => void show(i.id)}>Ver vendas</button>}
              </div>
              {open?.invoice.id === i.id && <Popup size="xl" title="Vendas da fatura" subtitle={invoiceTitle(i)} onClose={() => setOpen(null)}><InvoiceOrders detail={open} /></Popup>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
