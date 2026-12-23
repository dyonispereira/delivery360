'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CityField } from '@/components/city-field';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

interface Settings {
  connected: boolean;
  accountName: string | null;
  storeName: string;
  needsAddress: boolean;
  hasLocation: boolean;
  city: string;
  uf: string | null;
  machines: { id: string; name: string; linked: boolean; ready: boolean; serial: string | null }[];
}
interface Found {
  terminalId: string;
  model: string;
  serial: string;
  linked: boolean;
  pdv: boolean;
  registerName: string | null;
}

const UFS = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'];
const BASE = '/cardapio/pdv/maquininhas';

/**
 * Maquininha Point do Mercado Pago em três passos: criar o caixa (nós fazemos pela API), ler o QR da máquina
 * no aplicativo do Mercado Pago (só o dono pode) e ligar no PDV.
 */
export function PointSettings({ onChange }: { onChange: () => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [form, setForm] = useState({ name: '', street: '', number: '', city: '', uf: '', location: '' });
  const [adding, setAdding] = useState(false);
  const [found, setFound] = useState<Found[] | null>(null);
  const [justLinked, setJustLinked] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = (d: Settings) => {
    setS(d);
    setForm((f) => ({ ...f, name: `Caixa ${d.machines.length + 1}`, city: f.city || d.city, uf: f.uf || d.uf || '' }));
  };
  useEffect(() => {
    api<Settings>(BASE, { tenant: true }).then(show).catch((e) => setError((e as Error).message));
  }, []);

  async function run<T>(what: string, fn: () => Promise<T>) {
    setBusy(what);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  }
  const post = (path: string, body: unknown = {}) => api<Settings>(`${BASE}${path}`, { method: 'POST', tenant: true, body });

  if (!s) return <section className="card">{error ? <ErrorBox message={error} /> : <Spinner />}</section>;

  const waiting = s.machines.find((m) => m.ready && !m.linked);
  const linked = s.machines.filter((m) => m.linked);
  const askRegister = !waiting && (adding || !linked.length);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const create = () =>
    run('caixa', async () => {
      const d = await post('/caixa', {
        name: form.name.trim(),
        ...(s.needsAddress ? { street: form.street.trim(), number: form.number.trim(), city: form.city.trim(), uf: form.uf, location: form.location.trim() || undefined } : {}),
      });
      show(d);
      setAdding(false);
      setJustLinked(false);
    });
  const search = () => run('procurar', async () => setFound(await api<Found[]>(`${BASE}/procurar`, { method: 'POST', tenant: true, body: {} })));
  const link = (terminalId: string) =>
    run(terminalId, async () => {
      show(await post('/ligar', { terminalId }));
      setFound(null);
      setJustLinked(true);
      setAdding(false);
      onChange();
    });
  const unlink = (id: string) =>
    run(id, async () => {
      show(await post(`/${id}/desligar`));
      setRemoving(null);
      setJustLinked(false);
      onChange();
    });
  const locate = () =>
    navigator.geolocation?.getCurrentPosition(
      (p) => setForm((f) => ({ ...f, location: `${p.coords.latitude.toFixed(6)}, ${p.coords.longitude.toFixed(6)}` })),
      () => setError('O navegador não liberou a localização. Cole o link do Google Maps da loja.'),
    );

  const others = found?.filter((f) => !f.linked) ?? [];
  return (
    <section className="card space-y-4">
      <div>
        <h2 className="font-semibold">Maquininha integrada (Mercado Pago Point)</h2>
        <p className="text-sm text-zinc-500">O valor vai do PDV direto para a tela da máquina e a venda fecha sozinha quando o cartão é aprovado. O dinheiro cai na conta Mercado Pago da loja.</p>
      </div>
      {!s.connected ? (
        <p className="rounded-xl bg-zinc-50 p-3 text-sm">
          Primeiro conecte a conta Mercado Pago da loja em{' '}
          <Link href="/app/cardapio?aba=loja" className="font-medium text-[var(--brand)] underline">
            Loja online, Conta de pagamento
          </Link>
          . Sem ela, continue usando a sua maquininha separada: nada muda no PDV.
        </p>
      ) : (
        <>
          <p className="text-xs text-zinc-500">
            Conta conectada: <b>{s.accountName ?? 'Mercado Pago'}</b>. A máquina precisa ser desta mesma conta.
          </p>
          {linked.length > 0 && (
            <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 px-3">
              {linked.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <b>{m.name}</b>
                    <span className="block text-xs text-zinc-500">Série {m.serial}</span>
                  </span>
                  <Badge tone="green">Ligada no PDV</Badge>
                  {removing === m.id ? (
                    <button type="button" className="text-xs font-semibold text-red-700 underline" disabled={!!busy} onClick={() => void unlink(m.id)}>
                      {busy === m.id ? 'Desligando...' : 'Confirmar'}
                    </button>
                  ) : (
                    <button type="button" className="text-xs text-zinc-500 underline" onClick={() => setRemoving(m.id)}>
                      Desligar do PDV
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {justLinked && (
            <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800" role="status">
              <b>Maquininha ligada.</b> Agora desligue e ligue a máquina uma vez. Depois, no PDV, escolha Débito ou Crédito e toque em &quot;Cobrar na maquininha&quot;.
            </p>
          )}

          {askRegister && (
            <Step n={1} title="Criar o caixa da maquininha">
              <p className="text-sm text-zinc-600">{s.needsAddress ? 'O Mercado Pago pede o endereço da loja uma única vez. Nós cadastramos lá para você.' : 'Cada maquininha usa um caixa.'}</p>
              <div className="grid grid-cols-6 gap-2">
                <Field label="Nome do caixa" span="col-span-6">
                  <input className="input bg-white" value={form.name} maxLength={40} onChange={set('name')} />
                </Field>
                {s.needsAddress && (
                  <>
                    <Field label="Rua" span="col-span-4">
                      <input className="input" value={form.street} maxLength={100} onChange={set('street')} />
                    </Field>
                    <Field label="Número" span="col-span-2">
                      <input className="input" value={form.number} maxLength={10} onChange={set('number')} />
                    </Field>
                    <Field label="Cidade" span="col-span-4">
                      <CityField label="Cidade" value={form.city} near={form.uf} onChange={(city) => setForm((f) => ({ ...f, city }))} onPick={(c) => setForm((f) => ({ ...f, city: c.name, uf: c.uf }))} />
                    </Field>
                    <Field label="Estado" span="col-span-2">
                      <select className="input" value={form.uf} onChange={set('uf')}>
                        <option value="">UF</option>
                        {UFS.map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </select>
                    </Field>
                    {!s.hasLocation && (
                      <div className="col-span-6 space-y-1">
                        <Field label="Localização da loja (link do Google Maps)" span="">
                          <input className="input" value={form.location} maxLength={1000} placeholder="Cole o link ou use o botão abaixo" onChange={set('location')} />
                        </Field>
                        <button type="button" className="text-sm text-[var(--brand)] underline" onClick={locate}>
                          Estou na loja: usar a localização deste aparelho
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-primary flex-1"
                  disabled={!!busy || form.name.trim().length < 2 || (s.needsAddress && (!form.street.trim() || !form.number.trim() || !form.city.trim() || !form.uf || (!s.hasLocation && !form.location.trim())))}
                  onClick={() => void create()}
                >
                  {busy === 'caixa' ? 'Criando...' : 'Criar caixa'}
                </button>
                {adding && (
                  <button type="button" className="btn-ghost" onClick={() => setAdding(false)}>
                    Voltar
                  </button>
                )}
              </div>
            </Step>
          )}

          {waiting && (
            <Step n={2} title={`Ler o QR da máquina e escolher "${waiting.name}"`}>
              <ol className="list-decimal space-y-1 pl-5 text-sm text-zinc-700">
                <li>Ligue a maquininha na internet e avance até aparecer um QR Code na tela dela.</li>
                <li>
                  No celular, abra o aplicativo do Mercado Pago na conta <b>{s.accountName ?? 'da loja'}</b> e leia esse QR.
                </li>
                <li>
                  Escolha a loja <b>{s.storeName}</b> e o caixa <b>{waiting.name}</b>, e confirme.
                </li>
              </ol>
            </Step>
          )}

          {(waiting || adding || !linked.length) && (
            <Step n={waiting ? 3 : null} title={waiting ? 'Ligar no PDV' : 'Já usa uma Point nesta conta?'}>
              <button type="button" className="btn-ghost w-full" disabled={!!busy} onClick={() => void search()}>
                {busy === 'procurar' ? 'Procurando...' : waiting ? 'Já li o QR, procurar a maquininha' : 'Procurar maquininha da conta'}
              </button>
              {found && others.length === 0 && <p className="text-sm text-amber-800">Nenhuma maquininha nova na conta. Confira se o QR foi lido com a conta {s.accountName ?? 'da loja'} e procure de novo.</p>}
              {others.map((f) => (
                <div key={f.terminalId} className="space-y-2 rounded-xl border border-zinc-200 p-3 text-sm">
                  <p>
                    <b>{f.model}</b> · série {f.serial}
                    {f.registerName ? ` · ${f.registerName}` : ''}
                  </p>
                  <p className="text-xs text-zinc-500">Ligada no PDV, ela passa a receber o valor pelo sistema. Para voltar a digitar o valor nela, é só desligar do PDV aqui.</p>
                  <button type="button" className="btn-primary w-full" disabled={!!busy} onClick={() => void link(f.terminalId)}>
                    {busy === f.terminalId ? 'Ligando...' : 'Ligar no PDV'}
                  </button>
                </div>
              ))}
            </Step>
          )}
          {linked.length > 0 && !waiting && !adding && (
            <button type="button" className="text-sm text-[var(--brand)] underline" onClick={() => { setAdding(true); setFound(null); }}>
              + Adicionar outra maquininha
            </button>
          )}
        </>
      )}
      <ErrorBox message={error} />
    </section>
  );
}

function Step({ n, title, children }: { n: number | null; title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 rounded-xl bg-zinc-50 p-3">
      <h3 className="text-sm font-semibold">
        {n && <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--brand-solid)] text-xs text-white">{n}</span>}
        {title}
      </h3>
      {children}
    </div>
  );
}

function Field({ label, span, children }: { label: string; span: string; children: React.ReactNode }) {
  return (
    <label className={`block ${span}`}>
      <span className="label">{label}</span>
      {children}
    </label>
  );
}
