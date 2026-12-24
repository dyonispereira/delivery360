'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import type { AccountSecurity } from '@delivery360/shared';
import { Icon, Wordmark } from '@/components/icons';
import { Popup } from '@/components/popup';
import { ErrorBox, Spinner } from '@/components/ui';
import { api, session } from '@/lib/api';
import { goToGoogle } from '@/lib/google-login';
import { homeFor, useSession } from '@/lib/session-context';

/** O que está aberto no cartão dos 2 fatores. Uma coisa por vez. */
type Panel =
  | { at: 'inicio' }
  | { at: 'senha' }
  | { at: 'qr'; secret: string; image: string }
  | { at: 'codigos'; codes: string[] }
  | { at: 'desligar' }
  | { at: 'renovar' };

/** Segurança da conta: cada pessoa (dono, funcionário, garçom ou equipe) cuida da sua. */
export default function AccountPage() {
  const { user, loading } = useSession();
  const router = useRouter();
  const [data, setData] = useState<AccountSecurity | null>(null);
  const [panel, setPanel] = useState<Panel>({ at: 'inicio' });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [google, setGoogle] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!loading && !user) router.replace('/login');
  }, [loading, user, router]);

  const load = useCallback(() => api<AccountSecurity>('/auth/security').then(setData).catch((e: Error) => setError(e.message)), []);
  useEffect(() => {
    if (!user) return;
    void load();
    const back = new URLSearchParams(window.location.search).get('google');
    if (back) {
      setGoogle(back === 'ligado' ? { ok: true, text: 'Google ligado. Na próxima vez, é só tocar em Continuar com o Google.' } : { ok: false, text: back });
      window.history.replaceState(null, '', '/conta');
    }
  }, [user, load]);

  if (!user || (!data && !error)) return <Spinner />;

  function show(next: Panel) {
    setPanel(next);
    setPassword('');
    setCode('');
    setError(null);
  }

  /** Trava o botão, mostra o erro no lugar e devolve se deu certo. */
  async function run(action: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }
  const send = <T,>(path: string, body: object = {}) => api<T>(`/auth/${path}`, { method: 'POST', body });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (panel.at === 'senha') {
        const { secret, uri } = await send<{ secret: string; uri: string }>('two-factor/setup', { password });
        show({ at: 'qr', secret, image: await QRCode.toDataURL(uri, { width: 400, margin: 1 }) });
      } else if (panel.at === 'qr') {
        const { recoveryCodes } = await send<{ recoveryCodes: string[] }>('two-factor/enable', { code });
        show({ at: 'codigos', codes: recoveryCodes });
        await load();
      } else if (panel.at === 'renovar') {
        const { recoveryCodes } = await send<{ recoveryCodes: string[] }>('two-factor/recovery-codes', { password, code });
        show({ at: 'codigos', codes: recoveryCodes });
        await load();
      } else if (panel.at === 'desligar') {
        setData(await send<AccountSecurity>('two-factor/disable', { password, code }));
        session.setDevice(null);
        show({ at: 'inicio' });
      }
    });
  };

  const passwordField = (
    <div>
      <label className="label" htmlFor="senha">Sua senha</label>
      <input id="senha" type="password" className="input min-h-11 text-base" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
    </div>
  );
  const codeField = (label: string, focus = false) => (
    <div>
      <label className="label" htmlFor="codigo">{label}</label>
      <input id="codigo" className="input min-h-11 text-base font-semibold tracking-widest" autoComplete="one-time-code" autoFocus={focus} required value={code} onChange={(e) => setCode(e.target.value)} />
    </div>
  );
  const buttons = (label: string) => (
    <div className="flex gap-2">
      <button className="btn-primary min-h-11" disabled={saving}>{saving ? 'Conferindo...' : label}</button>
      <button type="button" className="btn-ghost min-h-11" onClick={() => show({ at: 'inicio' })}>Cancelar</button>
    </div>
  );

  const on = data?.twoFactor.enabled;
  return (
    <div className="min-h-dvh">
      <header className="on-dark bg-[image:var(--grad-night)]">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-3">
          <Wordmark dark />
          <Link href={homeFor(user)} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-[var(--noite-text)] hover:text-white">
            <Icon name="chevronLeft" className="h-4 w-4" /> Voltar ao sistema
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-2xl space-y-3 px-4 py-5">
        <div>
          <h1 className="text-2xl font-bold">Segurança da conta</h1>
          <p className="text-sm text-zinc-500">{user.name}, {user.email}</p>
        </div>

        <section className="card space-y-3" aria-labelledby="t-2f">
          <div className="flex items-start gap-3">
            <Icon name="shield" className={`mt-0.5 h-6 w-6 shrink-0 ${on ? 'text-emerald-600' : 'text-zinc-400'}`} />
            <div className="min-w-0 flex-1">
              <h2 id="t-2f" className="font-semibold">2 fatores</h2>
              <p className="text-sm text-zinc-600">
                {on
                  ? 'Ligado. Além da senha, o login pede o código do seu celular.'
                  : 'Além da senha, o login pede um código de 6 números do seu celular. Quem descobrir a senha não entra.'}
              </p>
            </div>
            {on && <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">Ligado</span>}
          </div>

          {panel.at === 'inicio' && !on && <button className="btn-primary min-h-11" onClick={() => show({ at: 'senha' })}>Ligar os 2 fatores</button>}
          {panel.at === 'inicio' && on && data && (
            <>
              <p className={`text-sm ${data.twoFactor.recoveryLeft < 3 ? 'font-medium text-amber-700' : 'text-zinc-600'}`}>
                {data.twoFactor.recoveryLeft === 0
                  ? 'Você não tem mais códigos de reserva. Gere novos para não ficar de fora se perder o celular.'
                  : `Códigos de reserva sem usar: ${data.twoFactor.recoveryLeft}.`}
              </p>
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost" onClick={() => show({ at: 'renovar' })}>Gerar novos códigos de reserva</button>
                {data.twoFactor.trustedDevices > 0 && (
                  <button className="btn-ghost" disabled={saving} onClick={() => void run(async () => { setData(await send<AccountSecurity>('two-factor/forget-devices')); session.setDevice(null); })}>
                    Voltar a pedir o código em todos os aparelhos ({data.twoFactor.trustedDevices})
                  </button>
                )}
                <button className="btn-ghost text-red-700" onClick={() => show({ at: 'desligar' })}>Desligar</button>
              </div>
            </>
          )}

          {panel.at === 'senha' && <form onSubmit={submit} className="max-w-sm space-y-3">{passwordField}<ErrorBox message={error} />{buttons('Continuar')}</form>}

          {panel.at === 'qr' && (
            <form onSubmit={submit} className="grid gap-4 sm:grid-cols-[12.5rem_1fr]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={panel.image} alt="QR code para o app autenticador" className="w-50 rounded-xl border border-zinc-200" />
              <div className="space-y-3">
                <ol className="list-decimal space-y-1 pl-5 text-sm text-zinc-700">
                  <li>Instale um app autenticador no celular, como o Google Authenticator ou o Microsoft Authenticator.</li>
                  <li>No app, toque em adicionar e leia este QR code.</li>
                  <li>Digite aqui os 6 números que aparecem.</li>
                </ol>
                <details className="text-sm text-zinc-600">
                  <summary className="cursor-pointer py-1">Estou neste mesmo celular ou não consigo ler</summary>
                  <p>No app, escolha digitar a chave e copie:</p>
                  <p className="select-all break-all font-semibold text-zinc-900">{panel.secret.match(/.{1,4}/g)!.join(' ')}</p>
                </details>
                {codeField('Código de 6 números', true)}
                <ErrorBox message={error} />
                {buttons('Ligar')}
              </div>
            </form>
          )}

          {panel.at === 'codigos' && <RecoveryCodes codes={panel.codes} email={user.email} onDone={() => show({ at: 'inicio' })} />}

          {(panel.at === 'desligar' || panel.at === 'renovar') && (
            <form onSubmit={submit} className="max-w-sm space-y-3">
              <p className="text-sm text-zinc-600">{panel.at === 'desligar' ? 'Depois disso, o login volta a pedir só a senha.' : 'Os códigos antigos deixam de valer.'}</p>
              {passwordField}
              {codeField('Código do app ou de reserva')}
              <ErrorBox message={error} />
              {buttons(panel.at === 'desligar' ? 'Desligar' : 'Gerar códigos')}
            </form>
          )}
          {panel.at === 'inicio' && <ErrorBox message={error} />}
        </section>

        <ChangePassword />

        {data && (data.google.available || data.google.linked) && (
          <section className="card flex flex-wrap items-center gap-3" aria-labelledby="t-g">
            <div className="min-w-0 flex-1 basis-60">
              <h2 id="t-g" className="font-semibold">Entrar com o Google</h2>
              <p className="text-sm text-zinc-600">{data.google.linked ? 'Ligado a esta conta.' : 'Ligue a sua conta do Google para entrar sem digitar a senha.'}</p>
              {google && <p role="status" className={`mt-1 text-sm font-medium ${google.ok ? 'text-emerald-700' : 'text-red-700'}`}>{google.text}</p>}
            </div>
            {data.google.linked ? (
              <button className="btn-ghost" disabled={saving} onClick={() => void run(async () => { setData(await send<AccountSecurity>('google/unlink')); setGoogle(null); })}>Desligar</button>
            ) : (
              <button className="btn-ghost" disabled={saving} onClick={() => void run(() => goToGoogle('link'))}>Ligar o Google</button>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

/** Trocar a senha derruba as outras sessões abertas; esta continua com a chave nova. */
function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ password: '', newPassword: '', again: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const field = (key: keyof typeof form, label: string, autoComplete: string) => (
    <div>
      <label className="label" htmlFor={`senha-${key}`}>{label}</label>
      <input id={`senha-${key}`} type="password" className="input min-h-11 text-base" autoComplete={autoComplete} required minLength={key === 'password' ? undefined : 8} maxLength={key === 'password' ? 200 : 72}
        value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </div>
  );
  const close = () => {
    setOpen(false);
    setForm({ password: '', newPassword: '', again: '' });
    setError(null);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (form.newPassword !== form.again) return setError('As duas senhas novas estão diferentes.');
    setSaving(true);
    setError(null);
    try {
      const { accessToken } = await api<{ accessToken: string }>('/auth/password', { method: 'POST', body: { password: form.password, newPassword: form.newPassword } });
      session.setToken(accessToken);
      setDone(true);
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card space-y-3" aria-labelledby="t-senha">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 id="t-senha" className="font-semibold">Senha</h2>
          <p className="text-sm text-zinc-600">Ao trocar, os outros aparelhos em que você entrou pedem a senha nova.</p>
        </div>
        <button className="btn-ghost" onClick={() => { setOpen(true); setDone(false); }}>Trocar a senha</button>
      </div>
      {done && <p role="status" className="text-sm font-medium text-emerald-700">Senha trocada.</p>}
      {open && (
        <Popup size="md" title="Trocar a senha" onClose={close}>
        <form onSubmit={submit} className="space-y-3">
          {field('password', 'Senha atual', 'current-password')}
          {field('newPassword', 'Senha nova (mínimo 8 caracteres)', 'new-password')}
          {field('again', 'Repita a senha nova', 'new-password')}
          <ErrorBox message={error} />
          <div className="flex gap-2 pt-1">
            <button className="btn-primary min-h-11" disabled={saving}>{saving ? 'Salvando...' : 'Trocar a senha'}</button>
            <button type="button" className="btn-ghost min-h-11" disabled={saving} onClick={close}>Cancelar</button>
          </div>
        </form>
        </Popup>
      )}
    </section>
  );
}

/** Aparecem uma vez só: depois o sistema guarda apenas a conferência deles. */
function RecoveryCodes({ codes, email, onDone }: { codes: string[]; email: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [kept, setKept] = useState(false);
  const text = `Códigos de reserva da Restora360 (${email})\nCada um vale uma vez.\n\n${codes.join('\n')}\n`;
  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-700"><strong>Guarde estes códigos agora.</strong> Eles não aparecem de novo. Se perder o celular, cada um vale para entrar uma vez.</p>
      <ul className="grid max-w-md grid-cols-2 gap-x-6 gap-y-1 rounded-xl bg-zinc-100 p-4 font-semibold tabular-nums">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>{copied ? 'Copiados' : 'Copiar'}</button>
        <a className="btn-ghost" download="codigos-restora360.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`}>Baixar</a>
      </div>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="checkbox" className="h-5 w-5" checked={kept} onChange={(e) => setKept(e.target.checked)} />
        Já guardei os códigos
      </label>
      <button className="btn-primary min-h-11" disabled={!kept} onClick={onDone}>Concluir</button>
    </div>
  );
}
