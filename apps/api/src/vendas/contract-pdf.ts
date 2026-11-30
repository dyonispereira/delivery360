import PDFDocument from 'pdfkit';

/** Contrato em A4 (texto corrido), para mandar à Autentique. A primeira linha do texto vira o título. */
export function contractPdf(text: string, footer: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: 'Contrato Restora360' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));

  const [title, ...rest] = text.split('\n');
  doc.font('Helvetica-Bold').fontSize(13).fillColor('#18181b').text(title.trim(), { align: 'center' });
  doc.moveDown(1);
  for (const line of rest) {
    // Cláusula ("1. OBJETO") em negrito; linha vazia vira espaço.
    if (!line.trim()) {
      doc.moveDown(0.5);
      continue;
    }
    doc.font(/^\d+\.\s+[A-ZÀ-Ú ]+$/.test(line.trim()) ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).text(line, { align: 'justify', lineGap: 2 });
  }
  doc.moveDown(2).font('Helvetica').fontSize(8).fillColor('#71717a').text(footer, { align: 'center' });
  doc.end();
  return done;
}
