'use client';

import { useEffect, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { dayLabel, INVOICE_STATUS, InvoiceOrders, monthLabel, type Invoice, type InvoiceDetail } from './invoice-parts';

/** Dono: faturas mensais da comissão da Restora360 sobre as vendas que não passaram pelo Asaas. */
export default function InvoicesPage() {
  const [data, setData] = useState<{ invoices: Invoice[]; blocked: boolean; blockAfterDays: number | null } | null>(null);
  const [open, setOpen] = useState<InvoiceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<typeof data>('/commission-invoices', { tenant: true }).then(setData).catch((e) => setError(e.message));
  }, []);

  async function show(id: string) {
    if (open?.invoice.id === id) return setOpen(null);
    try {
      setOpen(await api<InvoiceDetail>(`/commission-invoices/${id}`, { tenant: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao abrir a fatura.');
    }
  }

  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Faturas Restora360</h1>
        <p className="text-sm text-zinc-500">
          Comissão sobre as vendas que não passaram pelo Pix ou cartão do site: maquininha, dinheiro, balcão, totem pago no caixa e salão. Nas vendas pelo site, a comissão já sai
          na hora pelo Asaas. Pague pelo link da fatura (boleto, Pix ou cartão). No financeiro, ela aparece em contas a pagar (2.6 Taxa da plataforma).
        </p>
      </div>
      {data.blockAfterDays != null && (
        <p className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-600">Fatura com mais de {data.blockAfterDays} dias de atraso pausa os pedidos pela loja online.</p>
      )}
      <ErrorBox message={error} />
      {data.invoices.length === 0 ? (
        <p className="card text-sm text-zinc-500">Nenhuma fatura ainda.</p>
      ) : (
        <div className="space-y-3">
          {data.invoices.map((i) => (
            <div key={i.id} className="card space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="mr-auto">
                  <div className="font-semibold">Restora360 · {monthLabel(i.month)}</div>
                  <div className="text-xs text-zinc-500">
                    {i.planFeeCents > 0 && `Mensalidade ${i.planName ?? ''} ${formatBRL(i.planFeeCents)} · `}
                    Comissão {formatBRL(i.amountCents - i.planFeeCents)} ({i.salesCount} vendas fora do Asaas, {formatBRL(i.salesCents)}) · vence {dayLabel(i.dueDate)}
                    {i.daysLate > 0 && ` · ${i.daysLate} dias de atraso`}
                  </div>
                </div>
                <div className="text-lg font-semibold">{formatBRL(i.amountCents)}</div>
                <Badge tone={INVOICE_STATUS[i.status].tone}>{INVOICE_STATUS[i.status].label}</Badge>
                {i.invoiceUrl && (i.status === 'OPEN' || i.status === 'OVERDUE') && (
                  <a className="btn-primary" href={i.invoiceUrl} target="_blank" rel="noreferrer">Pagar</a>
                )}
                <button className="btn-ghost" onClick={() => void show(i.id)}>{open?.invoice.id === i.id ? 'Fechar' : 'Ver vendas'}</button>
              </div>
              {open?.invoice.id === i.id && <InvoiceOrders detail={open} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
