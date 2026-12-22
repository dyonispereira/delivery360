'use client';

import { annualQuote, bpsLabel, commissionPitch, formatBRL, freePlanRule, parseBRL, PAYMENT_PROVIDERS, type BillingMode, type PaymentProviderChoice } from '@delivery360/shared';
import { Badge } from '@/components/ui';
import { BillingChoice, modeLabel } from './modalidade';
import { PitchPanel } from './argumento';
import type { Catalog, SalesRules } from './tipos';

/** O que o vendedor escolheu. Fica no componente pai: voltar uma etapa não perde nada. */
export interface Selection {
  planId: string;
  mods: string[];
  mode: BillingMode;
  annualPct: string;
  discMonthly: string;
  discSetup: string;
  /** Por onde o cliente quer receber as vendas online ('' = ainda não perguntou). */
  provider: '' | PaymentProviderChoice;
}

export const emptySelection = (rules?: SalesRules | null): Selection => ({
  planId: '', mods: [], mode: 'ANNUAL', annualPct: String((rules?.annualDefaultBps ?? 3500) / 100).replace('.', ','), discMonthly: '', discSetup: '', provider: '',
});

const toCents = (v: string) => parseBRL(v) ?? 0;
const centsInput = (c: number) => (c ? (c / 100).toFixed(2).replace('.', ',') : '');

/** Seleção de uma proposta já feita (para retomar). */
export function selectionFromProposal(p: { planId: string | null; moduleCodes: string[]; billingMode?: BillingMode; annual?: { discountBps: number } | null; discountMonthlyCents: number; discountSetupCents: number; paymentProvider?: string | null }, catalog: Catalog | null): Selection {
  const inPlan = new Set(catalog?.plans.find((x) => x.id === p.planId)?.modules ?? []);
  return {
    planId: p.planId ?? '',
    mods: p.moduleCodes.filter((m) => !inPlan.has(m)),
    mode: p.billingMode ?? 'MONTHLY',
    annualPct: String((p.annual?.discountBps ?? 3500) / 100).replace('.', ','),
    discMonthly: centsInput(p.discountMonthlyCents),
    discSetup: centsInput(p.discountSetupCents),
    provider: PAYMENT_PROVIDERS.find((x) => x === p.paymentProvider) ?? '',
  };
}

export function annualBpsOf(sel: Selection) {
  return Math.max(0, Math.round((Number(sel.annualPct.replace(',', '.')) || 0) * 100));
}

/** O plano grátis não tem anual na assinatura: vale mensal, sem perder a escolha se o vendedor trocar de plano. */
export function effectiveMode(catalog: Catalog | null, sel: Selection): BillingMode {
  return catalog?.plans.find((p) => p.id === sel.planId)?.freeOrdersPerMonth ? 'MONTHLY' : sel.mode;
}

/** O pacote tem cardápio digital, ou seja, a loja vai receber Pix e cartão pelo site? */
export function sellsOnline(catalog: Catalog | null, sel: Selection) {
  return sel.mods.includes('cardapio') || !!catalog?.plans.find((p) => p.id === sel.planId)?.modules.includes('cardapio');
}

/** Prévia dos valores (o servidor confere de novo na confirmação). */
export function previewOf(catalog: Catalog | null, sel: Selection) {
  if (!catalog) return null;
  const plan = catalog.plans.find((p) => p.id === sel.planId) ?? null;
  const inPlan = new Set(plan?.modules ?? []);
  const extras = catalog.modules.filter((m) => sel.mods.includes(m.code) && !inPlan.has(m.code));
  const monthly = (plan?.monthlyCents ?? 0) + extras.reduce((s, m) => s + m.monthlyCents, 0);
  const setup = (plan?.setupCents ?? 0) + extras.reduce((s, m) => s + m.setupCents, 0);
  // Plano grátis: nada a pagar no fechamento (só os avulsos, se houver) e sempre sem anual.
  const free = plan?.freeOrdersPerMonth ? { orders: plan.freeOrdersPerMonth, monthCents: plan.overLimitCents } : null;
  const mode = effectiveMode(catalog, sel);
  const dm = mode === 'ANNUAL' ? 0 : toCents(sel.discMonthly);
  const ds = toCents(sel.discSetup);
  const setupNet = Math.max(0, setup - ds);
  const bps = annualBpsOf(sel);
  const annual = annualQuote(monthly, bps, setupNet);
  const closing = mode === 'ANNUAL' ? annual.dueTodayCents : setupNet + Math.max(0, monthly - dm);
  const commission = plan?.commission ?? catalog.defaultCommission;
  return { plan, free, mode, extras, commission, monthly, setup, setupNet, dm, ds, annual, bps, closing, empty: !plan && extras.length === 0 };
}

export type Preview = NonNullable<ReturnType<typeof previewOf>>;

