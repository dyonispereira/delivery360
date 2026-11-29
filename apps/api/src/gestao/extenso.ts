/** Valor em reais por extenso, para recibos ("dois mil e quinhentos reais e dez centavos"). */

const UNITS = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];

/** 0 a 999. */
function upTo999(n: number): string {
  if (n === 0) return '';
  if (n === 100) return 'cem';
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h) parts.push(HUNDREDS[h]);
  if (rest < 20) {
    if (rest) parts.push(UNITS[rest]);
  } else {
    parts.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? ` e ${UNITS[rest % 10]}` : ''));
  }
  return parts.join(' e ');
}

/** Número inteiro por extenso (até 999.999.999). */
export function numberInWords(n: number): string {
  if (n === 0) return 'zero';
  const groups = [
    { value: Math.floor(n / 1_000_000), one: 'um milhão', many: 'milhões' },
    { value: Math.floor(n / 1000) % 1000, one: 'mil', many: 'mil' },
    { value: n % 1000, one: '', many: '' },
  ];
  const parts: string[] = [];
  let lastValue = 0;
  for (const g of groups) {
    if (!g.value) continue;
    lastValue = g.value;
    if (g.one === 'mil') parts.push(g.value === 1 ? 'mil' : `${upTo999(g.value)} mil`);
    else if (g.many === 'milhões') parts.push(g.value === 1 ? g.one : `${upTo999(g.value)} milhões`);
    else parts.push(upTo999(g.value));
  }
  // "mil e quinhentos", "dois milhões e quinhentos mil"; mas "dois mil, trezentos e dez".
  if (parts.length > 1) {
    const joinWithE = lastValue < 100 || lastValue % 100 === 0;
    const tail = parts.pop()!;
    return parts.join(', ') + (joinWithE ? ' e ' : ', ') + tail;
  }
  return parts[0];
}

/** Centavos -> "dois mil e quinhentos reais e dez centavos". */
export function brlInWords(cents: number): string {
  const reais = Math.floor(Math.abs(cents) / 100);
  const cent = Math.abs(cents) % 100;
  const r = reais ? `${numberInWords(reais)}${reais % 1_000_000 === 0 ? ' de' : ''} ${reais === 1 ? 'real' : 'reais'}` : '';
  const c = cent ? `${numberInWords(cent)} ${cent === 1 ? 'centavo' : 'centavos'}` : '';
  if (!r && !c) return 'zero real';
  return [r, c].filter(Boolean).join(' e ');
}
