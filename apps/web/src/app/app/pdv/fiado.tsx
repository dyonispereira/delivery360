'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatBRL, parseBRL, type FiadoCustomerDetail, type FiadoCustomerRow } from '@delivery360/shared';
import { Badge, ErrorBox, Reveal, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { newRequestKey } from '@/lib/request-key';
import { storeTz } from '@/lib/timezone';

const dayBR = (d: string) => d.split('-').reverse().join('/');
const KEYS = [
  { key: 'CASH', label: 'Dinheiro' },
  { key: 'PIX', label: 'Pix' },
  { key: 'DEBIT', label: 'Débito' },
  { key: 'CREDIT', label: 'Crédito' },
] as const;

/**
 * Fiado: quem está devendo, quanto já venceu e o extrato de cada cliente.
 * Receber aqui abate a dívida que vence antes; com o caixa aberto, o dinheiro entra na gaveta dele.
 */
export function FiadoPanel({ canManage, cashOpen, onChange }: { canManage: boolean; cashOpen: boolean; onChange: () => void }) {
  const [rows, setRows] = useState<FiadoCustomerRow[] | null>(null);
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await api<FiadoCustomerRow[]>(`/cardapio/pdv/fiado${all ? '?todos=1' : ''}`, { tenant: true }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [all]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!rows) return error ? <ErrorBox message={error} /> : <Spinner />;
  const q = search.trim().toLowerCase();
  const shown = rows.filter((r) => !q || r.name.toLowerCase().includes(q) || r.phone.includes(q.replace(/\D/g, '') || '§'));
  const totalOpen = rows.reduce((s, r) => s + r.openCents, 0);
  const totalOverdue = rows.reduce((s, r) => s + r.overdueCents, 0);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="card space-y-3">
        <div className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-xl bg-zinc-50 p-3">
            <p className="text-zinc-500">Em aberto</p>
            <p className="text-xl font-bold">{formatBRL(totalOpen)}</p>
          </div>
          <div className={`rounded-xl p-3 ${totalOverdue > 0 ? 'bg-red-50' : 'bg-zinc-50'}`}>
            <p className="text-zinc-500">Vencido</p>
            <p className={`text-xl font-bold ${totalOverdue > 0 ? 'text-red-700' : ''}`}>{formatBRL(totalOverdue)}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 max-md:flex-wrap">
          <input className="input flex-1 max-md:basis-full" placeholder="Buscar por nome ou telefone" value={search} onChange={(e) => setSearch(e.target.value)} />
          <label className="flex items-center gap-1 text-xs text-zinc-600">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            Mostrar quitados
          </label>
        </div>
        <ErrorBox message={error} />
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-zinc-500">
            {rows.length ? 'Ninguém com esse nome ou telefone.' : 'Ninguém devendo. Para vender fiado, escolha "Fiado" no pagamento da venda.'}
          </p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {shown.map((r) => (
              <li key={r.customerId}>
                <button
                  type="button"
                  onClick={() => setSelected(r.customerId)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-zinc-50 ${selected === r.customerId ? 'bg-orange-50' : ''}`}
                >
                  <span>
                    <b>{r.name}</b>
                    <span className="block text-xs text-zinc-500">
                      {r.phone}
                      {r.nextDue ? ` · vence ${dayBR(r.nextDue)}` : ''}
                    </span>
                  </span>
                  <span className="text-right">
                    <b>{formatBRL(r.openCents)}</b>
                    {r.overdueCents > 0 && (
                      <span className="block">
                        <Badge tone="red">{formatBRL(r.overdueCents)} vencido</Badge>
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {selected ? (
        <Reveal key={selected}><FiadoDetail
          customerId={selected}
          canManage={canManage}
          cashOpen={cashOpen}
          onChange={() => {
            void load();
            onChange();
          }}
        /></Reveal>
      ) : (
        <div className="card flex items-center justify-center text-sm text-zinc-500">Toque num cliente para ver o extrato e receber.</div>
      )}
    </div>
  );
}

function FiadoDetail({ customerId, canManage, cashOpen, onChange }: { customerId: string; canManage: boolean; cashOpen: boolean; onChange: () => void }) {
  const [d, setD] = useState<FiadoCustomerDetail | null>(null);
  const [amount, setAmount] = useState('');
  const [key, setKey] = useState<(typeof KEYS)[number]['key']>('CASH');
  const [note, setNote] = useState('');
  const [limit, setLimit] = useState('');
  const [saving, setSaving] = useState(false);
  const [requestKey, setRequestKey] = useState(newRequestKey);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    api<FiadoCustomerDetail>(`/cardapio/pdv/fiado/${customerId}`, { tenant: true })
      .then((r) => {
        setD(r);
        setLimit(r.creditLimitCents != null ? (r.creditLimitCents / 100).toFixed(2).replace('.', ',') : '');
      })
      .catch((e) => setError((e as Error).message));
  }, [customerId]);

  if (!d) return error ? <ErrorBox message={error} /> : <Spinner />;
  const cents = parseBRL(amount) ?? 0;

  async function receive() {
    setError(null);
    setDone(null);
    if (cents <= 0) return setError('Informe o valor recebido.');
    setSaving(true);
    try {
      const r = await api<{ detail: FiadoCustomerDetail }>(`/cardapio/pdv/fiado/${customerId}/pagamentos`, {
        method: 'POST',
        tenant: true,
        body: { amountCents: cents, key, note: note.trim() || undefined, requestKey },
      });
      setD(r.detail);
      setDone(`Recebido ${formatBRL(cents)}. ${r.detail.openCents > 0 ? `Ainda deve ${formatBRL(r.detail.openCents)}.` : 'Fiado quitado!'}`);
      setAmount('');
      setNote('');
      setRequestKey(newRequestKey());
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function saveLimit() {
    setError(null);
    const v = limit.trim() ? parseBRL(limit) : null;
    if (limit.trim() && v == null) return setError('Limite inválido.');
    setSaving(true);
    try {
      const r = await api<{ creditLimitCents: number | null }>(`/cardapio/pdv/fiado/${customerId}/limite`, { method: 'PUT', tenant: true, body: { creditLimitCents: v } });
      setD({ ...d!, creditLimitCents: r.creditLimitCents });
      setDone(r.creditLimitCents == null ? 'Sem limite para este cliente.' : `Limite salvo: ${formatBRL(r.creditLimitCents)}.`);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{d.name}</h2>
          <p className="text-sm text-zinc-500">{d.phone}</p>
        </div>
        <div className="md:text-right">
          <p className="text-xs text-zinc-500">Deve</p>
          <p className="text-2xl font-bold">{formatBRL(d.openCents)}</p>
          {d.overdueCents > 0 && <Badge tone="red">{formatBRL(d.overdueCents)} vencido</Badge>}
        </div>
      </div>

      {d.openCents > 0 && (
        <div className="space-y-2 rounded-xl bg-emerald-50 p-3 text-sm">
          <p className="font-semibold">Receber pagamento</p>
          {!cashOpen && <p className="text-xs text-amber-800">Caixa fechado: o recebimento entra no financeiro, mas não na gaveta de nenhum caixa.</p>}
          <div className="flex flex-wrap gap-2">
            <input className="input w-32" inputMode="decimal" placeholder="0,00" aria-label="Valor recebido" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <button type="button" className="btn-ghost px-3 text-sm" onClick={() => setAmount((d.openCents / 100).toFixed(2).replace('.', ','))}>
              Tudo ({formatBRL(d.openCents)})
            </button>
          </div>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Forma de pagamento">
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                role="radio"
                aria-checked={key === k.key}
                onClick={() => setKey(k.key)}
                className={`rounded-xl border px-3 py-1.5 ${key === k.key ? 'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900' : 'border-zinc-200 bg-white'}`}
              >
                {k.label}
              </button>
            ))}
          </div>
          <input className="input" placeholder="Observação (opcional)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          <button type="button" className="btn-primary w-full" disabled={saving || cents <= 0} onClick={() => void receive()}>
            {saving ? 'Salvando...' : `Receber ${cents > 0 ? formatBRL(cents) : ''}`}
          </button>
          <p className="text-xs text-zinc-500">Abate primeiro a compra que vence antes.</p>
        </div>
      )}
      {done && <p className="rounded-lg bg-emerald-100 px-3 py-2 text-sm text-emerald-900">{done}</p>}
      <ErrorBox message={error} />

      <div>
        <p className="mb-1 text-sm font-semibold">Compras fiado</p>
        <ul className="divide-y divide-zinc-100 text-sm">
          {d.charges.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 py-1.5">
              <span>
                Pedido #{c.orderNumber} · {new Date(c.createdAt).toLocaleDateString('pt-BR', { timeZone: storeTz() })}
                <span className="block text-xs text-zinc-500">
                  Vence {dayBR(c.dueDate)}
                  {c.paidCents > 0 && c.status === 'OPEN' ? ` · pagou ${formatBRL(c.paidCents)}` : ''}
                </span>
              </span>
              <span className="text-right">
                {formatBRL(c.status === 'OPEN' ? c.amountCents - c.paidCents : c.amountCents)}
                <span className="block">
                  {c.status === 'PAID' ? <Badge tone="green">Pago</Badge> : c.status === 'CANCELLED' ? <Badge>Cancelado</Badge> : c.overdue ? <Badge tone="red">Vencido</Badge> : <Badge tone="amber">Em aberto</Badge>}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      {d.payments.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-semibold">Pagamentos</p>
          <ul className="divide-y divide-zinc-100 text-sm">
            {d.payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                <span>
                  {new Date(p.createdAt).toLocaleString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {p.methodLabel}
                  <span className="block text-xs text-zinc-500">
                    {p.orders.map((o) => `#${o.orderNumber} ${formatBRL(o.amountCents)}`).join(' · ')}
                    {p.userName ? ` · ${p.userName}` : ''}
                    {p.note ? ` · ${p.note}` : ''}
                  </span>
                </span>
                <b className="text-emerald-700">{formatBRL(p.amountCents)}</b>
              </li>
            ))}
          </ul>
        </div>
      )}

      {canManage && (
        <div className="flex flex-wrap items-end gap-2 border-t border-zinc-100 pt-3 text-sm">
          <label className="block">
            <span className="label">Limite do fiado (R$)</span>
            <input className="input w-36" inputMode="decimal" placeholder="Sem limite" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <button type="button" className="btn-ghost px-3 py-2" disabled={saving} onClick={() => void saveLimit()}>
            Salvar limite
          </button>
        </div>
      )}
    </div>
  );
}
