import PDFDocument from 'pdfkit';
import { drawBrandLogo } from '../brand-logo';
import { formatBRL } from '@delivery360/shared';
import type { TrafficReport } from './attribution';

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const BRAND = '#e5252a';
const SPEND = '#f59e0b';
const INK = '#18181b';
const MUTED = '#71717a';
const LINE = '#e4e4e7';

const n = (v: number) => v.toLocaleString('pt-BR');
const roas = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}x`);
const money = (v: number | null) => (v === null ? '—' : formatBRL(v));
const pct = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('pt-BR')}%`);
const br = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

/** Relatório mensal das campanhas em A4, para a equipe mandar ao restaurante. */
export function trafficReportPdf(store: string, month: string, r: TrafficReport): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Resultado das campanhas - ${store} - ${month}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));

  const left = 40;
  const width = doc.page.width - 80;
  const monthName = `${MONTHS[Number(month.slice(5)) - 1]} de ${month.slice(0, 4)}`;

  // Cabeçalho
  doc.rect(0, 0, doc.page.width, 90).fill(INK);
  drawBrandLogo(doc, left + width - 130, 31, 130, true);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(18).text('Resultado das campanhas', left, 26);
  doc.font('Helvetica').fontSize(11).fillColor('#d4d4d8').text(`${store} · ${monthName} (${br(r.from)} a ${br(r.to)})`, left, 52, { width: width - 150, height: 14, ellipsis: true });
  doc.fillColor(BRAND).rect(0, 90, doc.page.width, 4).fill();

  // Destaques
  const t = r.total;
  const tiles: [string, string, string?][] = [
    ['Investimento', formatBRL(t.spendCents)],
    ['Pedidos das campanhas', n(t.orders), `${n(t.newCustomers)} cliente(s) novo(s)`],
    ['Faturamento das campanhas', formatBRL(t.revenueCents), t.ticketCents ? `ticket médio ${formatBRL(t.ticketCents)}` : undefined],
    ['Retorno (ROAS)', roas(t.roas), t.roas ? `cada R$ 1 virou ${formatBRL(Math.round(t.roas * 100))}` : undefined],
    ['Custo por pedido', money(t.costPerOrderCents)],
    ['Alcance diário somado', n(t.reach), `${n(t.impressions)} exibições`],
    ['Cliques no anúncio', n(t.clicks), `taxa de clique ${pct(t.ctrPct)}`],
    ['Respostas do bot', n(r.whatsappReplies), 'Links rastreados enviados'],
  ];
  const tileW = (width - 3 * 8) / 4;
  const tileH = 58;
  let y = 112;
  tiles.forEach(([label, value, hint], i) => {
    const x = left + (i % 4) * (tileW + 8);
    const ty = y + Math.floor(i / 4) * (tileH + 8);
    doc.roundedRect(x, ty, tileW, tileH, 6).lineWidth(0.8).strokeColor(LINE).stroke();
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(label, x + 8, ty + 8, { width: tileW - 16 });
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(14).text(value, x + 8, ty + 21, { width: tileW - 16 });
    if (hint) doc.fillColor(MUTED).font('Helvetica').fontSize(7).text(hint, x + 8, ty + 41, { width: tileW - 16 });
  });
  y += 2 * (tileH + 8) + 14;

  // Gráfico: investimento x faturamento por semana
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(12).text('Investimento x faturamento por semana', left, y);
  y += 20;
  const chartH = 130;
  const weeks = r.byWeek;
  const max = Math.max(1, ...weeks.flatMap((w) => [w.spendCents, w.revenueCents]));
  const slot = width / Math.max(1, weeks.length);
  const barW = Math.min(26, slot / 3);
  doc.moveTo(left, y + chartH).lineTo(left + width, y + chartH).lineWidth(0.8).strokeColor(LINE).stroke();
  weeks.forEach((w, i) => {
    const cx = left + slot * i + slot / 2;
    const hs = (w.spendCents / max) * (chartH - 14);
    const hr = (w.revenueCents / max) * (chartH - 14);
    if (hs > 0) doc.rect(cx - barW - 2, y + chartH - hs, barW, hs).fill(SPEND);
    if (hr > 0) doc.rect(cx + 2, y + chartH - hr, barW, hr).fill(BRAND);
    doc.fillColor(MUTED).font('Helvetica').fontSize(7).text(w.label, cx - slot / 2, y + chartH + 4, { width: slot, align: 'center' });
    doc.fillColor(INK).fontSize(7).text(roas(w.roas), cx - slot / 2, y + chartH + 14, { width: slot, align: 'center' });
  });
  y += chartH + 30;
  doc.rect(left, y, 8, 8).fill(SPEND);
  doc.fillColor(MUTED).font('Helvetica').fontSize(8).text('Investimento', left + 12, y);
  doc.rect(left + 80, y, 8, 8).fill(BRAND);
  doc.fillColor(MUTED).text('Faturamento das campanhas', left + 92, y);
  doc.text('Número abaixo da semana = ROAS', left + 240, y);
  y += 26;

  // Tabela por campanha
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(12).text('Campanhas', left, y);
  y += 18;
  const cols: [string, number, 'left' | 'right'][] = [
    ['Campanha', 0.24, 'left'],
    ['Investido', 0.12, 'right'],
    ['Cliques', 0.07, 'right'],
    ['Respostas', 0.09, 'right'],
    ['Pedidos', 0.1, 'right'],
    ['Faturamento', 0.14, 'right'],
    ['Custo/pedido', 0.12, 'right'],
    ['ROAS', 0.12, 'right'],
  ];
  const row = (cells: string[], bold = false, color = INK) => {
    let x = left;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(color);
    cells.forEach((c, i) => {
      const w = cols[i][1] * width;
      doc.text(c, x + 2, y, { width: w - 4, align: cols[i][2], lineBreak: false, ellipsis: true });
      x += w;
    });
    y += 16;
    doc.moveTo(left, y - 4).lineTo(left + width, y - 4).lineWidth(0.5).strokeColor(LINE).stroke();
  };
  row(cols.map((c) => c[0]), true, MUTED);
  if (!r.campaigns.length) row(['Nenhuma campanha com números neste mês.', '', '', '', '', '', '', '']);
  for (const c of r.campaigns) {
    if (y > doc.page.height - 90) {
      doc.addPage();
      y = 40;
    }
    row([`${c.name} (${c.platformLabel.split(' ')[0]})`, formatBRL(c.spendCents), n(c.clicks), n(c.whatsappReplies), n(c.orders), formatBRL(c.revenueCents), money(c.costPerOrderCents), roas(c.roas)]);
  }
  row(['Total', formatBRL(t.spendCents), n(t.clicks), n(r.whatsappReplies), n(t.orders), formatBRL(t.revenueCents), money(t.costPerOrderCents), roas(t.roas)], true);

  // Rodapé com a explicação simples
  y = Math.max(y + 10, doc.page.height - 110);
  doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(
    'Pedidos e faturamento das campanhas: pedidos feitos pelo link do anúncio ou com o cupom da campanha, sem cancelados (valor que o cliente pagou). ' +
      'ROAS = faturamento ÷ investimento. Cliente novo = primeiro pedido na loja. Campanhas gerenciadas pela equipe Restora360.',
    left,
    y,
    { width },
  );
  doc.end();
  return done;
}
