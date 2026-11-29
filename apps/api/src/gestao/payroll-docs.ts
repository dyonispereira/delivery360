import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { formatBRL, formatDocument } from '@delivery360/shared';
import { brlInWords } from './extenso';

/**
 * Documentos da folha do mês: recibos de pagamento (para o funcionário assinar) e relatórios para o dono
 * em PDF e Excel, nas versões analítica (uma linha por pessoa) e detalhada (rubricas e ocorrências de cada um).
 * Folha gerencial: INSS e IR descontados do funcionário seguem com o contador (holerite oficial).
 */

export type ReportKind = 'analitico' | 'detalhado';
type EmploymentType = 'CLT' | 'PJ' | 'DIARISTA' | 'ESTAGIO';
type AbsenceKind = 'FOLGA' | 'FERIAS' | 'ATESTADO' | 'FALTA';

export interface PayrollDocItem {
  employee: { id: string; name: string; role: string; sector: string | null; type: EmploymentType; document: string | null; pixKey: string | null };
  days: number;
  baseCents: number;
  absenceDays: number;
  absenceCents: number;
  extrasCents: number;
  bonusCents: number;
  advanceCents: number;
  benefitsCents: number;
  chargesCents: number;
  provisionCents: number;
  netCents: number;
  grossCents: number;
  costCents: number;
  notes: string | null;
  absences: { kind: AbsenceKind; startDate: string; endDate: string; notes: string | null }[];
}

export interface PayrollDocData {
  company: { name: string; legalName: string | null; cnpj: string | null };
  month: string;
  status: 'DRAFT' | 'CLOSED';
  closedAt: Date | null;
  items: PayrollDocItem[];
  totals: Record<'grossCents' | 'advanceCents' | 'netCents' | 'benefitsCents' | 'chargesCents' | 'provisionCents' | 'costCents', number>;
}

const TYPE_LABEL: Record<EmploymentType, string> = { CLT: 'CLT', PJ: 'PJ', DIARISTA: 'Diarista', ESTAGIO: 'Estágio' };
const KIND_LABEL: Record<AbsenceKind, string> = { FOLGA: 'Folga extra', FERIAS: 'Férias', ATESTADO: 'Atestado', FALTA: 'Falta' };
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const br = (d: string) => d.split('-').reverse().join('/');
export const monthName = (month: string) => `${MONTHS[Number(month.slice(5)) - 1]} de ${month.slice(0, 4)}`;
const money = (c: number) => (c ? formatBRL(c) : '-');
const companyLine = (d: PayrollDocData) =>
  [d.company.legalName && d.company.legalName !== d.company.name ? d.company.legalName : null, d.company.cnpj ? `CNPJ ${formatDocument(d.company.cnpj)}` : null]
    .filter(Boolean)
    .join(' · ');

/** Linhas do recibo: proventos (+) e descontos (-). */
export function receiptLines(i: PayrollDocItem) {
  const daily = i.employee.type === 'DIARISTA';
  const earnings = [
    { label: daily ? 'Diárias' : 'Salário', ref: daily ? `${i.days} dia(s)` : `${i.days} dias`, cents: i.baseCents },
    { label: 'Horas extras e adicionais', ref: '', cents: i.extrasCents },
    { label: 'Prêmio / bonificação', ref: '', cents: i.bonusCents },
  ].filter((l) => l.cents > 0);
  const deductions = [
    { label: 'Faltas', ref: `${i.absenceDays} dia(s)`, cents: i.absenceCents },
    { label: 'Adiantamento', ref: '', cents: i.advanceCents },
  ].filter((l) => l.cents > 0);
  return { earnings, deductions };
}

function toBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  return new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));
}

// ---------- Recibos ----------

