'use client';

import { useMemo, useState } from 'react';
import { ErrorBox, Spinner } from '@/components/ui';
import { BrandMark } from '@/components/icons';
import { session } from '@/lib/api';
import { useSession } from '@/lib/session-context';
import { InstallCourier } from '../../entregador/install-courier';
import { OwnerDay } from '../owner-day';

/** App do dono no celular: mesmo e-mail e senha do painel; só dono e gerente. */
export default function OwnerAppPage() {
  const { user, loading } = useSession();
  const [chosen, setChosen] = useState<string | null>(null);
  const stores = useMemo(
    () => (user?.tenants ?? []).filter((t) => (t.role === 'OWNER' || t.role === 'MANAGER') && (t.status === 'ACTIVE' || t.status === 'SUSPENDED')),
    [user],
  );

  if (loading) return <Spinner />;
  if (!user) return <OwnerLogin />;
  if (!stores.length) {
    const waiting = user.tenants.some((t) => t.status === 'ONBOARDING');
    return (
      <Shell>
        <div className="card space-y-3 rounded-3xl p-6">
          <h2 className="text-lg font-bold">{waiting ? 'Sua loja está sendo configurada' : 'Este app é do dono e do gerente'}</h2>
          <p className="text-sm text-zinc-600">
            {waiting ? 'Avisamos pelo WhatsApp assim que estiver liberada.' : 'Seu acesso não é de dono nem de gerente. Use o painel da loja.'}
          </p>
          {!waiting && <a className="btn-primary w-full py-3" href="/">Abrir o painel</a>}
          <button className="btn-ghost w-full py-3" onClick={leave}>Entrar com outra conta</button>
        </div>
      </Shell>
    );
  }

  const saved = chosen ?? session.getTenantId();
  const store = stores.find((t) => t.id === saved) ?? stores[0];
  return (
    <OwnerDay
      key={store.id}
      store={store}
      stores={stores}
      userName={user.name}
      onStore={(id) => {
        session.setTenantId(id);
        setChosen(id);
      }}
      onLeave={leave}
    />
  );
}

/** Sai e continua no app (o "Sair" do painel leva para a outra tela de login). */
function leave() {
  session.clear();
  window.location.href = '/dono/app';
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="on-dark flex min-h-dvh items-center justify-center bg-[image:var(--grad-night)] px-4 py-10">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex flex-col items-center gap-3 text-center text-white">
          <BrandMark className="h-14 w-14 rounded-2xl" />
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Restora<span className="text-fire">360</span></h1>
            <p className="text-sm text-zinc-300">O dia da sua loja no celular.</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}

function OwnerLogin() {
  const { login, verifyCode } = useSession();
  /** Conta com 2 fatores: a senha passou e falta o código. */
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (ticket) {
        await verifyCode(ticket, code, trust);
        return;
      }
      const res = await login(email, password, true);
      if ('ticket' in res) {
        setTicket(res.ticket);
        setBusy(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao entrar.');
      setBusy(false);
    }
  }

  if (ticket)
    return (
      <Shell>
        <form onSubmit={submit} className="card space-y-4 rounded-3xl p-6">
          <p className="text-sm text-zinc-600">Abra o app autenticador e digite os 6 números da Restora360. Sem o celular, use um código de reserva.</p>
          <div>
            <label className="label" htmlFor="code">Código</label>
            <input id="code" className="input py-3 text-center text-xl font-bold tracking-widest" autoFocus autoComplete="one-time-code" autoCapitalize="characters" required value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="h-5 w-5" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
            Não pedir neste aparelho por 30 dias
          </label>
          <ErrorBox message={error} />
          <button className="btn-primary w-full py-3 text-base" disabled={busy}>{busy ? 'Conferindo…' : 'Confirmar'}</button>
          <button type="button" className="btn-ghost w-full py-3" onClick={() => { setTicket(null); setCode(''); setPassword(''); setError(null); }}>Voltar</button>
        </form>
      </Shell>
    );

  return (
    <Shell>
      <form onSubmit={submit} className="card space-y-4 rounded-3xl p-6">
        <p className="text-sm text-zinc-600">Use o mesmo e-mail e senha do painel. O celular fica conectado por 30 dias.</p>
        {/* 16 px nos campos: abaixo disso o iPhone dá zoom sozinho. */}
        <div>
          <label className="label" htmlFor="email">E-mail</label>
          <input id="email" type="email" inputMode="email" autoCapitalize="none" className="input py-3 text-base" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <div className="flex items-baseline justify-between">
            <label className="label" htmlFor="password">Senha</label>
            <button type="button" className="text-xs font-semibold text-orange-700" onClick={() => setShow((s) => !s)}>{show ? 'Esconder' : 'Mostrar'}</button>
          </div>
          <input id="password" type={show ? 'text' : 'password'} className="input py-3 text-base" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <ErrorBox message={error} />
        <button className="btn-primary w-full py-3 text-base" disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</button>
      </form>
      <InstallCourier sw="/dono/sw.js" />
    </Shell>
  );
}
