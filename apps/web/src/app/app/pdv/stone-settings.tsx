'use client';

import { useEffect, useState } from 'react';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';
import { useCurrentTenant } from '../tenant-context';

type Status = 'DISABLED' | 'TESTING' | 'ACTIVE';
interface Settings {
  connected: boolean;
  status: Status;
  mode: 'LIST' | 'DIRECT';
  stoneCode: string | null;
  keyLast4: string | null;
  lastWebhookAt: string | null;
  webhook: { url: string; user: string; password: string } | null;
  machines: { id: string; name: string; serial: string | null }[];
}

const BASE = '/cardapio/pdv/stone';
const STATUS: { id: Status; label: string; hint: string }[] = [
  { id: 'DISABLED', label: 'Desligada', hint: 'O PDV não mostra a Stone.' },
  { id: 'TESTING', label: 'Em homologação', hint: 'Já cobra de verdade. Use valores baixos e estorne na máquina.' },
  { id: 'ACTIVE', label: 'Ativa', hint: 'Liberada pela Stone para o dia a dia.' },
];

/** Maquininha Stone (Connect): a chave da conta da loja, as máquinas e quando ela aparece no PDV. Só o dono altera. */
export function StoneSettings({ onChange }: { onChange: () => void }) {
  const tenant = useCurrentTenant();
  const canEdit = tenant.role === 'OWNER' || tenant.role === null;
  const [s, setS] = useState<Settings | null>(null);
  const [key, setKey] = useState('');
  const [stoneCode, setStoneCode] = useState('');
  const [editKey, setEditKey] = useState(false);
  const [machine, setMachine] = useState({ name: 'Balcão', serial: '' });
  const [confirm, setConfirm] = useState<string | null>(null);
  const [showHook, setShowHook] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = (d: Settings) => {
    setS(d);
    setStoneCode(d.stoneCode ?? '');
  };
  useEffect(() => {
    api<Settings>(BASE, { tenant: true }).then(show).catch((e) => setError((e as Error).message));
  }, []);

  async function run(what: string, path: string, method: 'POST' | 'PUT', body: unknown, done?: () => void) {
    setBusy(what);
    setError(null);
    try {
      show(await api<Settings>(`${BASE}${path}`, { method, tenant: true, body }));
      done?.();
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!s) return <section className="card">{error ? <ErrorBox message={error} /> : <Spinner />}</section>;
  const status = STATUS.find((x) => x.id === s.status)!;
  const askKey = !s.connected || editKey;
  const saveKey = () => run('chave', '', 'PUT', { secretKey: key.trim(), stoneCode: stoneCode.trim() }, () => (setKey(''), setEditKey(false)));

  return (
    <section className="card space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Maquininha integrada (Stone)</h2>
          <p className="text-sm text-zinc-500">O valor sai do PDV e aparece como pedido na maquininha. A venda fecha quando a Stone confirma. O dinheiro cai na conta Stone da loja.</p>
        </div>
        <Badge tone={s.status === 'ACTIVE' ? 'green' : s.status === 'TESTING' ? 'amber' : 'zinc'}>{s.connected ? status.label : 'Não conectada'}</Badge>
      </div>

      {!canEdit && <p className="rounded-xl bg-zinc-50 p-3 text-sm">Só o dono da loja altera a conta Stone.</p>}

      {askKey ? (
        canEdit && (
          <div className="space-y-3 rounded-xl bg-zinc-50 p-3">
            {!s.connected && (
              <p className="text-sm text-zinc-600">
                Antes, a Stone precisa ativar o <b>Connect Stone 2.0</b> na conta da loja. Depois, no painel da Stone, abra Desenvolvimento, Chaves, e copie a chave secreta.
              </p>
            )}
            <label className="block">
              <span className="label">Chave secreta (começa com sk_)</span>
              <input className="input bg-white" type="password" autoComplete="off" value={key} maxLength={220} onChange={(e) => setKey(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">StoneCode (opcional)</span>
              <input className="input bg-white" inputMode="numeric" value={stoneCode} maxLength={20} onChange={(e) => setStoneCode(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <button type="button" className="btn-primary flex-1" disabled={!!busy || key.trim().length < 11} onClick={() => void saveKey()}>
                {busy === 'chave' ? 'Conferindo na Stone...' : 'Conferir e salvar'}
              </button>
              {editKey && (
                <button type="button" className="btn-ghost" onClick={() => (setEditKey(false), setKey(''))}>
                  Voltar
                </button>
              )}
            </div>
          </div>
        )
      ) : (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-zinc-600">
          <span>
            Chave terminada em <b>{s.keyLast4}</b>
            {s.stoneCode ? ` · StoneCode ${s.stoneCode}` : ''}
          </span>
          {canEdit && (
            <>
              <button type="button" className="text-xs underline" onClick={() => setEditKey(true)}>
                Trocar chave
              </button>
              <button type="button" className={`text-xs underline ${confirm === 'conta' ? 'font-semibold text-red-700' : ''}`} disabled={!!busy} onClick={() => (confirm === 'conta' ? void run('conta', '/desconectar', 'POST', {}, () => setConfirm(null)) : setConfirm('conta'))}>
                {confirm === 'conta' ? 'Confirmar: desconectar' : 'Desconectar'}
              </button>
            </>
          )}
        </p>
      )}

      {s.connected && (
        <>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Maquininhas</h3>
            {s.machines.length > 0 && (
              <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 px-3">
                {s.machines.map((m) => (
                  <li key={m.id} className="flex items-center gap-2 py-2.5 text-sm">
                    <span className="min-w-0 flex-1">
                      <b>{m.name}</b>
                      <span className="block text-xs text-zinc-500">Série {m.serial}</span>
                    </span>
                    {canEdit && (
                      <button type="button" className={`text-xs underline ${confirm === m.id ? 'font-semibold text-red-700' : 'text-zinc-500'}`} disabled={!!busy} onClick={() => (confirm === m.id ? void run(m.id, `/maquininhas/${m.id}/remover`, 'POST', {}, () => setConfirm(null)) : setConfirm(m.id))}>
                        {confirm === m.id ? 'Confirmar' : 'Remover'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <div className="grid grid-cols-6 items-end gap-2">
                <label className="col-span-2 block">
                  <span className="label">Nome</span>
                  <input className="input" value={machine.name} maxLength={40} onChange={(e) => setMachine({ ...machine, name: e.target.value })} />
                </label>
                <label className="col-span-2 block">
                  <span className="label">Número de série</span>
                  <input className="input" value={machine.serial} maxLength={40} placeholder="Etiqueta atrás" onChange={(e) => setMachine({ ...machine, serial: e.target.value })} />
                </label>
                <button type="button" className="btn-ghost col-span-2" disabled={!!busy || machine.name.trim().length < 2 || machine.serial.trim().length < 5} onClick={() => void run('maquina', '/maquininhas', 'POST', machine, () => setMachine({ name: `Caixa ${s.machines.length + 2}`, serial: '' }))}>
                  {busy === 'maquina' ? 'Salvando...' : 'Adicionar'}
                </button>
              </div>
            )}
          </div>

          {canEdit && s.machines.length > 0 && (
            <>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Uso no PDV</h3>
                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Uso no PDV">
                  {STATUS.map((x) => (
                    <button key={x.id} type="button" role="radio" aria-checked={s.status === x.id} disabled={!!busy} onClick={() => void run('status', '', 'PUT', { status: x.id })} className={`rounded-xl border px-2 py-2 text-sm font-medium disabled:opacity-60 ${s.status === x.id ? 'border-[var(--brand)] bg-orange-50 ring-1 ring-[var(--brand)]' : 'border-zinc-200 bg-white'}`}>
                      {x.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-zinc-500">{status.hint}</p>
              </div>
              <label className="block">
                <span className="label">Como o valor chega na maquininha</span>
                <select className="input" value={s.mode} disabled={!!busy} onChange={(e) => void run('modo', '', 'PUT', { mode: e.target.value })}>
                  <option value="LIST">Lista de pedidos: o caixa abre o pedido na máquina</option>
                  <option value="DIRECT">Direto na tela (só se a Stone liberou para a loja)</option>
                </select>
              </label>
            </>
          )}

          {s.webhook && (
            <div className="space-y-2 rounded-xl bg-zinc-50 p-3 text-sm">
              <p>
                <b>Aviso automático:</b>{' '}
                {s.lastWebhookAt ? `funcionando, último em ${new Date(s.lastWebhookAt).toLocaleString('pt-BR', { timeZone: storeTz(), dateStyle: 'short', timeStyle: 'short' })}.` : 'ainda não recebemos nenhum. Sem ele também funciona, só confirma alguns segundos depois.'}{' '}
                <button type="button" className="underline" onClick={() => setShowHook(!showHook)}>
                  {showHook ? 'Esconder' : 'Ver dados para a Stone'}
                </button>
              </p>
              {showHook && (
                <dl className="space-y-1 text-xs text-zinc-600">
                  <p>No painel da Stone: Configurações, Webhooks, Criar. Eventos charge.paid e charge.refunded, com autenticação.</p>
                  <div>
                    <dt className="inline font-semibold">Endereço: </dt>
                    <dd className="inline break-all">{s.webhook.url}</dd>
                  </div>
                  <div>
                    <dt className="inline font-semibold">Usuário: </dt>
                    <dd className="inline break-all">{s.webhook.user}</dd>
                  </div>
                  <div>
                    <dt className="inline font-semibold">Senha: </dt>
                    <dd className="inline break-all">{s.webhook.password}</dd>
                  </div>
                </dl>
              )}
            </div>
          )}
        </>
      )}
      <ErrorBox message={error} />
    </section>
  );
}