/** Recibos de pagamento: uma folha A4 por funcionário, com duas vias (empresa e funcionário) para assinar. */
export function receiptsPdf(d: PayrollDocData): Promise<Buffer> {
  // Margem pequena: o desenho é posicionado à mão e não pode empurrar texto para outra página.
  const doc = new PDFDocument({ size: 'A4', margin: 10, autoFirstPage: false, info: { Title: `Recibos de pagamento ${monthName(d.month)}` } });
  const done = toBuffer(doc);
  const W = doc.page ? doc.page.width : 595.28;
  const H = 841.89;
  for (const i of d.items) {
    doc.addPage();
    drawReceipt(doc, d, i, 36, 'Via da empresa');
    doc.moveTo(20, H / 2).lineTo(W - 20, H / 2).dash(4, { space: 4 }).lineWidth(0.5).strokeColor('#999').stroke().undash().strokeColor('#000');
    doc.font('Helvetica').fontSize(7).fillColor('#999').text('corte aqui', 0, H / 2 - 9, { width: W, align: 'center' }).fillColor('#000');
    drawReceipt(doc, d, i, H / 2 + 14, 'Via do funcionário');
  }
  if (d.items.length === 0) doc.addPage().font('Helvetica').fontSize(12).text('Não há funcionários nesta folha.');
  doc.end();
  return done;
}

