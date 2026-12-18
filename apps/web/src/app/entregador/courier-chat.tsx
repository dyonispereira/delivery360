'use client';

import { useCallback, useEffect, useState } from 'react';
import { ARRIVED_MESSAGE, COURIER_QUICK_MESSAGES } from '@delivery360/shared';
import { ChatThread, type ChatView } from '@/components/delivery-chat';
import type { CourierClient } from './courier-screen';

/** Situação do chat de um pedido no app do motoboy (vem do servidor junto com as entregas). */
export interface CourierChatInfo {
  open: boolean;
  unread: number;
  /** GPS a até 200 m do endereço do cliente. */
  near: boolean;
}

/**
 * Botões do chat no cartão da entrega: quando o GPS mostra que chegou, destaca "Cheguei · avisar o cliente"
 * (manda a mensagem pronta e abre a conversa); sempre há "Chat com o cliente", com as mensagens novas.
 */
export function CourierChatButtons({
  client,
  orderId,
  chat,
  customerName,
  onChanged,
}: {
  client: CourierClient;
  orderId: string;
  chat?: CourierChatInfo;
  customerName: string;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [arrivedSent, setArrivedSent] = useState(false);
  if (!chat?.open) return null;

  async function arrived() {
    setBusy(true);
    setError(null);
    try {
      await client.call(`/orders/${orderId}/chat`, { method: 'POST', body: { text: ARRIVED_MESSAGE } });
      setArrivedSent(true);
      setOpen(true);
    } catch {
      setError('A mensagem não saiu. Tente de novo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {chat.near && !arrivedSent && (
        <div className="space-y-2 rounded-2xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
          <p className="text-sm font-bold text-emerald-900">📍 Você está na frente do endereço.</p>
          <button className="btn-primary w-full rounded-2xl bg-emerald-600 py-3 text-base" disabled={busy} onClick={arrived}>
            {busy ? 'Avisando...' : '🛵 Cheguei · avisar o cliente'}
          </button>
          {error && <p className="text-xs text-red-600">{error}</p>}
        </div>
      )}
      <button className="btn-ghost relative w-full rounded-2xl border border-zinc-200 py-3" onClick={() => setOpen(true)}>
        💬 Chat com o cliente
        {chat.unread > 0 && (
          <span className="ml-2 rounded-full bg-red-600 px-2 py-0.5 text-xs font-bold text-white" aria-label={`${chat.unread} mensagens novas`}>
            {chat.unread}
          </span>
        )}
      </button>
      {open && (
        <CourierChatSheet
          client={client}
          orderId={orderId}
          customerName={customerName}
          onClose={() => {
            setOpen(false);
            onChanged();
          }}
        />
      )}
    </>
  );
}

function CourierChatSheet({ client, orderId, customerName, onClose }: { client: CourierClient; orderId: string; customerName: string; onClose: () => void }) {
  const [view, setView] = useState<ChatView | null>(null);
  const [offline, setOffline] = useState(false);
  const path = `/orders/${orderId}/chat`;

  const load = useCallback(() => {
    client
      .call<ChatView>(path)
      .then((v) => {
        setView(v);
        setOffline(false);
      })
      .catch(() => setOffline(true));
  }, [client, path]);

  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (!document.hidden) load();
    }, 4000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <section role="dialog" aria-label="Chat com o cliente" onClick={(e) => e.stopPropagation()} className="max-h-[92vh] w-full max-w-md space-y-3 overflow-y-auto rounded-t-[28px] bg-white p-5 sm:rounded-[28px]">
        <header className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold">💬 Chat com {customerName.split(' ')[0]}</h2>
            <p className="text-xs text-zinc-500">O cliente vê na página do pedido e recebe aviso no WhatsApp.</p>
          </div>
          <button className="btn-ghost rounded-xl px-3 py-1.5 text-sm" onClick={onClose}>
            Fechar
          </button>
        </header>
        {offline && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">Sem conexão. A conversa atualiza quando a internet voltar.</p>}
        {view ? (
          <ChatThread
            messages={view.messages}
            open={view.open}
            quick={COURIER_QUICK_MESSAGES}
            emptyText="Nenhuma mensagem ainda. Avise o cliente quando chegar."
            closedText="A conversa fechou: o pedido não está mais a caminho."
            onSend={async (text) => setView(await client.call<ChatView>(path, { method: 'POST', body: { text } }))}
          />
        ) : (
          <p className="py-6 text-center text-sm text-zinc-500">Carregando...</p>
        )}
      </section>
    </div>
  );
}
