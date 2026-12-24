'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { commissionCents, commissionLabel, formatBRL, MAX_COMMISSION_BPS, parseBRL, MAX_COMMISSION_FIXED_CENTS } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { MonthlyBilling } from './billing';

interface Settings {
  default: { bps: number; fixedCents: number; label: string };
  wallet: { production: boolean; sandbox: boolean };
}
interface Row {
  tenantId: string;
  name: string;
  asaasConnected: boolean;
  paymentProvider?: string | null;
  sandbox: boolean;
  custom: boolean;
  planRate: string | null;
  bps: number;
  fixedCents: number;
  label: string;
  onlineCount: number;
  onlineCents: number;
  offlineCount: number;
  offlineCents: number;
  splitCents: number;
  invoicedCents: number;
  toInvoiceCents: number;
  commissionCents: number;
}
interface Report {
  rows: Row[];
  totals: Omit<Row, 'tenantId' | 'name' | 'asaasConnected' | 'paymentProvider' | 'sandbox' | 'custom' | 'planRate' | 'bps' | 'fixedCents' | 'label'>;
}

/** Dia de hoje e o 1º do mês, em Brasília. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const monthStart = () => `${today().slice(0, 8)}01`;

/** "2,5" → 250 pontos-base; "0,50" → 50 centavos. */
const toBps = (v: string) => Math.round(Number(v.replace(',', '.') || 0) * 100);
const toCents = (v: string) => parseBRL(v) ?? 0;
const fromHundredths = (n: number) => (n / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 });

function RateForm({ initial, onSave, onReset, saving }: { initial: { bps: number; fixedCents: number }; onSave: (r: { bps: number; fixedCents: number }) => void; onReset?: () => void; saving: boolean }) {
  const [pct, setPct] = useState(fromHundredths(initial.bps));
  const [fixed, setFixed] = useState((initial.fixedCents / 100).toFixed(2).replace('.', ','));
  const rate = { bps: toBps(pct), fixedCents: toCents(fixed) };
  const invalid = !Number.isFinite(rate.bps) || !Number.isFinite(rate.fixedCents) || rate.bps < 0 || rate.fixedCents < 0 || rate.bps > MAX_COMMISSION_BPS || rate.fixedCents > MAX_COMMISSION_FIXED_CENTS;
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) onSave(rate);
      }}
    >
      <label className="label">
        Percentual (%)
        <input className="input w-28" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} />
      </label>
      <label className="label">
        Valor fixo (R$)
        <input className="input w-28" inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} />
      </label>
      <button className="btn-primary" disabled={saving || invalid}>{saving ? 'Salvando...' : 'Salvar'}</button>
      {onReset && (
        <button type="button" className="btn-ghost" disabled={saving} onClick={onReset}>Usar o padrão</button>
      )}
      <p className="w-full text-xs text-zinc-500">
        {invalid ? 'Use até 20% e até R$ 20,00.' : `${commissionLabel(rate)}. Num pedido de R$ 50,00, a Restora360 recebe ${formatBRL(commissionCents(5000, rate))}.`}
      </p>
    </form>
  );
}

