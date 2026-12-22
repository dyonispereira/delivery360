'use client';

/**
 * Cadastro do cliente no cardápio digital: convite discreto ("Agora não"), confirmação do WhatsApp por
 * código, aniversário e autorização de ofertas. Navegar e pedir nunca dependem do cadastro.
 */
import { Icon } from '@/components/icons';
import { useEffect, useState } from 'react';
import { MARKETING_CONSENT_TEXT, maskCustomerPhone, parseBirthday } from '@delivery360/shared';
import { api, ApiError } from '@/lib/api';

export interface CustomerProfile {
  phone: string;
  registered: boolean;
  name: string;
  birthDay: number | null;
  birthMonth: number | null;
  marketing: 'GRANTED' | 'REVOKED' | null;
}
interface CustomerSession {
  token: string;
  phone: string;
}

const sessionKey = (slug: string) => `d360.cliente.${slug}`;
const inviteKey = (slug: string) => `d360.convite.${slug}`;
/** "Agora não" esconde o convite por 30 dias. */
const INVITE_SNOOZE_MS = 30 * 86_400_000;

export const digits = (v: string) => {
  const d = v.replace(/\D/g, '');
  return d.length >= 12 && d.startsWith('55') ? d.slice(2) : d;
};

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* sem storage: vale só nesta visita */
  }
}

export function loadCustomerSession(slug: string): CustomerSession | null {
  return read<CustomerSession>(sessionKey(slug));
}
function saveCustomerSession(slug: string, s: CustomerSession | null) {
  write(sessionKey(slug), s);
}

const base = (slug: string) => `/public/stores/${encodeURIComponent(slug)}/cliente`;

/** Cadastro do número confirmado neste aparelho (null se não confirmou ou a confirmação venceu). */
export async function fetchProfile(slug: string, phone: string): Promise<{ token: string; profile: CustomerProfile } | null> {
  const s = loadCustomerSession(slug);
  if (!s || s.phone !== digits(phone)) return null;
  try {
    const profile = await api<CustomerProfile>(base(slug), { headers: { 'x-customer-token': s.token } });
    return { token: s.token, profile };
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) saveCustomerSession(slug, null);
    return null;
  }
}

export async function saveProfile(
  slug: string,
  token: string,
  body: { name: string; birthDay?: number | null; birthMonth?: number | null; marketingOptIn?: boolean; source: 'CONVITE' | 'PERFIL' | 'CHECKOUT' },
) {
  return api<CustomerProfile>(base(slug), { method: 'PUT', body, headers: { 'x-customer-token': token } });
}

/** Campo do aniversário (dia/mês, opcional) com o motivo. */
export function BirthdayField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="label" htmlFor={id}>Aniversário (opcional)</label>
      <input
        id={id}
        className="input"
        inputMode="numeric"
        placeholder="dia/mês, ex.: 25/03"
        maxLength={5}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d/]/g, '').replace(/^(\d{2})(\d)/, '$1/$2'))}
      />
      <p className="mt-1 text-xs text-zinc-500">Só dia e mês. Serve para a loja mandar ofertas de aniversário.</p>
    </div>
  );
}

/** Opção separada de ofertas: desmarcada por padrão; quem já autorizou vê a situação. */
export function ConsentField({ id, checked, onChange, current }: { id: string; checked: boolean; onChange: (v: boolean) => void; current?: CustomerProfile['marketing'] }) {
  if (current === 'GRANTED') {
    return <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">✓ Você recebe ofertas desta loja pelo WhatsApp. Para sair, use o link no fim das mensagens.</p>;
  }
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-zinc-200 p-3 text-sm">
      <input id={id} type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {MARKETING_CONSENT_TEXT}.
        <span className="mt-0.5 block text-xs text-zinc-500">Opcional. Você pode sair quando quiser.</span>
      </span>
    </label>
  );
}

