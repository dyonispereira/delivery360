'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CHANNEL_LABELS,
  channelSheets,
  COST_KIND_LABELS,
  cmvLimits,
  costSheet,
  DEFAULT_RATES,
  formatBRL,
  MAX_EXTRA_COST_BPS,
  resultTone,
  parseBRL,
  prepItemCost,
  type Prep,
  type StockItem,
  STOCK_UNIT_SHORT,
  stockUnitCost,
  stockMeasureOptions,
  convertStockQty,
  type StockUnit,
  costOfMilli,
  toMilli,
  type ChannelConfig,
  type ChannelPrices,
  type CostItem,
  type CostItemKind,
  type FinanceRates,
} from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { api } from '@/lib/api';

export type RatesInfo = FinanceRates & { configured: boolean; channels?: ChannelConfig[] };

interface Row {
  name: string;
  kind: CostItemKind;
  text: string;
  /** Item que vem de um preparo (aba Preparos): custo = quantidade × custo de 1 unidade. */
  prepId?: string;
  prepQty?: string;
  /** Item do estoque: custo = custo médio × quantidade; a venda dá baixa. */
  stockItemId?: string;
  stockQty?: string;
  stockUnit?: StockUnit;
}

const toText = (c: number) => (c ? (c / 100).toFixed(2).replace('.', ',') : '');
const pctText = (bps: number) => (bps ? (bps / 100).toString().replace('.', ',') : '');
/** Lucro pelo sinal: positivo verde, negativo vermelho, zero neutro. */
const TONE = { positive: 'text-emerald-700', negative: 'text-red-600', neutral: 'text-zinc-600' } as const;
const fmtPct = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);

/**
 * Ficha técnica do produto: custo de cada item (ingredientes, embalagem, outros), mais impostos,
 * taxas e outras despesas, chegando no lucro em R$ e no % de resultado, ao vivo.
 */
