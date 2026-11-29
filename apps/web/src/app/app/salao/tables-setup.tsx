'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SalaoTable } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

/** Cadastro das mesas (criar várias de uma vez, renomear, tirar da tela) e taxa de serviço. Dono e gerente. */
export function TablesSetup({ feeBps, onBack, onChanged }: { feeBps: number; onBack: () => void; onChanged: () => void }) {
  const [tables, setTables] = useState<SalaoTable[] | null>(null);
  const [count, setCount] = useState(10);
  const [name, setName] = useState('');
  const [fee, setFee] = useState(String(feeBps / 100).replace('.', ','));
  const [error, setError] = useState<string | null>(null);
  const [qr, setQr] = useState<{ name: string; url: string; image: string } | null>(null);
  const [qrMessage, setQrMessage] = useState('');
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTables((await api<{ tables: SalaoTable[] }>('/cardapio/salao/tables/all', { tenant: true })).tables);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setError(null);
    setSaved(null);
    try {
      await fn();
      if (ok) setSaved(ok);
      await load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const active = tables?.filter((t) => t.active) ?? [];
  const archived = tables?.filter((t) => !t.active) ?? [];

  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <button className="btn-ghost px-3" onClick={onBack} aria-label="Voltar">
          ←
        </button>
        <h1 className="text-xl font-bold">Mesas e taxa de serviço</h1>
      </div>
      <ErrorBox message={error} />
      {saved && <p className="mb-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{saved}</p>}

      <section className="card mb-4 space-y-3">
        <h2 className="font-semibold">Criar mesas</h2>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-28">
            <label className="label" htmlFor="count">Quantidade</label>
            <input id="count" className="input" inputMode="numeric" value={count} onChange={(e) => setCount(Math.min(200, Number(e.target.value.replace(/\D/g, '')) || 0))} />
          </div>
          <button className="btn-primary" disabled={count < 1} onClick={() => void run(() => api('/cardapio/salao/tables/bulk', { method: 'POST', tenant: true, body: { count } }), `Mesas 1 a ${count} prontas.`)}>
            Criar Mesa 1 a {count || '...'}
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <label className="label" htmlFor="table-name">Ou uma com nome próprio</label>
            <input id="table-name" className="input" placeholder="Ex.: Varanda 1, Balcão" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </div>
          <button
            className="btn-ghost"
            disabled={!name.trim()}
            onClick={() => void run(async () => {
              await api('/cardapio/salao/tables', { method: 'POST', tenant: true, body: { name: name.trim() } });
              setName('');
            })}
          >
            Adicionar
          </button>
        </div>
      </section>

      <section className="card mb-4">
        <h2 className="mb-2 font-semibold">Taxa de serviço</h2>
        <p className="mb-3 text-sm text-zinc-500">Sugerida no fechamento da conta; o cliente pode recusar. Vai para a equipe, fora do resultado da loja. Use 0 para não cobrar.</p>
        <div className="flex items-end gap-2">
          <div className="w-28">
            <label className="label" htmlFor="fee">Percentual</label>
            <input id="fee" className="input" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d,.]/g, ''))} />
          </div>
          <button
            className="btn-ghost"
            onClick={() => {
              const pct = Number(fee.replace(',', '.'));
              if (!Number.isFinite(pct) || pct < 0 || pct > 20) return setError('Informe um percentual entre 0 e 20.');
              void run(() => api('/cardapio/salao/service-fee', { method: 'PUT', tenant: true, body: { serviceFeeBps: Math.round(pct * 100) } }), 'Taxa de serviço salva.');
            }}
          >
            Salvar
          </button>
        </div>
      </section>

      <section className="card">
        <h2 className="mb-2 font-semibold">Mesas ({active.length})</h2>
        {!tables ? (
          <Spinner />
        ) : (
          <ul className="divide-y divide-zinc-100">
            {active.map((t) => (
              <TableRow key={t.id} table={t} onQr={() => {
                setError(null);
                setQrMessage('');
                void api<NonNullable<typeof qr>>(`/cardapio/salao/tables/${t.id}/qr?origin=${encodeURIComponent(window.location.origin)}`, { tenant: true })
                  .then(setQr).catch((e: Error) => setError(e.message));
              }} onRename={(n) => void run(() => api(`/cardapio/salao/tables/${t.id}`, { method: 'PATCH', tenant: true, body: { name: n } }))} onRemove={() => void run(() => api(`/cardapio/salao/tables/${t.id}`, { method: 'DELETE', tenant: true }), `${t.name} removida.`)} />
            ))}
          </ul>
        )}
        {archived.length > 0 && (
          <div className="mt-4 border-t border-zinc-100 pt-3">
            <p className="mb-2 text-sm text-zinc-500">Fora da tela (têm contas antigas no histórico)</p>
            <div className="flex flex-wrap gap-2">
              {archived.map((t) => (
                <button key={t.id} className="btn-ghost py-1 text-xs" onClick={() => void run(() => api(`/cardapio/salao/tables/${t.id}`, { method: 'PATCH', tenant: true, body: { active: true } }))}>
                  Voltar {t.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
      {qr && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-black/50 p-4" onClick={() => setQr(null)}>
          <section role="dialog" aria-modal="true" aria-label={`QR Code da ${qr.name}`} className="card w-full max-w-sm space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold">QR Code · {qr.name}</h2>
              <button type="button" className="btn-ghost" onClick={() => setQr(null)}>Fechar</button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr.image} alt={`QR Code da ${qr.name}`} className="mx-auto w-56 rounded-xl border border-zinc-200" />
            <input readOnly value={qr.url} aria-label="Link da mesa" className="input" onFocus={(e) => e.target.select()} />
            {['localhost', '127.0.0.1', '[::1]'].includes(new URL(qr.url).hostname) && <p className="text-xs text-amber-800">Este link funciona somente neste computador. Gere o QR pelo endereço público antes de imprimir.</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary" onClick={() => {
                if (!navigator.clipboard) { setQrMessage('Selecione e copie o link acima.'); return; }
                void navigator.clipboard.writeText(qr.url).then(() => setQrMessage('Link copiado.')).catch(() => setQrMessage('Selecione e copie o link acima.'));
              }}>Copiar link</button>
              <button type="button" className="btn-ghost" onClick={async () => {
                try {
                  const png = await (await fetch(qr.image)).blob();
                  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
                  setQrMessage('Imagem copiada.');
                } catch {
                  setQrMessage('Use Baixar PNG para salvar a imagem.');
                }
              }}>Copiar imagem</button>
              <a className="btn-ghost" href={qr.image} download={`qr-${qr.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`}>Baixar PNG</a>
              <a className="btn-ghost" href={`https://wa.me/?text=${encodeURIComponent(`${qr.name} · Cardápio e pedidos
${qr.url}`)}`} target="_blank" rel="noreferrer">Enviar link pelo WhatsApp</a>
            </div>
            <p className="text-xs text-zinc-600">Baixe o PNG para colocar o código na arte da mesa ou anexá-lo no WhatsApp.</p>
            {qrMessage && <p role="status" className="text-sm text-zinc-700">{qrMessage}</p>}
          </section>
        </div>
      )}
    </>
  );
}

function TableRow({ table, onQr, onRename, onRemove }: { table: SalaoTable; onQr: () => void; onRename: (name: string) => void; onRemove: () => void }) {
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(table.name);
  return (
    <li className="flex flex-wrap items-center gap-2 py-2">
      {edit ? (
        <>
          <input className="input flex-1" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label="Nome da mesa" />
          <button
            className="btn-primary py-1.5"
            disabled={!name.trim()}
            onClick={() => {
              onRename(name.trim());
              setEdit(false);
            }}
          >
            Salvar
          </button>
        </>
      ) : (
        <>
          <span className="flex-1 font-medium">{table.name}</span>
          {table.tab && <span className="text-xs text-orange-700">conta aberta</span>}
          <button type="button" className="btn-ghost py-1.5 text-xs" onClick={onQr}>QR Code</button>
          <button className="btn-ghost py-1.5 text-xs" onClick={() => setEdit(true)}>
            Renomear
          </button>
          <button className="btn-ghost py-1.5 text-xs text-red-600" disabled={!!table.tab} onClick={onRemove}>
            Remover
          </button>
        </>
      )}
    </li>
  );
}
