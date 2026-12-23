'use client';

import { Icon } from '@/components/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CHANNEL_LABELS, DELIVERY_FAIL_LABELS, formatBRL, PAYMENT_METHOD_LABELS, type DeliveryFailReason, type OrderStatus, type PaymentMethod, type SalesChannel } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';
import { DeliveryCalls } from './delivery-calls';

export interface PanelCourier {
  id: string;
  name: string;
  active: boolean;
}

interface PanelOrder {
  id: string;
  number: number;
  status: OrderStatus;
  customerName: string;
  addressStreet: string | null;
  addressNumber: string | null;
  addressComplement: string | null;
  addressReference: string | null;
  deliveryZoneName: string | null;
  totalCents: number;
  paymentMethod: PaymentMethod;
  changeForCents: number | null;
  notes: string | null;
  deliveredAt: string | null;
  deliveryCodeFails: number;
  deliveryIssue: DeliveryFailReason | null;
  channel: SalesChannel;
  externalCode: string | null;
  viaPhone: boolean;
  createdAt: string;
  pickedUpAt: string | null;
  readyAt: string | null;
  stageSince: string;
  trackingCode: string;
  items: { name: string; quantity: number; notes: string | null; options: { name: string }[] }[];
  production: { total: number; ready: number } | null;
}
interface PanelBatch {
  id: string;
  number: number;
  status: 'ASSIGNED' | 'OUT' | 'DONE' | 'CANCELLED';
  createdAt: string;
  pickedUpAt: string | null;
  finishedAt: string | null;
  courier: { id: string; name: string };
  orders: PanelOrder[];
}
interface Overview {
  serverTime: string;
  queue: PanelOrder[];
  batches: PanelBatch[];
  /** WhatsApp da loja: sem ele o cliente não recebe o status e o motoboy não recebe o link. */
  whatsapp?: { available: boolean; connected: boolean; notifyEnabled: boolean };
}
type CourierNotice = 'SENT' | 'NO_PHONE' | 'NO_WHATSAPP' | 'FAILED';

/** O que o painel mostra depois de atribuir, conforme o link saiu ou não para o motoboy. */
function noticeText(name: string, n: CourierNotice): { ok: boolean; text: string } {
  if (n === 'SENT') return { ok: true, text: `Link das entregas enviado para o WhatsApp de ${name}.` };
  if (n === 'NO_PHONE') return { ok: false, text: `Pedido atribuído, mas o celular de ${name} não parece um WhatsApp válido. Corrija o cadastro ou mande o link manualmente (aba Motoboys › Copiar link).` };
  if (n === 'NO_WHATSAPP') return { ok: false, text: `Pedido atribuído, mas o WhatsApp da loja está desconectado: o link não foi para ${name}. Conecte o WhatsApp ou mande o link manualmente.` };
  return { ok: false, text: `Pedido atribuído, mas o link não saiu para ${name}. Mande o link manualmente (aba Motoboys › Copiar link).` };
}

const hhmm = (d: string) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' });
const address = (o: PanelOrder) =>
  [[o.addressStreet, o.addressNumber].filter(Boolean).join(', '), o.addressComplement, o.deliveryZoneName].filter(Boolean).join(' · ') || 'Endereço não informado';
const minutes = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
};

/** Etapa do pedido de entrega como a operação e o cliente veem. */
function stage(o: PanelOrder): { label: string; tone: 'zinc' | 'green' | 'amber' | 'red' } {
  if (o.status === 'COMPLETED') return { label: 'Entregue', tone: 'green' };
  if (o.status === 'OUT_FOR_DELIVERY') return { label: 'A caminho', tone: 'green' };
  if (o.deliveryIssue) return { label: 'Devolução', tone: 'red' };
  if (o.status === 'READY') return { label: 'Pronto · aguardando motoboy', tone: 'amber' };
  return { label: 'Em preparo', tone: 'zinc' };
}

