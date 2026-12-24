'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { Popup } from '@/components/popup';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import { dayLabel, INVOICE_STATUS, InvoiceOrders, invoiceTitle, monthLabel, type Invoice, type InvoiceDetail } from '@/app/app/faturas/invoice-parts';

interface BillingSettings {
  invoiceDueDays: number;
  blockOnOverdue: boolean;
  blockAfterDays: number;
  trialDays: number;
  asaasConfigured: boolean;
  webhookConfigured: boolean;
}
interface Preview {
  canClose: boolean;
  rows: { tenantId: string; name: string; hasCnpj: boolean; invoiced: boolean; sales: number; salesCents: number; commissionCents: number; planName: string | null; planFeeCents: number; frozen: boolean }[];
}

/** Mês anterior (Brasília), o que normalmente se fecha. */
function lastMonth() {
  const d = new Date(Date.now() - 3 * 3600_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

/** Admin: fatura mensal (mensalidade do plano + comissão das vendas online sem split; balcão, salão e maquininha não pagam comissão), cobrada pelo Asaas da GestorPec. */
export function MonthlyBilling() {
  const [settings, setSettings] = useState<BillingSettings | null>(null);
  const [month, setMonth] = useState(lastMonth());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [open, setOpen] = useState<InvoiceDetail | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, i] = await Promise.all([api<Preview>(`/admin/commission/billing/preview?month=${month}`), api<Invoice[]>(`/admin/commission/invoices?month=${month}`)]);
      setPreview(p);
      setInvoices(i);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar.');
    }
  }, [month]);
  useEffect(() => {
    api<BillingSettings>('/admin/commission/billing/settings').then(setSettings).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice(ok);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
      // A recusa pode ter mudado a fatura (ex.: já estava paga no Asaas e recebeu baixa).
      await load();
    } finally {
      setSaving(false);
    }
  }

  const confirmRun = (question: string, fn: () => Promise<unknown>, ok: string) => {
    if (window.confirm(question)) void run(fn, ok);
  };

  async function show(id: string) {
    if (open?.invoice.id === id) return setOpen(null);
    await run(async () => setOpen(await api<InvoiceDetail>(`/admin/commission/invoices/${id}`)));
  }

  if (!settings) return <Spinner />;
  const pending = preview?.rows.filter((r) => r.commissionCents + r.planFeeCents > 0 && !r.invoiced) ?? [];

  return (
    <section className="card space-y-4">
      <div>
        <h2 className="font-semibold">Fatura mensal: mensalidade e vendas sem split</h2>
        <p className="text-sm text-zinc-500">
          Junta a mensalidade do plano e dos módulos com a comissão das vendas pagas no site em que o split não saiu. No fechamento do mês vira uma fatura (boleto, Pix ou cartão)
          emitida pelo Asaas da GestorPec, com o relatório das vendas. Balcão, salão, totem, dinheiro, maquininha, iFood, 99 e Keeta não pagam comissão.
        </p>
      </div>

      {!settings.asaasConfigured && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          O Asaas da GestorPec não está configurado (ASAAS_PLATFORM_API_KEY): as faturas são criadas aqui, mas a cobrança não é enviada.
        </p>
      )}

      <form
        className="flex flex-wrap items-end gap-4 rounded-xl border border-zinc-200 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => setSettings(await api<BillingSettings>('/admin/commission/billing/settings', { method: 'PUT', body: { invoiceDueDays: settings.invoiceDueDays, blockOnOverdue: settings.blockOnOverdue, blockAfterDays: settings.blockAfterDays, trialDays: settings.trialDays } })), 'Configuração salva.');
        }}
      >
        <label className="label">
          Prazo para pagar (dias)
          <input className="input w-24" type="number" min={1} max={30} value={settings.invoiceDueDays} onChange={(e) => setSettings({ ...settings, invoiceDueDays: Number(e.target.value) })} />
        </label>
        <label className="label">
          Teste grátis da mensalidade (dias)
          <input className="input w-24" type="number" min={0} max={90} value={settings.trialDays} onChange={(e) => setSettings({ ...settings, trialDays: Number(e.target.value) })} />
        </label>
        <div className="flex items-center gap-2 pb-2 text-sm">
          <Toggle checked={settings.blockOnOverdue} onChange={(v) => setSettings({ ...settings, blockOnOverdue: v })} />
          Bloquear todos os pedidos da loja por atraso
        </div>
        <label className="label">
          depois de (dias)
          <input className="input w-24" type="number" min={1} max={90} disabled={!settings.blockOnOverdue} value={settings.blockAfterDays} onChange={(e) => setSettings({ ...settings, blockAfterDays: Number(e.target.value) })} />
        </label>
        <button className="btn-ghost" disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </form>

      <div className="flex flex-wrap items-end gap-3">
        <label className="label">
          Mês das vendas
          <input type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
        <button
          className="btn-primary"
          disabled={saving || !preview?.canClose || pending.length === 0}
          onClick={() => void run(() => api('/admin/commission/billing/close', { method: 'POST', body: { month } }), 'Faturas geradas.')}
        >
          {saving ? 'Gerando...' : `Fechar ${monthLabel(month)} e gerar faturas`}
        </button>
        <button className="btn-ghost" disabled={saving || !settings.asaasConfigured} onClick={() => void run(async () => {
          const r = await api<{ checked: number; paid: number }>('/admin/commission/billing/refresh', { method: 'POST' });
          setNotice(`${r.checked} faturas conferidas no Asaas, ${r.paid} pagas agora.`);
        })}>
          Atualizar pagamentos
        </button>
        {preview && !preview.canClose && <span className="pb-2 text-xs text-zinc-500">Só dá para fechar um mês que já terminou.</span>}
      </div>

      <ErrorBox message={error} />
      {notice && <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}

      {pending.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Prévia (ainda sem fatura)</h3>
          <CardTable className="w-full text-sm">
            <tbody className="divide-y divide-zinc-100">
              {pending.map((r) => (
                <tr key={r.tenantId}>
                  <td className="py-2">{r.name} {!r.hasCnpj && <Badge tone="amber">sem CNPJ</Badge>}</td>
                  <td className="py-2 text-right">{r.sales} vendas</td>
                  <td className="py-2 text-right">{formatBRL(r.salesCents)}</td>
                  <td className="py-2 text-right">comissão {formatBRL(r.commissionCents)}</td>
                  <td className="py-2 text-right">{r.planFeeCents > 0 ? `${r.planName} ${formatBRL(r.planFeeCents)}` : 'sem mensalidade'}
                    {r.frozen && (
                      <button className="block w-full text-right text-xs underline" disabled={saving} title="Valor guardado antes da última mudança de plano, módulo ou preço"
                        onClick={() => confirmRun(`Recalcular a mensalidade de ${r.name} em ${monthLabel(month)} com o plano e os módulos de hoje? Use só para corrigir um cadastro errado.`,
                          () => api('/admin/commission/billing/recalculate', { method: 'POST', body: { tenantId: r.tenantId, month } }), 'Mensalidade recalculada.')}>
                        Antes da mudança. Recalcular
                      </button>
                    )}</td>
                  <td className="py-2 text-right font-semibold">{formatBRL(r.commissionCents + r.planFeeCents)}</td>
                </tr>
              ))}
            </tbody>
          </CardTable>
        </div>
      )}

      {!invoices ? (
        <Spinner />
      ) : invoices.length === 0 ? (
        <p className="text-sm text-zinc-500">Nenhuma fatura de {monthLabel(month)}.</p>
      ) : (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Faturas de {monthLabel(month)}</h3>
          {invoices.map((i) => (
            <div key={i.id} className="space-y-2 rounded-xl border border-zinc-200 p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <div className="mr-auto">
                  <div className="font-medium">{i.tenantName}</div>
                  <div className="text-xs text-zinc-500">
                    {i.kind === 'FREE_LIMIT' ? `Plano grátis: ${invoiceTitle(i).toLowerCase()}` : `${i.salesCount} vendas · ${formatBRL(i.salesCents)}`}
                    {i.kind === 'MONTHLY' && i.planFeeCents > 0 && ` · mensalidade ${i.planName ?? ''} ${formatBRL(i.planFeeCents)}`} · vence {dayLabel(i.dueDate)}
                    {i.daysLate > 0 && ` · ${i.daysLate} dias de atraso`}
                  </div>
                  {i.billingError && <div className="text-xs text-red-700">{i.billingError}</div>}
                </div>
                <span className="font-semibold">{formatBRL(i.amountCents)}</span>
                <Badge tone={INVOICE_STATUS[i.status].tone}>{INVOICE_STATUS[i.status].label}</Badge>
                {i.kind === 'MONTHLY' && !i.sent && (i.status === 'OPEN' || i.status === 'OVERDUE') && (
                  <button className="btn-ghost" disabled={saving} onClick={() => void run(() => api(`/admin/commission/invoices/${i.id}/send`, { method: 'POST' }))}>Enviar ao Asaas</button>
                )}
                {i.invoiceUrl && <a className="btn-ghost" href={i.invoiceUrl} target="_blank" rel="noreferrer">Fatura</a>}
                {(i.status === 'OPEN' || i.status === 'OVERDUE') && (
                  <>
                    <button className="btn-ghost" disabled={saving} onClick={() => confirmRun(`Marcar como paga a fatura de ${i.tenantName}, de ${formatBRL(i.amountCents)}? Use só se o dinheiro já entrou por fora. A cobrança sai do Asaas.`, () => api(`/admin/commission/invoices/${i.id}/paid`, { method: 'POST' }), 'Fatura marcada como paga.')}>Marcar paga</button>
                    <button className="btn-ghost text-red-700" disabled={saving} onClick={() => confirmRun(`Cancelar a fatura de ${i.tenantName}, de ${formatBRL(i.amountCents)}? A cobrança sai do Asaas e as vendas voltam para a próxima fatura.`, () => api(`/admin/commission/invoices/${i.id}/cancel`, { method: 'POST' }), 'Fatura cancelada.')}>Cancelar</button>
                  </>
                )}
                <button className="btn-ghost" onClick={() => void show(i.id)}>Ver vendas</button>
              </div>
              {open?.invoice.id === i.id && <Popup size="xl" title="Vendas da fatura" subtitle={`${i.tenantName} · ${invoiceTitle(i)}`} onClose={() => setOpen(null)}><InvoiceOrders detail={open} /></Popup>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
