import PDFDocument from 'pdfkit';
import { drawBrandLogo } from '../brand-logo';

export type SignaturePoint = [number, number];
export type SignatureStroke = SignaturePoint[];

interface InPersonSignature {
  strokes: SignatureStroke[];
  signer: string;
  date: string;
}

/** Contrato em A4. A primeira linha do texto vira o título. */
export function contractPdf(text: string, footer: string, signature?: InPersonSignature): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: 'Contrato Restora360' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));

  doc.y += drawBrandLogo(doc, (doc.page.width - 130) / 2, doc.y, 130) + 18;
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
  if (signature) {
    doc.addPage();
    doc.font('Helvetica-Bold').fontSize(13).text('Assinatura presencial');
    doc.moveDown().font('Helvetica').fontSize(10).text(signature.signer);
    doc.text(signature.date);
    const left = doc.page.margins.left;
    const top = doc.y + 20;
    for (const stroke of signature.strokes) {
      const [[x, y], ...points] = stroke;
      doc.moveTo(left + x * 360, top + y * 144);
      for (const [px, py] of points) doc.lineTo(left + px * 360, top + py * 144);
      doc.lineWidth(1.5).lineCap('round').lineJoin('round').stroke('#18181b');
    }
    doc.y = top + 160;
  }
  doc.moveDown(2).font('Helvetica').fontSize(8).fillColor('#71717a').text(footer, { align: 'center' });
  doc.end();
  return done;
}
