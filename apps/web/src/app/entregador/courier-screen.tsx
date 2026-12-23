'use client';

import { ThemeButton } from '@/components/theme';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CHANNEL_LABELS, DELIVERY_FAIL_LABELS, formatBRL, PAYMENT_METHOD_LABELS, type DeliveryFailReason, type OrderStatus, type PaymentMethod, type SalesChannel, COURIER_FEEDBACK_TAGS, type CourierFeedbackTag } from '@delivery360/shared';
import { ApiError } from '@/lib/api';
import { ErrorBox, Spinner, CloseX, Notice } from '@/components/ui';
import { BrandMark, Icon } from '@/components/icons';
import { InstallCourier } from './install-courier';
import { CourierChatButtons, type CourierChatInfo } from './courier-chat';
import { GpsHelp, LocationGate, needsGpsGate, rememberGps } from './location-gate';
import { setStoreTz, storeTz } from '@/lib/timezone';
import { COURIER_NOTICE_LABELS, OUT_OF_ORDER_REASONS, storeTimezone, type CourierNoticeView } from '@delivery360/shared';
import { AvailableCard, CallOfferModal, type CallOffer } from './call-offer';
import { PushCard, usePush } from './push-card';
import { useWallet, WalletTab } from './wallet';

/**
 * Como a tela fala com a API: pelo link secreto (/public/courier/:token) ou pela sessão do app
 * (/public/courier-app/couriers/:id). As ações e as regras no servidor são as mesmas.
 */
export interface CourierClient {
  /** Muda quando troca o motoboy/loja (recarrega a tela). */
  key: string;
  call: <T>(path: string, opts?: { method?: string; body?: unknown }) => Promise<T>;
}

/** Mensagem única para falta de internet (tela, retirada e entrega). */
export const OFFLINE_TEXT = 'Sem conexão. Tente novamente quando a internet voltar.';

interface CourierOrder {
  id: string;
  number: number;
  status: OrderStatus;
  customerName: string;
  phoneHint: string;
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
  locked: boolean;
  /** Pedido de app (iFood, 99Food, Keeta) com código de entrega do próprio app. */
  channel?: SalesChannel;
  externalCode?: string | null;
  appCode?: boolean;
  /** Pedido por telefone com código próprio, que a loja passou ao cliente. */
  orderCode?: boolean;
  /** Pedido por telefone: número inteiro para contato, cidade e CEP. */
  viaPhone?: boolean;
  contactPhone?: string | null;
  addressCity?: string | null;
  addressPostalCode?: string | null;
  /** Local marcado pela loja no mapa (vale mais que o endereço escrito). */
  mapPoint?: { lat: number; lng: number } | null;
  /** Situação do pagamento calculada pelo servidor (pago ou quanto cobrar, com o troco). */
  payment?: { paid: boolean; label: string; toCollectCents: number; changeCents: number; methodLabel: string };
  /** Retirada confirmada no restaurante (null = ainda não saiu). */
  pickedUpAt?: string | null;
  stageSince?: string;
  /** Itens e quantidades para conferir na retirada. */
  items?: { name: string; quantity: number; notes: string | null; options: { name: string }[] }[];
  /** Quanto o motoboy ganha por esta entrega, com o acréscimo. */
  earnCents?: number;
  /** Chat da entrega com o cliente (abre na retirada). */
  chat?: CourierChatInfo;
}
interface CourierView {
  serverTime?: string;
  courier: { name: string };
  store: { displayName: string; whatsapp: string | null; city: string | null; timezone?: string | null } | null;
  batches: { id: string; number: number; status: 'ASSIGNED' | 'OUT' | 'DONE'; createdAt: string; orders: CourierOrder[] }[];
  /** Avisos, orientações e incentivos da loja. */
  notices?: CourierNoticeView[];
  /** Chamada com aceite: disponível no app e a corrida tocando agora. */
  available?: boolean;
  callOffer?: CallOffer | null;
  /** Chave pública para ligar os avisos com o app fechado. */
  pushKey?: string;
  /** Próxima entrega sugerida pelo GPS; entregar outra pede motivo. */
  nextOrderId?: string | null;
}

/** O que o motoboy precisa receber na porta. */
function toCollect(o: CourierOrder): { text: string; tone: string } {
  if (o.payment) {
    const p = o.payment;
    if (p.paid && o.paymentMethod === 'FIADO') return { text: 'Fiado: não cobrar (fica na conta do cliente).', tone: 'bg-sky-100 text-sky-900' };
    if (p.paid) return { text: 'Pago. Não cobrar.', tone: 'bg-emerald-100 text-emerald-900' };
    if (!p.toCollectCents) return { text: `${p.label}. Não cobrar: fale com a loja.`, tone: 'bg-zinc-100 text-zinc-800' };
    const how = o.paymentMethod === 'CASH_ON_DELIVERY' ? 'em dinheiro' : 'na maquininha (cartão ou Pix)';
    const change = p.changeCents ? ` · troco para ${formatBRL(o.changeForCents ?? 0)} (levar ${formatBRL(p.changeCents)})` : '';
    return { text: `Cobrar ${formatBRL(p.toCollectCents)} ${how}${change}`, tone: 'bg-amber-100 text-amber-900' };
  }
  if (o.paymentMethod === 'PIX' || o.paymentMethod === 'CREDIT_CARD' || o.paymentMethod === 'APP_ONLINE') return { text: 'Já pago pelo app. Não cobrar.', tone: 'bg-emerald-100 text-emerald-900' };
  if (o.paymentMethod === 'CARD_ON_DELIVERY') return { text: `Cobrar ${formatBRL(o.totalCents)} na maquininha`, tone: 'bg-amber-100 text-amber-900' };
  const change = o.changeForCents ? ` · troco para ${formatBRL(o.changeForCents)} (levar ${formatBRL(o.changeForCents - o.totalCents)})` : '';
  return { text: `Receber ${formatBRL(o.totalCents)} em dinheiro${change}`, tone: 'bg-amber-100 text-amber-900' };
}