function drawReceipt(doc: PDFKit.PDFDocument, d: PayrollDocData, i: PayrollDocItem, top: number, via: string) {
  const L = 36;
  const W = 595.28 - 72;
  const e = i.employee;
  doc.lineWidth(0.8).roundedRect(L, top, W, 370, 6).stroke();
  let y = top + 12;
  doc.font('Helvetica-Bold').fontSize(13).text('RECIBO DE PAGAMENTO DE SALÁRIO', L + 12, y, { width: W - 24 });
  doc.font('Helvetica').fontSize(8).fillColor('#666').text(via, L + 12, y + 3, { width: W - 24, align: 'right' }).fillColor('#000');
  y += 20;
  doc.font('Helvetica-Bold').fontSize(10).text(d.company.name, L + 12, y, { width: W - 24 });
  const cl = companyLine(d);
  if (cl) doc.font('Helvetica').fontSize(8).text(cl, L + 12, doc.y, { width: W - 24 });
  y = doc.y + 6;
  doc.moveTo(L + 12, y).lineTo(L + W - 12, y).lineWidth(0.4).stroke();
  y += 6;
  const field = (label: string, value: string, x: number, w: number) => {
    doc.font('Helvetica').fontSize(7).fillColor('#666').text(label, x, y, { width: w }).fillColor('#000');
    doc.font('Helvetica-Bold').fontSize(9).text(value || '-', x, y + 9, { width: w, ellipsis: true, height: 12 });
  };
  const c = (W - 24) / 4;
  field('Funcionário', e.name, L + 12, c * 2 - 6);
  field('CPF / CNPJ', e.document ? formatDocument(e.document) : '', L + 12 + c * 2, c - 6);
  field('Competência', `${d.month.slice(5)}/${d.month.slice(0, 4)}`, L + 12 + c * 3, c);
  y += 26;
  field('Cargo', e.role, L + 12, c - 6);
  field('Setor', e.sector ?? '', L + 12 + c, c - 6);
  field('Contratação', TYPE_LABEL[e.type], L + 12 + c * 2, c - 6);
  field('Chave PIX', e.pixKey ?? '', L + 12 + c * 3, c);
  y += 30;

  // Tabela de proventos e descontos.
  const cols = [
    { t: 'Descrição', x: L + 12, w: 220, a: 'left' as const },
    { t: 'Referência', x: L + 232, w: 80, a: 'left' as const },
    { t: 'Proventos', x: L + 312, w: 95, a: 'right' as const },
    { t: 'Descontos', x: L + 407, w: 104, a: 'right' as const },
  ];
  doc.rect(L + 12, y - 3, W - 24, 15).fill('#f2f2f2').fillColor('#000');
  doc.font('Helvetica-Bold').fontSize(8);
  for (const col of cols) doc.text(col.t, col.x + 3, y + 1, { width: col.w - 6, align: col.a });
  y += 16;
  const { earnings, deductions } = receiptLines(i);
  doc.font('Helvetica').fontSize(9);
  for (const l of earnings) {
    doc.text(l.label, cols[0].x + 3, y, { width: cols[0].w - 6 });
    doc.text(l.ref, cols[1].x + 3, y, { width: cols[1].w - 6 });
    doc.text(formatBRL(l.cents), cols[2].x + 3, y, { width: cols[2].w - 6, align: 'right' });
    y += 13;
  }
  for (const l of deductions) {
    doc.text(l.label, cols[0].x + 3, y, { width: cols[0].w - 6 });
    doc.text(l.ref, cols[1].x + 3, y, { width: cols[1].w - 6 });
    doc.text(formatBRL(l.cents), cols[3].x + 3, y, { width: cols[3].w - 6, align: 'right' });
    y += 13;
  }
  y = Math.max(y, top + 230);
  doc.moveTo(L + 12, y).lineTo(L + W - 12, y).lineWidth(0.4).stroke();
  y += 4;
  const sumE = earnings.reduce((t, l) => t + l.cents, 0);
  const sumD = deductions.reduce((t, l) => t + l.cents, 0);
  doc.font('Helvetica').fontSize(8).text('Totais', cols[0].x + 3, y);
  doc.text(formatBRL(sumE), cols[2].x + 3, y, { width: cols[2].w - 6, align: 'right' });
  doc.text(formatBRL(sumD), cols[3].x + 3, y, { width: cols[3].w - 6, align: 'right' });
  y += 13;
  doc.font('Helvetica-Bold').fontSize(11).text('VALOR LÍQUIDO A RECEBER', cols[0].x + 3, y);
  doc.text(formatBRL(i.netCents), cols[2].x + 3, y, { width: cols[2].w + cols[3].w - 6, align: 'right' });
  y += 20;

  doc
    .font('Helvetica')
    .fontSize(8.5)
    .text(
      `Recebi de ${d.company.legalName || d.company.name} a importância de ${formatBRL(i.netCents)} (${brlInWords(i.netCents)}), ` +
        `referente ao pagamento de ${monthName(d.month)}, conforme discriminado acima, dando plena quitação.`,
      L + 12,
      y,
      { width: W - 24 },
    );
  y = top + 322;
  doc.font('Helvetica').fontSize(9).text('Data: ____/____/________', L + 12, y);
  doc.moveTo(L + 250, y + 10).lineTo(L + W - 12, y + 10).lineWidth(0.6).stroke();
  doc.fontSize(8).text(`Assinatura: ${e.name}`, L + 250, y + 14, { width: W - 262, align: 'center' });
  doc.fontSize(6.5).fillColor('#888').text('Recibo gerencial. Descontos legais (INSS e IRRF) conforme holerite do contador.', L + 12, top + 356, { width: W - 24, lineBreak: false }).fillColor('#000');
}

// ---------- Relatório em PDF ----------

const ANALYTIC_COLS: { t: string; w: number; v: (i: PayrollDocItem) => string; total?: (d: PayrollDocData) => string }[] = [
  { t: 'Funcionário', w: 130, v: (i) => i.employee.name },
  { t: 'Cargo / setor', w: 95, v: (i) => [i.employee.role, i.employee.sector].filter(Boolean).join(' · ') },
  { t: 'Tipo', w: 42, v: (i) => TYPE_LABEL[i.employee.type] },
  { t: 'Dias', w: 28, v: (i) => String(i.days) },
  { t: 'Salário/diárias', w: 62, v: (i) => money(i.baseCents) },
  { t: 'Faltas', w: 50, v: (i) => money(i.absenceCents) },
  { t: 'Extras', w: 48, v: (i) => money(i.extrasCents) },
  { t: 'Prêmio', w: 48, v: (i) => money(i.bonusCents) },
  { t: 'Adiant.', w: 50, v: (i) => money(i.advanceCents), total: (d) => money(d.totals.advanceCents) },
  { t: 'A pagar', w: 60, v: (i) => money(i.netCents), total: (d) => money(d.totals.netCents) },
  { t: 'Benefícios', w: 54, v: (i) => money(i.benefitsCents), total: (d) => money(d.totals.benefitsCents) },
  { t: 'Encargos', w: 52, v: (i) => money(i.chargesCents), total: (d) => money(d.totals.chargesCents) },
  { t: 'Reserva', w: 52, v: (i) => money(i.provisionCents), total: (d) => money(d.totals.provisionCents) },
  { t: 'Custo', w: 60, v: (i) => money(i.costCents), total: (d) => money(d.totals.costCents) },
];

