'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { DELIVERY_FAIL_LABELS, formatBRL, parseBRL, PAYMENT_METHOD_LABELS, type DeliveryFailReason, type OrderStatus, type PaymentMethod } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import { DeliveryMap } from './delivery-map';
import { MotoboyPanel } from './motoboy-panel';
import { CourierAppAccess, type AppAccess } from './courier-app-access';
import { CourierNotices } from './courier-notices';
import { CourierSettlements } from './courier-settlements';
import { CourierEditForm } from './courier-edit';
import { useCurrentTenant } from '../tenant-context';

interface DeliveryOrder {
  id: string;
  number: number;
  status: OrderStatus;
  customerName: string;
  addressStreet: string | null;
  addressNumber: string | null;
  addressComplement: string | null;
  deliveryZoneName: string | null;
  totalCents: number;
  paymentMethod: PaymentMethod;
  changeForCents: number | null;
  deliveredAt: string | null;
  deliveryCodeFails: number;
  deliveryIssue: DeliveryFailReason | null;
  createdAt: string;
  readyAt?: string | null;
  /** Pedido por telefone (lançado no PDV). */
  viaPhone?: boolean;
}
interface Batch {
  id: string;
  number: number;
  status: 'OUT' | 'DONE' | 'CANCELLED';
  createdAt: string;
  finishedAt: string | null;
  courier: { id: string; name: string };
  orders: DeliveryOrder[];
}
interface Courier {
  id: string;
  name: string;
  phone: string;
  feeCents: number;
  plate: string | null;
  vehicle: string | null;
  pixKey: string | null;
  notes: string | null;
  active: boolean;
  accessToken: string;
}
interface TipRow {
  id: string;
  amountCents: number;
  paidAt: string;
  paidOutAt: string | null;
  courier: { id: string; name: string };
  orderNumber: number;
  ratingDelivery: number | null;
}

const courierLink = (token: string) => `${window.location.origin}/entregador/${token}`;
const address = (o: DeliveryOrder) => `${o.addressStreet}, ${o.addressNumber}${o.addressComplement ? ` - ${o.addressComplement}` : ''} · ${o.deliveryZoneName}`;
const formatPhone = (p: string) => {
  const d = p.replace(/^55/, '');
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : p;
};

export default function EntregasPage() {
  const tenant = useCurrentTenant();
  const [chosen, setTab] = useState<'painel' | 'mapa' | 'motoboys' | 'acerto' | 'avisos' | 'gorjetas'>(() => {
    const aba = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('aba') : null;
    return aba === 'motoboys' || aba === 'acerto' ? aba : 'painel';
  });
  const [couriers, setCouriers] = useState<Courier[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canManage = tenant.role === null || tenant.role === 'OWNER' || tenant.role === 'MANAGER';
  // O acerto é só do dono e do gerente: pelo endereço direto, o funcionário cai no painel.
  const tab = chosen === 'acerto' && !canManage ? 'painel' : chosen;

  const loadCouriers = useCallback(() => api<Courier[]>('/entregas/couriers', { tenant: true }).then(setCouriers).catch((e) => setError(e.message)), []);
  useEffect(() => {
    void loadCouriers();
  }, [loadCouriers]);

  if (!tenant.activeModules.includes('entregas')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo Entregas não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-[var(--brand)] underline">Voltar ao início</Link>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Entregas</h1>
        <div className="flex flex-wrap gap-1 rounded-lg bg-zinc-100 p-1">
          {(['painel', 'mapa', 'motoboys', 'acerto', 'avisos', 'gorjetas'] as const).filter((t) => t !== 'acerto' || canManage).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`rounded-md px-3 py-1.5 text-sm ${tab === t ? 'bg-white font-medium shadow-sm' : 'text-zinc-600'}`}>
              {t === 'painel' ? 'Painel Motoboy' : t === 'mapa' ? 'Mapa' : t === 'motoboys' ? 'Motoboys' : t === 'acerto' ? 'Acerto' : t === 'avisos' ? 'Avisos' : 'Gorjetas'}
            </button>
          ))}
        </div>
      </div>
      <ErrorBox message={error} />
      {tab === 'mapa' ? (
        <DeliveryMap key={tenant.id} tenantId={tenant.id} canManage={canManage} />
      ) : tab === 'acerto' ? (
        <CourierSettlements key={tenant.id} hasPdv={tenant.activeModules.includes('pdv')} />
      ) : !couriers ? (
        <Spinner />
      ) : tab === 'painel' ? (
        <MotoboyPanel couriers={couriers} canManage={canManage} />
      ) : tab === 'motoboys' ? (
        <Couriers couriers={couriers} canManage={canManage} reload={loadCouriers} />
      ) : tab === 'avisos' ? (
        <CourierNotices couriers={couriers} canManage={canManage} />
      ) : (
        <Tips canManage={canManage} />
      )}
    </div>
  );
}

