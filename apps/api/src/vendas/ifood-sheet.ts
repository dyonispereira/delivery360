import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import type { IfoodTotals } from '@delivery360/shared';

/**
 * Lê a planilha de pedidos/financeiro do Portal do Parceiro iFood (.xlsx ou .csv) e soma as colunas que
 * interessam ao diagnóstico. Os nomes das colunas mudam entre relatórios, então a coluna é achada por
 * palavras do cabeçalho; o vendedor confere e corrige os totais na tela antes de gerar o PDF.
 */

export type SheetColumn = 'gross' | 'commission' | 'paymentFee' | 'storePromo' | 'date' | 'status' | 'orderId';

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Ordem importa: a primeira regra que bate fica com a coluna. */
const RULES: [SheetColumn, RegExp][] = [
  ['orderId', /^(id|codigo|numero|n[ºo°]?)( do)? pedido$|^pedido$|^id$/],
  ['date', /^data|data (do|de) pedido|criado em/],
  ['status', /status|situacao/],
  ['storePromo', /(promoc|desconto|cupom|incentivo).*(loja|restaurante|parceiro|merchant)/],
  ['commission', /comiss/],
  ['paymentFee', /taxa (de |do )?(pagamento|transac|servico financeiro)|tarifa (de )?pagamento/],
  ['gross', /valor (total )?(dos|de) itens|total (dos|de) itens|subtotal|valor bruto|valor do pedido|total do pedido/],
];

export function detectColumn(header: string): SheetColumn | null {
  const h = plain(header);
  if (!h) return null;
  for (const [col, re] of RULES) if (re.test(h)) return col;
  return null;
}

/** "R$ 1.234,56", "-12,5", "1234.56" e número da planilha → centavos (sempre positivo). */
export function moneyCents(v: unknown): number {
  if (typeof v === 'number') return Math.round(Math.abs(v) * 100);
  if (typeof v !== 'string') return 0;
  let s = v.replace(/[R$\s]/g, '').replace(/^\((.*)\)$/, '$1');
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) : 0;
}

function parseDate(v: unknown): number | null {
  if (v instanceof Date) return v.getTime();
  if (typeof v !== 'string') return null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(v.trim());
  if (br) return Date.UTC(+br[3], +br[2] - 1, +br[1]);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
  return iso ? Date.UTC(+iso[1], +iso[2] - 1, +iso[3]) : null;
}

/** CSV simples com ; ou , e aspas. */
export function parseCsv(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim()));
}

/** Tamanho máximo da planilha já aberta. Um .xlsx é um zip: poucos MB podem virar gigabytes e derrubar o servidor. */
const MAX_UNZIPPED = 40 * 1024 * 1024;

/** Abre cada arquivo do zip com limite, antes de entregar ao ExcelJS (o tamanho escrito no zip pode mentir). */
export function assertSafeZip(buf: Buffer, limit = MAX_UNZIPPED) {
  const invalid = () => new Error('Não consegui abrir a planilha. Salve de novo em .xlsx ou .csv.');
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0 || end + 22 > buf.length) throw invalid();
  const entries = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  let left = limit;
  for (let i = 0; i < entries; i++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw invalid();
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const local = buf.readUInt32LE(at + 42);
    if (local + 30 > buf.length) throw invalid();
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw invalid();
    if (method === 0) left -= data.length;
    else if (data.length) {
      try {
        left -= inflateRawSync(data, { maxOutputLength: Math.max(1, left) }).length;
      } catch (e) {
        if ((e as { code?: string }).code !== 'ERR_BUFFER_TOO_LARGE') throw invalid();
        left = -1;
      }
    }
    if (left < 0) throw new Error('Planilha grande demais. Exporte um período menor ou digite os totais.');
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
}

async function xlsxRows(buf: Buffer): Promise<unknown[][]> {
  assertSafeZip(buf);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const rows: unknown[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const values = (r.values as unknown[]).slice(1).map((v) => {
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const o = v as { result?: unknown; text?: unknown; richText?: { text: string }[] };
        return o.result ?? o.text ?? o.richText?.map((t) => t.text).join('') ?? '';
      }
      return v;
    });
    rows.push(values);
  });
  return rows;
}

export interface SheetResult {
  totals: Omit<IfoodTotals, 'monthlyFeeCents'>;
  /** Cabeçalho achado para cada informação (para o vendedor conferir). */
  columns: Partial<Record<SheetColumn, string>>;
  /** Linhas puladas por estarem canceladas. */
  cancelled: number;
}

export async function readIfoodSheet(buf: Buffer, fileName: string): Promise<SheetResult> {
  const isXlsx = buf.subarray(0, 2).toString('latin1') === 'PK' || /\.xlsx$/i.test(fileName);
  const rows: unknown[][] = isXlsx ? await xlsxRows(buf) : parseCsv(buf.toString('utf8').replace(/^\uFEFF/, ''));

  // Cabeçalho = primeira das 20 primeiras linhas com mais colunas reconhecidas (pelo menos 2).
  let headerAt = -1;
  let best = 1;
  for (let i = 0; i < Math.min(20, rows.length); i++) {
    const hits = rows[i].filter((c) => typeof c === 'string' && detectColumn(c)).length;
    if (hits > best) {
      best = hits;
      headerAt = i;
    }
  }
  if (headerAt < 0) throw new Error('Não achei as colunas da planilha do iFood (valor dos itens, comissão...). Confira o arquivo ou digite os totais.');

  const index: Partial<Record<SheetColumn, number>> = {};
  const columns: Partial<Record<SheetColumn, string>> = {};
  rows[headerAt].forEach((c, i) => {
    const col = typeof c === 'string' ? detectColumn(c) : null;
    if (col && index[col] === undefined) {
      index[col] = i;
      columns[col] = String(c).trim();
    }
  });
  if (index.gross === undefined) throw new Error('Não achei a coluna do valor dos itens (ou total do pedido) na planilha.');

  const totals = { orders: 0, days: 30, grossCents: 0, commissionCents: 0, paymentFeeCents: 0, storePromoCents: 0 };
  let cancelled = 0;
  let minDay = Infinity;
  let maxDay = -Infinity;
  const at = (r: unknown[], col: SheetColumn) => (index[col] === undefined ? undefined : r[index[col]!]);
  for (const r of rows.slice(headerAt + 1)) {
    const gross = moneyCents(at(r, 'gross'));
    if (!gross) continue;
    if (/cancel/i.test(String(at(r, 'status') ?? ''))) {
      cancelled++;
      continue;
    }
    totals.orders++;
    totals.grossCents += gross;
    totals.commissionCents += moneyCents(at(r, 'commission'));
    totals.paymentFeeCents += moneyCents(at(r, 'paymentFee'));
    totals.storePromoCents += moneyCents(at(r, 'storePromo'));
    const d = parseDate(at(r, 'date'));
    if (d !== null) {
      minDay = Math.min(minDay, d);
      maxDay = Math.max(maxDay, d);
    }
  }
  if (Number.isFinite(minDay)) totals.days = Math.round((maxDay - minDay) / 86_400_000) + 1;
  return { totals, columns, cancelled };
}
