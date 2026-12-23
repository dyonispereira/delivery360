'use client';

import { useEffect, useState } from 'react';
import { formatBRL, STOCK_UNIT_SHORT, type ProportionRow, type StockUnit } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: storeTz() });
const SLICE = ['bg-orange-600', 'bg-amber-500', 'bg-[var(--noite)]', 'bg-red-500', 'bg-emerald-500', 'bg-sky-600'];
const pct = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('pt-BR')}%`);
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}`;
const qty = (v: number, unit: string) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${STOCK_UNIT_SHORT[unit as StockUnit] ?? unit}`;

/** Até 1 ponto de diferença é ok; até 3 pede atenção; acima disso foge do blend. */
function badge(diff: number | null) {
  if (diff === null) return null;
  const d = Math.abs(diff);
  if (d <= 1) return <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">ok</span>;
  if (d <= 3) return <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">atenção</span>;
  return <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">fora</span>;
}

function Bar({ values }: { values: (number | null)[] }) {
  return (
    <div className="flex h-2.5 overflow-hidden rounded-full bg-zinc-100" aria-hidden>
      {values.map((v, k) => <div key={k} className={SLICE[k % SLICE.length]} style={{ width: `${Math.max(0, v ?? 0)}%` }} />)}
    </div>
  );
}

/**
 * Proporção dos preparos: o que a receita (blend) pede x o que foi usado de verdade nas produções do período.
 * Só entram na conta os lotes em que alguém informou o peso real.
 */
export function ProportionReport({ revision }: { revision: number }) {
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState<ProportionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setRows(null);
    if (!from || !to || from > to) {
      setError('Informe um período válido.');
      return;
    }
    setError(null);
    api<ProportionRow[]>(`/estoque/producao/proporcao?from=${from}&to=${to}`, { tenant: true })
      .then((r) => { if (current) setRows(r); })
      .catch((e: Error) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [from, to, revision]);

  return (
    <section className="card space-y-3">
      <div>
        <h3 className="font-semibold">Proporção dos preparos</h3>
        <p className="text-xs text-zinc-500">Compara o blend da receita com o peso que a cozinha usou de verdade. Informe o peso real ao registrar a produção.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="dates">
          <label className="text-sm">De <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-sm">Até <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
      </div>
      <ErrorBox message={error} />
      {!rows && !error && <Spinner />}
      {rows && rows.length === 0 && <p className="text-sm text-zinc-500">Nenhuma produção registrada no período.</p>}
      {rows?.map((r) => (
        <div key={r.prepId ?? r.prepName} className="space-y-2 rounded-lg border border-zinc-100 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-medium">{r.prepName}</p>
            <p className="text-xs text-zinc-500">
              {r.lots} lote(s) · {r.lotsWithActual} com peso real
            </p>
          </div>
          {r.lotsWithActual === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum lote com peso real no período. Na próxima produção, preencha "Usou de verdade".</p>
          ) : (
            <>
              <CardTable className="w-full text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr>
                    <th className="text-left font-normal">Corte</th>
                    <th className="text-right font-normal">Meta</th>
                    <th className="text-right font-normal">Real</th>
                    <th className="text-right font-normal">Diferença</th>
                    <th className="text-right font-normal">Usado / previsto</th>
                    <th />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {r.lines.map((l, k) => (
                    <tr key={k}>
                      <td className="py-1.5"><span className={`mr-1.5 inline-block h-2.5 w-2.5 rounded-sm ${SLICE[k % SLICE.length]}`} />{l.name}</td>
                      <td className="text-right">{pct(l.targetPct)}</td>
                      <td className="text-right">{pct(l.realPct)}</td>
                      <td className="text-right">{l.diffPct === null ? '—' : signed(l.diffPct)}</td>
                      <td className="text-right text-xs text-zinc-600">{qty(l.usedQty, l.unit)} / {qty(l.plannedQty, l.unit)}</td>
                      <td className="pl-2 text-right">{badge(l.diffPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </CardTable>
              {r.adherencePct !== null && (
                <div className="space-y-1 text-xs text-zinc-500">
                  <p>Meta</p>
                  <Bar values={r.lines.map((l) => l.targetPct)} />
                  <p>Real</p>
                  <Bar values={r.lines.map((l) => l.realPct)} />
                </div>
              )}
              <dl className="space-y-1 rounded-lg bg-zinc-50 p-3 text-sm">
                {r.adherencePct !== null && (
                  <div className="flex justify-between"><dt>Aderência ao blend</dt><dd className="font-semibold">{pct(r.adherencePct)}</dd></div>
                )}
                {r.avgUnitGrams !== null && (
                  <div className="flex justify-between">
                    <dt>Peso médio de 1 unidade</dt>
                    <dd>
                      {r.avgUnitGrams.toLocaleString('pt-BR')} g
                      {r.targetUnitGrams ? <span className="text-zinc-500"> (meta {r.targetUnitGrams} g)</span> : null}
                    </dd>
                  </div>
                )}
                <div className="flex justify-between border-t border-zinc-200 pt-1 font-semibold">
                  <dt>Custo acima da receita no período</dt>
                  <dd className={r.extraCents > 0 ? 'text-red-700' : 'text-emerald-700'}>{r.extraCents > 0 ? '+' : r.extraCents < 0 ? '−' : ''}{formatBRL(Math.abs(r.extraCents))}</dd>
                </div>
              </dl>
            </>
          )}
        </div>
      ))}
      <p className="text-xs text-zinc-500">
        No financeiro: a ficha do lanche usa o custo da receita (CMV pela ficha). A DRE mostra o CMV real pelas compras. O custo acima da receita explica parte da diferença
        entre os dois.
      </p>
    </section>
  );
}