/** Corpo do pedido de proposta a partir da seleção. */
export function proposalBody(catalog: Catalog | null, sel: Selection) {
  const mode = effectiveMode(catalog, sel);
  return {
    planId: sel.planId || undefined,
    moduleCodes: sel.mods,
    billingMode: mode,
    discountMonthlyCents: mode === 'ANNUAL' ? 0 : toCents(sel.discMonthly),
    discountSetupCents: toCents(sel.discSetup),
    ...(sellsOnline(catalog, sel) && sel.provider ? { paymentProvider: sel.provider } : {}),
    ...(mode === 'ANNUAL' ? { annualDiscountBps: annualBpsOf(sel) } : {}),
  };
}

/** Planos, módulos avulsos, argumento de venda, modalidade e descontos. */
export function Montador({ catalog, rules, sel, onChange }: {
  catalog: Catalog;
  rules: SalesRules | null;
  sel: Selection;
  onChange: (s: Selection) => void;
}) {
  const set = (patch: Partial<Selection>) => onChange({ ...sel, ...patch });
  const preview = previewOf(catalog, sel)!;
  const plan = preview.plan;
  const maxBps = rules?.annualMaxBps ?? 4000;
  const annualOver = preview.bps > maxBps;
  const plans = catalog.plans.filter((p) => p.active);

  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-2 font-semibold">1. Plano</h3>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {plans.map((p) => (
            <button
              type="button"
              key={p.id}
              onClick={() => set({ planId: p.id })}
              aria-pressed={sel.planId === p.id}
              className={`rounded-xl border p-3 text-left text-sm transition ${sel.planId === p.id ? 'border-zinc-900 bg-white shadow-sm ring-1 ring-zinc-900' : 'border-zinc-200 bg-white hover:border-zinc-400'}`}
            >
              <span className="flex items-center justify-between gap-2">
                <b>{p.name}</b>
                {p.highlight && <Badge tone="green">mais vendido</Badge>}
              </span>
              <span className="mt-1 block text-base font-semibold">{p.freeOrdersPerMonth ? <>Grátis <span className="text-xs font-normal text-zinc-500">até {p.freeOrdersPerMonth} pedidos/mês</span></> : <>{formatBRL(p.monthlyCents)}<span className="text-xs font-normal text-zinc-500">/mês</span></>}</span>
              <span className="block text-xs text-zinc-500">{p.setupCents ? `+ ${formatBRL(p.setupCents)} de implantação` : 'sem implantação'}</span>
              {p.description && <span className="mt-1 block text-xs text-zinc-500">{p.description}</span>}
            </button>
          ))}
          <button
            type="button"
            onClick={() => set({ planId: '' })}
            aria-pressed={sel.planId === ''}
            className={`rounded-xl border border-dashed p-3 text-left text-sm ${sel.planId === '' ? 'border-zinc-900 bg-white ring-1 ring-zinc-900' : 'border-zinc-300 bg-white hover:border-zinc-400'}`}
          >
            <b>Só módulos avulsos</b>
            <span className="block text-xs text-zinc-500">Sem plano: escolha os módulos abaixo.</span>
          </button>
        </div>
      </section>

      <section>
        <h3 className="mb-2 font-semibold">2. Módulos avulsos</h3>
        <div className="grid gap-1 sm:grid-cols-2">
          {catalog.modules.filter((m) => m.active).map((m) => {
            const included = plan?.modules.includes(m.code);
            return (
              <label key={m.code} className={`flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-sm ${included ? 'text-zinc-400' : ''}`}>
                <input
                  type="checkbox"
                  disabled={included}
                  checked={included || sel.mods.includes(m.code)}
                  onChange={(e) => set({ mods: e.target.checked ? [...sel.mods, m.code] : sel.mods.filter((c) => c !== m.code) })}
                />
                <span className="flex-1">{m.name}</span>
                <span className="text-xs">{included ? 'no plano' : `${formatBRL(m.monthlyCents)}/mês${m.setupCents ? ` + ${formatBRL(m.setupCents)}` : ''}`}</span>
              </label>
            );
          })}
        </div>
      </section>

      <section>
        <span className="label">Como apresentar</span>
        <PitchPanel plan={plan} extras={preview.extras} commission={preview.commission} />
      </section>

      {preview.free && (
        <section className="space-y-1 rounded-2xl border border-orange-200 bg-orange-50 p-4 text-sm text-orange-950">
          <h3 className="font-semibold">Quando os pedidos passarem do limite (mostre ao cliente)</h3>
          <p>{freePlanRule(preview.free.orders, preview.free.monthCents, rules?.annualDefaultBps ?? 3500)}</p>
          <p>A cobrança sai sozinha no painel do restaurante. Sem pagamento, o cardápio digital não recebe pedidos novos; os já feitos seguem normais.</p>
          <p>Já vende mais que isso? Escolha o plano <b>Cardápio Digital</b> e feche os 12 meses à vista agora.</p>
        </section>
      )}
      {preview.monthly > 0 && !preview.free && (
        <section className="space-y-2">
          <h3 className="font-semibold">3. Modalidade (mostre ao cliente)</h3>
          <BillingChoice mode={sel.mode} onChange={(mode) => set({ mode })} monthlyCents={preview.monthly} setupCents={preview.setupNet} annualBps={preview.bps} monthlyDiscountCents={preview.dm} />
        </section>
      )}

      {(preview.monthly > 0 || preview.setup > 0) && <section className="grid gap-3 sm:grid-cols-2">
        {preview.mode === 'ANNUAL' ? (
          <label>
            <span className="label">Desconto anual à vista (%)</span>
            <input className="input" inputMode="decimal" value={sel.annualPct} onChange={(e) => set({ annualPct: e.target.value })} aria-invalid={annualOver} />
            <span className={`mt-1 block text-xs ${annualOver ? 'text-red-600' : 'text-zinc-500'}`}>
              Oferta padrão {bpsLabel(rules?.annualDefaultBps ?? 3500)}. Você pode ir até {bpsLabel(maxBps)}.
              {annualOver ? ' Acima disso, só o super admin.' : ''}
            </span>
          </label>
        ) : (
          <label>
            <span className="label">Desconto na mensalidade (R$)</span>
            <input className="input" inputMode="decimal" placeholder="0,00" value={sel.discMonthly} onChange={(e) => set({ discMonthly: e.target.value })} />
          </label>
        )}
        <label>
          <span className="label">Desconto na implantação (R$)</span>
          <input className="input" inputMode="decimal" placeholder="0,00" value={sel.discSetup} onChange={(e) => set({ discSetup: e.target.value })} />
        </label>
        <p className="text-xs text-zinc-500 sm:col-span-2">
          {(rules?.maxDiscountBps ?? 0) > 0 ? `Desconto em R$: até ${((rules?.maxDiscountBps ?? 0) / 100).toLocaleString('pt-BR')}% sem aprovação.` : 'Desconto em R$ só com aprovação do admin.'}
          {preview.mode === 'ANNUAL' ? ' No anual não tem desconto na mensalidade: o desconto é o percentual anual.' : ''}
        </p>
      </section>}
    </div>
  );
}

