'use client';

import { useEffect, useState } from 'react';
import {
  PRODUCTION_MODE_LABELS,
  printerProfile,
  printerStatus,
  STATION_LABELS,
  STATION_OUTPUT_LABELS,
  STATION_OUTPUTS,
  usesPrinter,
  type ProductionMode,
  type ProductionStation,
  type StationOutput,
} from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { PrinterPick } from '../pdv/settings';

interface Settings {
  productionMode: ProductionMode;
  kitchenOutput: StationOutput;
  barOutput: StationOutput;
  kitchenPrinterModel: string | null;
  kitchenWidthMm: number;
  barPrinterModel: string | null;
  barWidthMm: number;
  printerSeenAt: Partial<Record<ProductionStation, string>>;
  categories: { id: string; name: string; active: boolean; station: ProductionStation | null; products: { id: string; name: string; active: boolean; station: ProductionStation | null }[] }[];
}

const STATUS_TEXT = {
  OFF: null,
  MISSING: { text: 'Nenhuma tela imprimindo ainda', tone: 'bg-zinc-100 text-zinc-700' },
  ONLINE: { text: 'Tela da impressora ligada', tone: 'bg-emerald-100 text-emerald-800' },
  OFFLINE: { text: 'Tela da impressora desligada', tone: 'bg-red-100 text-red-800' },
} as const;

/**
 * Configurações > Produção e impressão: tudo para a cozinha (padrão) ou separar cozinha e bar,
 * estação por categoria com exceção por produto, e se cada estação usa monitor, impressora ou os dois.
 */
