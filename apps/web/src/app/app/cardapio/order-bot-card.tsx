'use client';

import { useEffect, useRef, useState } from 'react';
import { ORDER_BOT_AI_DAILY_LIMIT, ORDER_BOT_AUDIO_DAILY_LIMIT, ORDER_BOT_AUDIO_MAX_SECONDS } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';

interface BotState {
  enabled: boolean;
  /** Monta o pedido na conversa e manda o Pix. */
  checkout: boolean;
  /** Ouve os áudios dos clientes. */
  audio: boolean;
  /** Conta de pagamento conectada (sem ela não sai Pix). */
  pixReady: boolean;
  suggestion: string | null;
  usage: { aiReplies: number; costMicros: number; aiLeftToday: number; aiEnabled: boolean; audioLeftToday: number; audioEnabled: boolean };
}

const INCOMING: Record<string, string> = {
  ON: 'Ligado: o robô já responde os clientes no WhatsApp da loja.',
  NO_WHATSAPP: 'Ligado, mas o WhatsApp da loja não está conectado. Conecte acima e ligue de novo.',
  NOT_CONFIGURED: 'Ligado. Falta a Restora360 ligar o recebimento de mensagens no servidor; avise o suporte.',
  FAILED: 'Ligado, mas o servidor de WhatsApp não respondeu agora. Desligue e ligue de novo em instantes.',
  OFF: 'Desligado: o WhatsApp da loja volta a ser só com a equipe.',
};

/** Mostra *negrito* e _itálico_ como o WhatsApp. */
function WhatsappText({ text }: { text: string }) {
  return text.split(/(\*[^*\n]+\*|(?<!\S)_[^_\n]+_)/).map((part, i) =>
    /^\*[^*\n]+\*$/.test(part) ? <strong key={i}>{part.slice(1, -1)}</strong> : /^_[^_\n]+_$/.test(part) ? <em key={i}>{part.slice(1, -1)}</em> : part,
  );
}