/** Resumo do que o cliente paga (fica fixo ao lado no computador). */
export function Resumo({ preview }: { preview: Preview }) {
  const { mode } = preview;
  if (preview.empty) return <p className="text-sm text-zinc-500">Escolha um plano ou módulos para ver os valores.</p>;
  const fee = commissionPitch(preview.commission);
  return (
    <div className="space-y-1 text-sm">
      <div className="flex justify-between gap-2"><span>Pacote</span><b className="text-right">{[preview.plan?.name, ...preview.extras.map((m) => m.name)].filter(Boolean).join(' + ')}</b></div>
      <div className="flex justify-between"><span>Modalidade</span><b className={mode === 'ANNUAL' ? 'text-[var(--brand)]' : ''}>{preview.free && !preview.monthly ? 'Grátis, sem mensalidade' : modeLabel(mode)}</b></div>
      {preview.free && <div className="flex justify-between"><span>Pedidos grátis</span><b>{preview.free.orders} por mês</b></div>}
      {mode === 'ANNUAL' ? (
        <>
          <div className="flex justify-between"><span>Mensalidade de referência</span><span>{formatBRL(preview.monthly)}/mês</span></div>
          <div className="flex justify-between"><span>12 mensalidades</span><span>{formatBRL(preview.annual.listCents)}</span></div>
          <div className="flex justify-between text-emerald-700"><span>Economia ({bpsLabel(preview.bps)})</span><span>− {formatBRL(preview.annual.savingsCents)}</span></div>
          <div className="flex justify-between"><span>Plano anual (12 meses)</span><b>{formatBRL(preview.annual.totalCents)}</b></div>
          <div className="flex justify-between text-xs text-zinc-500"><span>Equivale a</span><span>{formatBRL(preview.annual.perMonthCents)}/mês</span></div>
          <div className="flex justify-between"><span>Implantação</span><b>{formatBRL(preview.setupNet)}</b></div>
          <div className="mt-1 flex justify-between border-t border-zinc-200 pt-2 text-base"><span>Total à vista hoje</span><b>{formatBRL(preview.closing)}</b></div>
          <p className="text-xs text-zinc-500">Uma cobrança só, por Pix ou cartão. Depois de 12 meses, renova.</p>
        </>
      ) : (
        <>
          <div className="flex justify-between"><span>Mensalidade</span><b>{formatBRL(Math.max(0, preview.monthly - preview.dm))}/mês</b></div>
          <div className="flex justify-between"><span>Implantação</span><b>{formatBRL(preview.setupNet)}</b></div>
          <div className="mt-1 flex justify-between border-t border-zinc-200 pt-2 text-base"><span>Paga hoje</span><b>{formatBRL(preview.closing)}</b></div>
          <p className="text-xs text-zinc-500">{preview.closing === 0 ? 'Nada a pagar na assinatura. Depois do limite, só Pix ou cartão.' : 'Hoje: implantação + 1ª mensalidade. Da 2ª em diante, fatura mensal.'}</p>
        </>
      )}
      <p className="text-xs text-zinc-500"><b>{fee.title}.</b> {fee.text}</p>
    </div>
  );
}
