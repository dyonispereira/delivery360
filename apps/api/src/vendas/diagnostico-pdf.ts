import PDFDocument from 'pdfkit';
import { drawBrandLogo } from '../brand-logo';
import { BRAND_COMPANY, BRAND_NAME, formatBRL, type Diagnosis, type IfoodTotals } from '@delivery360/shared';

const brl = (c: number) => formatBRL(c).replace(/\u00a0/g, ' ');
const pct = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

/** PDF de uma página do diagnóstico de lucro para o vendedor deixar com o dono. */
export function diagnosisPdf(input: { restaurant: string; seller: string; date: string; totals: IfoodTotals; d: Diagnosis; migrateBps: number }): Promise<Buffer> {
  const { d, totals } = input;
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Diagnóstico de lucro - ${input.restaurant}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));
  const W = doc.page.width - 100;
  const orange = '#ea580c';

  doc.rect(0, 0, doc.page.width, 90).fill('#18181b');
  drawBrandLogo(doc, 50 + W - 130, 31, 130, true);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20).text('Diagnóstico de lucro grátis', 50, 28);
  doc.font('Helvetica').fontSize(11).fillColor('#fdba74').text(`${input.restaurant} · ${input.date}`, 50, 56, { width: W - 150, height: 14, ellipsis: true });
  doc.fillColor('#18181b').moveDown(3);
  doc.y = 115;

  doc.font('Helvetica-Bold').fontSize(13).text('Quanto o iFood leva hoje (mês de 30 dias)');
  doc.moveDown(0.5);
  const row = (label: string, value: string, bold = false) => {
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(11).fillColor('#3f3f46').text(label, 50, y, { width: W - 140 });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor('#18181b').text(value, 50 + W - 140, y, { width: 140, align: 'right' });
    doc.moveDown(0.35);
  };
  const f = d.monthFactor;
  row('Pedidos no iFood', String(d.ordersMonth));
  row('Vendas (valor dos itens)', brl(d.grossMonthCents));
  row('Ticket médio', brl(d.ticketCents));
  row('Comissão do iFood', brl(Math.round(totals.commissionCents * f)));
  row('Taxa do pagamento online', brl(Math.round(totals.paymentFeeCents * f)));
  row('Promoções pagas pela loja', brl(Math.round(totals.storePromoCents * f)));
  row('Mensalidade do iFood', brl(totals.monthlyFeeCents));
  row('Total que fica com o iFood', `${brl(d.ifoodMonthCents)} (${pct(d.ifoodShareBps)})`, true);

  doc.moveDown(0.8);
  doc.roundedRect(50, doc.y, W, 92, 8).fill('#fff7ed');
  const boxY = doc.y + 12;
  doc.fillColor(orange).font('Helvetica-Bold').fontSize(12).text(`Se ${pct(input.migrateBps)} dos pedidos vierem pelo canal próprio`, 66, boxY);
  doc.fillColor('#18181b').font('Helvetica').fontSize(11)
    .text(`${d.migratedOrders} pedidos por mês deixam de pagar ${brl(d.ifoodSavedCents)} ao iFood.`, 66, boxY + 20)
    .text(`${BRAND_NAME} no mês (plano + comissão só no pago online): ${brl(d.restoraCents)}.`, 66, boxY + 36);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(orange)
    .text(`Sobra a mais: ${brl(d.extraMonthCents)} por mês · ${brl(d.extraYearCents)} por ano`, 66, boxY + 56);
  doc.y = boxY + 92;

  doc.fillColor('#18181b').font('Helvetica-Bold').fontSize(13).text('O que os números mostram', 50);
  doc.moveDown(0.4);
  for (const line of d.findings) doc.font('Helvetica').fontSize(11).fillColor('#3f3f46').text(`•  ${line.replace(/\u00a0/g, ' ')}`, { width: W, lineGap: 2 }).moveDown(0.2);

  doc.moveDown(1);
  doc.font('Helvetica').fontSize(9).fillColor('#71717a').text(
    `Estimativa feita com a planilha do iFood do restaurante (${totals.orders} pedidos em ${totals.days} dia(s), levados a 30 dias). ` +
      'Não inclui custo dos produtos, entrega e despesas fixas. Não é promessa de resultado: mostra a conta para decidir.',
    50,
    undefined,
    { width: W },
  );
  doc.moveDown(0.6).text(`${BRAND_NAME} · ${BRAND_COMPANY} · Consultor: ${input.seller}`, { width: W });
  doc.end();
  return done;
}
