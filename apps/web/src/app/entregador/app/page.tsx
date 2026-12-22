'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatCpf, isValidCpf, newPinProblem, normalizeCpf } from '@delivery360/shared';
import { api, ApiError } from '@/lib/api';
import { ErrorBox, Spinner } from '@/components/ui';
import { BrandMark, Icon } from '@/components/icons';
import { CourierScreen, OFFLINE_TEXT, type CourierClient } from '../courier-screen';
import { InstallCourier } from '../install-courier';
import { forgetPush } from '../push-card';

interface Link { courierId: string; courierName: string; storeName: string; logoUrl: string | null }
interface LoginResult { session: string; mustChangePin: boolean; links: Link[] }
interface Me { cpf: string; mustChangePin: boolean; links: Link[] }

const SESSION_KEY = 'r360.motoboy.session';
const STORE_KEY = 'r360.motoboy.loja';
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* sem storage */ } },
};

/** Chamada do app: sem o login da equipe, com a sessão do motoboy no cabeçalho próprio. */
function call<T>(path: string, session: string | null, opts: { method?: string; body?: unknown } = {}) {
  return api<T>(`/public/courier-app${path}`, { ...opts, anonymous: true, headers: session ? { 'x-courier-session': session } : undefined });
}
const message = (e: unknown) => ((e as ApiError).status ? (e as Error).message : OFFLINE_TEXT);

type Stage =
  | { name: 'loading' }
  | { name: 'login'; notice?: string }
  | { name: 'forgot' }
  | { name: 'change'; tempPin: string | null }
  | { name: 'choose' }
  | { name: 'work'; courierId: string };

/**
 * App Restora360 Motoboy (endereço fixo /entregador/app, atalho /motoboy): entra com CPF e senha
 * de 6 números e abre direto em Minhas entregas. O link secreto (/entregador/<código>) continua valendo.
 */
