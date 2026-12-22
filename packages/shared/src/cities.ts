/**
 * Cidades do Brasil (regras puras da busca). A lista do IBGE fica em `apps/web/public/cidades-br.json`,
 * baixada só quando o campo é usado. O texto gravado é "Várzea Grande - MT", o formato que o fuso da loja
 * (`ufOfCity`) e os bairros por cidade (`cityKey`) já entendem.
 */

/** Conteúdo do arquivo: UF → nomes das cidades. */
export type CitiesByUf = Record<string, string[]>;

export interface BrCity {
  name: string;
  uf: string;
  /** "Várzea Grande - MT" */
  label: string;
  /** "varzea grande" */
  key: string;
}

/** Sem acento, apóstrofo nem pontuação: "Olho-d'Água" → "olho dagua". */
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Lista única em ordem alfabética; nomes iguais ficam juntos, pela UF. */
export function buildCities(byUf: CitiesByUf): BrCity[] {
  return Object.entries(byUf)
    .flatMap(([uf, names]) => names.map((name) => ({ name, uf, label: `${name} - ${uf}`, key: plain(name) })))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.uf < b.uf ? -1 : 1));
}

/** Nome e UF digitados: "varzea mt" → { name: "varzea", uf: "MT" }. */
function splitUf(q: string, cities: BrCity[]): { name: string; uf: string } | null {
  const m = q.match(/^(.+) ([a-z]{2})$/);
  const uf = m?.[2].toUpperCase();
  return m && cities.some((c) => c.uf === uf) ? { name: m[1], uf: uf! } : null;
}

/**
 * Cidades para o que foi digitado, sem ligar para acento e aceitando a UF no fim. Ordem: nome igual,
 * nome que começa com o texto, texto no começo de outra palavra; em cada grupo, a UF preferida primeiro.
 * Texto vazio devolve todas.
 */
export function searchCities(cities: BrCity[], text: string, preferUf?: string | null): BrCity[] {
  const q = plain(text);
  const withUf = splitUf(q, cities);
  const rank = (c: BrCity): number | null => {
    const match = (name: string) => (c.key === name ? 0 : c.key.startsWith(name) ? 1 : ` ${c.key}`.includes(` ${name}`) ? 2 : null);
    if (!q) return 0;
    return (withUf && c.uf === withUf.uf ? match(withUf.name) : null) ?? match(q);
  };
  const groups: BrCity[][] = [[], [], [], [], [], []];
  for (const c of cities) {
    const r = rank(c);
    if (r !== null) groups[r * 2 + (preferUf && c.uf === preferUf ? 0 : 1)].push(c);
  }
  return groups.flat();
}

/**
 * Cidade digitada por inteiro sem escolher na lista ("cuiaba" → Cuiabá - MT). Nome que existe em mais de um
 * estado só é resolvido com a UF no texto ou pela UF preferida; senão devolve null e o texto fica como está.
 */
export function resolveCity(cities: BrCity[], text: string, preferUf?: string | null): BrCity | null {
  const q = plain(text);
  if (!q) return null;
  const withUf = splitUf(q, cities);
  const exact = withUf && cities.find((c) => c.uf === withUf.uf && c.key === withUf.name);
  if (exact) return exact;
  const same = cities.filter((c) => c.key === q);
  return same.length === 1 ? same[0] : (same.find((c) => c.uf === preferUf) ?? null);
}
