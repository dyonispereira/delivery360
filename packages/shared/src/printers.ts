/**
 * Impressoras térmicas mais usadas por restaurantes no Brasil, com perfil pronto.
 * O dono só escolhe o modelo; largura do papel, colunas, guilhotina, gaveta e acentuação vêm daqui.
 *
 * Hoje o cupom e a comanda saem pela janela de impressão do navegador (driver do fabricante).
 * Os comandos ESC/POS abaixo (codepage, corte e gaveta) já ficam prontos para a impressão direta,
 * sem janela, quando houver o programinha de impressão no computador do caixa.
 */

export type PrinterCutter = 'PARCIAL' | 'TOTAL' | 'NENHUMA';

export interface PrinterProfile {
  id: string;
  brand: string;
  model: string;
  /** Largura do papel. */
  widthMm: 58 | 80;
  /** Caracteres por linha na fonte normal (fonte A). */
  columns: number;
  /** Linguagem de comandos. Bematech e Daruma vêm de fábrica em modo próprio: trocar para ESC/POS. */
  protocol: 'ESC/POS';
  cutter: PrinterCutter;
  /** Abre a gaveta de dinheiro pela própria impressora (conector RJ11). */
  drawer: boolean;
  /** Tabela de caracteres com acentos (ESC t n). */
  codepage: { name: 'CP860' | 'CP850'; escT: number };
  /** Conexões que o modelo oferece. */
  connections: string[];
  /** Dica de instalação em uma ou duas frases, para o dono. */
  tip: string;
}

/** As 10 mais usadas, mais duas genéricas para qualquer outra marca. */
export const PRINTER_PROFILES: PrinterProfile[] = [
  {
    id: 'epson-tm-t20',
    brand: 'Epson',
    model: 'TM-T20X / TM-T20III',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP860', escT: 3 },
    connections: ['USB', 'Rede', 'Serial'],
    tip: 'Instale o driver "EPSON Advanced Printer Driver" e escolha papel 80 x 297 mm com margens zero.',
  },
  {
    id: 'elgin-i9',
    brand: 'Elgin',
    model: 'i9',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Rede', 'Wi-Fi'],
    tip: 'Instale o driver Elgin i9 (site da Elgin) e, nas preferências, deixe o corte de papel ligado no fim do documento.',
  },
  {
    id: 'elgin-i8',
    brand: 'Elgin',
    model: 'i8',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Serial'],
    tip: 'Instale o driver Elgin i8 e escolha papel 80 mm com margens zero.',
  },
  {
    id: 'bematech-mp4200',
    brand: 'Bematech',
    model: 'MP-4200 TH',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'TOTAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Rede', 'Serial'],
    tip: 'Vem no modo ESC/Bema: troque para ESC/POS no utilitário "Bematech User Software" e instale o driver Windows da MP-4200.',
  },
  {
    id: 'bematech-mp100s',
    brand: 'Bematech',
    model: 'MP-100S TH',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Serial'],
    tip: 'Troque para o modo ESC/POS no utilitário da Bematech e instale o driver da MP-100S TH.',
  },
  {
    id: 'daruma-dr800',
    brand: 'Daruma',
    model: 'DR800',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Rede', 'Serial'],
    tip: 'Vem no modo Daruma: ative a emulação ESC/POS no "Daruma Printer Setup" e instale o driver DR800.',
  },
  {
    id: 'tanca-tp650',
    brand: 'Tanca',
    model: 'TP-650',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Rede', 'Serial'],
    tip: 'Instale o driver da Tanca TP-650 e escolha papel 80 mm com margens zero.',
  },
  {
    id: 'sweda-si300',
    brand: 'Sweda',
    model: 'SI-300',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Rede', 'Serial'],
    tip: 'Instale o driver Sweda SI-300 (modo ESC/POS) e escolha papel 80 mm com margens zero.',
  },
  {
    id: 'controlid-printid',
    brand: 'Control iD',
    model: 'Print iD',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB', 'Rede'],
    tip: 'Instale o driver Control iD Print iD e escolha papel 80 mm com margens zero.',
  },
  {
    id: 'knup-kp-im607',
    brand: 'Knup',
    model: 'KP-IM607 (58 mm)',
    widthMm: 58,
    columns: 32,
    protocol: 'ESC/POS',
    cutter: 'NENHUMA',
    drawer: false,
    codepage: { name: 'CP860', escT: 3 },
    connections: ['USB', 'Bluetooth'],
    tip: 'Não tem guilhotina: destaque o papel na serrilha. Instale o driver "POS-58" que vem no CD e escolha papel 58 mm.',
  },
  {
    id: 'generica-80',
    brand: 'Outra marca',
    model: 'Genérica 80 mm (ESC/POS)',
    widthMm: 80,
    columns: 48,
    protocol: 'ESC/POS',
    cutter: 'PARCIAL',
    drawer: true,
    codepage: { name: 'CP850', escT: 2 },
    connections: ['USB'],
    tip: 'Instale o driver do fabricante (ou "POS-80") e escolha papel 80 mm com margens zero.',
  },
  {
    id: 'generica-58',
    brand: 'Outra marca',
    model: 'Genérica 58 mm (ESC/POS)',
    widthMm: 58,
    columns: 32,
    protocol: 'ESC/POS',
    cutter: 'NENHUMA',
    drawer: false,
    codepage: { name: 'CP860', escT: 3 },
    connections: ['USB', 'Bluetooth'],
    tip: 'Instale o driver do fabricante (ou "POS-58") e escolha papel 58 mm com margens zero.',
  },
];

