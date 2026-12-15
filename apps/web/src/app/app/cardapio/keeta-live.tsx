'use client';

import { useEffect, useState } from 'react';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';

type Test = {
  login: boolean;
  error?: string;
  linkedMerchantId?: string | null;
  ourMerchantId?: string;
  pollError?: string | null;
  pollingOn?: boolean;
  lastAutoPoll?: { at: string; received: number; error?: string } | null;
};
type ChannelEvent = { id: string; type: string; status: 'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED'; error: string | null; createdAt: string };

const STATUS: Record<ChannelEvent['status'], string> = { RECEIVED: 'Recebido', PROCESSED: 'Entrou', IGNORED: 'Ignorado', FAILED: 'Com erro' };
const TYPES: Record<string, string> = { PLACED: 'Pedido novo', CONFIRMED: 'Confirmado', DISPATCHED: 'Saiu para entrega', READY_TO_PICKUP: 'Pronto', CONCLUDED: 'Concluído', CANCELLED: 'Cancelado' };

/** Ligação real com a Keeta: conectar a loja, testar, buscar pedidos agora e últimos avisos (com reprocessar). */
export function KeetaLive() {
  const [test, setTest] = useState<Test | null>(null);
  const [events, setEvents] = useState<ChannelEvent[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadEvents = () =>
    api<ChannelEvent[]>('/cardapio/canais/keeta/eventos', { tenant: true })
      .then((l) => setEvents(l.slice(0, 8)))
      .catch(() => undefined);
  useEffect(() => {
    void loadEvents();
  }, []);

  async function run(kind: 'testar' | 'conectar' | 'buscar') {
    setError(null);
    setNotice(null);
    setBusy(kind);
    try {
      if (kind === 'testar') setTest(await api<Test>('/cardapio/canais/keeta/testar-conexao', { method: 'POST', tenant: true }));
      else if (kind === 'conectar') {
        await api('/cardapio/canais/keeta/conectar', { method: 'POST', tenant: true });
        setNotice('Loja ligada na Keeta. Agora a loja precisa autorizar o aplicativo do Restora360 no portal da Keeta.');
      } else {
        const r = await api<{ received: number }>('/cardapio/canais/keeta/buscar-eventos', { method: 'POST', tenant: true });
        setNotice(r.received ? `${r.received} aviso(s) da Keeta recebido(s).` : 'Nenhum pedido novo na Keeta.');
      }
      await loadEvents();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao falar com a Keeta.');
    } finally {
      setBusy(null);
    }
  }

  async function reprocess(id: string) {
    setError(null);
    setBusy(id);
    try {
      const r = await api<{ status: string; error: string | null }>(`/cardapio/canais/ifood/eventos/${id}/reprocessar`, { method: 'POST', tenant: true });
      setNotice(r.status === 'FAILED' ? `Ainda com erro: ${r.error}` : 'Pedido reprocessado.');
      await loadEvents();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao reprocessar.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
      <p>Integração automática: salve o número da loja na Keeta acima, clique em "Ligar loja na Keeta" e os pedidos entram sozinhos a cada 30 segundos.</p>
      <div className="flex flex-wrap gap-2">
        {(['conectar', 'testar', 'buscar'] as const).map((k) => (
          <button key={k} type="button" className="btn-ghost text-xs" disabled={!!busy} onClick={() => run(k)}>
            {busy === k ? 'Aguarde...' : k === 'conectar' ? 'Ligar loja na Keeta' : k === 'testar' ? 'Testar conexão' : 'Buscar pedidos agora'}
          </button>
        ))}
      </div>
      {test && (
        <ul className="space-y-0.5">
          {test.login ? <li className="text-emerald-700">✓ Entrou na Keeta com as chaves do sistema.</li> : <li className="text-red-700">✗ {test.error}</li>}
          {test.login && (
            <li className={test.linkedMerchantId && !test.pollError ? 'text-emerald-700' : 'text-red-700'}>
              {!test.linkedMerchantId ? '✗ Salve o número da loja na Keeta acima.' : test.pollError ? `✗ ${test.pollError}` : '✓ A Keeta aceitou a busca de pedidos desta loja.'}
            </li>
          )}
          {test.login && (
            <li className={test.pollingOn ? 'text-emerald-700' : 'text-amber-700'}>
              {test.pollingOn ? '✓ Busca automática ligada.' : '! Busca automática desligada (KEETA_POLLING_ENABLED). Use "Buscar pedidos agora".'}
            </li>
          )}
          {test.ourMerchantId && <li>Código do Restora360 para esta loja (se a Keeta pedir): {test.ourMerchantId}</li>}
        </ul>
      )}
      {notice && <p className="text-emerald-700">{notice}</p>}
      <ErrorBox message={error} />
      {events.length > 0 && (
        <div>
          <p className="font-medium text-zinc-700">Últimos avisos da Keeta</p>
          <ul className="divide-y divide-zinc-200">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-2 py-1">
                <span>{new Date(e.createdAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                <span>{TYPES[e.type] ?? e.type}</span>
                <span className={e.status === 'FAILED' ? 'text-red-700' : e.status === 'PROCESSED' ? 'text-emerald-700' : ''}>{STATUS[e.status]}</span>
                {e.status === 'FAILED' && (
                  <button type="button" className="underline" disabled={!!busy} onClick={() => reprocess(e.id)}>
                    {busy === e.id ? 'Reprocessando...' : 'Reprocessar'}
                  </button>
                )}
                {e.error && <span className="basis-full text-zinc-500">{e.error}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