export default function CommissionPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(() => api<Report>(`/admin/commission/report?from=${from}&to=${to}`).then(setReport).catch((e) => setError(e.message)), [from, to]);
  useEffect(() => {
    api<Settings>('/admin/commission').then(setSettings).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  async function save(fn: () => Promise<unknown>) {
    setSaving(true);
    setError(null);
    try {
      await fn();
      setEditing(null);
      await loadReport();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return error ? <ErrorBox message={error} /> : <Spinner />;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Comissão por venda</h1>
        <p className="text-sm text-zinc-500">
          Em cada venda paga pelo site (Pix ou cartão), o Asaas separa a comissão na hora e manda para a carteira da GestorPec. O resto cai na conta do restaurante.
        </p>
      </div>

      {(!settings.wallet.production || !settings.wallet.sandbox) && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {!settings.wallet.production && 'A carteira de produção (ASAAS_PLATFORM_WALLET_ID) não está configurada: as vendas reais saem sem comissão. '}
          {!settings.wallet.sandbox && 'A carteira de teste (ASAAS_PLATFORM_WALLET_ID_SANDBOX) não está configurada: lojas em sandbox saem sem comissão.'}
        </p>
      )}

      <section className="card space-y-3">
        <h2 className="font-semibold">Padrão da rede</h2>
        <p className="text-sm text-zinc-500">Vale para todo restaurante sem taxa própria. Pode ser percentual, valor fixo ou os dois.</p>
        <RateForm
          key={`${settings.default.bps}-${settings.default.fixedCents}`}
          initial={settings.default}
          saving={saving}
          onSave={(rate) => void save(async () => setSettings(await api<Settings>('/admin/commission', { method: 'PUT', body: rate })))}
        />
      </section>

      <ErrorBox message={error} />

      <section className="card space-y-3 p-0">
        <div className="flex flex-wrap items-end gap-3 px-4 pt-4">
          <div className="mr-auto">
            <h2 className="font-semibold">Comissão por restaurante</h2>
            <p className="text-xs text-zinc-500">
              Split = já separado pelo Asaas na venda do site. Fatura = vendas pagas no site em que o split não saiu, cobradas no fechamento do mês. Balcão, dinheiro, maquininha e salão não pagam comissão. Gráficos em{' '}
              <Link href="/admin/financeiro" className="underline">Financeiro</Link>.
            </p>
          </div>
          <div className="dates">
            <label className="label">
              De
              <input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="label">
              Até
              <input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        </div>
        {!report ? (
          <Spinner />
        ) : (
          <div className="overflow-x-auto">
            <CardTable className="w-full text-sm">
              <thead className="text-left text-xs text-zinc-500">
                <tr>
                  <th className="px-4 py-2">Restaurante</th>
                  <th className="px-4 py-2">Taxa</th>
                  <th className="px-4 py-2 text-right">Vendas no site</th>
                  <th className="px-4 py-2 text-right">Fora do Asaas</th>
                  <th className="px-4 py-2 text-right">Split</th>
                  <th className="px-4 py-2 text-right">Fatura</th>
                  <th className="px-4 py-2 text-right">Comissão</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {report.rows.map((r) => (
                  <tr key={r.tenantId} className="align-top">
                    <td className="px-4 py-3">
                      <div className="font-medium">{r.name}</div>
                      <div className="mt-1">
                        {r.asaasConnected ? <Badge tone="green">{r.paymentProvider === 'mercadopago' ? 'Mercado Pago' : 'Asaas'}{r.sandbox ? ' (sandbox)' : ''}</Badge> : <Badge tone="amber">Sem conta</Badge>}
                      </div>
                    </td>
                    <td className={`px-4 py-3 ${editing === r.tenantId ? 'max-md:basis-full!' : ''}`}>
                      {editing === r.tenantId ? (
                        <RateForm
                          initial={r}
                          saving={saving}
                          onSave={(rate) => void save(() => api(`/admin/commission/tenants/${r.tenantId}`, { method: 'PUT', body: rate }))}
                          onReset={() => void save(() => api(`/admin/commission/tenants/${r.tenantId}`, { method: 'PUT', body: { useDefault: true } }))}
                        />
                      ) : (
                        <>
                          {r.label}{' '}
                          {r.custom ? (
                            <Badge tone="amber">própria</Badge>
                          ) : r.planRate ? (
                            <span className="text-xs text-zinc-400">(plano {r.planRate})</span>
                          ) : (
                            <span className="text-xs text-zinc-400">(padrão)</span>
                          )}
                        </>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">{formatBRL(r.onlineCents)}<div className="text-xs text-zinc-500">{r.onlineCount} vendas</div></td>
                    <td className="px-4 py-3 text-right">{formatBRL(r.offlineCents)}<div className="text-xs text-zinc-500">{r.offlineCount} vendas</div></td>
                    <td className="px-4 py-3 text-right text-emerald-700">{formatBRL(r.splitCents)}</td>
                    <td className="px-4 py-3 text-right">{formatBRL(r.invoicedCents + r.toInvoiceCents)}{r.toInvoiceCents > 0 && <div className="text-xs text-zinc-500">a faturar</div>}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatBRL(r.commissionCents)}</td>
                    <td className="px-4 py-3 text-right">
                      <button className="btn-ghost" onClick={() => setEditing(editing === r.tenantId ? null : r.tenantId)}>
                        {editing === r.tenantId ? 'Fechar' : 'Editar taxa'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="font-semibold">
                <tr>
                  <td className="px-4 py-3" colSpan={2}>Total</td>
                  <td className="px-4 py-3 text-right">{formatBRL(report.totals.onlineCents)}</td>
                  <td className="px-4 py-3 text-right">{formatBRL(report.totals.offlineCents)}</td>
                  <td className="px-4 py-3 text-right">{formatBRL(report.totals.splitCents)}</td>
                  <td className="px-4 py-3 text-right">{formatBRL(report.totals.invoicedCents + report.totals.toInvoiceCents)}</td>
                  <td className="px-4 py-3 text-right">{formatBRL(report.totals.commissionCents)}</td>
                  <td />
                </tr>
              </tfoot>
            </CardTable>
          </div>
        )}
      </section>

      <MonthlyBilling />
    </div>
  );
}
