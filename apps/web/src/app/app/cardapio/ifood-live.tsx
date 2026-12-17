'use client';

import { useEffect, useState } from 'react';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';

type Test = {
  login: boolean;
  error?: string;
  merchants?: { id: string; name: string | null }[];
  linkedMerchantId?: string | null;
  linkedFound?: boolean;
  pollingOn?: boolean;
  lastAutoPoll?: { at: string; received: number; error?: string } | null;
};

type ChannelEvent = { id: string; type: string; orderExternalId: string | null; status: 'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED'; error: string | null; createdAt: string };

const STATUS: Record<ChannelEvent['status'], string> = { RECEIVED: 'Recebido', PROCESSED: 'Entrou', IGNORED: 'Ignorado', FAILED: 'Com erro' };
const TYPES: Record<string, string> = { PLACED: 'Pedido novo', CONFIRMED: 'Confirmado', DISPATCHED: 'Saiu para entrega', READY_TO_PICKUP: 'Pronto', CONCLUDED: 'Concluído', CANCELLED: 'Cancelado' };

/** Ligação real com o iFood: teste da conexão, busca de pedidos agora e últimos avisos recebidos (com reprocessar). */
export function IfoodLive() {
  const [test, setTest] = useState<Test | null>(null);
  const [events, setEvents] = useState<ChannelEvent[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [orderId, setOrderId] = useState('');

  const loadEvents = () =>
    api<ChannelEvent[]>('/cardapio/canais/ifood/eventos', { tenant: true })
      .then((l) => setEvents(l.slice(0, 8)))
      .catch(() => undefined);
  useEffect(() => {
    void loadEvents();
  }, []);

  async function run(kind: 'testar' | 'buscar') {
    setError(null);
    setNotice(null);
    setBusy(kind);
    try {
      if (kind === 'testar') setTest(await api<Test>('/cardapio/canais/ifood/testar-conexao', { method: 'POST', tenant: true }));
      else {
        const r = await api<{ received: number; acknowledged: number }>('/cardapio/canais/ifood/buscar-eventos', { method: 'POST', tenant: true });
        setNotice(r.received ? `${r.received} aviso(s) do iFood recebido(s).` : 'Nenhum pedido novo no iFood.');
        await loadEvents();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao falar com o iFood.');
    } finally {
      setBusy(null);
    }
  }

  async function importOrder() {
    setError(null);
    setNotice(null);
    setBusy('importar');
    try {
      const r = await api<{ status: string; error?: string | null; duplicated?: boolean }>('/cardapio/canais/ifood/pedidos/importar', { method: 'POST', tenant: true, body: { orderId: orderId.trim() } });
      if (r.duplicated) setNotice('Este pedido já tinha sido trazido.');
      else if (r.status === 'FAILED') setError(r.error ?? 'Não deu para trazer o pedido.');
      else setNotice(r.error ? r.error : 'Pedido trazido do iFood. Veja no Painel de pedidos.');
      setOrderId('');
      await loadEvents();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao trazer o pedido.');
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
      <p>Integração automática: os pedidos do iFood entram sozinhos a cada 30 segundos, pelo código da loja acima.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost text-xs" disabled={!!busy} onClick={() => run('testar')}>
          {busy === 'testar' ? 'Testando...' : 'Testar conexão'}
        </button>
        <button type="button" className="btn-ghost text-xs" disabled={!!busy} onClick={() => run('buscar')}>
          {busy === 'buscar' ? 'Buscando...' : 'Buscar pedidos agora'}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <input className="input flex-1 text-xs" placeholder="ID do pedido no iFood (se não entrou sozinho)" value={orderId} onChange={(e) => setOrderId(e.target.value)} />
        <button type="button" className="btn-ghost text-xs" disabled={!!busy || orderId.trim().length < 36} onClick={importOrder}>
          {busy === 'importar' ? 'Trazendo...' : 'Trazer pedido'}
        </button>
      </div>
      {test && (
        <ul className="space-y-0.5">
          {test.login ? <li className="text-emerald-700">✓ Entrou no iFood com as chaves do sistema.</li> : <li className="text-red-700">✗ {test.error}</li>}
          {test.login && (
            <li className={test.linkedFound ? 'text-emerald-700' : 'text-red-700'}>
              {test.linkedFound
                ? '✓ A loja deste código autorizou o Restora360.'
                : test.linkedMerchantId
                  ? `✗ O código salvo não está entre as lojas liberadas: ${(test.merchants ?? []).map((m) => `${m.name ?? 'loja'} (${m.id})`).join(', ') || 'nenhuma'}.`
                  : '✗ Salve o código da loja acima.'}
            </li>
          )}
          {test.login && (
            <li className={test.pollingOn ? 'text-emerald-700' : 'text-amber-700'}>
              {test.pollingOn ? '✓ Busca automática ligada.' : '! Busca automática desligada (IFOOD_POLLING_ENABLED). Use "Buscar pedidos agora".'}
            </li>
          )}
          {test.login && test.pollingOn && (
            <li className={test.lastAutoPoll?.error ? 'text-red-700' : 'text-zinc-600'}>
              {test.lastAutoPoll
                ? `Última busca automática: ${new Date(test.lastAutoPoll.at).toLocaleTimeString('pt-BR', { timeZone: storeTz() })} (${test.lastAutoPoll.received} aviso(s))${test.lastAutoPoll.error ? ` com erro: ${test.lastAutoPoll.error}` : ''}.`
                : 'A busca automática ainda não rodou desde que o sistema ligou (roda a cada 30 s).'}
            </li>
          )}
        </ul>
      )}
      {notice && <p className="text-emerald-700">{notice}</p>}
      <ErrorBox message={error} />
      {events.length > 0 && (
        <div>
          <p className="font-medium text-zinc-700">Últimos avisos do iFood</p>
          <ul className="divide-y divide-zinc-200">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-2 py-1">
                <span>{new Date(e.createdAt).toLocaleString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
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
