'use client';

import type { KeyboardEvent } from 'react';
import { annualQuote, bpsLabel, formatBRL, type BillingMode } from '@delivery360/shared';

/** Valor que pisca de leve quando muda (só se o aparelho não pediu menos movimento). */
function Price({ cents, className = '' }: { cents: number; className?: string }) {
  return (
    <span key={cents} className={`inline-block motion-safe:animate-[price-pop_260ms_ease-out] ${className}`}>
      {formatBRL(cents)}
    </span>
  );
}

/**
 * Os dois cards lado a lado para o cliente comparar na mesma tela.
 * O anual vem primeiro (no celular fica em cima) e com mais destaque; o mensal continua a um toque.
 */
export function BillingChoice({
  mode, onChange, monthlyCents, setupCents, annualBps, monthlyDiscountCents,
}: {
  mode: BillingMode;
  onChange: (m: BillingMode) => void;
  /** Mensalidade do pacote (plano + avulsos fora do plano), sem desconto. */
  monthlyCents: number;
  /** Implantação já com o desconto da implantação. */
  setupCents: number;
  annualBps: number;
  monthlyDiscountCents: number;
}) {
  const q = annualQuote(monthlyCents, annualBps, setupCents);
  const monthlyNet = Math.max(0, monthlyCents - monthlyDiscountCents);
  const annual = mode === 'ANNUAL';
  const pick = (m: BillingMode) => ({
    role: 'radio' as const,
    tabIndex: 0,
    onClick: () => onChange(m),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onChange(m);
      }
    },
  });
  return (
    <div className="grid gap-3 md:grid-cols-[1.25fr_1fr]" role="radiogroup" aria-label="Modalidade de pagamento">
      <div
        {...pick('ANNUAL')}
        aria-checked={annual}
        className={`group cursor-pointer rounded-2xl outline-none focus-visible:ring-4 focus-visible:ring-orange-300 bg-[image:var(--grad-fire)] p-[2px] text-left transition-all duration-300 motion-reduce:transition-none ${annual ? 'shadow-[0_12px_32px_-12px_rgba(229,37,42,0.55)]' : 'opacity-90 hover:opacity-100'}`}
      >
        <div className={`h-full rounded-[14px] p-4 ${annual ? 'bg-white' : 'bg-white/95'}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-base font-bold">Anual à vista</span>
            <span className="rounded-full bg-[image:var(--grad-ember)] px-2 py-0.5 text-xs font-semibold text-white">Melhor preço</span>
          </div>
          <p className="mt-2 text-sm text-zinc-500">
            De <s>{formatBRL(q.listCents)}</s> por
          </p>
          <p className="text-3xl font-extrabold tracking-tight text-[var(--brand)]">
            <Price cents={q.totalCents} />
          </p>
          <p className="text-sm text-zinc-600">em um único pagamento</p>
          <p className="mt-2 rounded-lg bg-orange-50 px-2 py-1 text-sm font-semibold text-orange-800">
            Você economiza <Price cents={q.savingsCents} /> em 12 meses ({bpsLabel(annualBps)})
          </p>
          <p className="mt-1 text-sm text-zinc-600">
            Equivale a <b><Price cents={q.perMonthCents} /></b> por mês
          </p>
          {setupCents > 0 && (
            <div className="mt-3 rounded-lg border border-orange-200 bg-orange-50/60 p-2 text-sm">
              <div className="flex justify-between text-zinc-600"><span>Implantação (à parte, sem o desconto anual)</span><span>{formatBRL(setupCents)}</span></div>
              <div className="mt-1 flex items-baseline justify-between font-bold">
                <span>Total a pagar hoje</span>
                <Price cents={q.dueTodayCents} className="text-lg text-[var(--brand)]" />
              </div>
            </div>
          )}
          <span className={`mt-3 flex w-full items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold ${annual ? 'bg-[image:var(--grad-ember)] text-white' : 'border border-orange-300 text-orange-700 group-hover:bg-orange-50'}`}>
            {annual ? '✓ Anual à vista escolhido' : 'Escolher anual à vista'}
          </span>
        </div>
      </div>

      <div
        {...pick('MONTHLY')}
        aria-checked={!annual}
        className={`cursor-pointer rounded-2xl border-2 bg-white outline-none focus-visible:ring-4 focus-visible:ring-zinc-300 p-4 text-left transition-all duration-300 motion-reduce:transition-none ${!annual ? 'border-zinc-900' : 'border-zinc-200 hover:border-zinc-300'}`}
      >
        <span className="text-base font-bold">Mensal</span>
        <p className="mt-2 text-sm text-zinc-500">Paga mês a mês</p>
        <p className="text-2xl font-bold tracking-tight"><Price cents={monthlyNet} /><span className="text-sm font-medium text-zinc-500">/mês</span></p>
        <p className="mt-1 text-sm text-zinc-600">Em 12 meses: {formatBRL(monthlyNet * 12)}</p>
        <div className="mt-3 rounded-lg bg-zinc-50 p-2 text-sm">
          <div className="flex justify-between font-semibold">
            <span>Hoje {setupCents > 0 ? '(implantação + 1ª mensalidade)' : '(1ª mensalidade)'}</span>
            <Price cents={setupCents + monthlyNet} />
          </div>
        </div>
        <span className={`mt-3 flex w-full items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold ${!annual ? 'bg-zinc-900 text-white' : 'border border-zinc-200 text-zinc-700'}`}>
          {!annual ? '✓ Mensal escolhido' : 'Escolher mensal'}
        </span>
      </div>
    </div>
  );
}

/** Uma linha que diz sem dúvida qual modalidade está na proposta. */
export function modeLabel(mode: BillingMode | undefined) {
  return mode === 'ANNUAL' ? 'Anual à vista (12 meses)' : 'Mensal';
}