/** Cardápio > WhatsApp: liga o robô de pedidos (desligado por padrão). */
export function OrderBotCard() {
  const [state, setState] = useState<BotState | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [testing, setTesting] = useState(false);
  const [chat, setChat] = useState<{ q: string; a: string[] }[]>([]);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const mounted = useRef(true);

  // Saiu da tela gravando: solta o microfone e não manda nada.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      recorder.current?.stop();
    };
  }, []);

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

  const toggleCheckout = async () => {
    if (!state) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ checkout: boolean }>('/cardapio/whatsapp/robo', { method: 'PUT', tenant: true, body: { checkout: !state.checkout } });
      setState({ ...state, checkout: r.checkout });
      setNote(r.checkout ? 'Pronto: o robô monta o pedido na conversa e manda o Pix. Teste abaixo antes de divulgar.' : 'O robô volta a mandar o link do cardápio para o cliente pedir.');
      setChat([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggleAudio = async () => {
    if (!state) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ audio: boolean }>('/cardapio/whatsapp/robo', { method: 'PUT', tenant: true, body: { audio: !state.audio } });
      setState({ ...state, audio: r.audio });
      setNote(r.audio ? 'Pronto: o robô ouve os áudios dos clientes e responde por escrito.' : 'O robô deixa de responder áudios; a equipe responde.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** Grava no microfone e manda para o teste ao parar (ou no tempo máximo). */
  const record = async () => {
    if (recorder.current) {
      recorder.current.stop();
      return;
    }
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Este navegador não grava áudio. Use o Chrome ou o Safari atualizado.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError('Libere o microfone para este site no navegador e tente de novo.');
      return;
    }
    const mic = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 });
    const parts: Blob[] = [];
    const limit = setTimeout(() => mic.state !== 'inactive' && mic.stop(), (ORDER_BOT_AUDIO_MAX_SECONDS - 1) * 1000);
    mic.ondataavailable = (e) => parts.push(e.data);
    mic.onstop = () => {
      clearTimeout(limit);
      stream.getTracks().forEach((t) => t.stop());
      recorder.current = null;
      setRecording(false);
      void sendAudio(new Blob(parts, { type: mic.mimeType || 'audio/webm' }));
    };
    recorder.current = mic;
    setRecording(true);
    mic.start();
  };

  const sendAudio = async (blob: Blob) => {
    if (!mounted.current || !blob.size) return;
    setTesting(true);
    try {
      const dataUrl = await new Promise<string>((ok, fail) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = () => fail(new Error('Não consegui ler a gravação.'));
        r.readAsDataURL(blob);
      });
      const r = await api<{ heard: string | null; replies: string[] }>('/cardapio/whatsapp/robo/teste-audio', {
        method: 'POST',
        tenant: true,
        body: { audio: dataUrl.slice(dataUrl.indexOf('base64,') + 7), mimeType: blob.type, restart: !chat.length },
      });
      setChat((c) => [...c, { q: '🎤 Áudio', a: r.replies }].slice(-30));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const test = async (q: string) => {
    if (!q.trim() || testing) return;
    setTesting(true);
    setError(null);
    try {
      const r = await api<{ replies: string[] }>('/cardapio/whatsapp/robo/teste', { method: 'POST', tenant: true, body: { text: q, restart: !chat.length } });
      setChat((c) => [...c, { q, a: r.replies }].slice(-30));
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
            cardápio digital para pedir e pagar no Pix. Se você ligar a opção abaixo, ele também fecha o pedido na conversa. Quando alguém da loja responde na conversa, o robô fica quieto nela por 2 horas.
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
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={state.checkout} disabled={saving} onChange={toggleCheckout} data-testid="order-bot-checkout" />
        <span className="text-sm">
          <span className="font-medium">Montar o pedido e cobrar no Pix dentro da conversa</span>
          <span className="block text-zinc-600">
            O cliente escreve &quot;quero 2 x-burger e uma coca&quot;, o robô pergunta o que falta (tamanho, endereço, nome), mostra o total com a entrega e manda o Pix copia
            e cola. O pedido só vai para a cozinha depois de pago.
          </span>
          {state.checkout && !state.enabled && <span className="mt-1 block text-amber-700">Falta ligar o robô no botão acima para valer com os clientes.</span>}
          {state.checkout && !state.pixReady && <span className="mt-1 block text-amber-700">Conecte a conta de pagamento da loja para o Pix sair. Até lá o robô manda o link do cardápio.</span>}
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={state.audio} disabled={saving} onChange={toggleAudio} data-testid="order-bot-audio" />
        <span className="text-sm">
          <span className="font-medium">Entender áudio dos clientes</span>
          <span className="block text-zinc-600">
            O robô ouve áudios de até 1 minuto, mostra o que entendeu para o cliente conferir e responde por escrito. Até {ORDER_BOT_AUDIO_DAILY_LIMIT} áudios por dia; depois disso ele pede para escrever.
            O áudio passa por um serviço de transcrição e não fica guardado na Restora360.
          </span>
          {state.usage.audioEnabled && <span className="mt-1 block text-zinc-600">Ouvidos hoje: {ORDER_BOT_AUDIO_DAILY_LIMIT - state.usage.audioLeftToday} de {ORDER_BOT_AUDIO_DAILY_LIMIT}</span>}
          {state.audio && !state.enabled && <span className="mt-1 block text-amber-700">Falta ligar o robô no botão acima para valer com os clientes.</span>}
          {!state.usage.audioEnabled && <span className="mt-1 block text-amber-700">Falta a Restora360 ativar a transcrição no servidor. Até lá o robô pede para o cliente escrever.</span>}
        </span>
      </label>
      {note && <p className="text-sm text-emerald-700">{note}</p>}
      <div className="space-y-2 rounded-lg bg-[#efeae2] p-3 text-[#1b1411]">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-[#544b45]">Testar o robô (escreva{state.usage.audioEnabled ? ' ou fale' : ''} como se fosse o cliente; nada é enviado, criado nem cobrado)</p>
          {chat.length > 0 && (
            <button type="button" className="text-xs font-medium text-[#544b45] underline" onClick={() => setChat([])}>
              Recomeçar
            </button>
          )}
        </div>
        {chat.map((c, i) => (
          <div key={i} className="space-y-1">
            <div className="ml-auto w-fit max-w-[85%] rounded-lg bg-[#d9fdd3] px-3 py-1.5 text-sm">{c.q}</div>
            {c.a.map((a, j) => (
              <div key={j} className="w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-lg bg-[#fff] px-3 py-1.5 text-sm">
                <WhatsappText text={a} />
              </div>
            ))}
          </div>
        ))}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void test(text);
          }}
        >
          <input className="input flex-1" maxLength={500} placeholder={state.checkout ? 'Ex.: quero 2 x-burger e uma coca' : 'Ex.: boa noite, aceita pix?'} value={text} onChange={(e) => setText(e.target.value)} />
          {state.usage.audioEnabled && (
            <button type="button" className="btn-ghost" disabled={testing} onClick={record} aria-label={recording ? 'Parar e enviar o áudio' : 'Gravar áudio de teste'} data-testid="order-bot-mic">
              {recording ? '⏹ Parar' : '🎤'}
            </button>
          )}
          <button className="btn-primary" disabled={testing || recording || !text.trim()}>{testing ? '…' : 'Enviar'}</button>
        </form>
      </div>
      <ErrorBox message={error} />
    </div>
  );
}