export default function MotoboyAppPage() {
  const [session, setSession] = useState<string | null>(null);
  const [links, setLinks] = useState<Link[]>([]);
  const [stage, setStage] = useState<Stage>({ name: 'loading' });
  const [error, setError] = useState<string | null>(null);

  /** Abre a loja certa: a última usada, a única ou a lista para escolher. */
  const enter = useCallback((s: string, r: { mustChangePin: boolean; links: Link[] }, tempPin: string | null) => {
    store.set(SESSION_KEY, s);
    setSession(s);
    setLinks(r.links);
    if (r.mustChangePin) return setStage({ name: 'change', tempPin });
    // Tocou no aviso de uma loja: abre direto nela.
    const last = new URLSearchParams(window.location.search).get('loja') ?? store.get(STORE_KEY);
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
    const pick = r.links.find((l) => l.courierId === last) ?? (r.links.length === 1 ? r.links[0] : null);
    setStage(pick ? { name: 'work', courierId: pick.courierId } : { name: 'choose' });
  }, []);

  const leave = useCallback((notice?: string) => {
    store.set(SESSION_KEY, null);
    setSession(null);
    setLinks([]);
    setStage({ name: 'login', notice });
  }, []);

  // Sessão guardada no celular: confere no servidor antes de abrir.
  const resume = useCallback(() => {
    const saved = store.get(SESSION_KEY);
    if (!saved) return setStage({ name: 'login' });
    setError(null);
    setStage({ name: 'loading' });
    call<Me>('/me', saved)
      .then((me) => enter(saved, me, null))
      .catch((e: ApiError) => {
        if (e.status === 401) leave(e.message);
        else if (!e.status) setError(OFFLINE_TEXT);
        else setError(e.message);
      });
  }, [enter, leave]);
  useEffect(resume, [resume]);

  async function logout() {
    const s = session;
    leave();
    void forgetPush();
    if (s) await call('/logout', s, { method: 'POST' }).catch(() => undefined);
  }

  const current = stage.name === 'work' ? links.find((l) => l.courierId === stage.courierId) : null;
  const client = useMemo<CourierClient | null>(() => {
    if (!session || stage.name !== 'work') return null;
    const base = `/couriers/${stage.courierId}`;
    return { key: stage.courierId, call: (path, opts) => call(`${base}${path}`, session, opts) };
  }, [session, stage]);
  const onAuthError = useCallback((e: ApiError) => (e.status === 401 ? leave(e.message) : resume()), [leave, resume]);
  // Lembra a última loja para abrir direto nela da próxima vez.
  const workingAt = stage.name === 'work' ? stage.courierId : null;
  useEffect(() => { if (workingAt) store.set(STORE_KEY, workingAt); }, [workingAt]);

  if (stage.name === 'work' && client) {
    return (
      <CourierScreen
        key={client.key}
        client={client}
        onAuthError={onAuthError}
        actions={
          <div className="flex items-center gap-2 text-sm">
            {links.length > 1 && (
              <button type="button" className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-white/10 px-3 font-semibold ring-1 ring-white/15" onClick={() => setStage({ name: 'choose' })}>
                <Icon name="store" className="h-4 w-4" /> Trocar loja{current ? ` (${current.storeName})` : ''}
              </button>
            )}
            <button type="button" className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-white/10 px-4 font-semibold ring-1 ring-white/15" onClick={() => void logout()}>
              <Icon name="logout" className="h-4 w-4" /> Sair
            </button>
          </div>
        }
      />
    );
  }

  return (
    <div className="min-h-dvh bg-[#f7f5f2]">
      <header className="relative overflow-hidden rounded-b-[28px] bg-[image:var(--grad-night)] px-4 pb-6 pt-8 text-white">
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-orange-500/30 blur-3xl" />
        <div className="relative mx-auto flex max-w-md items-center gap-3">
          <BrandMark className="h-12 w-12" />
          <div>
            <p className="text-xs font-medium text-orange-200/80">Restora360</p>
            <h1 className="text-2xl font-black tracking-tight">Motoboy</h1>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-md space-y-4 px-4 pt-5 pb-[max(2rem,env(safe-area-inset-bottom))]">
        {stage.name === 'loading' && (error ? (
          <div className="space-y-3">
            <ErrorBox message={error} />
            <button className="btn-primary w-full rounded-2xl py-4 text-base" onClick={resume}>Tentar de novo</button>
          </div>
        ) : <Spinner />)}
        {stage.name === 'login' && <LoginForm notice={stage.notice} onForgot={() => setStage({ name: 'forgot' })} onDone={(r, pin) => enter(r.session, r, pin)} />}
        {stage.name === 'forgot' && <ForgotForm onBack={() => setStage({ name: 'login' })} onDone={(r) => enter(r.session, r, null)} />}
        {stage.name === 'change' && session && (
          <ChangePinForm
            session={session}
            tempPin={stage.tempPin}
            onDone={() => enter(session, { mustChangePin: false, links }, null)}
            onLogout={() => void logout()}
          />
        )}
        {stage.name === 'choose' && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold">Escolha a loja</h2>
            {links.map((l) => (
              <button
                key={l.courierId}
                className="flex min-h-16 w-full items-center gap-3 rounded-2xl bg-white p-4 text-left ring-1 ring-zinc-200 active:bg-zinc-50"
                onClick={() => setStage({ name: 'work', courierId: l.courierId })}
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-600"><Icon name="store" className="h-6 w-6" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-bold">{l.storeName}</span>
                  <span className="block truncate text-xs text-zinc-500">Entrar como {l.courierName}</span>
                </span>
                <Icon name="arrow" className="h-5 w-5 text-zinc-400" />
              </button>
            ))}
            <button className="btn-ghost w-full py-3" onClick={() => void logout()}><Icon name="logout" className="h-4 w-4" /> Sair</button>
          </section>
        )}
        {(stage.name === 'login' || stage.name === 'forgot') && <InstallCourier />}
      </main>
    </div>
  );
}

/** Campo da senha de 6 números: teclado numérico, aceita zero à esquerda e tem mostrar/ocultar. */
function PinInput({ id, label, value, onChange, autoComplete, autoFocus }: { id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <div className="relative">
        <input
          id={id}
          className="input rounded-2xl py-3.5 pr-24 text-2xl font-bold tracking-[0.4em]"
          type={show ? 'text' : 'password'}
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          placeholder="••••••"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        />
        <button
          type="button"
          className="absolute inset-y-1 right-1 rounded-xl px-3 text-sm font-semibold text-zinc-600 active:bg-zinc-100"
          aria-pressed={show}
          aria-controls={id}
          onClick={() => setShow((s) => !s)}
        >
          {show ? 'Ocultar' : 'Mostrar'}
        </button>
      </div>
    </div>
  );
}

function CpfInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div>
      <label className="label" htmlFor="cpf">CPF</label>
      <input
        id="cpf"
        className="input rounded-2xl py-3.5 text-xl font-semibold tracking-wide"
        inputMode="numeric"
        autoComplete="username"
        autoFocus={autoFocus}
        placeholder="000.000.000-00"
        value={formatCpf(value)}
        onChange={(e) => onChange(normalizeCpf(e.target.value))}
      />
    </div>
  );
}