export function ProductionSettings() {
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);
  const [busyRow, setBusyRow] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = () =>
    api<Settings>('/cardapio/producao', { tenant: true })
      .then(setS)
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
  }, []);

  if (!s) return error ? <ErrorBox message={error} /> : <Spinner />;
  const split = s.productionMode === 'SPLIT';
  const set = (patch: Partial<Settings>) => {
    setOk(false);
    setS({ ...s, ...patch });
  };

  async function save() {
    if (!s || saving) return;
    setSaving(true);
    setError(null);
    try {
      const next = await api<Settings>('/cardapio/producao', {
        method: 'PUT',
        tenant: true,
        body: {
          productionMode: s.productionMode,
          kitchenOutput: s.kitchenOutput,
          barOutput: s.barOutput,
          kitchenPrinterModel: s.kitchenPrinterModel ?? '',
          kitchenWidthMm: s.kitchenWidthMm,
          barPrinterModel: s.barPrinterModel ?? '',
          barWidthMm: s.barWidthMm,
        },
      });
      setS(next);
      setOk(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function rule(kind: 'categorias' | 'produtos', id: string, station: ProductionStation | null) {
    if (busyRow) return;
    setBusyRow(id);
    setError(null);
    try {
      await api(`/cardapio/producao/${kind}/${id}`, { method: 'PUT', tenant: true, body: { station } });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyRow(null);
    }
  }

  const drinks = s.categories.filter((c) => /bebida|drink|refri|suco|cerveja|dose/i.test(c.name) && c.station !== 'BAR');

  return (
    <div className="space-y-4">
      <section className="card space-y-4">
        <div>
          <h2 className="font-semibold">Produção e impressão</h2>
          <p className="text-sm text-zinc-500">
            O caixa, o garçom e o cliente continuam com um pedido só. Aqui você escolhe para onde vai o preparo de cada item.
          </p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Modo de produção">
          {(['KITCHEN_ONLY', 'SPLIT'] as ProductionMode[]).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={s.productionMode === m}
              onClick={() => set({ productionMode: m })}
              className={`rounded-xl border p-3 text-left ${s.productionMode === m ? 'border-[var(--brand)] bg-orange-50' : 'border-zinc-200'}`}
            >
              <b>{PRODUCTION_MODE_LABELS[m]}</b>
              <span className="block text-xs text-zinc-500">
                {m === 'KITCHEN_ONLY' ? 'Como sempre foi: todos os itens aparecem e imprimem na cozinha.' : 'Bebidas (ou o que você escolher) aparecem e imprimem no bar; o resto na cozinha.'}
              </span>
            </button>
          ))}
        </div>

        <div className={`grid gap-3 ${split ? 'md:grid-cols-2' : ''}`}>
          {(split ? (['KITCHEN', 'BAR'] as ProductionStation[]) : (['KITCHEN'] as ProductionStation[])).map((st) => {
            const output = st === 'KITCHEN' ? s.kitchenOutput : s.barOutput;
            const status = STATUS_TEXT[printerStatus(output, s.printerSeenAt?.[st])];
            const model = st === 'KITCHEN' ? s.kitchenPrinterModel : s.barPrinterModel;
            return (
              <div key={st} className="space-y-3 rounded-xl border border-zinc-200 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-semibold">{STATION_LABELS[st]}</h3>
                  {status && <span className={`rounded-full px-2 py-0.5 text-xs ${status.tone}`}>{status.text}</span>}
                </div>
                <label className="block">
                  <span className="label">Recebe os pedidos por</span>
                  <select
                    className="input"
                    value={output}
                    onChange={(e) => set(st === 'KITCHEN' ? { kitchenOutput: e.target.value as StationOutput } : { barOutput: e.target.value as StationOutput })}
                  >
                    {STATION_OUTPUTS.map((o) => (
                      <option key={o} value={o}>
                        {STATION_OUTPUT_LABELS[o]}
                      </option>
                    ))}
                  </select>
                </label>
                {usesPrinter(output) && (
                  <>
                    <PrinterPick
                      title={`Impressora ${st === 'KITCHEN' ? 'da cozinha' : 'do bar'}`}
                      where={STATION_LABELS[st]}
                      model={model}
                      width={st === 'KITCHEN' ? s.kitchenWidthMm : s.barWidthMm}
                      onModel={(m) =>
                        set(
                          st === 'KITCHEN'
                            ? { kitchenPrinterModel: m, ...(printerProfile(m) ? { kitchenWidthMm: printerProfile(m)!.widthMm } : {}) }
                            : { barPrinterModel: m, ...(printerProfile(m) ? { barWidthMm: printerProfile(m)!.widthMm } : {}) },
                        )
                      }
                      onWidth={(v) => set(st === 'KITCHEN' ? { kitchenWidthMm: v } : { barWidthMm: v })}
                    />
                    <p className="text-xs text-zinc-500">
                      A comanda sai pela janela de impressão do navegador. Deixe ligada, no computador ou tablet ligado nesta impressora, a tela{' '}
                      <b>Cozinha</b> com a opção <b>Imprimir aqui: {STATION_LABELS[st]}</b>. Cada impressora precisa da sua tela (o navegador imprime na
                      impressora padrão do aparelho).
                    </p>
                  </>
                )}
              </div>
            );
          })}
        </div>
        <ErrorBox message={error} />
        {ok && <p className="text-sm text-emerald-700">Produção salva. Vale para os próximos pedidos que entrarem na produção.</p>}
        <button className="btn-primary" disabled={saving} onClick={save}>
          {saving ? 'Salvando...' : 'Salvar produção'}
        </button>
      </section>

      {split && (
        <section className="card space-y-3">
          <div>
            <h2 className="font-semibold">Para onde vai cada categoria</h2>
            <p className="text-sm text-zinc-500">
              Sem escolha, vai para a cozinha. Abra a categoria para mudar um produto só (ex.: milk-shake feito na cozinha). Na ordem: produto, depois
              categoria, depois cozinha.
            </p>
          </div>
          {drinks.length > 0 && (
            <button
              type="button"
              className="btn-ghost text-sm"
              disabled={!!busyRow}
              onClick={async () => {
                for (const c of drinks) await rule('categorias', c.id, 'BAR');
              }}
            >
              Mandar {drinks.map((c) => c.name).join(', ')} para o bar
            </button>
          )}
          <ul className="divide-y divide-zinc-100">
            {s.categories.map((c) => {
              const exceptions = c.products.filter((p) => p.station && p.station !== (c.station ?? 'KITCHEN')).length;
              return (
                <li key={c.id} className="py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="flex-1 text-left font-medium" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
                      {open === c.id ? '▾' : '▸'} {c.name}
                      {!c.active && <span className="ml-1 text-xs text-zinc-400">(oculta)</span>}
                      {exceptions > 0 && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">{exceptions} exceção(ões)</span>}
                    </button>
                    <StationSelect value={c.station} empty="Cozinha (padrão)" disabled={busyRow === c.id} onChange={(v) => void rule('categorias', c.id, v)} />
                  </div>
                  {open === c.id && (
                    <ul className="mt-2 space-y-1 border-l-2 border-zinc-100 pl-4">
                      {c.products.length === 0 && <li className="text-sm text-zinc-500">Nenhum produto nesta categoria.</li>}
                      {c.products.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
                          <span className="flex-1">{p.name}</span>
                          <StationSelect
                            value={p.station}
                            empty={`Segue a categoria (${STATION_LABELS[c.station ?? 'KITCHEN']})`}
                            disabled={busyRow === p.id}
                            onChange={(v) => void rule('produtos', p.id, v)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function StationSelect({ value, empty, disabled, onChange }: { value: ProductionStation | null; empty: string; disabled?: boolean; onChange: (v: ProductionStation | null) => void }) {
  return (
    <select className="input w-auto py-1 text-sm" value={value ?? ''} disabled={disabled} onChange={(e) => onChange((e.target.value || null) as ProductionStation | null)}>
      <option value="">{empty}</option>
      <option value="KITCHEN">Cozinha</option>
      <option value="BAR">Bar</option>
    </select>
  );
}
