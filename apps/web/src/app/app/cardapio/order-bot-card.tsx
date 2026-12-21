'use client';

import { useEffect, useState } from 'react';
import { ORDER_BOT_AI_DAILY_LIMIT } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';

interface BotState {
  enabled: boolean;
  suggestion: string | null;
  usage: { aiReplies: number; costMicros: number; aiLeftToday: number; aiEnabled: boolean };
}

const INCOMING: Record<string, string> = {
  ON: 'Ligado: o robô já responde os clientes no WhatsApp da loja.',
  NO_WHATSAPP: 'Ligado, mas o WhatsApp da loja não está conectado. Conecte acima e ligue de novo.',
  NOT_CONFIGURED: 'Ligado. Falta a Restora360 ligar o recebimento de mensagens no servidor; avise o suporte.',
  FAILED: 'Ligado, mas o servidor de WhatsApp não respondeu agora. Desligue e ligue de novo em instantes.',
  OFF: 'Desligado: o WhatsApp da loja volta a ser só com a equipe.',
};

/** Cardápio > WhatsApp: liga o robô de pedidos (desligado por padrão). */
export function OrderBotCard() {
  const [state, setState] = useState<BotState | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [testing, setTesting] = useState(false);
  const [chat, setChat] = useState<{ q: string; a: string }[]>([]);

  useEffect(() => {
    api<BotState>('/cardapio/whatsapp/robo', { tenant: true })
      .then(setState)
      .catch((e: Error) => setError(e.message));
  }, []);

  const toggle = async () => {
    if (!state) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ enabled: boolean; incoming: string }>('/cardapio/whatsapp/robo', { method: 'PUT', tenant: true, body: { enabled: !state.enabled } });
      setState({ ...state, enabled: r.enabled });
      setNote(INCOMING[r.incoming] ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const test = async (q: string) => {
    if (!q.trim() || testing) return;
    setTesting(true);
    setError(null);
    try {
      const r = await api<{ reply: string }>('/cardapio/whatsapp/robo/teste', { method: 'POST', tenant: true, body: { text: q } });
      setChat((c) => [...c, { q, a: r.reply }].slice(-6));
      setText('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  if (!state) return error ? <ErrorBox message={error} /> : null;
  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 p-4" data-testid="order-bot-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl">
          <h3 className="font-semibold">Robô de pedidos no WhatsApp</h3>
          <p className="text-sm text-zinc-600">
            Responde os clientes na hora: manda o cardápio, horário, entrega e formas de pagamento, sugere o prato que dá mais lucro e leva o cliente ao
            cardápio digital para pedir e pagar no Pix. Quando alguém da loja responde na conversa, o robô fica quieto nela por 2 horas.
          </p>
        </div>
        <button className={state.enabled ? 'btn-ghost' : 'btn-primary'} disabled={saving} onClick={toggle}>
          {saving ? 'Salvando…' : state.enabled ? 'Desligar robô' : 'Ligar robô'}
        </button>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        <span className={`rounded-full px-2 py-0.5 ${state.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-zinc-100 text-zinc-600'}`}>{state.enabled ? 'Ligado' : 'Desligado'}</span>
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">
          {state.suggestion ? `Sugestão da casa: ${state.suggestion}` : 'Sem sugestão: cadastre a ficha técnica dos pratos'}
        </span>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">
          {state.usage.aiEnabled ? `Respostas com IA hoje: ${ORDER_BOT_AI_DAILY_LIMIT - state.usage.aiLeftToday} de ${ORDER_BOT_AI_DAILY_LIMIT}` : 'IA desligada: só respostas prontas'}
        </span>
      </div>
      {note && <p className="text-sm text-emerald-700">{note}</p>}
      <div className="space-y-2 rounded-lg bg-[#efeae2] p-3">
        <p className="text-xs font-medium text-zinc-600">Testar o robô (escreva como se fosse o cliente; nada é enviado)</p>
        {chat.map((c, i) => (
          <div key={i} className="space-y-1">
            <div className="ml-auto w-fit max-w-[85%] rounded-lg bg-[#d9fdd3] px-3 py-1.5 text-sm">{c.q}</div>
            <div className="w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-lg bg-white px-3 py-1.5 text-sm">{c.a}</div>
          </div>
        ))}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void test(text);
          }}
        >
          <input className="input flex-1" maxLength={500} placeholder="Ex.: boa noite, aceita pix?" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn-primary" disabled={testing || !text.trim()}>{testing ? '…' : 'Enviar'}</button>
        </form>
      </div>
      <ErrorBox message={error} />
    </div>
  );
}