/**
 * Painel Motoboy: acompanha os pedidos de entrega da loja da cozinha até a porta do cliente.
 * Atribuir o motoboy NÃO põe o pedido a caminho: isso só acontece quando ele confirma a retirada no app.
 * Atualiza sozinho (a cada 5 s, ao voltar para a aba e ao reconectar) e avisa quando perde a conexão.
 */
export function MotoboyPanel({ couriers, canManage }: { couriers: PanelCourier[]; canManage: boolean }) {
  const [data, setData] = useState<Overview | null>(null);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [online, setOnline] = useState(true);
  const [lastOk, setLastOk] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [courierId, setCourierId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [callsKey, setCallsKey] = useState(0);
  const loading = useRef(false);
  const active = couriers.filter((c) => c.active);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const d = await api<Overview>('/entregas/overview', { tenant: true });
      setOffset(new Date(d.serverTime).getTime() - Date.now());
      setData(d);
      setOnline(true);
      setLastOk(Date.now());
      setSelected((cur) => new Set([...cur].filter((id) => d.queue.some((o) => o.id === id))));
    } catch {
      setOnline(false);
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => {
      if (!document.hidden) void load();
    }, 5_000);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const resume = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [load]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      await load();
    }
  }

  if (!data) return online ? <Spinner /> : <ErrorBox message="Sem conexão com o servidor. Tentando de novo..." />;

  const inStage = (o: PanelOrder) => minutes(now + offset - new Date(o.stageSince).getTime());
  const open = data.batches.filter((b) => b.status === 'ASSIGNED' || b.status === 'OUT');
  // Atribuídos e ainda no restaurante (em preparo ou prontos), por motoboy.
  const waiting = open
    .map((b) => ({ batch: b, orders: b.orders.filter((o) => !o.pickedUpAt && (o.status === 'IN_PREPARATION' || o.status === 'READY' || o.status === 'PAID')) }))
    .filter((g) => g.orders.length);
  const onTheWay = open
    .map((b) => ({ batch: b, orders: b.orders.filter((o) => o.status === 'OUT_FOR_DELIVERY') }))
    .filter((g) => g.orders.length);
  const delivered = data.batches
    .flatMap((b) => b.orders.filter((o) => o.status === 'COMPLETED').map((o) => ({ ...o, courierName: b.courier.name })))
    .sort((a, b) => (b.deliveredAt ?? '').localeCompare(a.deliveredAt ?? ''))
    .slice(0, 15);
  const load2 = (id: string) => open.filter((b) => b.courier.id === id).reduce((t, b) => t + b.orders.filter((o) => o.status !== 'COMPLETED' && o.status !== 'CANCELLED').length, 0);
  const trackingLink = (o: PanelOrder) => `${window.location.origin}/pedido/${o.trackingCode}`;

  const card = (o: PanelOrder, extra?: React.ReactNode, selectable = false) => {
    const st = stage(o);
    return (
      <li key={o.id} className="comanda p-3 text-sm" data-order={o.number}>
        <div className="flex items-start gap-2">
          {selectable && (
            <input
              type="checkbox"
              aria-label={`Selecionar pedido #${o.number}`}
              className="mt-1 h-4 w-4 accent-[var(--brand)]"
              checked={selected.has(o.id)}
              onChange={(e) => {
                const n = new Set(selected);
                if (e.target.checked) n.add(o.id);
                else n.delete(o.id);
                setSelected(n);
              }}
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <b className="num text-2xl leading-none">{o.number}</b>
              <span className="truncate">{o.customerName}</span>
              {o.viaPhone && <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs font-semibold text-sky-800">Telefone</span>}
              {o.channel !== 'LOJA' && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs font-semibold">{CHANNEL_LABELS[o.channel]}{o.externalCode ? ` ${o.externalCode}` : ''}</span>}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
              <Badge tone={st.tone}>{st.label}</Badge>
              <span className="inline-flex items-center gap-1" title="Tempo na etapa"><Icon name="clock" className="h-3.5 w-3.5" /> {inStage(o)}</span>
              {o.production && o.status !== 'OUT_FOR_DELIVERY' && o.status !== 'COMPLETED' && (
                <span>Produção: {o.production.ready}/{o.production.total} prontas</span>
              )}
              {o.pickedUpAt && <span>Saiu às {hhmm(o.pickedUpAt)}</span>}
              {o.deliveredAt && <span>Entregue às {hhmm(o.deliveredAt)}</span>}
            </div>
            {o.status !== 'COMPLETED' && (
              <ul className="mt-1.5 text-xs text-zinc-700">
                {o.items.map((i, k) => (
                  <li key={k}>
                    <b>{i.quantity}×</b> {i.name}
                    {i.options.length > 0 && <span className="text-zinc-500"> ({i.options.map((x) => x.name).join(', ')})</span>}
                  </li>
                ))}
              </ul>
            )}
            {o.status !== 'COMPLETED' && (
              <div className="mt-1.5 text-xs text-zinc-500">
                {address(o)}
                {o.addressReference && <span className="block">Ref.: {o.addressReference}</span>}
                <span className="block">
                  {formatBRL(o.totalCents)}, {PAYMENT_METHOD_LABELS[o.paymentMethod]}
                  {o.changeForCents ? `, troco para ${formatBRL(o.changeForCents)}` : ''}
                </span>
              </div>
            )}
            {o.deliveryIssue && <p className="mt-1 text-xs font-medium text-red-700">Voltou: {DELIVERY_FAIL_LABELS[o.deliveryIssue]}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
              {extra}
              {o.status !== 'COMPLETED' && (
                <button
                  className="text-zinc-500 underline"
                  onClick={() =>
                    void navigator.clipboard.writeText(trackingLink(o)).then(
                      () => {
                        setCopied(o.id);
                        setTimeout(() => setCopied(null), 2000);
                      },
                      () => window.prompt('Copie o link de rastreio:', trackingLink(o)),
                    )
                  }
                >
                  {copied === o.id ? 'Link copiado!' : 'Copiar link de rastreio'}
                </button>
              )}
            </div>
          </div>
        </div>
      </li>
    );
  };

  const column = (title: string, count: number, hint: string, body: React.ReactNode) => (
    <section className="flex min-w-0 flex-col gap-2 rounded-2xl bg-zinc-200/45 p-2">
      <header>
        <h2 className="font-semibold">
          {title} <span className="num ml-1 text-lg">{count}</span>
        </h2>
        <p className="text-xs text-zinc-600">{hint}</p>
      </header>
      {body}
    </section>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold ${online ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
          <span className={`h-2 w-2 rounded-full ${online ? 'animate-pulse bg-emerald-500' : 'bg-red-500'}`} />
          {online ? 'Ao vivo' : 'Sem conexão: tentando de novo'}
        </span>
        {lastOk && <span className="text-zinc-500">Atualizado às {new Date(lastOk).toLocaleTimeString('pt-BR', { timeZone: storeTz() })}</span>}
      </div>
      {!online && <ErrorBox message="Sem conexão com o servidor. Os dados podem estar desatualizados; nada é confirmado até o servidor responder." />}
      <ErrorBox message={error} />
      {data.whatsapp && (!data.whatsapp.connected || !data.whatsapp.notifyEnabled) && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
          <b>WhatsApp da loja {data.whatsapp.connected ? 'com os avisos desligados' : 'desconectado'}.</b> Os clientes não estão recebendo o status da entrega e os
          motoboys não recebem o link. {data.whatsapp.connected ? 'Religue os avisos' : 'Leia o QR Code de novo'} em <b>Loja online › Dados da loja</b>.
        </div>
      )}
      {notice && (
        <p className={`rounded-xl p-3 text-sm ${notice.ok ? 'bg-emerald-50 text-emerald-800' : 'border border-amber-300 bg-amber-50 text-amber-900'}`} role="status">
          {notice.text}
        </p>
      )}

      <DeliveryCalls refreshKey={callsKey} onChange={() => void load()} />

      <div className="grid gap-3 xl:grid-cols-4 md:grid-cols-2">
        {column(
          'Sem motoboy',
          data.queue.length,
          'Marque os pedidos e escolha quem leva.',
          <>
            {data.queue.length === 0 && <p className="py-4 text-center text-sm text-zinc-600">Nenhum pedido esperando motoboy.</p>}
            <ul className="space-y-2">
              {data.queue.map((o) =>
                card(
                  o,
                  o.deliveryIssue && canManage ? (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-zinc-700">Devolução: o que fazer com o produto?</p>
                      <p className="text-xs text-zinc-500">Novo despacho: selecione e atribua a um motoboy.</p>
                      <div className="flex flex-wrap gap-2">
                        {(['PERDA', 'USO_CONSUMO'] as const).map((kind) => (
                          <button
                            key={kind}
                            className="rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium"
                            disabled={busy}
                            onClick={() => {
                              const label = kind === 'PERDA' ? 'Perda' : 'Uso e consumo';
                              const note = window.prompt(`${label}: o pedido #${o.number} será cancelado e os itens da ficha técnica saem do estoque como ${label.toLowerCase()}. Observação (opcional):`, '');
                              if (note !== null) void act(() => api(`/cardapio/orders/${o.id}/return-treatment`, { method: 'POST', tenant: true, body: { kind, note: note || undefined } }));
                            }}
                          >
                            {kind === 'PERDA' ? 'Perda' : 'Uso e consumo'}
                          </button>
                        ))}
                        <button
                          className="px-1 text-xs font-medium text-red-600 underline"
                          disabled={busy}
                          onClick={() => {
                            const note = window.prompt(`Cancelar o pedido #${o.number} sem baixa no estoque? Informe o motivo:`, DELIVERY_FAIL_LABELS[o.deliveryIssue!]);
                            if (note !== null) void act(() => api(`/cardapio/orders/${o.id}/status`, { method: 'PATCH', tenant: true, body: { status: 'CANCELLED', note: note || undefined } }));
                          }}
                        >
                          Só cancelar
                        </button>
                      </div>
                    </div>
                  ) : null,
                  true,
                ),
              )}
            </ul>
            {data.queue.length > 0 && (
              <div className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 space-y-2 shadow-lift md:bottom-0 md:shadow-none rounded-lg border border-zinc-300 bg-white p-2">
                <select className="input" value={courierId} onChange={(e) => setCourierId(e.target.value)} aria-label="Motoboy">
                  <option value="">{active.length ? 'Escolha o motoboy' : 'Cadastre um motoboy primeiro'}</option>
                  {active.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {load2(c.id) ? `${load2(c.id)} pedido(s) com ele` : 'livre'}
                    </option>
                  ))}
                </select>
                <button
                  className="btn-primary w-full"
                  disabled={busy || !courierId || selected.size === 0}
                  onClick={() =>
                    act(async () => {
                      const r = await api<{ courierNotice?: CourierNotice }>('/entregas/batches', { method: 'POST', tenant: true, body: { courierId, orderIds: [...selected] } });
                      setSelected(new Set());
                      if (r.courierNotice) setNotice(noticeText(active.find((c) => c.id === courierId)?.name ?? 'o motoboy', r.courierNotice));
                    })
                  }
                >
                  {busy ? 'Atribuindo...' : `Atribuir ${selected.size || ''} pedido${selected.size === 1 ? '' : 's'}`}
                </button>
                <button
                  className="btn-ghost w-full"
                  disabled={busy || selected.size === 0}
                  title="Oferece a corrida pelo app, do motoboy disponível mais perto para o mais longe. O primeiro que aceitar fica com ela."
                  onClick={() =>
                    act(async () => {
                      await api('/entregas/chamadas', { method: 'POST', tenant: true, body: { orderIds: [...selected] } });
                      setSelected(new Set());
                      setCallsKey((k) => k + 1);
                      setNotice({ ok: true, text: 'Chamada enviada pelo app. O primeiro motoboy que aceitar fica com a corrida.' });
                    })
                  }
                >
                  <Icon name="phone" className="h-4 w-4" /> Chamar pelo app
                </button>
              </div>
            )}
          </>,
        )}

        {column(
          'Aguardando retirada',
          waiting.reduce((t, g) => t + g.orders.length, 0),
          'Já têm motoboy e ainda estão na loja.',
          waiting.length === 0 ? (
            <p className="py-4 text-center text-sm text-zinc-600">Nenhum motoboy esperando pedido.</p>
          ) : (
            waiting.map(({ batch, orders }) => (
              <div key={batch.id} className="space-y-2">
                <p className="text-sm font-semibold text-zinc-800">
                  <Icon name="bike" className="mr-1 inline h-4 w-4 align-[-3px]" /> {batch.courier.name}, desde as {hhmm(batch.createdAt)}
                </p>
                <ul className="space-y-2">
                  {orders.map((o) =>
                    card(
                      o,
                      <>
                        <select
                          className="rounded border border-zinc-200 px-1 py-0.5"
                          aria-label={`Trocar motoboy do pedido #${o.number}`}
                          value=""
                          disabled={busy}
                          onChange={(e) => {
                            const to = e.target.value;
                            if (to)
                              void act(async () => {
                                const r = await api<{ courierNotice?: CourierNotice }>(`/entregas/orders/${o.id}/reassign`, { method: 'POST', tenant: true, body: { courierId: to } });
                                if (r.courierNotice) setNotice(noticeText(active.find((c) => c.id === to)?.name ?? 'o motoboy', r.courierNotice));
                              });
                          }}
                        >
                          <option value="">Trocar motoboy</option>
                          {active.filter((c) => c.id !== batch.courier.id).map((c) => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                          ))}
                        </select>
                        <button className="text-zinc-500 underline" disabled={busy} onClick={() => act(() => api(`/entregas/orders/${o.id}/remove-from-batch`, { method: 'POST', tenant: true }))}>
                          Tirar do motoboy
                        </button>
                      </>,
                    ),
                  )}
                </ul>
              </div>
            ))
          ),
        )}

        {column(
          'A caminho',
          onTheWay.reduce((t, g) => t + g.orders.length, 0),
          'O motoboy confirmou a retirada no app.',
          onTheWay.length === 0 ? (
            <p className="py-4 text-center text-sm text-zinc-600">Nenhum pedido na rua.</p>
          ) : (
            onTheWay.map(({ batch, orders }) => (
              <div key={batch.id} className="space-y-2">
                <p className="text-sm font-semibold text-zinc-800">
                  <Icon name="bike" className="mr-1 inline h-4 w-4 align-[-3px]" /> {batch.courier.name}
                </p>
                <ul className="space-y-2">
                  {orders.map((o) =>
                    card(
                      o,
                      <>
                        {o.deliveryCodeFails >= 5 &&
                          (canManage ? (
                            <button className="font-medium text-red-600 underline" onClick={() => act(() => api(`/entregas/orders/${o.id}/unlock-code`, { method: 'POST', tenant: true }))}>
                              Código bloqueado: liberar
                            </button>
                          ) : (
                            <span className="text-red-600">Código bloqueado (chame o gerente)</span>
                          ))}
                        <button className="text-zinc-500 underline" disabled={busy} onClick={() => act(() => api(`/entregas/orders/${o.id}/remove-from-batch`, { method: 'POST', tenant: true }))}>
                          Voltou para a loja
                        </button>
                      </>,
                    ),
                  )}
                </ul>
              </div>
            ))
          ),
        )}

        {column(
          'Entregues',
          delivered.length,
          'Últimas 12 horas.',
          delivered.length === 0 ? (
            <p className="py-4 text-center text-sm text-zinc-600">Nenhuma entrega concluída ainda.</p>
          ) : (
            <ul className="divide-y divide-zinc-200 rounded-xl bg-white text-sm">
              {delivered.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate">
                    <b className="num text-base">{o.number}</b> {o.customerName.split(' ')[0]}, com {o.courierName.split(' ')[0]}
                  </span>
                  <Badge tone="green">Entregue {o.deliveredAt ? `às ${hhmm(o.deliveredAt)}` : ''}</Badge>
                </li>
              ))}
            </ul>
          ),
        )}
      </div>
    </div>
  );
}
