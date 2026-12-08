import { encodeForPrinter, escposDocument, padRow, PRINTER_PROFILES, printerProfile, printerSummary } from '@delivery360/shared';

describe('impressoras pré-configuradas', () => {
  it('tem as 10 mais usadas, mais as 2 genéricas, com ids únicos', () => {
    expect(PRINTER_PROFILES.filter((p) => p.brand !== 'Outra marca')).toHaveLength(10);
    expect(new Set(PRINTER_PROFILES.map((p) => p.id)).size).toBe(PRINTER_PROFILES.length);
  });

  it('colunas batem com o papel (80 mm = 48, 58 mm = 32) e sem guilhotina não tem gaveta', () => {
    for (const p of PRINTER_PROFILES) {
      expect(p.columns).toBe(p.widthMm === 80 ? 48 : 32);
      if (p.cutter === 'NENHUMA') expect(p.drawer).toBe(false);
    }
  });

  it('acentua em CP850 e CP860 e troca o que falta pela letra simples', () => {
    expect(encodeForPrinter('Pão', 'CP850')).toEqual([0x50, 0xc6, 0x6f]);
    expect(encodeForPrinter('Pão', 'CP860')).toEqual([0x50, 0x84, 0x6f]);
    expect(encodeForPrinter('AÇÃO', 'CP860')).toEqual([0x41, 0x80, 0x8e, 0x4f]);
    expect(encodeForPrinter('ŵ€', 'CP850')).toEqual([0x77, 0x3f]);
  });

  it('ESC/POS: inicia, escolhe a tabela, corta e só abre a gaveta se o modelo tiver', () => {
    const epson = printerProfile('epson-tm-t20')!;
    const doc = Array.from(escposDocument(epson, ['Oi'], { openDrawer: true }));
    expect(doc.slice(0, 5)).toEqual([0x1b, 0x40, 0x1b, 0x74, 3]);
    expect(doc).toEqual(expect.arrayContaining([0x1d, 0x56, 0x01]));
    expect(doc.slice(-5)).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]);

    const knup = printerProfile('knup-kp-im607')!;
    const semCorte = Array.from(escposDocument(knup, ['Oi'], { openDrawer: true }));
    expect(semCorte).not.toContain(0x56);
    expect(semCorte.slice(-3)).toEqual([0x1b, 0x64, 3]);

    expect(Array.from(escposDocument(printerProfile('bematech-mp4200')!, []))).toEqual(expect.arrayContaining([0x1d, 0x56, 0x00]));
  });

  it('linha de valor ocupa exatamente as colunas', () => {
    expect(padRow('2x X-Burguer', 'R$ 50,00', 32)).toHaveLength(32);
    expect(padRow('Nome muito comprido que não cabe na linha', 'R$ 9,00', 32)).toHaveLength(32);
  });

  it('resumo para o dono', () => {
    expect(printerSummary(printerProfile('bematech-mp4200')!)).toBe('80 mm · 48 colunas · guilhotina total · abre gaveta · acentos CP850');
    expect(printerProfile('nao-existe')).toBeNull();
  });
});
