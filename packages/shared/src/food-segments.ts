/**
 * Ramo do restaurante (hamburgueria, pizzaria, marmitaria...). A lista abaixo é o ponto de partida:
 * ramo que não está nela é aceito no cadastro e passa a aparecer na busca dos próximos.
 */
export const FOOD_SEGMENTS: readonly string[] = [
  'Açaiteria',
  'Adega',
  'Alimentação natural',
  'Bar',
  'Bistrô',
  'Bomboniere',
  'Buffet para eventos',
  'Cachorro-quente',
  'Cafeteria',
  'Cantina escolar',
  'Cantina italiana',
  'Casa de bolos',
  'Casa de carnes',
  'Casa de caldos e sopas',
  'Casa de sucos',
  'Cervejaria',
  'Choperia',
  'Chocolateria',
  'Churrascaria',
  'Churros',
  'Comida árabe',
  'Comida baiana',
  'Comida caseira',
  'Comida chinesa',
  'Comida coreana',
  'Comida fit',
  'Comida francesa',
  'Comida indiana',
  'Comida japonesa',
  'Comida mexicana',
  'Comida mineira',
  'Comida nordestina',
  'Comida peruana',
  'Comida portuguesa',
  'Comida regional',
  'Comida tailandesa',
  'Comida vegana',
  'Comida vegetariana',
  'Confeitaria',
  'Conveniência',
  'Cozinha industrial',
  'Creperia',
  'Cuscuzeria',
  'Doceria',
  'Distribuidora de bebidas',
  'Empório',
  'Esfiharia',
  'Espetinhos',
  'Fast-food',
  'Food truck',
  'Frango assado',
  'Frango frito',
  'Frutos do mar',
  'Galeteria',
  'Gastrobar',
  'Hamburgueria',
  'Hortifrúti',
  'Lanchonete',
  'Marmitaria',
  'Marmitas congeladas',
  'Massas e risotos',
  'Mercearia',
  'Padaria',
  'Pamonharia',
  'Panquecaria',
  'Pastelaria',
  'Peixaria',
  'Petiscaria',
  'Pizzaria',
  'Poke',
  'Porções',
  'Pub',
  'Quiosque',
  'Restaurante',
  'Restaurante à la carte',
  'Restaurante por quilo',
  'Rodízio',
  'Rotisseria',
  'Salgaderia',
  'Sanduicheria',
  'Self-service',
  'Sorveteria',
  'Sushi',
  'Tapiocaria',
  'Temakeria',
  'Wine bar',
  'Yakisoba',
];

export const SEGMENT_MAX = 60;

/** Compara sem acento, maiúscula, hífen nem espaço sobrando ("ACAITERIA" = "Açaiteria"). */
export const segmentKey = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Lista padrão + ramos já cadastrados, sem repetir e em ordem alfabética. */
export function mergeSegments(used: readonly (string | null)[]): string[] {
  const byKey = new Map<string, string>();
  for (const s of [...FOOD_SEGMENTS, ...used]) {
    const key = s ? segmentKey(s) : '';
    if (s && key && !byKey.has(key)) byKey.set(key, s);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

/** Nome a gravar: o da lista quando já existe; senão o digitado, arrumado. Vazio = sem ramo. */
export function normalizeSegment(value: string, options: readonly string[]): string | null {
  const key = segmentKey(value);
  if (!key) return null;
  const known = options.find((o) => segmentKey(o) === key);
  if (known) return known;
  const text = value.trim().replace(/\s+/g, ' ');
  const base = text === text.toUpperCase() ? text.toLowerCase() : text;
  return base.charAt(0).toUpperCase() + base.slice(1);
}