export function reportPdf(d: PayrollDocData, kind: ReportKind): Promise<Buffer> {
  const title = `Folha de pagamento · ${monthName(d.month)}`;
  const doc = new PDFDocument({ size: 'A4', layout: kind === 'analitico' ? 'landscape' : 'portrait', margin: 30, info: { Title: title } });
  const done = toBuffer(doc);
  const L = 30;
  const W = doc.page.width - 60;
  const header = () => {
    doc.font('Helvetica-Bold').fontSize(14).text(title, L, 30, { width: W });
    doc.font('Helvetica').fontSize(8.5).text(`${d.company.name}${companyLine(d) ? ` · ${companyLine(d)}` : ''}`, { width: W });
    doc
      .fontSize(8)
      .fillColor(d.status === 'CLOSED' ? '#2e7d32' : '#b26a00')
      .text(d.status === 'CLOSED' ? `Folha fechada em ${d.closedAt ? d.closedAt.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '-'}` : 'PRÉVIA: folha ainda em aberto (valores podem mudar)', { width: W })
      .fillColor('#000');
    doc.font('Helvetica').fontSize(8).fillColor('#666').text(kind === 'analitico' ? 'Relatório analítico: uma linha por funcionário' : 'Relatório detalhado: rubricas e ocorrências de cada funcionário', { width: W }).fillColor('#000');
    doc.moveDown(0.6);
  };
  header();

  // Resumo do mês (nos dois relatórios).
  const stats: [string, number][] = [
    ['A pagar aos funcionários', d.totals.netCents],
    ['Encargos (FGTS/INSS)', d.totals.chargesCents],
    ['Benefícios (VT/VA)', d.totals.benefitsCents],
    ['Reserva férias/13º', d.totals.provisionCents],
    ['Custo total da equipe', d.totals.costCents],
  ];
  let y = doc.y;
  const sw = W / stats.length;
  stats.forEach(([label, v], k) => {
    doc.roundedRect(L + k * sw, y, sw - 6, 34, 4).lineWidth(0.5).strokeColor('#ccc').stroke().strokeColor('#000');
    doc.font('Helvetica').fontSize(7).fillColor('#666').text(label, L + k * sw + 6, y + 5, { width: sw - 18 }).fillColor('#000');
    doc.font('Helvetica-Bold').fontSize(11).text(formatBRL(v), L + k * sw + 6, y + 16, { width: sw - 18 });
  });
  doc.y = y + 44;

  if (kind === 'analitico') {
    const scale = W / ANALYTIC_COLS.reduce((t, c) => t + c.w, 0);
    const cols = ANALYTIC_COLS.map((c) => ({ ...c, w: c.w * scale }));
    const head = () => {
      let x = L;
      const hy = doc.y;
      doc.rect(L, hy - 2, W, 14).fill('#f2f2f2').fillColor('#000');
      doc.font('Helvetica-Bold').fontSize(7);
      for (const [k, c] of cols.entries()) {
        doc.text(c.t, x + 2, hy + 1, { width: c.w - 4, align: k < 3 ? 'left' : 'right' });
        x += c.w;
      }
      doc.y = hy + 15;
    };
    head();
    const rows = [...d.items].sort((a, b) => (a.employee.sector ?? '~').localeCompare(b.employee.sector ?? '~', 'pt-BR') || a.employee.name.localeCompare(b.employee.name, 'pt-BR'));
    for (const i of rows) {
      if (doc.y > doc.page.height - 60) {
        doc.addPage();
        doc.y = 30;
        head();
      }
      let x = L;
      const ry = doc.y;
      doc.font('Helvetica').fontSize(7.5);
      for (const [k, c] of cols.entries()) {
        doc.text(c.v(i), x + 2, ry, { width: c.w - 4, align: k < 3 ? 'left' : 'right', height: 10, ellipsis: true });
        x += c.w;
      }
      doc.moveTo(L, ry + 11).lineTo(L + W, ry + 11).lineWidth(0.2).strokeColor('#ddd').stroke().strokeColor('#000');
      doc.y = ry + 13;
    }
    let x = L;
    const ty = doc.y + 2;
    doc.font('Helvetica-Bold').fontSize(7.5);
    for (const [k, c] of cols.entries()) {
      const sum = (f: (i: PayrollDocItem) => number) => money(d.items.reduce((t, i) => t + f(i), 0));
      const text =
        k === 0
          ? `TOTAL (${d.items.length})`
          : c.total
            ? c.total(d)
            : c.t === 'Salário/diárias'
              ? sum((i) => i.baseCents)
              : c.t === 'Faltas'
                ? sum((i) => i.absenceCents)
                : c.t === 'Extras'
                  ? sum((i) => i.extrasCents)
                  : c.t === 'Prêmio'
                    ? sum((i) => i.bonusCents)
                    : '';
      doc.text(text, x + 2, ty, { width: c.w - 4, align: k < 3 ? 'left' : 'right' });
      x += c.w;
    }
    doc.y = ty + 20;
    // Custo por setor.
    doc.font('Helvetica-Bold').fontSize(9).text('Custo por setor', L, doc.y);
    for (const s of bySector(d)) {
      doc.font('Helvetica').fontSize(8).text(`${s.sector}: ${s.people} pessoa(s) · a pagar ${formatBRL(s.netCents)} · custo ${formatBRL(s.costCents)}`, L, doc.y, { width: W });
    }
  } else {
    for (const i of d.items) {
      const need = 130 + i.absences.length * 11;
      if (doc.y + need > doc.page.height - 40) doc.addPage();
      const e = i.employee;
      const by = doc.y;
      doc.rect(L, by, W, 16).fill('#f2f2f2').fillColor('#000');
      doc.font('Helvetica-Bold').fontSize(9.5).text(e.name, L + 6, by + 4, { width: W / 2 });
      doc.font('Helvetica').fontSize(8).text(`${e.role}${e.sector ? ` · ${e.sector}` : ''} · ${TYPE_LABEL[e.type]}${e.document ? ` · ${formatDocument(e.document)}` : ''}`, L + W / 2, by + 5, { width: W / 2 - 6, align: 'right' });
      doc.y = by + 20;
      const { earnings, deductions } = receiptLines(i);
      const line = (label: string, ref: string, value: string, bold = false) => {
        const ly = doc.y;
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
        doc.text(label, L + 10, ly, { width: 260 });
        doc.text(ref, L + 270, ly, { width: 90 });
        doc.text(value, L + 360, ly, { width: W - 370, align: 'right' });
        doc.y = ly + 12;
      };
      for (const l of earnings) line(`(+) ${l.label}`, l.ref, formatBRL(l.cents));
      for (const l of deductions) line(`(-) ${l.label}`, l.ref, `-${formatBRL(l.cents)}`);
      line('= Líquido a pagar', '', formatBRL(i.netCents), true);
      line('Custos do restaurante: benefícios (VT/VA)', '', money(i.benefitsCents));
      line('Encargos (FGTS/INSS patronal)', '', money(i.chargesCents));
      line('Reserva de férias + 1/3 e 13º', '', money(i.provisionCents));
      line('= Custo total no mês', '', formatBRL(i.costCents), true);
      if (i.absences.length) {
        doc.font('Helvetica-Bold').fontSize(8).text('Ocorrências no mês', L + 10, doc.y + 2);
        for (const a of i.absences) {
          doc.font('Helvetica').fontSize(8).text(`${KIND_LABEL[a.kind]}: ${a.startDate === a.endDate ? br(a.startDate) : `${br(a.startDate)} a ${br(a.endDate)}`}${a.notes ? ` (${a.notes})` : ''}`, L + 16, doc.y, { width: W - 26 });
        }
      }
      if (i.notes) doc.font('Helvetica-Oblique').fontSize(8).text(`Obs.: ${i.notes}`, L + 10, doc.y, { width: W - 20 });
      doc.moveDown(0.8);
    }
  }
  doc.font('Helvetica').fontSize(7).fillColor('#888').text('Folha gerencial do Delivery360. INSS e IR do funcionário e o eSocial continuam com o contador.', L, doc.page.height - 40, { width: W, lineBreak: false }).fillColor('#000');
  doc.end();
  return done;
}