export function CostSheetEditor({
  priceCents,
  items,
  extraCostBps,
  rates,
  channelPrices = {},
  onChange,
}: {
  priceCents: number;
  channelPrices?: ChannelPrices;
  items: CostItem[];
  extraCostBps: number;
  rates: RatesInfo | null;
  onChange: (items: CostItem[], extraCostBps: number) => void;
}) {
  const [rows, setRows] = useState<Row[]>(() =>
    items.map((i) => ({ name: i.name, kind: i.kind, text: toText(i.costCents), prepId: i.prepId, prepQty: i.prepId ? String(i.prepQty ?? 1).replace('.', ',') : undefined, stockItemId: i.stockItemId, stockQty: i.stockItemId ? String(i.stockQty ?? 1).replace('.', ',') : undefined })),
  );
  const [extraText, setExtraText] = useState(pctText(extraCostBps));
  const [preps, setPreps] = useState<Prep[]>([]);
  const [stock, setStock] = useState<StockItem[]>([]);
  // Estoque e preparos chegam depois do editor: enquanto isso, mostra "carregando" no lugar dos botões.
  const [loadingDeps, setLoadingDeps] = useState(true);
  useEffect(() => {
    void Promise.all([
      api<Prep[]>('/cardapio/preparos', { tenant: true }).then(setPreps).catch(() => undefined),
      api<StockItem[]>('/estoque/itens', { tenant: true }).then(setStock).catch(() => undefined),
    ]).finally(() => setLoadingDeps(false));
  }, []);
  const stockById = new Map(stock.map((x) => [x.id, x]));
  const stockQtyOf = (x: Row) => {
    const qty = Number((x.stockQty ?? '1').replace(',', '.')) || 0;
    const base = x.stockItemId ? stockById.get(x.stockItemId)?.unit : undefined;
    if (!base || !x.stockUnit || base === x.stockUnit) return qty;
    return convertStockQty(qty, x.stockUnit, base);
  };
  const r = rates ?? { ...DEFAULT_RATES, configured: false };
  const prepById = new Map(preps.map((p) => [p.id, p]));

  const qtyOf = (x: Row) => Number((x.prepQty ?? '1').replace(',', '.')) || 0;
  const parsed = (list: Row[]): CostItem[] =>
    list.map((x) => {
      if (x.stockItemId) {
        const it = stockById.get(x.stockItemId);
        const costCents = it ? costOfMilli(toMilli(stockQtyOf(x)), stockUnitCost(it)) : (parseBRL(x.text || '0') ?? 0);
        return { name: it?.name ?? x.name, kind: x.kind, costCents, stockItemId: x.stockItemId, stockQty: stockQtyOf(x) };
      }
      const prep = x.prepId ? prepById.get(x.prepId) : undefined;
      // Enquanto a lista de preparos carrega, mantém o custo salvo.
      if (x.prepId && prep) return { name: prep.name, kind: x.kind, costCents: prepItemCost(prep.unitCostCents, qtyOf(x)), prepId: x.prepId, prepQty: qtyOf(x) };
      if (x.prepId) return { name: x.name, kind: x.kind, costCents: parseBRL(x.text || '0') ?? 0, prepId: x.prepId, prepQty: qtyOf(x) };
      return { name: x.name, kind: x.kind, costCents: parseBRL(x.text || '0') ?? 0 };
    });
  const extraBps = Math.round((Number(extraText.replace(',', '.')) || 0) * 100);
  const update = (list: Row[], extra = extraBps) => {
    setRows(list);
    onChange(parsed(list), extra);
  };
  const s = costSheet(priceCents, parsed(rows), r, extraBps);
  // No resumo, cada item aparece pelo próprio nome (ex.: "Coca-Cola lata"), não pelo tipo.
  const named = parsed(rows).filter((x) => x.name.trim());
  const taxFee = r.salesTaxBps + Math.max(r.pixFeeBps, r.creditFeeBps, r.cardOnDeliveryFeeBps);
  // Faixas da loja (Gestão > Impostos e taxas): o texto mostra os números salvos.
  const { targetPct, alertPct } = cmvLimits(r);
  const pctLabel = (n: number) => `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  const health = {
    good: ['bg-emerald-50 text-emerald-800', `CMV saudável (até ${pctLabel(targetPct)} do preço, o alvo da loja)`],
    attention: ['bg-amber-50 text-amber-900', `CMV no limite (entre ${pctLabel(targetPct)} e ${pctLabel(alertPct)}): acompanhe`],
    high: ['bg-red-50 text-red-800', `CMV alto (acima de ${pctLabel(alertPct)}, o aceitável da loja): reveja preço ou ficha`],
    none: ['bg-zinc-100 text-zinc-600', 'Cadastre os itens para ver o custo'],
  }[s.cmvHealth];

  return (
    <section className="space-y-3 rounded-xl border border-zinc-200 p-3" aria-label="Ficha técnica">
      <div>
        <h3 className="font-semibold">Ficha técnica (CMV)</h3>
        <p className="text-xs text-zinc-500">
          Custo de cada item usado em 1 unidade, com o nome que quiser. Ex.: pão R$ 3,00, hambúrguer R$ 5,00, queijo R$ 1,00, embalagem R$ 0,30.
          Produto de revenda (ex.: refrigerante lata): use &quot;+ Produto pronto&quot; com o nome e o valor pago ao fornecedor. O que você
          produz (hambúrguer, molho): cadastre na aba Preparos e use &quot;+ Preparo&quot;. Com o
          estoque, use &quot;+ Do estoque&quot;: o custo acompanha as compras e a venda dá baixa.
        </p>
      </div>

      <div className="space-y-2">
        {rows.map((row, i) =>
          row.stockItemId ? (
            <div key={i} className="item-row grid grid-cols-[1fr_7.5rem_5.5rem_auto] [--item-cols:2] items-center gap-1.5">
              <select
                className="input px-2 py-1.5 text-sm"
                aria-label={`Item do estoque ${i + 1}`}
                value={row.stockItemId}
                onChange={(e) => update(rows.map((x, j) => (j === i ? { ...x, stockItemId: e.target.value, stockUnit: undefined, stockQty: '1', name: stockById.get(e.target.value)?.name ?? x.name } : x)))}
              >
                {!stockById.has(row.stockItemId) && <option value={row.stockItemId}>{row.name}</option>}
                {stock.map((it) => (
                  <option key={it.id} value={it.id}>{it.name}</option>
                ))}
              </select>
              <label className="flex items-center gap-1 text-xs text-zinc-500">
                <input
                  className="input w-14 px-2 py-1.5 text-right text-sm"
                  aria-label={`Quantidade do item ${i + 1}`}
                  inputMode="decimal"
                  value={row.stockQty ?? '1'}
                  onChange={(e) => update(rows.map((x, j) => (j === i ? { ...x, stockQty: e.target.value } : x)))}
                />
                <select className="input w-auto px-1 py-1 text-xs" aria-label={`Medida do item ${i + 1}`}
                  value={row.stockUnit ?? stockById.get(row.stockItemId)?.unit ?? 'UN'}
                  onChange={(e) => update(rows.map((x, j) => j === i ? { ...x, stockUnit: e.target.value as StockUnit } : x))}>
                  {stockMeasureOptions(stockById.get(row.stockItemId)?.unit ?? 'UN').map((unit) =>
                    <option key={unit} value={unit}>{STOCK_UNIT_SHORT[unit]}</option>)}
                </select>
              </label>
              <span className="px-2 text-right text-sm text-zinc-700" title="Custo médio do estoque × quantidade">
                {stockById.get(row.stockItemId) && !stockUnitCost(stockById.get(row.stockItemId)!)
                  ? <span className="text-xs text-amber-800">Custo pendente</span>
                  : toText(parsed([row])[0].costCents) || '0,00'}
              </span>
              <button type="button" className="px-1 text-zinc-400 hover:text-red-600" aria-label={`Remover item ${i + 1}`} onClick={() => update(rows.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          ) : row.prepId ? (
            <div key={i} className="item-row grid grid-cols-[1fr_7.5rem_5.5rem_auto] [--item-cols:2] items-center gap-1.5">
              <select
                className="input px-2 py-1.5 text-sm"
                aria-label={`Preparo do item ${i + 1}`}
                value={row.prepId}
                onChange={(e) => update(rows.map((x, j) => (j === i ? { ...x, prepId: e.target.value, name: prepById.get(e.target.value)?.name ?? x.name } : x)))}
              >
                {!prepById.has(row.prepId) && <option value={row.prepId}>{row.name}</option>}
                {preps.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <label className="flex items-center gap-1 text-xs text-zinc-500">
                <input
                  className="input w-14 px-2 py-1.5 text-right text-sm"
                  aria-label={`Quantidade do preparo ${i + 1}`}
                  inputMode="decimal"
                  value={row.prepQty ?? '1'}
                  onChange={(e) => update(rows.map((x, j) => (j === i ? { ...x, prepQty: e.target.value } : x)))}
                />
                un.
              </label>
              <span className="px-2 text-right text-sm text-zinc-700" title="Custo pelo preparo (aba Preparos)">
                {toText(parsed([row])[0].costCents) || '0,00'}
              </span>
              <button type="button" className="px-1 text-zinc-400 hover:text-red-600" aria-label={`Remover item ${i + 1}`} onClick={() => update(rows.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          ) : (
          <div key={i} className="item-row grid grid-cols-[1fr_7.5rem_5.5rem_auto] [--item-cols:2] items-center gap-1.5">
            <input
              className="input px-2 py-1.5 text-sm"
              aria-label={`Item ${i + 1}`}
              placeholder="Nome (ex.: Pão, Coca-Cola lata)"
              value={row.name}
              onChange={(e) => update(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
            />
            <select
              className="input px-1 py-1.5 text-xs"
              aria-label={`Tipo do item ${i + 1}`}
              value={row.kind}
              onChange={(e) => update(rows.map((x, j) => (j === i ? { ...x, kind: e.target.value as CostItemKind } : x)))}
            >
              {(Object.keys(COST_KIND_LABELS) as CostItemKind[]).map((k) => (
                <option key={k} value={k}>{COST_KIND_LABELS[k]}</option>
              ))}
            </select>
            <input
              className="input px-2 py-1.5 text-right text-sm"
              aria-label={`Custo do item ${i + 1}`}
              inputMode="decimal"
              placeholder="0,00"
              value={row.text}
              onChange={(e) => update(rows.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
            />
            <button type="button" className="px-1 text-zinc-400 hover:text-red-600" aria-label={`Remover item ${i + 1}`} onClick={() => update(rows.filter((_, j) => j !== i))}>
              ✕
            </button>
          </div>
          ),
        )}
        <div className="flex flex-wrap gap-3 text-sm">
          <button type="button" className="text-zinc-900 underline underline-offset-4" onClick={() => update([...rows, { name: '', kind: 'INGREDIENT', text: '' }])}>
            + Ingrediente
          </button>
          <button type="button" className="text-zinc-900 underline underline-offset-4" onClick={() => update([...rows, { name: '', kind: 'PRODUCT', text: '' }])}>
            + Produto pronto
          </button>
          {loadingDeps && <span className="text-zinc-400">Carregando estoque e preparos...</span>}
          {stock.length > 0 && (
            <button
              type="button"
              className="text-zinc-900 underline underline-offset-4"
              onClick={() => update([...rows, { name: stock[0].name, kind: 'INGREDIENT', text: '', stockItemId: stock[0].id, stockQty: '1' }])}
            >
              + Do estoque
            </button>
          )}
          {preps.length > 0 && (
            <button
              type="button"
              className="text-zinc-900 underline underline-offset-4"
              onClick={() => update([...rows, { name: preps[0].name, kind: 'INGREDIENT', text: '', prepId: preps[0].id, prepQty: '1' }])}
            >
              + Preparo
            </button>
          )}
          <button type="button" className="text-zinc-900 underline underline-offset-4" onClick={() => update([...rows, { name: 'Embalagem', kind: 'PACKAGING', text: '' }])}>
            + Embalagem
          </button>
          <button type="button" className="text-zinc-900 underline underline-offset-4" onClick={() => update([...rows, { name: '', kind: 'OTHER', text: '' }])}>
            + Outro custo
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2 text-sm">
        <label htmlFor="extra-pct" className="flex-1 text-zinc-600">
          Outras despesas deste produto (% do preço de venda)
          <span className="block text-xs text-zinc-400">
            Ex.: comissão de garçom, gás do forno. Soma com impostos e taxas e reduz o lucro; não entra no CMV. De 0% a {MAX_EXTRA_COST_BPS / 100}%. Opcional.
          </span>
          {extraBps > MAX_EXTRA_COST_BPS && <span className="block text-xs text-red-600">Vai até {MAX_EXTRA_COST_BPS / 100}%. Acima disso não sobra preço para pagar o custo.</span>}
        </label>
        <input
          id="extra-pct"
          className="input w-20 px-2 py-1.5 text-right"
          inputMode="decimal"
          placeholder="0"
          value={extraText}
          onChange={(e) => {
            setExtraText(e.target.value);
            onChange(parsed(rows), Math.round((Number(e.target.value.replace(',', '.')) || 0) * 100));
          }}
        />
      </div>

      <dl className="space-y-1 rounded-lg bg-zinc-50 p-3 text-sm">
        <Line label="Preço de venda" value={formatBRL(priceCents)} />
        {named.length === 0 && <Line label="Itens da ficha" value={`− ${formatBRL(0)}`} />}
        {named.map((it, i) => (
          <Line key={i} label={it.name.trim()} value={`− ${formatBRL(it.costCents)}`} />
        ))}
        <Line label={`CMV (${fmtPct(s.cmvPct)} do preço)`} value={formatBRL(s.cmvCents)} strong />
        <Line
          label={`Impostos e taxas (${fmtPct(taxFee / 100)})${extraBps ? ` + outras (${fmtPct(extraBps / 100)})` : ''}`}
          value={`− ${formatBRL(s.variableCents)}`}
        />
        <div className="my-1 border-t border-zinc-200" />
        <Line label={s.profitCents < 0 ? 'Prejuízo por unidade' : 'Lucro por unidade'} value={formatBRL(s.profitCents)} strong tone={TONE[resultTone(s.profitCents)]} />
        <Line label="% de resultado" value={fmtPct(s.resultPct)} strong tone={TONE[resultTone(s.profitCents)]} />
        {s.profitAfterOpCents !== null && (
          <>
            <div className="my-1 border-t border-dashed border-zinc-200" />
            <Line label="Custo operacional (estimado, rateio)" value={`− ${formatBRL(s.opCostCents)}`} />
            <Line label="Custo total estimado (CMV + operacional)" value={formatBRL(s.totalCostCents)} strong />
            <Line
              label={s.profitAfterOpCents < 0 ? 'Prejuízo depois do custo operacional' : 'Lucro depois do custo operacional'}
              value={formatBRL(s.profitAfterOpCents)}
              strong
              tone={TONE[resultTone(s.profitAfterOpCents)]}
            />
          </>
        )}
      </dl>
      {s.profitAfterOpCents !== null && (
        <p className="text-xs text-zinc-500">
          O custo operacional é o rateio de aluguel, pessoal, luz etc. por unidade vendida (Financeiro, Impostos e taxas). É uma estimativa: não entra no CMV nem na DRE.
          {extraBps > 0 && <span className="font-medium text-amber-700"> Atenção: com &quot;outras despesas&quot; e rateio juntos, confira se o mesmo custo não está sendo contado duas vezes.</span>}
        </p>
      )}

      <p className={`rounded-lg px-3 py-2 text-xs font-medium ${health[0]}`}>{health[1]}</p>
      {s.suggestedPriceCents === null && s.cmvCents > 0 && (
        <p className="text-xs text-amber-800">
          Sem preço sugerido: impostos, taxas, outras despesas ({fmtPct(s.variablePct)}) e a meta de resultado ({fmtPct(r.targetMarginBps / 100)}) somam 100% ou mais do preço.
        </p>
      )}
      {s.cmvTargetPriceCents !== null && (
        <p className="text-xs text-zinc-600">
          Preço para CMV de {pctLabel(targetPct)}: <b>{formatBRL(s.cmvTargetPriceCents)}</b>
          <span className="text-zinc-400"> (custo {formatBRL(s.cmvCents)} ÷ {pctLabel(targetPct)}; só a ficha, sem impostos e taxas)</span>
        </p>
      )}
      {s.suggestedPriceCents !== null && (
        <p className="text-xs text-zinc-600">
          Preço para {fmtPct(r.targetMarginBps / 100)} de resultado: <b>{formatBRL(s.suggestedPriceCents)}</b>
          <span className="text-zinc-400"> (lucro depois de custo, impostos, taxas e outras despesas)</span>
          {s.suggestedPriceCents > priceCents ? ' · acima do preço atual' : ''}
        </p>
      )}
      <ChannelResults priceCents={priceCents} items={parsed(rows)} rates={r} extraBps={extraBps} prices={channelPrices} />
      <p className="text-xs text-zinc-500">
        CMV-alvo, CMV aceitável e meta de resultado: <Link href="/app/gestao?aba=impostos" className="underline">Financeiro, Impostos e taxas</Link>.
      </p>
      {!r.configured && (
        <p className="text-xs text-amber-800">
          Impostos e taxas ainda não configurados (contando 0%).{' '}
          <Link href="/app/gestao?aba=impostos" className="underline">Configurar em Financeiro</Link>
        </p>
      )}
    </section>
  );
}

function Line({ label, value, strong, tone = '' }: { label: string; value: string; strong?: boolean; tone?: string }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-semibold' : 'text-zinc-600'} ${tone}`}>
      <dt>{label}</dt>
      <dd className="whitespace-nowrap">{value}</dd>
    </div>
  );
}