/** Pede o código pelo WhatsApp da loja e confere. */
export function PhoneConfirm({ slug, phone, onConfirmed }: { slug: string; phone: string; onConfirmed: (token: string, profile: CustomerProfile) => void }) {
  const [step, setStep] = useState<'ask' | 'code'>('ask');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await api(`${base(slug)}/codigo`, { method: 'POST', body: { phone: digits(phone) } });
      setStep('code');
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }
  async function verify() {
    if (!/^\d{6}$/.test(code)) return setError('O código tem 6 números.');
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; profile: CustomerProfile }>(`${base(slug)}/entrar`, { method: 'POST', body: { phone: digits(phone), code } });
      saveCustomerSession(slug, { token: r.token, phone: r.profile.phone });
      onConfirmed(r.token, r.profile);
    } catch (e) {
      setError((e as ApiError).message);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {step === 'ask' ? (
        <>
          <p className="text-sm text-zinc-600">Vamos mandar um código de 6 números para o WhatsApp <b>{maskCustomerPhone(digits(phone))}</b>. Assim ninguém mexe no seu cadastro.</p>
          <button className="btn-primary w-full py-3" disabled={busy} onClick={() => void send()}>
            {busy ? 'Enviando...' : 'Enviar código no WhatsApp'}
          </button>
        </>
      ) : (
        <>
          <label className="label" htmlFor="c-code">Código que chegou no WhatsApp</label>
          <input id="c-code" className="input text-center text-lg tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <button className="btn-primary w-full py-3" disabled={busy} onClick={() => void verify()}>
            {busy ? 'Conferindo...' : 'Confirmar'}
          </button>
          <button className="w-full text-sm text-zinc-500 underline" disabled={busy} onClick={() => void send()}>Mandar outro código</button>
        </>
      )}
      {error && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{error}</p>}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-label={title} className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button className="rounded p-1 text-zinc-500 hover:bg-zinc-100" onClick={onClose} aria-label="Fechar"><Icon name="x" /></button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

/** Convite discreto no cardápio: cadastro sem pedido, com "Agora não". */
export function SignupInvite({ slug, storeName, onToast }: { slug: string; storeName: string; onToast: (msg: string) => void }) {
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'form' | 'code'>('form');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [birthday, setBirthday] = useState('');
  const [optIn, setOptIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const snoozed = read<number>(inviteKey(slug));
    const saved = read<{ name?: string; phone?: string }>('d360.customer');
    if (saved?.name) setName(saved.name);
    if (saved?.phone) setPhone(saved.phone);
    setShow(!loadCustomerSession(slug) && !(snoozed && Date.now() - snoozed < INVITE_SNOOZE_MS));
  }, [slug]);

  if (!show) return null;

  function later() {
    write(inviteKey(slug), Date.now());
    setShow(false);
    setOpen(false);
  }

  function next() {
    setError(null);
    if (name.trim().length < 2) return setError('Informe seu nome.');
    if (digits(phone).length < 10) return setError('Informe um WhatsApp com DDD.');
    if (parseBirthday(birthday) === 'invalid') return setError('Aniversário: essa data não existe. Use dia/mês, ex.: 25/03.');
    setStep('code');
  }

  async function finish(token: string) {
    const b = parseBirthday(birthday);
    setSaving(true);
    try {
      await saveProfile(slug, token, {
        name: name.trim(),
        ...(b && b !== 'invalid' ? { birthDay: b.day, birthMonth: b.month } : {}),
        ...(optIn ? { marketingOptIn: true } : {}),
        source: 'CONVITE',
      });
      write('d360.customer', { ...(read<Record<string, string>>('d360.customer') ?? {}), name: name.trim(), phone });
      setShow(false);
      setOpen(false);
      onToast(optIn ? 'Cadastro feito! Você vai receber as ofertas no WhatsApp.' : 'Cadastro feito!');
    } catch (e) {
      setError((e as ApiError).message);
      setStep('form');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="px-4 pt-4" aria-label="Cadastro para ofertas">
        <div className="flex items-center gap-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-3 text-sm">
          <Icon name="gift" className="h-6 w-6" />
          <p className="min-w-0 flex-1 text-zinc-700">Receba ofertas e um presente no seu aniversário.</p>
          <button className="btn-primary shrink-0 px-3 py-2 text-sm" onClick={() => setOpen(true)}>Cadastrar</button>
          <button className="shrink-0 text-xs text-zinc-500 underline" onClick={later}>Agora não</button>
        </div>
      </section>
      {open && (
        <Modal title={`Cadastro na ${storeName}`} onClose={() => setOpen(false)}>
          {step === 'form' ? (
            <div className="space-y-3">
              <div>
                <label className="label" htmlFor="i-name">Nome</label>
                <input id="i-name" className="input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="i-phone">WhatsApp</label>
                <input id="i-phone" className="input" type="tel" autoComplete="tel" placeholder="(11) 99999-9999" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </div>
              <BirthdayField id="i-bday" value={birthday} onChange={setBirthday} />
              <ConsentField id="i-optin" checked={optIn} onChange={setOptIn} />
              {error && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{error}</p>}
              <button className="btn-primary w-full py-3" onClick={next}>Continuar</button>
              <button className="w-full py-2 text-sm text-zinc-500 underline" onClick={later}>Agora não</button>
            </div>
          ) : saving ? (
            <p className="py-6 text-center text-sm text-zinc-600">Salvando seu cadastro...</p>
          ) : (
            <PhoneConfirm slug={slug} phone={phone} onConfirmed={(token) => void finish(token)} />
          )}
        </Modal>
      )}
    </>
  );
}

/**
 * Depois do pedido: o número já tinha cadastro e a pessoa marcou ofertas ou informou o aniversário.
 * Só salva depois de confirmar o WhatsApp. "Pular" segue para o acompanhamento.
 */
export function ConfirmAfterOrder({
  slug,
  phone,
  name,
  birthday,
  optIn,
  onFinish,
}: {
  slug: string;
  phone: string;
  name: string;
  birthday: { day: number; month: number } | null;
  optIn: boolean;
  onFinish: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function save(token: string) {
    setSaving(true);
    try {
      await saveProfile(slug, token, {
        name,
        ...(birthday ? { birthDay: birthday.day, birthMonth: birthday.month } : {}),
        ...(optIn ? { marketingOptIn: true } : {}),
        source: 'CHECKOUT',
      });
      onFinish();
    } catch (e) {
      setError((e as ApiError).message);
      setSaving(false);
    }
  }
  return (
    <Modal title="Pedido feito!" onClose={onFinish}>
      <div className="space-y-3">
        <p className="text-sm text-zinc-700">
          Este WhatsApp já tem cadastro na loja. Para salvar {optIn && birthday ? 'seu aniversário e as ofertas' : optIn ? 'as ofertas' : 'seu aniversário'}, confirme que o número é seu.
        </p>
        {saving ? <p className="py-4 text-center text-sm text-zinc-600">Salvando...</p> : <PhoneConfirm slug={slug} phone={phone} onConfirmed={(token) => void save(token)} />}
        {error && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{error}</p>}
        <button className="w-full py-2 text-sm text-zinc-500 underline" onClick={onFinish}>Pular e acompanhar o pedido</button>
      </div>
    </Modal>
  );
}
