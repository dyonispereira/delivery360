'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';
import { useCurrentTenant } from '../tenant-context';

/** Cobrança na maquininha: em andamento, paga, ou "passei em outra máquina" (registrada sem cobrar por aqui). */
export interface PointState {
  pointId?: string;
  pointPaid?: boolean;
  pointManual?: boolean;
}
type Kind = 'DEBIT' | 'CREDIT' | 'PIX';
interface PointCharge {
  id: string;
  amountCents: number;
  kind: Kind;
  status: 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDING' | 'REFUNDED';
  message: string;
  machineName: string | null;
  cardBrand: string | null;
  installments: number | null;
  createdAt: string;
}

const KIND: Record<Kind, string> = { DEBIT: 'débito', CREDIT: 'crédito', PIX: 'Pix' };
const URL = '/cardapio/pdv/maquininha/cobrancas';

/**
 * Débito e crédito na maquininha Point: manda o valor para a tela da máquina e espera a confirmação.
 * O cliente pode trocar a forma na máquina: `onChange` avisa a forma usada de fato.
 */
export function PointPay({
  machines,
  kind,
  amountCents,
  state,
  usedIds,
  onChange,
}: {
  machines: { id: string; name: string }[];
  kind: 'DEBIT' | 'CREDIT';
  amountCents: number;
  state: PointState;
  /** Cobranças já usadas em outras linhas desta venda. */
  usedIds: string[];
  onChange: (patch: PointState, kind?: Kind) => void;
}) {
  const [machineId, setMachineId] = useState(machines[0].id);
  const [charge, setCharge] = useState<PointCharge | null>(null);
  /** Cobrança paga deste valor que ficou sem venda (a tela foi fechada antes de finalizar). */
  const [loose, setLoose] = useState<PointCharge | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelAsked, setCancelAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notify = useRef(onChange);
  notify.current = onChange;

  const receive = useCallback((c: PointCharge) => {
    setCharge(c);
    if (c.status === 'PAID') notify.current({ pointId: c.id, pointPaid: true, pointManual: false }, c.kind);
    else if (c.status !== 'PENDING') notify.current({ pointId: undefined, pointPaid: false });
  }, []);

  const used = usedIds.join();
  useEffect(() => {
    if (state.pointId) return;
    return watchOpen((l) => setLoose(l.find((c) => c.status === 'PAID' && c.amountCents === amountCents && !used.includes(c.id)) ?? null));
  }, [amountCents, state.pointId, used]);

  // Confere a cada 3 s enquanto espera (também quando a tela volta com uma cobrança em andamento).
  const watching = state.pointId && !state.pointPaid ? state.pointId : null;
  useEffect(() => {
    if (!watching) return;
    const check = () => void api<PointCharge>(`${URL}/${watching}`, { tenant: true }).then(receive).catch(() => undefined);
    check();
    const t = setInterval(check, 3000);
    return () => clearInterval(t);
  }, [watching, receive]);

  async function run(fn: () => Promise<PointCharge>) {
    setBusy(true);
    setError(null);
    try {
      receive(await fn());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const send = () => {
    setCancelAsked(false);
    void run(async () => {
      const c = await api<PointCharge>(URL, { method: 'POST', tenant: true, body: { machineId, amountCents, kind } });
      onChange({ pointId: c.id, pointPaid: false, pointManual: false });
      return c;
    });
  };
  const cancel = () => {
    void run(async () => {
      const c = await api<PointCharge>(`${URL}/${state.pointId}/cancelar`, { method: 'POST', tenant: true, body: {} });
      setCancelAsked(true);
      return c;
    });
  };

  if (state.pointPaid) {
    return (
      <p className="mt-2 rounded-xl bg-emerald-50 p-3 text-center font-semibold text-emerald-700">
        ✓ Aprovado na maquininha · {KIND[kind]}
        {charge?.installments && charge.installments > 1 ? ` em ${charge.installments}x` : ''}
      </p>
    );
  }
  if (state.pointManual) {
    return (
      <p className="mt-2 rounded-xl bg-zinc-50 p-2 text-xs text-zinc-600">
        Cartão passado em outra maquininha.{' '}
        <button type="button" className="underline" onClick={() => onChange({ pointManual: false })}>
          Cobrar por aqui
        </button>
      </p>
    );
  }
  if (watching) {
    return (
      <div className="mt-2 space-y-2 rounded-xl border border-zinc-200 bg-white p-4 text-center" role="status">
        <p className="text-3xl" aria-hidden>
          💳
        </p>
        <p className="font-semibold">
          {formatBRL(charge?.amountCents ?? amountCents)} no {KIND[kind]}
          {charge?.machineName ? ` · ${charge.machineName}` : ''}
        </p>
        <p className="flex items-center justify-center gap-2 text-sm text-zinc-600">
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-500" aria-hidden />
          {cancelAsked ? 'Cancelamento pedido. Esperando a maquininha confirmar; se demorar, cancele nela.' : (charge?.message ?? 'Enviando para a maquininha...')}
        </p>
        <ErrorBox message={error} />
        <button type="button" className="text-sm text-zinc-500 underline disabled:opacity-40" disabled={busy || cancelAsked} onClick={cancel}>
          {busy ? 'Cancelando...' : 'Cancelar cobrança'}
        </button>
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-2">
      {loose && (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            Já existe um pagamento de <b>{formatBRL(loose.amountCents)}</b> aprovado na maquininha às {time(loose.createdAt)}, sem venda registrada. É desta venda?
          </p>
          <button type="button" className="btn-ghost w-full bg-white" onClick={() => receive(loose)}>
            Usar nesta venda
          </button>
        </div>
      )}
      {charge && ['FAILED', 'CANCELLED'].includes(charge.status) && <p className="rounded-xl bg-red-50 p-2 text-sm text-red-700">{charge.message}</p>}
      {machines.length > 1 && (
        <select className="input" aria-label="Qual maquininha" value={machineId} onChange={(e) => setMachineId(e.target.value)}>
          {machines.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      )}
      <button type="button" className="btn-primary w-full" disabled={busy} onClick={send}>
        {busy ? 'Enviando...' : `Cobrar na maquininha · ${formatBRL(amountCents)}`}
      </button>
      <button type="button" className="w-full text-xs text-zinc-500 underline" onClick={() => onChange({ pointManual: true })}>
        Passei em outra maquininha
      </button>
      <ErrorBox message={error} />
    </div>
  );
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' });

/** Busca as cobranças sem venda e, se alguma ainda está na máquina, continua conferindo. Devolve como parar. */
function watchOpen(onRows: (rows: PointCharge[]) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;
  const load = async () => {
    const rows = await api<PointCharge[]>(URL, { tenant: true }).catch(() => null);
    if (!alive) return;
    if (rows) onRows(rows);
    if (rows?.some((r) => r.status === 'PENDING')) timer = setTimeout(load, 5000);
  };
  void load();
  return () => {
    alive = false;
    clearTimeout(timer);
  };
}

/** Cobranças da maquininha sem venda (a tela foi fechada no meio): o caixa registra a venda ou o gerente devolve. */
export function PointLoose({ canUse }: { canUse: boolean }) {
  const tenant = useCurrentTenant();
  const canManage = tenant.role === 'OWNER' || tenant.role === 'MANAGER' || tenant.role === null;
  const [rows, setRows] = useState<PointCharge[]>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  // Durante o pagamento, a cobrança da tela ainda não tem venda: não é sobra.
  useEffect(() => (canUse ? watchOpen(setRows) : undefined), [canUse, version]);
  if (!canUse || !rows.length) return null;

  async function act(c: PointCharge) {
    setBusy(true);
    setError(null);
    try {
      await api(`${URL}/${c.id}/${c.status === 'PENDING' ? 'cancelar' : 'devolver'}`, { method: 'POST', tenant: true, body: {} });
      setConfirm(null);
      setVersion((v) => v + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="status">
      <p className="font-semibold">Maquininha: cobrança sem venda registrada</p>
      {rows.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 flex-1">
            <b>{formatBRL(c.amountCents)}</b> no {KIND[c.kind]} às {time(c.createdAt)}: {c.status === 'PENDING' ? 'ainda na tela da maquininha.' : c.status === 'REFUNDING' ? 'devolução sem confirmação.' : 'pago. Monte a venda com este valor e toque em "Usar nesta venda".'}
          </span>
          {c.status === 'PENDING' ? (
            <button type="button" className="underline disabled:opacity-40" disabled={busy} onClick={() => void act(c)}>
              Cancelar cobrança
            </button>
          ) : !canManage ? (
            <span className="text-xs">Para devolver, chame o gerente.</span>
          ) : confirm === c.id ? (
            <button type="button" className="font-semibold text-red-700 underline disabled:opacity-40" disabled={busy} onClick={() => void act(c)}>
              {busy ? 'Devolvendo...' : `Confirmar: devolver ${formatBRL(c.amountCents)}`}
            </button>
          ) : (
            <button type="button" className="underline" onClick={() => setConfirm(c.id)}>
              {c.status === 'REFUNDING' ? 'Tentar devolver de novo' : 'Devolver ao cliente'}
            </button>
          )}
        </div>
      ))}
      <ErrorBox message={error} />
    </div>
  );
}
