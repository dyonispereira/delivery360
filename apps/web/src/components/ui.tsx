'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

export function Spinner({ label = 'Carregando...' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 p-6 text-sm text-zinc-500">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-300 border-t-[var(--brand)]" />
      {label}
    </div>
  );
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{message}</div>;
}

/** Fechar uma janela. É o único jeito de sair dela sem usar os botões: tocar fora não fecha. */
export function CloseX({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Fechar"
      title="Fechar"
      className="-mr-1 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-700 transition hover:rotate-90 hover:bg-orange-100 hover:text-orange-800"
    >
      <Icon name="x" className="h-5 w-5" />
    </button>
  );
}

/** Detalhe ou formulário que abre depois da lista: em tela estreita, onde ele nasce lá embaixo, a página desce até ele. */
export function Reveal({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.matchMedia('(max-width: 1023px)').matches) ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, []);
  return (
    <div ref={ref} className={`min-w-0 scroll-mt-3 max-lg:min-h-[80dvh] ${className}`}>
      {children}
    </div>
  );
}

/** Aviso que fica na tela até a pessoa fechar no X. */
export function Notice({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="on-dark fixed inset-x-4 top-4 z-50 mx-auto flex max-w-md animate-rise items-center gap-3 rounded-2xl bg-[var(--noite)] py-2 pl-4 pr-2 text-sm font-medium text-white shadow-lift" role="status">
      <span className="flex-1">{children}</span>
      <button type="button" onClick={onClose} aria-label="Fechar aviso" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white transition hover:bg-white/15">
        <Icon name="x" className="h-5 w-5" />
      </button>
    </div>
  );
}

export function Badge({ children, tone = 'zinc' }: { children: React.ReactNode; tone?: 'zinc' | 'green' | 'amber' | 'red' }) {
  const tones = {
    zinc: 'bg-zinc-100 text-zinc-700',
    green: 'bg-emerald-100 text-emerald-800',
    amber: 'bg-amber-100 text-amber-800',
    red: 'bg-red-100 text-red-700',
  };
  return <span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export const STATUS_LABEL = { ACTIVE: 'Ativo', ONBOARDING: 'Aguardando implantação', SUSPENDED: 'Suspenso', CANCELLED: 'Cancelado' } as const;
export const STATUS_TONE = { ACTIVE: 'green', ONBOARDING: 'amber', SUSPENDED: 'amber', CANCELLED: 'red' } as const;

export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 ${checked ? 'bg-emerald-600' : 'bg-zinc-300'}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-[#fff] shadow transition-[left] ease-spring ${checked ? 'left-[22px]' : 'left-0.5'}`} />
    </button>
  );
}

/**
 * Botão de apagar que pede confirmação no próprio lugar ("Apagar? Sim · Não"), sem a janela do navegador.
 */
export function ConfirmButton({
  label = 'Apagar',
  question,
  onConfirm,
  className = 'text-xs text-red-600 hover:underline',
}: {
  label?: React.ReactNode;
  question?: string;
  onConfirm: () => unknown;
  className?: string;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" className={className} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  return (
    <span className="inline-flex items-center gap-2 text-xs">
      <span className="text-zinc-600">{question ?? 'Apagar?'}</span>
      <button
        type="button"
        className="font-semibold text-red-600 hover:underline"
        onClick={() => {
          setAsking(false);
          void onConfirm();
        }}
      >
        Sim
      </button>
      <button type="button" className="text-zinc-500 hover:underline" onClick={() => setAsking(false)}>
        Não
      </button>
    </span>
  );
}
