'use client';

import { useEffect, useRef, useState } from 'react';
import { BRAND_COMPANY, BRAND_NAME, type MeResponse } from '@delivery360/shared';
import { Icon } from '@/components/icons';
import { Scene, type SceneMode } from './scene';
import css from './login.module.css';

/** Senha certa: ou a pessoa já entrou, ou a conta pede o código do celular. */
export type LoginResult = { user: MeResponse } | { needsCode: true };

/** O que a tela sabe fazer. Sem `google`, o botão do Google não aparece. */
export interface LoginActions {
  password: (email: string, password: string) => Promise<LoginResult>;
  google?: () => Promise<LoginResult>;
  code: (code: string, trustDevice: boolean) => Promise<MeResponse>;
}

const HELP = 'contato@restora360.com.br';
/** O mesmo CNPJ do rodapé do site. */
const CNPJ = '64.269.893/0001-58';
const DIGITS = 6;
/** Tempo da câmera chegar perto da casa e a tela clarear antes de ir para o painel. */
const OPENING_MS = 900;

export function LoginScreen({ actions, resume, onEnter }: {
  actions: LoginActions;
  /** Login que já começou em outro lugar (volta do Google): roda ao abrir a tela. */
  resume?: () => Promise<LoginResult>;
  onEnter: (user: MeResponse) => void;
}) {
  const codeRef = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<'senha' | 'codigo' | 'ok'>('senha');
  const [mode, setMode] = useState<SceneMode>(resume ? 'conferindo' : 'normal');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const [code, setCode] = useState('');
  const [reserve, setReserve] = useState(false);
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const busy = mode === 'conferindo' || mode === 'aceso';

  useEffect(() => {
    if (step === 'codigo') codeRef.current?.focus();
  }, [step, reserve]);

  const resumed = useRef(false);
  useEffect(() => {
    if (!resume || resumed.current) return;
    resumed.current = true;
    void run(resume, true);
  });

  // Foi ao Google e voltou pelo botão do navegador: a página volta como estava, então solta o "Conferindo...".
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => e.persisted && setMode('normal');
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  function enter(user: MeResponse) {
    setName(user.name.split(' ')[0]);
    setStep('ok');
    setMode('aceso');
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.setTimeout(() => onEnter(user), still ? 0 : OPENING_MS);
  }

  async function run(action: () => Promise<LoginResult>, first = false) {
    if (busy && !first) return;
    setMode('conferindo');
    setError(null);
    try {
      const res = await action();
      if ('user' in res) return enter(res.user);
      setCode('');
      setStep('codigo');
      setMode('normal');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível entrar. Tente de novo.');
      setMode('erro');
      setCode('');
      window.setTimeout(() => codeRef.current?.focus(), 0);
    }
  }

  const sendCode = (value: string) =>
    run(async () => ({ user: await actions.code(value, trust) }));

  function typeCode(raw: string) {
    if (mode === 'erro') setMode('normal');
    setError(null);
    if (reserve) return setCode(raw.toUpperCase());
    const next = raw.replace(/\D/g, '').slice(0, DIGITS);
    setCode(next);
    if (next.length === DIGITS) void sendCode(next);
  }

  function typing(set: (v: string) => void) {
    return (e: React.ChangeEvent<HTMLInputElement>) => {
      set(e.target.value);
        if (mode === 'erro') setMode('normal');
      setError(null);
    };
  }

  function back() {
    setStep('senha');
    setPassword('');
    setCode('');
    setReserve(false);
    setError(null);
    setMode('normal');
  }

  const problem = error && (
    <p role="alert" className={css.error}>
      <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
      {error}
    </p>
  );

  return (
    <main className={css.page} aria-label="Entrar no Restora360">
      <Scene mode={mode} />
      <div className={css.card} data-erro={mode === 'erro'}>
        {step === 'senha' && (
          <form
            key="senha"
            className={css.step}
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => actions.password(email, password));
            }}
          >
            <h1 className={css.title}>Entre no seu restaurante</h1>
            <label className={css.label} htmlFor="email">E-mail</label>
            <input id="email" type="email" className={css.field} autoComplete="username" inputMode="email" required value={email} onChange={typing(setEmail)} />
            <div className="mt-3 flex items-baseline justify-between">
              <label className={css.label} htmlFor="password">Senha</label>
              <a className={css.quiet} href={`mailto:${HELP}?subject=Esqueci%20a%20senha`}>Esqueci a senha</a>
            </div>
            <div className="relative">
              <input
                id="password"
                type={shown ? 'text' : 'password'}
                className={`${css.field} pr-12`}
                autoComplete="current-password"
                required
                value={password}
                onChange={typing(setPassword)}
                onKeyUp={(e) => setCaps(e.getModifierState('CapsLock'))}
                onBlur={() => setCaps(false)}
              />
              <button type="button" className={css.eye} aria-pressed={shown} aria-label="Mostrar a senha" onClick={() => setShown((v) => !v)}>
                <span className="icon-swap">
                  <Eye data-off={shown} />
                  <Eye closed data-off={!shown} />
                </span>
              </button>
            </div>
            {caps && <p className={css.hint}>A tecla Caps Lock está ligada.</p>}
            {problem}
            <button className={`btn-primary ${css.main}`} disabled={busy}>{busy ? 'Conferindo...' : 'Entrar'}</button>
            {actions.google && (
              <>
                <p className={css.or}>ou</p>
                <button type="button" className={css.google} disabled={busy} onClick={() => void run(actions.google!)}>
                  <GoogleG />
                  Continuar com o Google
                </button>
              </>
            )}
          </form>
        )}

        {step === 'codigo' && (
          <form
            key="codigo"
            className={css.step}
            onSubmit={(e) => {
              e.preventDefault();
              void sendCode(code);
            }}
          >
            <h1 className={css.title}>{reserve ? 'Código de reserva' : 'Falta o código'}</h1>
            <p className={css.text} id="ajuda-codigo">
              {reserve
                ? 'Digite um dos códigos que você guardou quando ligou os 2 fatores.'
                : 'Abra o app autenticador no celular e digite os 6 números da Restora360.'}
            </p>
            {reserve ? (
              <input ref={codeRef} className={`${css.field} text-center tracking-widest`} aria-label="Código de reserva" aria-describedby="ajuda-codigo" autoComplete="off" required value={code} onChange={(e) => typeCode(e.target.value)} />
            ) : (
              <div className={css.code}>
                <input
                  ref={codeRef}
                  className={css.codeInput}
                  aria-label="Código de 6 números"
                  aria-describedby="ajuda-codigo"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  readOnly={busy}
                  value={code}
                  onChange={(e) => typeCode(e.target.value)}
                />
                {Array.from({ length: DIGITS }, (_, i) => (
                  <span key={i} aria-hidden className={css.digit} data-now={i === code.length} data-full={i < code.length}>
                    {code[i] && <b key={code[i]}>{code[i]}</b>}
                  </span>
                ))}
              </div>
            )}
            <label className={css.trust}>
              <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
              Não pedir neste aparelho por 30 dias
            </label>
            {problem}
            <button className={`btn-primary ${css.main}`} disabled={busy || (reserve ? !code : code.length < DIGITS)}>{busy ? 'Conferindo...' : 'Confirmar'}</button>
            <div className="mt-2 flex justify-between">
              <button type="button" className={css.quiet} onClick={back}>Voltar</button>
              <button type="button" className={css.quiet} onClick={() => { setReserve((v) => !v); setCode(''); setError(null); setMode('normal'); }}>
                {reserve ? 'Usar o app autenticador' : 'Estou sem o celular'}
              </button>
            </div>
          </form>
        )}

        {step === 'ok' && (
          <div className={`${css.step} text-center`} role="status">
            <span className={css.done}><Icon name="check" className="h-8 w-8" strokeWidth={2.6} /></span>
            <p className={css.title}>Casa aberta, {name}</p>
          </div>
        )}
      </div>
      <footer className={css.rights}>
        <p suppressHydrationWarning>© {new Date().getFullYear()} {BRAND_NAME}. Todos os direitos reservados.</p>
        <p>Um produto do Grupo {BRAND_COMPANY}, <span className="whitespace-nowrap">CNPJ {CNPJ}</span>. Proibida a cópia ou reprodução sem autorização.</p>
      </footer>
      {step === 'ok' && <div aria-hidden className={css.open} />}
    </main>
  );
}

function Eye({ closed = false, ...rest }: { closed?: boolean; 'data-off'?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true" {...rest}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
      {closed && <path d="M4 20 20 4" />}
    </svg>
  );
}

/** Símbolo oficial do Google, nas cores que a marca exige. */
function GoogleG() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