interface CourierHistory {
  today: { delivered: number; failed: number; feeCents: number };
  items: {
    id: string;
    outcome: 'DELIVERED' | 'FAILED';
    failReason: DeliveryFailReason | null;
    note: string | null;
    receiverName: string | null;
    batchNumber: number | null;
    createdAt: string;
    /** Finalizada pela loja no painel (sem confirmação no app). */
    byStore: boolean;
    tip: { amountCents: number; paidOutAt: string | null } | null;
    order: { number: number; customerName: string; address: string | null; zone: string | null; totalCents: number; paymentMethod: PaymentMethod };
  }[];
}

/** Bip + vibração quando chega pedido novo (o navegador só deixa tocar som depois de um toque na tela). */
function notifyNewOrder() {
  try {
    navigator.vibrate?.([300, 150, 300]);
  } catch {
    /* sem vibração */
  }
  try {
    const ctx = new AudioContext();
    [0, 0.35].forEach((t) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.3, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + t);
      osc.stop(ctx.currentTime + t + 0.3);
    });
  } catch {
    /* sem som */
  }
}

/** 'ready' = GPS funcionando, ainda sem entrega na rua (a posição não vai para o servidor). */
type GpsState = 'off' | 'asking' | 'on' | 'ready' | 'denied' | 'unsupported' | 'paused' | 'offline';

/**
 * Liga o GPS sozinho enquanto há pedido para retirar ou entregar e a tela está visível.
 * Com entrega na rua, envia a posição a cada ~10 s (o cliente acompanha no mapa). Só para retirar,
 * confere que o GPS funciona, sem enviar nada. `retry` pede de novo (ex.: depois de liberar nos ajustes).
 */
function useShareLocation(client: CourierClient, active: boolean, delivering: boolean): { state: GpsState; retry: () => void } {
  const [state, setState] = useState<GpsState>('off');
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!active) { setState('off'); return; }
    if (!window.isSecureContext || !navigator.geolocation) { setState('unsupported'); return; }

    let cycle = 0;
    let busy = false;
    const send = (maximumAge = 5_000) => {
      if (document.hidden || busy) return;
      if (delivering && !navigator.onLine) return;
      busy = true;
      const current = cycle;
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (current !== cycle || document.hidden) return;
          rememberGps();
          if (!delivering) { busy = false; setState('ready'); return; }
          void client.call<{ tracking: boolean }>('/location', {
            method: 'POST',
            body: { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) },
          }).then((result) => {
            if (current === cycle) setState(result.tracking ? 'on' : 'ready');
          }).catch(() => {
            if (current === cycle) setState('offline');
          }).finally(() => {
            if (current === cycle) busy = false;
          });
        },
        (err) => {
          if (current !== cycle) return;
          busy = false;
          setState(err.code === err.PERMISSION_DENIED ? 'denied' : 'asking');
        },
        { enableHighAccuracy: true, maximumAge, timeout: 10_000 },
      );
    };

    const sync = () => {
      cycle++;
      busy = false;
      if (document.hidden) { setState('paused'); return; }
      if (delivering && !navigator.onLine) { setState('offline'); return; }
      setState('asking');
      send(0);
    };
    const timer = window.setInterval(send, 10_000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    sync();

    return () => {
      cycle++;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, [active, delivering, client, attempt]);

  return { state, retry };
}

type Tab = 'agora' | 'carteira' | 'historico';
/** Aviso de gorjeta ou de acerto abre direto na carteira (?aba=carteira). Lido antes de o endereço ser limpo. */
let openingTab: Tab = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('aba') === 'carteira' ? 'carteira' : 'agora';

/**
 * Tela de trabalho do motoboy (Entregas, Carteira e Histórico). Usada pelo link secreto e pelo app.
 * `actions` aparece no topo (ex.: trocar de loja e Sair); `onAuthError` recebe sessão encerrada.
 */
