'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { bpsLabel, CONVERSION_DAYS } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';

interface Panel {
  rules: { contactHours: number | null; waitMaxDays: number; minDecided: number; maxOpen: number };
  ranking: { id: string; name: string; won: number; lost: number; expired: number; open: number; conversionBps: number | null; qualifies: boolean; full: boolean }[];
  expired: { id: string; restaurantName: string; seller: string; deadline: string }[];
  transfers: { id: string; at: string; auto: boolean; leadId: string; restaurantName: string; from: string | null; to: string | null; note: string | null }[];
}

const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Prazo do lead "Em contato", repasse automático e últimas trocas de carteira. */
export function LeadRulesCard() {
  const [data, setData] = useState<Panel | null>(null);
  const [form, setForm] = useState({ on: false, time: '3', unit: 'days' as 'days' | 'hours', wait: '7', min: '5', max: '20' });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((p: Panel) => {
    setData(p);
    const h = p.rules.contactHours;
    const days = !!h && h % 24 === 0;
    setForm((f) => ({
      on: !!h, time: h ? String(days ? h / 24 : h) : f.time, unit: h ? (days ? 'days' : 'hours') : f.unit,
      wait: String(p.rules.waitMaxDays), min: String(p.rules.minDecided), max: String(p.rules.maxOpen),
    }));
  }, []);

  useEffect(() => {
    void api<Panel>('/admin/sales/lead-rules').then(apply).catch((e: Error) => setError(e.message));
  }, [apply]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const time = Number(form.time);
    if (form.on && (!Number.isInteger(time) || time < 1)) return setError('Informe o prazo em número inteiro, a partir de 1.');
    const body = { contactHours: form.on ? time * (form.unit === 'days' ? 24 : 1) : null, waitMaxDays: Number(form.wait), minDecided: Number(form.min), maxOpen: Number(form.max) };
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      const { expired } = await api<{ expired: number }>('/admin/sales/lead-rules/preview', { method: 'POST', body });
      if (expired && !window.confirm(`Com esta regra, ${expired === 1 ? '1 lead já está vencido e será repassado' : `${expired} leads já estão vencidos e serão repassados`} em até 5 minutos. Salvar mesmo assim?`)) return;
      const turnedOn = form.on && !data?.rules.contactHours;
      apply(await api<Panel>('/admin/sales/lead-rules', { method: 'PUT', body }));
      setMsg(turnedOn ? 'Repasse ligado. Os leads que já estavam em contato começam a contar agora.' : 'Regra salva.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  if (!data) return <section className="card">{error ? <ErrorBox message={error} /> : <Spinner />}</section>;

  return (
    <section className="card space-y-4">
      <form onSubmit={save} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Prazo dos leads e repasse automático</h2>
            <p className="text-sm text-zinc-500">O lead fica na carteira de quem cadastrou. Se passar do prazo em &quot;Em contato&quot;, vai sozinho para o vendedor de maior conversão.</p>
          </div>
          <span className="flex items-center gap-2 text-sm">{form.on ? 'Ligado' : 'Desligado'} <Toggle checked={form.on} onChange={(on) => setForm({ ...form, on })} /></span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <span className="label">Prazo em &quot;Em contato&quot;</span>
            <div className="flex gap-2">
              <input className="input" type="number" min={1} aria-label="Prazo" disabled={!form.on} value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
              <select className="input" aria-label="Unidade do prazo" disabled={!form.on} value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value as 'days' | 'hours' })}>
                <option value="days">dias</option>
                <option value="hours">horas</option>
              </select>
            </div>
          </div>
          <label>
            <span className="label">Espera a mais se o decisor pediu tempo (dias)</span>
            <input className="input" type="number" min={0} max={180} required value={form.wait} onChange={(e) => setForm({ ...form, wait: e.target.value })} />
            <span className="mt-1 block text-xs text-zinc-500">Vale também para reunião marcada. 0 = não espera.</span>
          </label>
          <label>
            <span className="label">Mínimo de leads decididos</span>
            <input className="input" type="number" min={1} required value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value })} />
            <span className="mt-1 block text-xs text-zinc-500">Com menos que isso, o vendedor fica no fim da fila.</span>
          </label>
          <label>
            <span className="label">Máximo &quot;Em contato&quot; por vendedor</span>
            <input className="input" type="number" min={0} required value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} />
            <span className="mt-1 block text-xs text-zinc-500">Cheio, o lead vai para o próximo. 0 = sem limite.</span>
          </label>
        </div>
        <ErrorBox message={error} />
        {msg && <p className="text-sm text-emerald-700">{msg}</p>}
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar prazo'}</button>
      </form>

      {data.expired.length > 0 && (
        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <b>Prazo vencido, ainda com o mesmo vendedor.</b> Serão repassados em até 5 minutos. Se continuarem aqui, não há outro vendedor disponível: transfira pelo lead.
          <ul className="mt-1">
            {data.expired.map((l) => <li key={l.id}><Link className="underline" href={`/vendas?aba=leads&lead=${l.id}`}>{l.restaurantName}</Link> · {l.seller} · venceu {when(l.deadline)}</li>)}
          </ul>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="overflow-x-auto">
          <h3 className="mb-1 text-sm font-semibold">Quem recebe primeiro</h3>
          <CardTable className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr><th className="py-1">Vendedor</th><th className="text-right">Conversão</th><th className="text-right">Ganhos</th><th className="text-right">Perdidos</th><th className="text-right">Vencidos</th><th className="text-right">Em contato</th></tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {data.ranking.map((s, i) => (
                <tr key={s.id}>
                  <td className="py-1.5">{i + 1}. {s.name} {!s.qualifies && <Badge>pouco histórico</Badge>} {s.full && <Badge tone="amber">cheio</Badge>}</td>
                  <td className="text-right font-medium">{s.conversionBps === null ? 'sem dados' : bpsLabel(s.conversionBps)}</td>
                  <td className="text-right">{s.won}</td><td className="text-right">{s.lost}</td><td className="text-right">{s.expired}</td><td className="text-right">{s.open}</td>
                </tr>
              ))}
              {data.ranking.length === 0 && <tr><td colSpan={6} className="py-2 text-zinc-500">Nenhum vendedor ativo.</td></tr>}
            </tbody>
          </CardTable>
          <p className="mt-1 text-xs text-zinc-500">Conversão dos últimos {CONVERSION_DAYS} dias: ganhos ÷ (ganhos + perdidos + vencidos por prazo).</p>
        </div>
        <div>
          <h3 className="mb-1 text-sm font-semibold">Últimas trocas de carteira</h3>
          {data.transfers.length === 0 ? <p className="text-sm text-zinc-500">Nenhuma troca ainda.</p> : (
            <ul className="max-h-72 divide-y divide-zinc-100 overflow-y-auto text-sm">
              {data.transfers.map((t) => (
                <li key={t.id} className="py-1.5">
                  <Link className="underline" href={`/vendas?aba=leads&lead=${t.leadId}`}>{t.restaurantName}</Link>: {t.from ?? '?'} para <b>{t.to ?? '?'}</b> <Badge tone={t.auto ? 'amber' : 'zinc'}>{t.auto ? 'prazo vencido' : 'pelo admin'}</Badge>
                  <span className="block text-xs text-zinc-500">{when(t.at)}{t.note ? ` · ${t.note}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
