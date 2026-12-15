'use client';

import { useEffect, useState } from 'react';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBRL, opUnitCost, parseBRL } from '@delivery360/shared';

interface Rates {
  salesTaxBps: number;
  pixFeeBps: number;
  creditFeeBps: number;
  cardOnDeliveryFeeBps: number;
  targetMarginBps: number;
  cmvTargetBps: number;
  cmvAlertBps: number;
  taxDueDay: number;
  fgtsBps: number;
  employerInssBps: number;
  payDay: number;
  opMonthlyCents: number | null;
  opWorkDays: number | null;
  opUnitsPerDay: number | null;
  opSourceMonth: string | null;
}

interface OpFromDre {
  month: string;
  expensesCents: number;
  units: number;
  workDays: number;
  unitsPerDay: number;
  unitCostCents: number | null;
}

const monthLabel = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const FIELDS: { key: keyof Rates; label: string; hint: string; pct: boolean }[] = [
  { key: 'salesTaxBps', label: 'Imposto sobre a venda (%)', hint: 'Ex.: alíquota do Simples Nacional. Confirme com o seu contador.', pct: true },
  { key: 'pixFeeBps', label: 'Taxa do PIX (%)', hint: 'Cobrada pelo banco ou gateway.', pct: true },
  { key: 'creditFeeBps', label: 'Taxa do cartão online (%)', hint: 'Cartão pago pela loja online.', pct: true },
  { key: 'cardOnDeliveryFeeBps', label: 'Taxa da maquininha (%)', hint: 'Cartão na entrega ou no balcão.', pct: true },
  { key: 'targetMarginBps', label: 'Meta de resultado por produto (%)', hint: 'Lucro que sobra depois de custo, impostos e taxas. Dá o "preço para X% de resultado" na ficha técnica.', pct: true },
  { key: 'cmvTargetBps', label: 'CMV-alvo (%)', hint: 'Até aqui o CMV é "saudável" (verde). Dá o "preço para CMV de X%" na ficha: custo ÷ CMV-alvo. Ex.: 30%.', pct: true },
  { key: 'cmvAlertBps', label: 'CMV aceitável (alerta) (%)', hint: 'Acima disso a ficha avisa "CMV alto" (vermelho). Entre o alvo e este, "no limite" (amarelo). Ex.: 45%.', pct: true },
  { key: 'taxDueDay', label: 'Dia do vencimento do imposto', hint: 'No mês seguinte à venda (ex.: DAS no dia 20).', pct: false },
  { key: 'fgtsBps', label: 'FGTS sobre a folha CLT (%)', hint: 'Normalmente 8%.', pct: true },
  { key: 'employerInssBps', label: 'INSS patronal (%)', hint: 'No Simples Nacional (anexos I a III) é 0%. Fora do Simples, cerca de 20% + RAT/terceiros: confirme com o contador.', pct: true },
  { key: 'payDay', label: 'Dia do pagamento do salário', hint: 'No mês seguinte (ex.: 5º dia).', pct: false },
];

const toText = (v: number, pct: boolean) => (pct ? (v / 100).toString().replace('.', ',') : String(v));
const fromText = (t: string, pct: boolean) => {
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? (pct ? Math.round(n * 100) : Math.round(n)) : NaN;
};