function LoginForm({ notice, onForgot, onDone }: { notice?: string; onForgot: () => void; onDone: (r: LoginResult, pin: string) => void }) {
  const [cpf, setCpf] = useState('');
  const [pin, setPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!isValidCpf(cpf)) return setError('CPF inválido. Confira os 11 números.');
    if (pin.length !== 6) return setError('A senha tem 6 números.');
    setSaving(true);
    setError(null);
    try {
      onDone(await call<LoginResult>('/login', null, { method: 'POST', body: { cpf, pin } }), pin);
    } catch (err) {
      setError(message(err));
      setPin('');
      setSaving(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit}>
      <div>
        <h2 className="text-xl font-black">Entrar</h2>
        <p className="text-sm text-zinc-600">Use o CPF e a senha que a loja liberou para você.</p>
      </div>
      {notice && <p role="status" className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{notice}</p>}
      <CpfInput value={cpf} onChange={setCpf} autoFocus />
      <PinInput id="pin" label="Senha (6 números)" value={pin} onChange={setPin} autoComplete="current-password" />
      <ErrorBox message={error} />
      <button className="btn-primary w-full rounded-2xl py-4 text-lg" disabled={saving}>{saving ? 'Entrando...' : 'Entrar'}</button>
      <button type="button" className="w-full py-3 text-sm font-semibold text-orange-700 underline" onClick={onForgot}>Esqueci minha senha</button>
    </form>
  );
}

/** Esqueci minha senha: código no WhatsApp cadastrado na loja + senha nova. */
function ForgotForm({ onBack, onDone }: { onBack: () => void; onDone: (r: LoginResult) => void }) {
  const [cpf, setCpf] = useState('');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!isValidCpf(cpf)) return setError('CPF inválido. Confira os 11 números.');
    setSaving(true);
    setError(null);
    try {
      await call('/forgot', null, { method: 'POST', body: { cpf } });
      setSent(true);
    } catch (err) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const problem = newPinProblem(pin) ?? (pin !== again ? 'As duas senhas não são iguais.' : null);
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      onDone(await call<LoginResult>('/reset', null, { method: 'POST', body: { cpf, code, newPin: pin } }));
    } catch (err) {
      setError(message(err));
      setSaving(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={sent ? save : send}>
      <div>
        <h2 className="text-xl font-black">Esqueci minha senha</h2>
        <p className="text-sm text-zinc-600">
          {sent
            ? 'Se o CPF tiver acesso, mandamos um código para o WhatsApp que a loja cadastrou. Não chegou em 2 minutos? Peça para a loja gerar uma senha provisória.'
            : 'Mandamos um código para o seu WhatsApp cadastrado na loja.'}
        </p>
      </div>
      {!sent ? (
        <CpfInput value={cpf} onChange={setCpf} autoFocus />
      ) : (
        <>
          <div>
            <label className="label" htmlFor="code">Código do WhatsApp</label>
            <input id="code" className="input rounded-2xl py-3.5 text-center text-2xl font-black tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} autoFocus />
          </div>
          <PinInput id="new-pin" label="Senha nova (6 números)" value={pin} onChange={setPin} autoComplete="new-password" />
          <PinInput id="new-pin-2" label="Repita a senha nova" value={again} onChange={setAgain} autoComplete="new-password" />
        </>
      )}
      <ErrorBox message={error} />
      <button className="btn-primary w-full rounded-2xl py-4 text-lg" disabled={saving || (sent && code.length !== 6)}>
        {saving ? 'Enviando...' : sent ? 'Salvar senha nova' : 'Mandar código'}
      </button>
      <button type="button" className="btn-ghost w-full py-3" onClick={onBack}>Voltar</button>
    </form>
  );
}

/** Primeiro acesso: troca a senha provisória que a loja passou por uma só do motoboy. */
function ChangePinForm({ session, tempPin, onDone, onLogout }: { session: string; tempPin: string | null; onDone: () => void; onLogout: () => void }) {
  const [current, setCurrent] = useState(tempPin ?? '');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = newPinProblem(pin, current) ?? (pin !== again ? 'As duas senhas não são iguais.' : null);
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      await call('/pin', session, { method: 'POST', body: { currentPin: current, newPin: pin } });
      onDone();
    } catch (err) {
      setError(message(err));
      setSaving(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit}>
      <div>
        <h2 className="text-xl font-black">Crie sua senha</h2>
        <p className="text-sm text-zinc-600">A senha da loja era provisória. Escolha 6 números que só você sabe (evite 123456 ou números iguais).</p>
      </div>
      {!tempPin && <PinInput id="temp-pin" label="Senha provisória" value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />}
      <PinInput id="new-pin" label="Senha nova (6 números)" value={pin} onChange={setPin} autoComplete="new-password" autoFocus={!!tempPin} />
      <PinInput id="new-pin-2" label="Repita a senha nova" value={again} onChange={setAgain} autoComplete="new-password" />
      <ErrorBox message={error} />
      <button className="btn-primary w-full rounded-2xl py-4 text-lg" disabled={saving}>{saving ? 'Salvando...' : 'Salvar e entrar'}</button>
      <button type="button" className="btn-ghost w-full py-3" onClick={onLogout}>Sair</button>
    </form>
  );
}