/** Mesmo produto, resultado diferente em cada canal: o app cobra comissão e taxa e pode ter outro preço. */
function ChannelResults({ priceCents, items, rates, extraBps, prices }: { priceCents: number; items: CostItem[]; rates: RatesInfo; extraBps: number; prices: ChannelPrices }) {
  const channels = rates.channels ?? [];
  if (!channels.some((c) => c.active) || items.length === 0) return null;
  const rows = channelSheets(priceCents, items, rates, extraBps, channels, prices);
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-semibold">Resultado por canal</h4>
      <CardTable className="w-full text-xs">
        <thead className="text-zinc-500">
          <tr>
            <th className="py-1 text-left font-normal">Canal</th>
            <th className="text-right font-normal">Preço</th>
            <th className="text-right font-normal">Comissão</th>
            <th className="text-right font-normal">Lucro</th>
            <th className="text-right font-normal">%</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ channel, sheet, commissionCents }) => (
            <tr key={channel} className="border-t border-zinc-100">
              <td className="py-1">{CHANNEL_LABELS[channel]}</td>
              <td className="text-right">{formatBRL(sheet.priceCents)}</td>
              <td className="text-right text-zinc-500">{commissionCents ? `− ${formatBRL(commissionCents)}` : '—'}</td>
              <td className={`text-right font-medium ${TONE[resultTone(sheet.profitCents)]}`}>{formatBRL(sheet.profitCents)}</td>
              <td className={`text-right ${TONE[resultTone(sheet.profitCents)]}`}>{fmtPct(sheet.resultPct)}</td>
            </tr>
          ))}
        </tbody>
      </CardTable>
      <p className="text-xs text-zinc-500">No app conta a comissão e a taxa de pagamento do app (configure em Loja online, iFood e outros apps).</p>
    </div>
  );
}