export const PRINTER_MODEL_IDS = PRINTER_PROFILES.map((p) => p.id);

export function printerProfile(id: string | null | undefined): PrinterProfile | null {
  return PRINTER_PROFILES.find((p) => p.id === id) ?? null;
}

export function printerLabel(p: PrinterProfile) {
  return p.brand === 'Outra marca' ? p.model : `${p.brand} ${p.model}`;
}

/** Texto curto do que o perfil já deixa pronto (ex.: "80 mm · 48 colunas · guilhotina · gaveta · CP850"). */
export function printerSummary(p: PrinterProfile) {
  return [
    `${p.widthMm} mm`,
    `${p.columns} colunas`,
    p.cutter === 'NENHUMA' ? 'sem guilhotina' : `guilhotina ${p.cutter === 'TOTAL' ? 'total' : 'parcial'}`,
    p.drawer ? 'abre gaveta' : 'sem gaveta',
    `acentos ${p.codepage.name}`,
  ].join(' · ');
}

// ---------- ESC/POS (impressão direta) ----------

/** Caracteres acentuados do português nas tabelas CP850 e CP860. O que faltar vira a letra sem acento. */
const CP850: Record<string, number> = {
  Ç: 0x80, ü: 0x81, é: 0x82, â: 0x83, à: 0x85, ç: 0x87, ê: 0x88, è: 0x8a, ô: 0x93, ò: 0x95, ú: 0xa3, ù: 0x97,
  á: 0xa0, í: 0xa1, ó: 0xa2, ñ: 0xa4, Ñ: 0xa5, ª: 0xa6, º: 0xa7, Á: 0xb5, Â: 0xb6, À: 0xb7, ã: 0xc6, Ã: 0xc7,
  Ê: 0xd2, É: 0x90, Í: 0xd6, Ó: 0xe0, Ô: 0xe2, õ: 0xe4, Õ: 0xe5, Ú: 0xe9, Ü: 0x9a,
};
const CP860: Record<string, number> = {
  Ç: 0x80, ü: 0x81, é: 0x82, â: 0x83, ã: 0x84, à: 0x85, Á: 0x86, ç: 0x87, ê: 0x88, Ê: 0x89, è: 0x8a, Í: 0x8b,
  Ô: 0x8c, Ã: 0x8e, Â: 0x8f, É: 0x90, À: 0x91, È: 0x92, ô: 0x93, õ: 0x94, ò: 0x95, Ú: 0x96, ù: 0x97, Õ: 0x99,
  Ü: 0x9a, Ó: 0x9f, á: 0xa0, í: 0xa1, ó: 0xa2, ú: 0xa3, ñ: 0xa4, Ñ: 0xa5, ª: 0xa6, º: 0xa7,
};

/** Converte o texto para os bytes da tabela do perfil (acento que não existe vira letra simples). */
export function encodeForPrinter(text: string, codepage: PrinterProfile['codepage']['name']): number[] {
  const table = codepage === 'CP860' ? CP860 : CP850;
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code === 0x0a || (code >= 0x20 && code < 0x7f)) out.push(code);
    else if (table[ch] !== undefined) out.push(table[ch]);
    else {
      const plain = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      const c = plain.charCodeAt(0);
      out.push(plain.length && c >= 0x20 && c < 0x7f ? c : 0x3f); // "?" para o que não dá para imprimir
    }
  }
  return out;
}

const ESC = 0x1b;
const GS = 0x1d;

/**
 * Monta os bytes ESC/POS de um texto já quebrado em linhas: inicia, escolhe a tabela de acentos,
 * imprime, avança o papel, corta (se tiver guilhotina) e abre a gaveta (se pedido e se o modelo tiver).
 */
export function escposDocument(p: PrinterProfile, lines: string[], opts: { openDrawer?: boolean } = {}): Uint8Array {
  const bytes: number[] = [ESC, 0x40, ESC, 0x74, p.codepage.escT];
  for (const line of lines) bytes.push(...encodeForPrinter(line, p.codepage.name), 0x0a);
  bytes.push(ESC, 0x64, p.cutter === 'NENHUMA' ? 3 : 4); // avança para passar da lâmina / serrilha
  if (p.cutter === 'TOTAL') bytes.push(GS, 0x56, 0x00);
  if (p.cutter === 'PARCIAL') bytes.push(GS, 0x56, 0x01);
  if (opts.openDrawer && p.drawer) bytes.push(ESC, 0x70, 0x00, 0x19, 0xfa); // pino 2, pulso de 50 ms
  return Uint8Array.from(bytes);
}

/** Linha "esquerda ....... direita" no tamanho exato das colunas do papel. */
export function padRow(left: string, right: string, columns: number): string {
  const room = columns - right.length - 1;
  const l = left.length > room ? left.slice(0, Math.max(0, room)) : left;
  return `${l}${' '.repeat(Math.max(1, columns - l.length - right.length))}${right}`;
}