function Couriers({ couriers, canManage, reload }: { couriers: Courier[]; canManage: boolean; reload: () => Promise<unknown> }) {
  const [form, setForm] = useState({ name: '', phone: '', fee: '', plate: '' });
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  /** Motoboy com o formulário "Editar cadastro" aberto. */
  const [editing, setEditing] = useState<string | null>(null);
  const [access, setAccess] = useState<Map<string, AppAccess>>(new Map());
  const loadAccess = useCallback(
    () => (canManage ? api<AppAccess[]>('/entregas/couriers/app-access', { tenant: true }).then((rows) => setAccess(new Map(rows.map((r) => [r.courierId, r])))).catch(() => undefined) : Promise.resolve()),
    [canManage],
  );
  useEffect(() => { void loadAccess(); }, [loadAccess]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      {canManage && (
        <form
          className="card grid gap-3 sm:grid-cols-[1fr_12rem_8rem_9rem_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const feeCents = form.fee.trim() ? parseBRL(form.fee) : 0;
            if (feeCents === null) return setError('Valor por entrega inválido.');
            void act(async () => {
              await api('/entregas/couriers', { method: 'POST', tenant: true, body: { name: form.name, phone: form.phone, feeCents, plate: form.plate || undefined } });
              setForm({ name: '', phone: '', fee: '', plate: '' });
            });
          }}
        >
          <div>
            <label className="label" htmlFor="m-name">Nome do motoboy</label>
            <input id="m-name" className="input" required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="m-phone">Celular (WhatsApp)</label>
            <input id="m-phone" className="input" required type="tel" placeholder="(11) 99999-9999" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="m-plate">Placa da moto</label>
            <input id="m-plate" className="input uppercase" maxLength={8} placeholder="ABC1D23" value={form.plate} onChange={(e) => setForm({ ...form, plate: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="m-fee">Paga por entrega</label>
            <input id="m-fee" className="input" inputMode="decimal" placeholder="R$ 0,00" value={form.fee} onChange={(e) => setForm({ ...form, fee: e.target.value })} />
          </div>
          <button className="btn-primary">Cadastrar</button>
        </form>
      )}
      <ErrorBox message={error} />

      {couriers.length === 0 && <div className="card text-sm text-zinc-500">Nenhum motoboy cadastrado ainda.</div>}
      <div className="grid gap-3 md:grid-cols-2">
        {couriers.map((c) => {
          const link = courierLink(c.accessToken);
          const msg = `Olá ${c.name.split(' ')[0]}! Este é o seu link de entregas. Guarde nos favoritos do celular: ${link}`;
          return (
            <article key={c.id} className={`card space-y-3 ${c.active ? '' : 'opacity-60'}`}>
              <header className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold">{c.name}</div>
                  <div className="text-sm text-zinc-500">
                    {formatPhone(c.phone)} · {c.feeCents ? `${formatBRL(c.feeCents)} por entrega` : 'valor por entrega não informado'}
                  </div>
                  <div className="text-sm text-zinc-500">
                    Placa: <span className="font-mono text-zinc-800">{c.plate ?? 'não informada'}</span>
                    {c.vehicle ? ` · ${c.vehicle}` : ''}
                  </div>
                  {canManage && (c.pixKey || c.notes) && (
                    <div className="text-xs text-zinc-500">
                      {c.pixKey ? `Pix: ${c.pixKey}` : ''}
                      {c.pixKey && c.notes ? ' · ' : ''}
                      {c.notes ?? ''}
                    </div>
                  )}
                  {canManage && (
                    <button className="mt-1 text-xs font-medium text-[var(--brand)] underline" onClick={() => setEditing(editing === c.id ? null : c.id)}>
                      {editing === c.id ? 'Fechar edição' : 'Editar cadastro'}
                    </button>
                  )}
                </div>
                {canManage && (
                  <label className="flex items-center gap-2 text-xs text-zinc-500">
                    {c.active ? 'Ativo' : 'Inativo'}
                    <Toggle checked={c.active} onChange={(v) => void act(() => api(`/entregas/couriers/${c.id}`, { method: 'PATCH', tenant: true, body: { active: v } }))} />
                  </label>
                )}
              </header>
              {c.active && (
                <div className="flex flex-wrap gap-2 text-sm">
                  <a className="btn-ghost py-1.5" target="_blank" rel="noreferrer" href={`https://wa.me/${c.phone}?text=${encodeURIComponent(msg)}`}>
                    Enviar link no WhatsApp
                  </a>
                  <button
                    className="btn-ghost py-1.5"
                    onClick={() =>
                      void navigator.clipboard.writeText(link).then(
                        () => setCopied(c.id),
                        () => window.prompt('Copie o link do motoboy:', link),
                      )
                    }
                  >
                    {copied === c.id ? 'Link copiado!' : 'Copiar link'}
                  </button>
                  {canManage && (
                    <button
                      className="btn-ghost py-1.5 text-zinc-500"
                      title="Use se o celular foi perdido ou o motoboy saiu"
                      onClick={() => {
                        if (window.confirm(`Gerar um link novo para ${c.name}? O link antigo para de funcionar.`)) {
                          void act(() => api(`/entregas/couriers/${c.id}/new-link`, { method: 'POST', tenant: true }));
                        }
                      }}
                    >
                      Gerar novo link
                    </button>
                  )}
                </div>
              )}
              {canManage && editing === c.id && (
                <CourierEditForm
                  courier={c}
                  onSaved={async () => {
                    setEditing(null);
                    await reload();
                  }}
                />
              )}
              {canManage && <CourierAppAccess courier={c} access={access.get(c.id)} onChange={loadAccess} />}
            </article>
          );
        })}
      </div>
    </div>
  );
}

/** Gorjetas que os clientes deram: o restaurante recebe e repassa ao motoboy como prêmio. */
function Tips({ canManage }: { canManage: boolean }) {
  const [tips, setTips] = useState<TipRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<TipRow[]>('/entregas/tips', { tenant: true }).then(setTips).catch((e) => setError(e.message)), []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!tips) return error ? <ErrorBox message={error} /> : <Spinner />;

  const byCourier = new Map<string, { name: string; pending: TipRow[]; paid: TipRow[] }>();
  for (const t of tips) {
    const g = byCourier.get(t.courier.id) ?? { name: t.courier.name, pending: [], paid: [] };
    (t.paidOutAt ? g.paid : g.pending).push(t);
    byCourier.set(t.courier.id, g);
  }
  const sum = (l: TipRow[]) => l.reduce((s, t) => s + t.amountCents, 0);

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-600">
        O cliente dá a gorjeta pelo PIX na página do pedido. O dinheiro entra no caixa do restaurante; aqui você marca quando repassou ao motoboy.
        Gorjeta não é receita do restaurante: na Gestão ela entra como valor a repassar.
      </p>
      <ErrorBox message={error} />
      {byCourier.size === 0 && <div className="card text-sm text-zinc-500">Nenhuma gorjeta nos últimos 30 dias.</div>}
      <div className="grid gap-3 md:grid-cols-2">
        {[...byCourier.entries()].map(([id, g]) => (
          <article key={id} className="card space-y-2">
            <header className="flex items-center justify-between gap-2">
              <b>🛵 {g.name}</b>
              <span className="text-sm text-zinc-500">{g.pending.length + g.paid.length} gorjeta(s)</span>
            </header>
            <p className="text-sm">
              A repassar: <b className="text-lg text-emerald-700">{formatBRL(sum(g.pending))}</b>
              {g.paid.length > 0 && <span className="text-zinc-500"> · já repassado: {formatBRL(sum(g.paid))}</span>}
            </p>
            <ul className="text-xs text-zinc-600">
              {[...g.pending, ...g.paid].map((t) => (
                <li key={t.id}>
                  Pedido #{t.orderNumber} · {formatBRL(t.amountCents)} · {new Date(t.paidAt).toLocaleDateString('pt-BR')}
                  {t.ratingDelivery ? ` · ${'★'.repeat(t.ratingDelivery)}` : ''}
                  {t.paidOutAt ? ' · repassada' : ''}
                </li>
              ))}
            </ul>
            {canManage && g.pending.length > 0 && (
              <button
                className="btn-primary w-full"
                onClick={() => {
                  if (!window.confirm(`Confirmar que ${g.name} recebeu ${formatBRL(sum(g.pending))} em gorjetas?`)) return;
                  api(`/entregas/couriers/${id}/tips/pay-out`, { method: 'POST', tenant: true })
                    .then(load)
                    .catch((e) => setError(e.message));
                }}
              >
                Marcar {formatBRL(sum(g.pending))} como repassado
              </button>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