function bySector(d: PayrollDocData) {
  const map = new Map<string, { sector: string; people: number; netCents: number; costCents: number }>();
  for (const i of d.items) {
    const k = i.employee.sector || 'Sem setor';
    const s = map.get(k) ?? { sector: k, people: 0, netCents: 0, costCents: 0 };
    s.people++;
    s.netCents += i.netCents;
    s.costCents += i.costCents;
    map.set(k, s);
  }
  return [...map.values()].sort((a, b) => b.costCents - a.costCents);
}

// ---------- Relatório em Excel ----------

const BRL_FMT = '"R$" #,##0.00;[Red]-"R$" #,##0.00';

export async function reportXlsx(d: PayrollDocData, kind: ReportKind): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Delivery360';
  const reais = (c: number) => c / 100;
  const title = (ws: ExcelJS.Worksheet, text: string, span: number) => {
    ws.addRow([text]).font = { bold: true, size: 14 };
    ws.addRow([`${d.company.name}${companyLine(d) ? ` · ${companyLine(d)}` : ''}`]);
    ws.addRow([d.status === 'CLOSED' ? 'Folha fechada' : 'PRÉVIA: folha em aberto (valores podem mudar)']).font = { italic: true, color: { argb: d.status === 'CLOSED' ? 'FF2E7D32' : 'FFB26A00' } };
    ws.addRow([]);
    for (let r = 1; r <= 3; r++) ws.mergeCells(r, 1, r, span);
  };
  const styleHeader = (row: ExcelJS.Row) => {
    row.font = { bold: true };
    row.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } };
      c.border = { bottom: { style: 'thin', color: { argb: 'FFBBBBBB' } } };
    });
  };

  if (kind === 'analitico') {
    const ws = wb.addWorksheet('Folha analítica', { views: [{ state: 'frozen', ySplit: 5 }] });
    const head = ['Funcionário', 'CPF/CNPJ', 'Cargo', 'Setor', 'Tipo', 'Dias', 'Salário/diárias', 'Dias de falta', 'Faltas (R$)', 'Extras', 'Prêmio', 'Adiantamento', 'A pagar', 'Benefícios (VT/VA)', 'Encargos', 'Reserva férias/13º', 'Custo total'];
    title(ws, `Folha de pagamento · ${monthName(d.month)} · analítico`, head.length);
    styleHeader(ws.addRow(head));
    const first = ws.rowCount + 1;
    for (const i of d.items) {
      const e = i.employee;
      ws.addRow([
        e.name,
        e.document ? formatDocument(e.document) : '',
        e.role,
        e.sector ?? '',
        TYPE_LABEL[e.type],
        i.days,
        reais(i.baseCents),
        i.absenceDays,
        reais(i.absenceCents),
        reais(i.extrasCents),
        reais(i.bonusCents),
        reais(i.advanceCents),
        reais(i.netCents),
        reais(i.benefitsCents),
        reais(i.chargesCents),
        reais(i.provisionCents),
        reais(i.costCents),
      ]);
    }
    const last = ws.rowCount;
    const total = ws.addRow(['TOTAL']);
    for (const col of [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]) {
      const letter = ws.getColumn(col).letter;
      total.getCell(col).value = d.items.length ? { formula: `SUM(${letter}${first}:${letter}${last})` } : 0;
    }
    total.font = { bold: true };
    for (const col of [7, 9, 10, 11, 12, 13, 14, 15, 16, 17]) ws.getColumn(col).numFmt = BRL_FMT;
    ws.columns.forEach((c, k) => (c.width = k === 0 ? 28 : k < 5 ? 16 : 14));

    const sec = wb.addWorksheet('Por setor');
    title(sec, `Custo por setor · ${monthName(d.month)}`, 4);
    styleHeader(sec.addRow(['Setor', 'Pessoas', 'A pagar', 'Custo total']));
    for (const s of bySector(d)) sec.addRow([s.sector, s.people, reais(s.netCents), reais(s.costCents)]);
    sec.getColumn(3).numFmt = BRL_FMT;
    sec.getColumn(4).numFmt = BRL_FMT;
    sec.columns.forEach((c, k) => (c.width = k === 0 ? 24 : 16));
  } else {
    const ws = wb.addWorksheet('Rubricas', { views: [{ state: 'frozen', ySplit: 5 }] });
    const head = ['Funcionário', 'Cargo', 'Setor', 'Tipo', 'Rubrica', 'Natureza', 'Referência', 'Valor'];
    title(ws, `Folha de pagamento · ${monthName(d.month)} · detalhado`, head.length);
    styleHeader(ws.addRow(head));
    for (const i of d.items) {
      const e = i.employee;
      const base = [e.name, e.role, e.sector ?? '', TYPE_LABEL[e.type]];
      const { earnings, deductions } = receiptLines(i);
      for (const l of earnings) ws.addRow([...base, l.label, 'Provento', l.ref, reais(l.cents)]);
      for (const l of deductions) ws.addRow([...base, l.label, 'Desconto', l.ref, -reais(l.cents)]);
      ws.addRow([...base, 'Líquido a pagar', 'Líquido', '', reais(i.netCents)]).font = { bold: true };
      if (i.benefitsCents) ws.addRow([...base, 'Benefícios (VT/VA)', 'Custo da empresa', '', reais(i.benefitsCents)]);
      if (i.chargesCents) ws.addRow([...base, 'Encargos (FGTS/INSS patronal)', 'Custo da empresa', '', reais(i.chargesCents)]);
      if (i.provisionCents) ws.addRow([...base, 'Reserva férias + 1/3 e 13º', 'Custo da empresa', '', reais(i.provisionCents)]);
      ws.addRow([...base, 'Custo total no mês', 'Custo total', '', reais(i.costCents)]).font = { bold: true };
    }
    ws.getColumn(8).numFmt = BRL_FMT;
    ws.columns.forEach((c, k) => (c.width = [26, 18, 14, 10, 30, 18, 12, 14][k]));
    ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: head.length } };

    const oc = wb.addWorksheet('Ocorrências');
    title(oc, `Folgas, férias, atestados e faltas · ${monthName(d.month)}`, 5);
    styleHeader(oc.addRow(['Funcionário', 'Tipo', 'De', 'Até', 'Observação']));
    for (const i of d.items) for (const a of i.absences) oc.addRow([i.employee.name, KIND_LABEL[a.kind], br(a.startDate), br(a.endDate), a.notes ?? '']);
    oc.columns.forEach((c, k) => (c.width = [26, 14, 12, 12, 40][k]));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
