'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ARRIVED_MESSAGE, CHAT_MAX_LENGTH, CUSTOMER_QUICK_MESSAGES } from '@delivery360/shared';
import { api, ApiError } from '@/lib/api';
import { storeTz } from '@/lib/timezone';

/** Uma mensagem do chat da entrega, como a API devolve. */
export interface ChatMessage {
  id: string;
  sender: 'COURIER' | 'CUSTOMER';
  senderName: string;
  body: string;
  createdAt: string;
  readAt: string | null;
  mine?: boolean;
  whatsapp?: string | null;
}

export interface ChatView {
  open: boolean;
  status: string;
  courierName?: string;
  courierNear?: boolean;
  messages: ChatMessage[];
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' });

/**
 * Conversa (balões + respostas rápidas + campo de texto). Usada no app do motoboy e na página do pedido do cliente.
 * O botão de enviar trava durante o envio para não mandar em dobro.
 */
export function ChatThread({
  messages,
  open,
  quick,
  onSend,
  emptyText,
  closedText,
}: {
  messages: ChatMessage[];
  open: boolean;
  quick: readonly string[];
  onSend: (text: string) => Promise<void>;
  emptyText: string;
  closedText: string;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length]);

  async function send(value: string) {
    const clean = value.trim();
    if (!clean || sending) return;
    setSending(true);
    setError(null);
    try {
      await onSend(clean);
      setText('');
    } catch (e) {
      setError(e instanceof ApiError && e.status ? e.message : 'Sem conexão. Tente de novo.');
    } finally {
      setSending(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void send(text);
  }

  // Respostas rápidas que ainda não foram usadas por este lado.
  const used = new Set(messages.filter((m) => m.mine).map((m) => m.body));
  const chips = quick.filter((q) => !used.has(q));

  return (
    <div className="space-y-3">
      <div className="max-h-72 space-y-2 overflow-y-auto rounded-2xl bg-zinc-50 p-3" aria-live="polite">
        {messages.length === 0 && <p className="py-4 text-center text-sm text-zinc-500">{emptyText}</p>}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm ${m.mine ? 'rounded-br-md bg-orange-500 text-white' : 'rounded-bl-md bg-white text-zinc-900 ring-1 ring-zinc-200'}`}>
              {!m.mine && <div className="text-[11px] font-bold text-orange-700">{m.senderName}</div>}
              <div className="whitespace-pre-wrap break-words">{m.body}</div>
              <div className={`mt-0.5 text-right text-[10px] ${m.mine ? 'text-orange-100' : 'text-zinc-400'}`}>
                {time(m.createdAt)}
                {m.mine && (m.readAt ? ' · visto' : ' · enviado')}
              </div>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      {open ? (
        <>
          {chips.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {chips.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={sending}
                  onClick={() => void send(q)}
                  className="rounded-full border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs font-semibold text-orange-800 disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          )}
          <form onSubmit={submit} className="flex gap-2">
            <input
              className="input flex-1"
              value={text}
              maxLength={CHAT_MAX_LENGTH}
              onChange={(e) => setText(e.target.value)}
              placeholder="Escreva uma mensagem"
              aria-label="Mensagem"
            />
            <button className="btn-primary px-4" disabled={sending || !text.trim()}>
              {sending ? 'Enviando…' : 'Enviar'}
            </button>
          </form>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </>
      ) : (
        <p className="text-center text-xs text-zinc-500">{closedText}</p>
      )}
    </div>
  );
}

/** Página do pedido: o cliente conversa com o motoboy enquanto o pedido está a caminho. */
export function CustomerDeliveryChat({ code }: { code: string }) {
  const [view, setView] = useState<ChatView | null>(null);
  const path = `/public/orders/${encodeURIComponent(code)}/chat`;

  const load = useCallback(() => {
    api<ChatView>(path, { anonymous: true }).then(setView).catch(() => undefined);
  }, [path]);

  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (!document.hidden) load();
    }, 4000);
    return () => clearInterval(t);
  }, [load]);

  if (!view) return null;
  const courier = view.courierName ?? 'O entregador';
  const arrived = view.courierNear || view.messages.some((m) => m.sender === 'COURIER' && m.body === ARRIVED_MESSAGE);

  return (
    <section className="card space-y-3" aria-label="Conversa com o entregador">
      <div>
        <h2 className="font-semibold">💬 Fale com o entregador</h2>
        {arrived && view.open ? (
          <p className="mt-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-900">
            🛵 {courier} chegou na frente do seu endereço.
          </p>
        ) : (
          <p className="text-xs text-zinc-500">Use para combinar a entrega (portaria, número, ponto de referência).</p>
        )}
      </div>
      <ChatThread
        messages={view.messages}
        open={view.open}
        quick={CUSTOMER_QUICK_MESSAGES}
        emptyText={`Nenhuma mensagem ainda. ${courier} pode escrever quando chegar.`}
        closedText="A conversa fecha quando o pedido é entregue."
        onSend={async (text) => setView(await api<ChatView>(path, { method: 'POST', body: { text }, anonymous: true }))}
      />
    </section>
  );
}

const WHATSAPP_LABELS: Record<string, string> = {
  SENT: 'avisado no WhatsApp',
  NO_WHATSAPP: 'WhatsApp da loja desconectado',
  NO_PHONE: 'sem celular para aviso',
  FAILED: 'aviso no WhatsApp falhou',
};

/** Detalhe do pedido na loja: a conversa do motoboy com o cliente (só leitura). Some quando não houve conversa. */
export function StoreChatLog({ orderId }: { orderId: string }) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);

  useEffect(() => {
    api<{ messages: ChatMessage[] }>(`/entregas/orders/${orderId}/chat`, { tenant: true })
      .then((r) => setMessages(r.messages))
      .catch(() => setMessages([]));
  }, [orderId]);

  if (!messages?.length) return null;
  return (
    <div className="mt-3 space-y-1">
      <h4 className="font-medium">💬 Conversa do motoboy com o cliente</h4>
      <ul className="space-y-1 rounded-lg bg-zinc-50 p-2 text-xs">
        {messages.map((m) => (
          <li key={m.id}>
            <span className="text-zinc-500">{time(m.createdAt)}</span> · <b>{m.sender === 'COURIER' ? `🛵 ${m.senderName}` : `👤 ${m.senderName}`}</b>: {m.body}
            {m.whatsapp && <span className="text-zinc-500"> ({WHATSAPP_LABELS[m.whatsapp] ?? m.whatsapp})</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