export function CourierScreen({ client, actions, onAuthError }: { client: CourierClient; actions?: ReactNode; onAuthError?: (e: ApiError) => void }) {
  const [data, setData] = useState<CourierView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<CourierOrder | null>(null);
  const [failing, setFailing] = useState<CourierOrder | null>(null);
  const [tab, setTab] = useState<Tab>(openingTab);
  // O aviso abre a carteira uma vez só: trocar de loja, recarregar ou tocar em outro aviso começa do zero.
  useEffect(() => {
    openingTab = 'agora';
    const url = new URL(window.location.href);
    if (!url.searchParams.has('aba')) return;
    url.searchParams.delete('aba');
    window.history.replaceState(window.history.state, '', url);
  }, []);
  const [fresh, setFresh] = useState(0);
  const [expandedOrder, setExpandedOrder] = useState<string | null>(null);
  const known = useRef<Set<string> | null>(null);
  const [online, setOnline] = useState(true);
  const [lastOk, setLastOk] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const hasPending = !!data?.batches.some((b) => b.status === 'OUT' && b.orders.some((o) => o.status === 'OUT_FOR_DELIVERY'));
  const hasPickup = !!data?.batches.some((b) => (b.status === 'OUT' || b.status === 'ASSIGNED') && b.orders.some((o) => !o.pickedUpAt && o.status !== 'COMPLETED' && o.status !== 'CANCELLED'));
  // Primeiro acesso neste celular: tela que pede a localização (some depois de liberada).
  const [gate, setGate] = useState<boolean | null>(null);
  useEffect(() => { void needsGpsGate().then(setGate); }, []);
  const available = !!data?.available;
  // Disponível para chamadas também envia a posição (a loja chama quem está mais perto).
  const { state: gps, retry: retryGps } = useShareLocation(client, gate === false && (hasPending || hasPickup || available), hasPending || available);

  const push = usePush(client, data?.pushKey);
  // Entrega que entra, sai ou termina muda o saldo da carteira.
  const wallet = useWallet(client, data ? data.batches.flatMap((b) => b.orders.map((o) => `${o.id}:${o.status}`)).join() : null);

  const load = useCallback(() => {
    client.call<CourierView>('')
      .then((d) => {
        // Pedido novo atribuído a este motoboy: avisa com som, vibração e um aviso na tela.
        const ids = d.batches.flatMap((b) => b.orders.filter((o) => o.status !== 'COMPLETED' && o.status !== 'CANCELLED').map((o) => o.id));
        if (known.current) {
          const added = ids.filter((id) => !known.current!.has(id)).length;
          if (added > 0) {
            notifyNewOrder();
            setFresh(added);
            setTab('agora');
          }
        }
        known.current = new Set(ids);
        if (d.serverTime) setOffset(new Date(d.serverTime).getTime() - Date.now());
        setStoreTz(storeTimezone(d.store));
        setData(d);
        setError(null);
        setOnline(true);
        setLastOk(Date.now());
      })
      .catch((e: ApiError) => {
        // Sem resposta do servidor: mantém os últimos dados na tela e avisa. Link inválido: mostra o erro.
        if ((e.status === 401 || e.status === 403) && onAuthError) onAuthError(e);
        else if (e.status) setError(e.message);
        else setOnline(false);
      });
  }, [client, onAuthError]);

  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (!document.hidden) load();
    }, 5_000);
    // Ao voltar para a tela ou reconectar, busca o estado atual no servidor.
    const resume = () => {
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [load]);

  if (gate) return <LocationGate onDone={() => setGate(false)} />;

  if (!data)
    return (
      <main className="on-dark min-h-screen bg-[#0d0b0a] p-4 text-white">
        <div className="mx-auto max-w-md space-y-3">{error ? <ErrorBox message={error} /> : <Spinner />}{actions}</div>
      </main>
    );

  const open = data.batches.filter((b) => b.status === 'OUT' || b.status === 'ASSIGNED');
  const inRoute = open.flatMap((b) => b.orders
    .filter((o) => o.status === 'OUT_FOR_DELIVERY')
    .map((order) => ({ ...order, batchNumber: b.number })));
  // Ordem sugerida pelo GPS: a próxima vem primeiro (não trava; fora dela o app pede o motivo).
  const pending = data.nextOrderId ? [...inRoute].sort((a, b) => Number(b.id === data.nextOrderId) - Number(a.id === data.nextOrderId)) : inRoute;
  // Atribuídos a mim e ainda no restaurante: conferir e confirmar a retirada.
  const toPickup = open.flatMap((b) => b.orders
    .filter((o) => !o.pickedUpAt && (o.status === 'READY' || o.status === 'IN_PREPARATION' || o.status === 'PAID'))
    .map((order) => ({ ...order, batchNumber: b.number })));

  // Com entrega na mão, a próxima parada vem primeiro; os avisos da loja descem.
  const notices = tab === 'agora' && !!data.notices?.length && <Notices client={client} notices={data.notices} onRead={load} />;

  return (
    <div className="min-h-dvh bg-[var(--page)]">
    <header className="on-dark bg-[image:var(--grad-night)] px-4 pt-3 text-white">
      <div className="relative mx-auto max-w-md">
        <div className="flex items-center gap-3">
          <BrandMark className="h-11 w-11" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-black leading-tight tracking-tight">Olá, {data.courier.name.split(' ')[0]}!</h1>
            <p className="flex items-center gap-1.5 text-xs text-[var(--noite-text)]">
              <span className={`h-2 w-2 shrink-0 rounded-full ${pending.length === 0 ? 'bg-zinc-400' : gps === 'on' ? 'animate-pulse bg-emerald-400' : 'bg-amber-400'}`} />
              <span className={`shrink-0 font-bold ${pending.length === 0 ? '' : gps === 'on' ? 'text-emerald-300' : 'text-amber-200'}`}>{pending.length === 0 ? 'Aguardando' : gps === 'on' ? 'No mapa' : 'Sem GPS'}</span>
              <span className="truncate">· {data.store?.displayName}</span>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <ThemeButton className="bg-white/10" />
            {actions}
          </div>
        </div>
        <div role="tablist" aria-label="Telas" className="-mx-4 mt-2 grid grid-cols-3 text-sm">
          {([['agora', 'pin', `Entregas${pending.length ? ` (${pending.length})` : ''}`], ['carteira', 'wallet', 'Carteira'], ['historico', 'history', 'Histórico']] as const).map(([t, icon, label]) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`flex min-h-12 items-center justify-center gap-1.5 border-b-4 transition-colors ${
                tab === t ? 'border-white font-bold text-white' : 'border-transparent text-[var(--noite-text)]'
              }`}
            >
              <Icon name={icon} className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>
      </div>
    </header>
    <main className="mx-auto max-w-md space-y-3 px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))]">
      <ErrorBox message={error} />
      {!online && (
        <div role="status" className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
          {OFFLINE_TEXT} Mostrando os dados de {lastOk ? new Date(lastOk).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' }) : 'antes'}. Nada é confirmado até a conexão voltar.
        </div>
      )}
      {pending.length === 0 && notices}
      {data.callOffer && <CallOfferModal client={client} offer={data.callOffer} offset={offset} onDone={load} />}

      {fresh > 0 && (
        <button className="w-full rounded-lg bg-[var(--brand-solid)] px-4 py-3.5 text-left font-bold text-white" onClick={() => setFresh(0)}>
          {fresh === 1 ? 'Novo pedido para você!' : `${fresh} pedidos novos para você!`} Toque para fechar o aviso.
        </button>
      )}

      {tab === 'historico' ? (
        <History client={client} />
      ) : tab === 'carteira' ? (
        <WalletTab client={client} wallet={wallet} storeWhatsapp={data.store?.whatsapp ?? null} />
      ) : (
        <>

      {toPickup.length > 0 && <PickupCard client={client} orders={toPickup} offset={offset} onDone={load} gps={gps} onRetryGps={retryGps} />}

      {pending.length > 0 && (
        <div
          className={`rounded-2xl px-4 py-3 text-sm ${
            gps === 'on' ? 'bg-emerald-50 text-emerald-800' : gps === 'denied' || gps === 'unsupported' ? 'bg-red-50 text-red-700' : 'bg-zinc-100 text-zinc-600'
          }`}
        >
          {gps === 'on' && 'Localização ativa: o cliente acompanha você no mapa. Deixe esta tela aberta.'}
          {gps === 'asking' && 'Ativando a localização... Toque em "Permitir" se o celular perguntar.'}
          {gps === 'denied' && 'Localização bloqueada. Libere nas configurações do navegador para o cliente acompanhar a entrega.'}
          {gps === 'unsupported' && 'Use um link HTTPS e um navegador com acesso à localização.'}
          {gps === 'paused' && 'Rastreamento pausado. Volte a esta tela para atualizar a posição.'}
          {gps === 'offline' && 'Sem comunicação com o servidor. A posição volta a atualizar quando a conexão normalizar.'}
          {gps === 'on' && <p className="mt-1 text-xs">Ao abrir outro app ou bloquear a tela, o rastreamento pode pausar. Ao voltar, ele retoma automaticamente.</p>}
        </div>
      )}

      {pending.length === 0 && toPickup.length > 0 ? null : pending.length === 0 ? (
        <div className="card flex flex-col items-center gap-3 py-10 text-center text-zinc-500">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-100 text-zinc-600">
            <Icon name="bike" className="h-8 w-8" />
          </span>
          <span className="font-semibold text-zinc-800">Nenhuma entrega com você agora</span>
          <span className="text-xs">Esta tela atualiza sozinha e toca um aviso quando chegar pedido.</span>
        </div>
      ) : (
        <div className="px-1">
          <h2 className="text-base font-bold text-zinc-900">Sequência de entregas</h2>
          <p className="text-xs text-zinc-600">{data.nextOrderId ? 'Ordem sugerida pelo GPS. Fora dela, o app pede o motivo.' : 'Sugestão por tempo de espera, rua e bairro.'}</p>
        </div>
      )}

      {pending.map((o, index) => {
        const first = index === 0;
        const expanded = first || expandedOrder === o.id;
        const street = [o.addressStreet, o.addressNumber].filter(Boolean).join(', ');
        const addr = [street, o.addressComplement].filter(Boolean).join(' · ');
        const dest = encodeURIComponent([street, o.deliveryZoneName, o.addressCity || data.store?.city].filter(Boolean).join(', '));
        // Rota a partir de onde o motoboy está até o cliente (o app de mapas usa a posição atual como origem).
        // A loja acertou o local no mapa? Vai no ponto exato; senão, pelo endereço escrito.
        const point = o.mapPoint ? `${o.mapPoint.lat},${o.mapPoint.lng}` : null;
        const maps = `https://www.google.com/maps/dir/?api=1&destination=${point ? encodeURIComponent(point) : dest}&travelmode=driving`;
        const waze = `https://waze.com/ul?${point ? `ll=${encodeURIComponent(point)}` : `q=${dest}`}&navigate=yes`;
        const collect = toCollect(o);
        return (
          <article key={o.id} className={`overflow-hidden rounded-xl bg-white ring-1 ${first ? 'ring-2 ring-zinc-900' : 'ring-zinc-300'}`}>
            {first ? (
              <div className="on-dark flex items-center justify-between gap-2 bg-zinc-900 px-4 py-3 text-white">
                <span className="flex items-center gap-2 text-sm font-bold">
                  <Icon name="pin" className="h-4 w-4 text-white" /> Próxima parada
                </span>
                {!!o.earnCents && <span className="rounded-lg bg-emerald-100 px-2 py-1 text-xs font-bold text-emerald-800">Você ganha {formatBRL(o.earnCents)}</span>}
              </div>
            ) : (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpandedOrder(expanded ? null : o.id)}
                className="flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-zinc-50"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-sm font-bold text-zinc-800">{index + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold">#{o.number} · {o.customerName}</span>
                  <span className="block truncate text-xs text-zinc-600">{street || o.deliveryZoneName || 'Endereço não informado'}</span>
                </span>
                {!!o.chat?.unread && <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-bold text-white">{o.chat.unread} nova(s)</span>}
                <span className="text-right text-xs font-semibold text-zinc-600">
                  {!!o.earnCents && <b className="block text-sm text-emerald-700">{formatBRL(o.earnCents)}</b>}
                  {expanded ? 'Fechar' : 'Detalhes'}
                </span>
              </button>
            )}
            {expanded && <div className="space-y-3 p-4">
              <header className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                  <span className="flex h-12 min-w-14 shrink-0 items-center justify-center num rounded-lg bg-zinc-100 text-lg text-zinc-900">{o.number}</span>
                  <div>
                  <div className="text-lg font-black leading-tight">{o.customerName}</div>
                  <div className="text-xs text-zinc-500">
                    {o.channel && o.channel !== 'LOJA' ? `${CHANNEL_LABELS[o.channel]}${o.externalCode ? ` ${o.externalCode}` : ''} · ` : ''}
                    {o.contactPhone ? <a href={`tel:${o.contactPhone}`} className="font-semibold text-zinc-900 underline">Tel.: {o.contactPhone}</a> : <>Tel.: {o.phoneHint}</>}
                  </div>
                  </div>
                </div>
                {o.deliveryZoneName && <span className="rounded-lg bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-800">{o.deliveryZoneName}</span>}
              </header>
              <div className="flex gap-2 rounded-2xl bg-zinc-50 p-3 text-sm">
                <Icon name="pin" className="mt-0.5 h-5 w-5 shrink-0 text-zinc-700" />
                <div>
                <div className="text-lg font-semibold leading-snug">{addr || 'Endereço não informado'}</div>
                {(o.addressCity || o.addressPostalCode) && <div className="text-zinc-600">{[o.deliveryZoneName, o.addressCity || data.store?.city, o.addressPostalCode && `CEP ${o.addressPostalCode.replace(/^(\d{5})(\d{3})$/, '$1-$2')}`].filter(Boolean).join(' · ')}</div>}
                {o.addressReference && <div className="text-zinc-500">Ref.: {o.addressReference}</div>}
                {o.notes && <div className="mt-1 font-medium text-amber-700">Obs.: {o.notes}</div>}
                </div>
              </div>
              <div className={`flex items-center gap-2 rounded-2xl px-3 py-2.5 text-sm font-bold ${collect.tone}`}>
                <Icon name="money" className="h-5 w-5 shrink-0" /> {collect.text}
              </div>
              {point && <p className="text-xs font-medium text-emerald-700">O restaurante marcou o local certo no mapa. Os botões abaixo levam até ele.</p>}
              {(street || point) && <div className="grid grid-cols-[1fr_auto] gap-2">
                <a href={maps} target="_blank" rel="noreferrer" className="btn-ghost rounded-2xl border border-zinc-200 py-3.5 text-base font-bold">
                  <Icon name="map" className="h-5 w-5" /> Abrir mapa
                </a>
                <a href={waze} target="_blank" rel="noreferrer" className="btn-ghost rounded-2xl px-4 py-3.5" aria-label="Abrir no Waze">
                  <Icon name="map" className="h-4 w-4" /> Waze
                </a>
              </div>}
              <CourierChatButtons client={client} orderId={o.id} chat={o.chat} customerName={o.customerName} onChanged={load} />
              <div className="grid grid-cols-1 gap-2">
                <button className="btn-primary rounded-2xl py-4 text-base" disabled={o.locked} onClick={() => setConfirming(o)}>
                  {o.locked ? 'Código bloqueado' : <><Icon name="check" className="h-5 w-5" strokeWidth={2.6} /> Confirmar entrega</>}
                </button>
                <div className={`grid gap-2 ${o.contactPhone ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  {o.contactPhone && (
                    <a href={`tel:${o.contactPhone}`} className="btn-ghost rounded-2xl border border-zinc-200 py-3">
                      <Icon name="phone" className="h-4 w-4" /> Ligar para o cliente
                    </a>
                  )}
                  <button className="btn-ghost rounded-2xl border border-red-100 py-3 text-red-700" onClick={() => setFailing(o)}>
                    Tive um problema
                  </button>
                </div>
              </div>
              {o.locked && <p className="text-xs text-red-600">Muitas tentativas erradas. Ligue para o restaurante liberar.</p>}
            </div>}
          </article>
        );
      })}

        </>
      )}

      {tab === 'agora' && !!wallet.data?.balance.cashCents && (
        <button type="button" onClick={() => setTab('carteira')} className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-zinc-200 bg-white px-4 py-3 text-left active:bg-zinc-50">
          <Icon name="money" className="h-5 w-5 shrink-0" />
          <span className="min-w-0 flex-1">
            <b className="block text-sm">{formatBRL(wallet.data.balance.cashCents)} em dinheiro com você</b>
            <span className="block text-xs text-zinc-500">Entra no acerto com a loja</span>
          </span>
          <Icon name="chevronRight" className="h-5 w-5 shrink-0 text-zinc-400" />
        </button>
      )}
      {pending.length > 0 && notices}
      {tab === 'agora' && <AvailableCard client={client} available={available} gpsOk={gps === 'on' || gps === 'ready'} pushOn={push.state === 'on'} onChange={load} />}
      {tab === 'agora' && <PushCard push={push} />}
      {tab === 'agora' && <InstallCourier />}

      {tab !== 'carteira' && data.store?.whatsapp && (
        <a className="btn-ghost w-full rounded-2xl py-3" target="_blank" rel="noreferrer" href={`https://wa.me/${data.store.whatsapp.replace(/\D/g, '')}`}>
          Falar com o restaurante
        </a>
      )}

      {failing && (
        <FailDialog
          client={client}
          order={failing}
          onClose={() => setFailing(null)}
          onDone={() => {
            setFailing(null);
            load();
          }}
        />
      )}

      {confirming && (
        <ConfirmDialog
          client={client}
          order={confirming}
          outOfOrder={!!data.nextOrderId && data.nextOrderId !== confirming.id}
          onClose={() => setConfirming(null)}
          onDone={() => {
            setConfirming(null);
            load();
          }}
        />
      )}
    </main>
    </div>
  );
}

type PickupOrder = CourierOrder & { batchNumber: number };

/**
 * Retirada no restaurante: o motoboy confere os itens e confirma só os pedidos que pegou.
 * O pedido só aparece "a caminho" para o cliente depois que o servidor confirmar.
 */
function PickupCard({ client, orders, offset, onDone, gps, onRetryGps }: { client: CourierClient; orders: PickupOrder[]; offset: number; onDone: () => void; gps: GpsState; onRetryGps: () => void }) {
  // Retirada só com o GPS funcionando: o cliente passa a ver o motoboy no mapa assim que ele sai.
  const gpsOk = gps === 'on' || gps === 'ready';
  const ready = orders.filter((o) => o.status === 'READY');
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(ready.map((o) => o.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<number | null>(null);
  const seen = useRef(new Set(ready.map((o) => o.id)));
  // Pedido que ficou pronto agora entra marcado; o que saiu da lista sai da seleção.
  useEffect(() => {
    setChosen((cur) => {
      const next = new Set([...cur].filter((id) => ready.some((o) => o.id === id)));
      for (const o of ready) if (!seen.current.has(o.id)) { seen.current.add(o.id); next.add(o.id); }
      return next;
    });
  }, [ready.map((o) => o.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await client.call<{ pickedUp: { id: string }[] }>('/pickup', { method: 'POST', body: { orderIds: [...chosen] } });
      setOk(res.pickedUp.length);
      setTimeout(() => setOk(null), 4000);
    } catch (err) {
      const e = err as ApiError;
      setError(e.status ? e.message : `${OFFLINE_TEXT} A retirada NÃO foi confirmada.`);
    } finally {
      setBusy(false);
      onDone();
    }
  }

  const since = (o: CourierOrder) => {
    const m = o.stageSince ? Math.max(0, Math.floor((Date.now() + offset - new Date(o.stageSince).getTime()) / 60_000)) : null;
    return m === null ? '' : ` há ${m} min`;
  };

  return (
    <section className="overflow-hidden rounded-[24px] bg-white shadow-lg ring-1 ring-orange-200">
      <div className="on-dark bg-zinc-900 px-4 py-3 text-white">
        <h2 className="flex items-center gap-2 text-sm font-bold"><Icon name="orders" className="h-4 w-4" /> Retirar no restaurante ({orders.length})</h2>
        <p className="text-xs text-zinc-300">Confira os itens. Marque só o que você pegou e confirme.</p>
      </div>
      <ul className="divide-y divide-zinc-100">
        {orders.map((o) => {
          const isReady = o.status === 'READY';
          return (
            <li key={o.id} className="p-3">
              <label className={`flex gap-3 ${isReady ? 'cursor-pointer' : 'opacity-70'}`}>
                <input
                  type="checkbox"
                  className="mt-1 h-5 w-5 accent-[var(--brand)]"
                  disabled={!isReady || busy}
                  checked={chosen.has(o.id)}
                  aria-label={`Peguei o pedido #${o.number}`}
                  onChange={(e) => {
                    const n = new Set(chosen);
                    if (e.target.checked) n.add(o.id);
                    else n.delete(o.id);
                    setChosen(n);
                  }}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <b className="text-base">#{o.number}</b>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${isReady ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                      {isReady ? `Pronto${since(o)}` : `Em preparo${since(o)}`}
                    </span>
                    {o.channel && o.channel !== 'LOJA' && <span className="text-xs text-zinc-500">{CHANNEL_LABELS[o.channel]}{o.externalCode ? ` ${o.externalCode}` : ''}</span>}
                    {o.viaPhone && <span className="text-xs text-sky-700">Telefone</span>}
                  </span>
                  <span className="block text-xs text-zinc-500">{o.customerName.split(' ')[0]} · {o.deliveryZoneName ?? 'sem bairro'} · Lote {o.batchNumber}</span>
                  <ul className="mt-1 text-sm">
                    {o.items?.map((i, k) => (
                      <li key={k}>
                        <b>{i.quantity}×</b> {i.name}
                        {i.options.length > 0 && <span className="text-xs text-zinc-500"> ({i.options.map((x) => x.name).join(', ')})</span>}
                      </li>
                    ))}
                  </ul>
                  <span className={`mt-1 inline-block rounded-lg px-2 py-1 text-xs font-bold ${toCollect(o).tone}`}>{toCollect(o).text}</span>
                  {!!o.earnCents && <span className="mt-1 block text-xs font-bold text-emerald-700">Você ganha {formatBRL(o.earnCents)}</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="space-y-2 border-t border-zinc-100 p-3">
        {ok !== null && <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800">Retirada confirmada pelo restaurante ({ok} pedido{ok === 1 ? '' : 's'}). Boa entrega!</p>}
        <ErrorBox message={error} />
        {ready.length > 0 && !gpsOk && <GpsHelp state={gps} onRetry={onRetryGps} />}
        <button className="btn-primary w-full rounded-2xl py-4 text-base" disabled={busy || chosen.size === 0 || !gpsOk} onClick={confirm}>
          {busy ? 'Confirmando com o restaurante...' : !ready.length ? 'Aguardar preparo' : !gpsOk ? 'Ative o GPS para confirmar a retirada' : chosen.size ? `Confirmei a retirada (${chosen.size})` : 'Marque os pedidos que pegou'}
        </button>
      </div>
    </section>
  );
}

function ConfirmDialog({ client, order, outOfOrder, onClose, onDone }: { client: CourierClient; order: CourierOrder; outOfOrder: boolean; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [outReason, setOutReason] = useState('');
  const [outNote, setOutNote] = useState('');
  const [receiver, setReceiver] = useState('');
  const [feedback, setFeedback] = useState<Feedback>({ tags: [], note: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await client.call(`/orders/${order.id}/deliver`, { method: 'POST', body: { code, receiverName: receiver.trim(), ...feedbackBody(feedback), ...(outOfOrder && outReason ? { outOfOrderReason: outReason, outOfOrderNote: outNote.trim() || undefined } : {}) } });
      setOk(true);
    } catch (err) {
      const e = err as ApiError;
      // Sem internet: guarda o código para tentar de novo; repetir a confirmação não duplica a entrega.
      if (!e.status) setError(`${OFFLINE_TEXT} A entrega NÃO foi confirmada.`);
      else { setError(e.message); setCode(''); }
      setBusy(false);
    }
  }

  return (
    <div className="veil fixed inset-0 z-30 flex items-end justify-center sm:items-center">
      <form role="dialog" aria-label="Confirmar entrega" onSubmit={submit} className="max-h-[92vh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-[28px] bg-white p-5 sm:rounded-[28px]">
        {ok ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <span className="flex h-16 w-16 animate-rise items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg">
              <Icon name="check" className="h-9 w-9" strokeWidth={3} />
            </span>
            <p className="text-xl font-black text-emerald-700">Entrega confirmada!</p>
            <button type="button" className="btn-primary min-h-12 w-full" onClick={onDone}>Continuar</button>
          </div>
        ) : (
          <>
            <div>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-bold">Pedido #{order.number}</h2>
                <CloseX onClick={onClose} />
              </div>
              {order.appCode ? (
                <p className="text-sm text-zinc-600">
                  Peça ao cliente o <b>código de entrega do {CHANNEL_LABELS[order.channel ?? 'LOJA']}</b> (4 números que aparecem no app dele).
                </p>
              ) : order.orderCode ? (
                <p className="text-sm text-zinc-600">
                  Peça ao cliente o <b>código de entrega</b> (4 números). Está no WhatsApp e na página do pedido dele. Se ele não souber, ligue para o restaurante.
                </p>
              ) : (
                <p className="text-sm text-zinc-600">Peça ao cliente os <b>4 últimos números do telefone</b> dele.</p>
              )}
            </div>
            <input
              autoFocus
              aria-label="Código de 4 dígitos"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{4}"
              maxLength={4}
              className="input rounded-2xl py-4 text-center text-4xl font-black tracking-[0.6em]"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
            />
            <div>
              <label className="label" htmlFor="receiver">Nome de quem recebeu</label>
              <input
                id="receiver"
                className="input"
                autoComplete="off"
                placeholder="Ex.: Maria (porteiro, vizinho...)"
                value={receiver}
                onChange={(e) => setReceiver(e.target.value)}
              />
              <button type="button" className="mt-1 text-xs text-sky-700 underline" onClick={() => setReceiver(order.customerName)}>
                Foi o próprio cliente ({order.customerName.split(' ')[0]})
              </button>
            </div>
            {outOfOrder && (
              <fieldset className="space-y-2 rounded-2xl bg-amber-50 p-3">
                <legend className="px-1 text-sm font-bold text-amber-900">Fora da ordem sugerida: qual o motivo?</legend>
                <div className="flex flex-wrap gap-2">
                  {OUT_OF_ORDER_REASONS.map((r) => (
                    <button
                      key={r.code}
                      type="button"
                      aria-pressed={outReason === r.code}
                      onClick={() => setOutReason(r.code)}
                      className={`rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ${outReason === r.code ? 'bg-amber-600 text-white ring-amber-600' : 'bg-white text-amber-900 ring-amber-300'}`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                {outReason === 'OUTRO' && <input className="input" placeholder="Conte rapidinho o motivo" maxLength={200} value={outNote} onChange={(e) => setOutNote(e.target.value)} />}
              </fieldset>
            )}
            <CustomerFeedback value={feedback} onChange={setFeedback} />
            <p className="text-xs text-zinc-500">Depois de confirmar, a entrega não pode ser alterada por você. Só o restaurante corrige.</p>
            <ErrorBox message={error} />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn-ghost py-3" onClick={onClose}>Voltar</button>
              <button className="btn-primary py-3" disabled={busy || code.length !== 4 || receiver.trim().length < 2 || (outOfOrder && !outReason)}>{busy ? 'Conferindo...' : 'Confirmar'}</button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

interface Feedback {
  tags: CourierFeedbackTag[];
  note: string;
}

const feedbackBody = (f: Feedback) => (f.tags.length || f.note.trim() ? { customerTags: f.tags, customerNote: f.note.trim() || undefined } : {});

/** Como foi com o cliente (opcional). Fica no pedido e no cadastro do cliente, para a loja ver. */
function CustomerFeedback({ value, onChange }: { value: Feedback; onChange: (v: Feedback) => void }) {
  const toggle = (tag: CourierFeedbackTag) => {
    const on = value.tags.includes(tag);
    const tags = on ? value.tags.filter((t) => t !== tag) : tag === 'GOOD' ? ['GOOD' as const] : [...value.tags.filter((t) => t !== 'GOOD'), tag];
    onChange({ ...value, tags });
  };
  return (
    <fieldset className="space-y-2 rounded-2xl bg-zinc-50 p-3">
      <legend className="sr-only">Como foi com o cliente</legend>
      <p className="text-sm font-semibold">Como foi com o cliente? <span className="font-normal text-zinc-500">(opcional)</span></p>
      <div className="flex flex-wrap gap-1.5">
        {COURIER_FEEDBACK_TAGS.map((t) => {
          const on = value.tags.includes(t.tag);
          return (
            <button
              key={t.tag}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(t.tag)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${on ? (t.negative ? 'border-red-500 bg-red-50 text-red-800' : 'border-emerald-500 bg-emerald-50 text-emerald-800') : 'border-zinc-200 bg-white text-zinc-700'}`}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {value.tags.some((t) => t !== 'GOOD') && (
        <input className="input" maxLength={300} placeholder="Conte rapidinho (opcional)" value={value.note} onChange={(e) => onChange({ ...value, note: e.target.value })} />
      )}
    </fieldset>
  );
}

const FAIL_OPTIONS: { reason: DeliveryFailReason; hint: string }[] = [
  { reason: 'ADDRESS_NOT_FOUND', hint: 'Não achei o endereço ou o número.' },
  { reason: 'CUSTOMER_ABSENT', hint: 'Ninguém atende, cliente dormindo ou não está.' },
  { reason: 'CUSTOMER_REFUSED', hint: 'O cliente não quis receber ou não quer mais o pedido.' },
  { reason: 'OTHER', hint: 'Explique abaixo.' },
];

/** O motoboy registra a ocorrência; o pedido volta para o restaurante, que decide reenviar ou cancelar. */
function FailDialog({ client, order, onClose, onDone }: { client: CourierClient; order: CourierOrder; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState<DeliveryFailReason | null>(null);
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState<Feedback>({ tags: [], note: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reason) return;
    setBusy(true);
    setError(null);
    try {
      await client.call(`/orders/${order.id}/fail`, { method: 'POST', body: { reason, note: note.trim() || undefined, ...feedbackBody(feedback) } });
      setOk(true);
    } catch (err) {
      const e = err as ApiError;
      setError(e.status ? e.message : `${OFFLINE_TEXT} O problema NÃO foi registrado.`);
      setBusy(false);
    }
  }

  return (
    <div className="veil fixed inset-0 z-30 flex items-end justify-center sm:items-center">
      <form role="dialog" aria-label="Tive um problema" onSubmit={submit} className="max-h-[92vh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-[28px] bg-white p-5 sm:rounded-[28px]">
        {ok ? (
          <div className="space-y-2 py-6 text-center">
            <p className="text-xl font-bold text-zinc-800">Ocorrência registrada</p>
            <p className="text-sm text-zinc-600">Volte com o pedido para o restaurante. Eles decidem se reenviam ou cancelam.</p>
            <button type="button" className="btn-primary min-h-12 w-full" onClick={onDone}>Continuar</button>
          </div>
        ) : (
          <>
            <div>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-bold">Tive um problema com o #{order.number}</h2>
                <CloseX onClick={onClose} />
              </div>
              <p className="text-sm text-zinc-600">Escolha o que aconteceu. O restaurante é avisado na hora.</p>
            </div>
            <div className="space-y-2">
              {FAIL_OPTIONS.map((opt) => (
                <label
                  key={opt.reason}
                  className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${reason === opt.reason ? 'border-red-500 bg-red-50' : 'border-zinc-200'}`}
                >
                  <input type="radio" name="reason" className="mt-1 accent-red-600" checked={reason === opt.reason} onChange={() => setReason(opt.reason)} />
                  <span>
                    <span className="block font-medium">{DELIVERY_FAIL_LABELS[opt.reason]}</span>
                    <span className="block text-xs text-zinc-500">{opt.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <div>
              <label className="label" htmlFor="fail-note">O que aconteceu? {reason === 'OTHER' ? '' : '(opcional)'}</label>
              <textarea id="fail-note" className="input" rows={2} maxLength={300} placeholder="Ex.: toquei 3 vezes e liguei, ninguém atendeu" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <CustomerFeedback value={feedback} onChange={setFeedback} />
            <ErrorBox message={error} />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn-ghost py-3" onClick={onClose}>Voltar</button>
              <button className="btn-primary bg-red-600 py-3" disabled={busy || !reason || (reason === 'OTHER' && note.trim().length < 3)}>
                {busy ? 'Enviando...' : 'Registrar'}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

/** Histórico do motoboy (só leitura): entregas e ocorrências dos últimos 30 dias. O dinheiro fica na Carteira. */
function History({ client }: { client: CourierClient }) {
  const [data, setData] = useState<CourierHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    client.call<CourierHistory>('/history')
      .then(setData)
      .catch((e: ApiError) => setError(e.message));
  }, [client]);
  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;

  const groups = new Map<string, CourierHistory['items']>();
  for (const i of data.items) {
    const day = new Date(i.createdAt).toLocaleDateString('pt-BR', { timeZone: storeTz(), weekday: 'short', day: '2-digit', month: '2-digit' });
    groups.set(day, [...(groups.get(day) ?? []), i]);
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[1fr_1fr_1.35fr] gap-2 text-center">
        <div className="card rounded-2xl px-2 py-3">
          <div className="text-2xl font-black text-emerald-600">{data.today.delivered}</div>
          <div className="text-xs text-zinc-500">entregues hoje</div>
        </div>
        <div className="card rounded-2xl px-2 py-3">
          <div className="text-2xl font-black text-red-600">{data.today.failed}</div>
          <div className="text-xs text-zinc-500">ocorrências hoje</div>
        </div>
        <div className="card rounded-2xl px-2 py-3">
          <div className="whitespace-nowrap text-base font-black leading-7 min-[360px]:text-lg">{formatBRL(data.today.feeCents)}</div>
          <div className="text-xs text-zinc-500">em entregas hoje</div>
        </div>
      </div>
      <p className="text-xs text-zinc-500">Registros dos últimos 30 dias. Depois de confirmado, só o restaurante pode alterar.</p>
      {data.items.length === 0 && <div className="card py-8 text-center text-sm text-zinc-500">Nenhuma entrega registrada ainda.</div>}
      {[...groups.entries()].map(([day, items]) => (
        <section key={day} className="space-y-2">
          <h3 className="text-sm font-semibold capitalize text-zinc-600">{day}</h3>
          {items.map((i) => (
            <article key={i.id} className={`card space-y-1 p-3 text-sm ${i.outcome === 'FAILED' ? 'border-red-200' : ''}`}>
              <header className="flex items-center justify-between gap-2">
                <b>#{i.order.number} · {i.order.customerName}</b>
                <span className="text-xs text-zinc-500">{new Date(i.createdAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })}</span>
              </header>
              {i.order.address && <div className="text-xs text-zinc-500">{i.order.address} · {i.order.zone}</div>}
              {i.outcome === 'DELIVERED' ? (
                <div className="text-emerald-700">{i.byStore ? 'Entregue, finalizada pela loja' : <>Entregue a <b>{i.receiverName}</b></>}</div>
              ) : (
                <div className="text-red-700">
                  {i.failReason ? DELIVERY_FAIL_LABELS[i.failReason] : 'Não entregue'}
                  {i.note && <span className="text-zinc-600"> · “{i.note}”</span>}
                </div>
              )}
              <div className="flex justify-between text-xs text-zinc-500">
                <span>{formatBRL(i.order.totalCents)} · {PAYMENT_METHOD_LABELS[i.order.paymentMethod]}</span>
                {i.tip && <span className="font-medium text-emerald-700">gorjeta {formatBRL(i.tip.amountCents)}{i.tip.paidOutAt ? ' (recebida)' : ''}</span>}
              </div>
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}

/**
 * Avisos da loja (item 03): os não lidos ficam abertos no topo com "Entendi" (a loja vê quem leu);
 * os já lidos ficam recolhidos em "Avisos anteriores".
 */
function Notices({ client, notices, onRead }: { client: CourierClient; notices: CourierNoticeView[]; onRead: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const unread = notices.filter((n) => !n.read);
  const read = notices.filter((n) => n.read);
  async function ok(id: string) {
    setBusy(id);
    try {
      await client.call(`/avisos/${id}/lido`, { method: 'POST' });
      onRead();
    } catch {
      // Sem internet: tenta de novo no próximo toque.
    } finally {
      setBusy(null);
    }
  }
  const card = (n: CourierNoticeView, highlight: boolean) => (
    <div key={n.id} className={`rounded-2xl px-4 py-3 ${highlight ? (n.kind === 'INCENTIVO' ? 'bg-emerald-50 ring-1 ring-emerald-200' : 'bg-amber-50 ring-1 ring-amber-200') : 'bg-zinc-50'}`}>
      <p className="text-xs font-semibold text-zinc-500">
        {COURIER_NOTICE_LABELS[n.kind]} · {new Date(n.createdAt).toLocaleDateString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit' })}
        {n.expiresAt ? ` · vale até ${new Date(n.expiresAt).toLocaleDateString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit' })}` : ''}
      </p>
      <p className="mt-0.5 font-bold text-zinc-900">{n.title}</p>
      <p className="whitespace-pre-line text-sm text-zinc-700">{n.body}</p>
      {!n.read && (
        <button className="btn-ghost mt-2 min-h-12 w-full" disabled={busy === n.id} onClick={() => void ok(n.id)}>
          {busy === n.id ? 'Salvando...' : 'Entendi'}
        </button>
      )}
    </div>
  );
  return (
    <section className="space-y-2" aria-label="Avisos da loja">
      {unread.map((n) => card(n, true))}
      {read.length > 0 && (
        <button className="w-full text-left text-xs font-medium text-zinc-500 underline" onClick={() => setOpen((v) => !v)}>
          {open ? 'Esconder avisos anteriores' : `Avisos anteriores (${read.length})`}
        </button>
      )}
      {open && read.map((n) => card(n, false))}
    </section>
  );
}