/** Impostos e taxas: entram na ficha técnica dos produtos e viram lançamentos em cada venda. */
export function Settings() {
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [op, setOp] = useState({ monthly: '', days: '', units: '', source: null as string | null });
  const [loadingDre, setLoadingDre] = useState(false);

  useEffect(() => {
    api<Rates>('/gestao/settings', { tenant: true })
      .then((r) => {
        setForm(Object.fromEntries(FIELDS.map((f) => [f.key, toText(r[f.key] as number, f.pct)])));
        setOp({
          monthly: r.opMonthlyCents ? (r.opMonthlyCents / 100).toFixed(2).replace('.', ',') : '',
          days: r.opWorkDays ? String(r.opWorkDays) : '',
          units: r.opUnitsPerDay ? String(r.opUnitsPerDay) : '',
          source: r.opSourceMonth,
        });
      })
      .catch((e) => setError(e.message));
  }, []);

  const opMonthly = op.monthly.trim() ? parseBRL(op.monthly) : null;
  const opDays = op.days.trim() ? Number(op.days) : null;
  const opUnits = op.units.trim() ? Number(op.units) : null;
  const opCost = opUnitCost(opMonthly, opDays, opUnits);

  async function fromLastMonth() {
    setLoadingDre(true);
    setError(null);
    try {
      const r = await api<OpFromDre>('/gestao/custo-operacional/apurado', { tenant: true });
      if (!r.units || !r.expensesCents) return setError(`Em ${monthLabel(r.month)} não há despesas operacionais ou vendas concluídas para calcular.`);
      setSaved(false);
      setOp({ monthly: (r.expensesCents / 100).toFixed(2).replace('.', ','), days: String(r.workDays), units: String(r.unitsPerDay), source: r.month });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingDre(false);
    }
  }

  if (!form) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <form
      className="card max-w-xl space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving) return;
        setError(null);
        setSaved(false);
        const body: Record<string, number | string | null> = {};
        for (const f of FIELDS) {
          const v = fromText(form[f.key] || '0', f.pct);
          if (Number.isNaN(v)) return setError(`Valor inválido em "${f.label}".`);
          body[f.key] = v;
        }
        const opFilled = [op.monthly, op.days, op.units].filter((v) => v.trim()).length;
        if (opFilled > 0 && opFilled < 3) return setError('Custo operacional: preencha os três números ou deixe os três vazios.');
        if (opFilled === 3 && !opCost) return setError('Custo operacional: use números maiores que zero (dias de 1 a 31).');
        body.opMonthlyCents = opFilled ? opMonthly : null;
        body.opWorkDays = opFilled ? Math.round(opDays!) : null;
        body.opUnitsPerDay = opFilled ? Math.round(opUnits!) : null;
        body.opSourceMonth = opFilled ? op.source : null;
        if ((body.cmvAlertBps as number) < (body.cmvTargetBps as number)) return setError('O CMV aceitável (alerta) precisa ser igual ou maior que o CMV-alvo.');
        setSaving(true);
        try {
          await api('/gestao/settings', { method: 'PUT', tenant: true, body });
          setSaved(true);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setSaving(false);
        }
      }}
    >
      <div>
        <h2 className="font-semibold">Impostos, taxas e encargos</h2>
        <p className="text-sm text-zinc-500">
          Usados na ficha técnica (lucro de cada produto) e lançados sozinhos a cada venda: a taxa conforme a forma de pagamento que o cliente escolheu e o imposto
          como conta a pagar no mês seguinte.
        </p>
      </div>
      {FIELDS.map((f) => (
        <div key={f.key} className="grid items-center gap-2 sm:grid-cols-[1fr_7rem]">
          <label htmlFor={`s-${f.key}`} className="text-sm">
            {f.label}
            <span className="block text-xs text-zinc-500">{f.hint}</span>
          </label>
          <input
            id={`s-${f.key}`}
            className="input text-right"
            inputMode="decimal"
            value={form[f.key]}
            onChange={(e) => {
              setSaved(false);
              setForm({ ...form, [f.key]: e.target.value });
            }}
          />
        </div>
      ))}
      <div className="space-y-3 rounded-lg border border-zinc-200 p-3">
        <div>
          <h3 className="text-sm font-semibold">Custo operacional por unidade (rateio)</h3>
          <p className="text-xs text-zinc-500">
            Despesas do mês (aluguel, pessoal, luz, gás, marketing...) ÷ dias trabalhados ÷ unidades vendidas por dia. Aparece na ficha técnica como &quot;custo total
            estimado&quot;. Não entra no CMV nem lança nada no financeiro. Deixe vazio para não usar.
          </p>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="text-sm">
            <span className="label">Despesas do mês (R$)</span>
            <input id="op-monthly" className="input text-right" inputMode="decimal" placeholder="Ex.: 6.000,00" value={op.monthly} onChange={(e) => { setSaved(false); setOp({ ...op, monthly: e.target.value, source: null }); }} />
          </label>
          <label className="text-sm">
            <span className="label">Dias trabalhados</span>
            <input id="op-days" className="input text-right" inputMode="numeric" placeholder="Ex.: 25" value={op.days} onChange={(e) => { setSaved(false); setOp({ ...op, days: e.target.value, source: null }); }} />
          </label>
          <label className="text-sm">
            <span className="label">Unidades por dia</span>
            <input id="op-units" className="input text-right" inputMode="numeric" placeholder="Ex.: 100" value={op.units} onChange={(e) => { setSaved(false); setOp({ ...op, units: e.target.value, source: null }); }} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            Custo operacional: <b>{opCost ? `${formatBRL(opCost)} por unidade` : '—'}</b>
            {op.source && <span className="text-xs text-zinc-500"> (números de {monthLabel(op.source)}, pela DRE)</span>}
          </span>
          <button type="button" className="btn-ghost ml-auto py-1 text-xs" disabled={loadingDre} onClick={() => void fromLastMonth()}>
            {loadingDre ? 'Calculando...' : 'Usar o mês passado (DRE)'}
          </button>
        </div>
        <p className="text-xs text-zinc-500">Rateio por unidade vendida: um refrigerante carrega o mesmo valor que um lanche. Use como referência de preço.</p>
      </div>
      <ErrorBox message={error} />
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</button>
        {saved && <span className="text-sm text-emerald-700">Salvo. Vale para as próximas vendas.</span>}
      </div>
    </form>
  );
}
