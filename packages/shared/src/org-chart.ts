/** Organograma do restaurante: quem responde a quem. Regras puras, usadas pela API e pela tela. */

export interface OrgPerson {
  id: string;
  name: string;
  role: string;
  sector: string | null;
  managerId: string | null;
  active: boolean;
}

export interface OrgNode<T extends OrgPerson = OrgPerson> {
  person: T;
  reports: OrgNode<T>[];
}

/** Setores sugeridos na tela (a loja pode digitar outro). */
export const SECTORS = ['Gestão', 'Cozinha', 'Salão', 'Caixa e balcão', 'Delivery', 'Limpeza', 'Administrativo'] as const;

/** Cargos sugeridos na tela (a loja pode inserir outro). */
export const ROLES = ['Gerente', 'Cozinheiro', 'Pizzaiolo', 'Auxiliar de cozinha', 'Chapeiro', 'Garçom', 'Atendente', 'Caixa', 'Motoboy', 'Auxiliar de limpeza'] as const;

/** Junta as sugestões com o que a loja já usa, sem repetir (ignora maiúsculas e acentos) e em ordem alfabética. */
export function mergeOptions(base: readonly string[], used: (string | null | undefined)[]): string[] {
  const key = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const seen = new Map<string, string>();
  for (const v of [...base, ...used]) {
    const t = v?.trim();
    if (t && !seen.has(key(t))) seen.set(key(t), t);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

/** Colocar `managerId` como chefe de `id` criaria um ciclo (a pessoa acabaria chefe de si mesma)? */
export function wouldCycle(people: Pick<OrgPerson, 'id' | 'managerId'>[], id: string, managerId: string | null): boolean {
  const byId = new Map(people.map((p) => [p.id, p]));
  let cur = managerId;
  for (let guard = 0; cur && guard <= people.length; guard++) {
    if (cur === id) return true;
    cur = byId.get(cur)?.managerId ?? null;
  }
  return false;
}

const bySectorThenName = (a: OrgPerson, b: OrgPerson) => (a.sector ?? '~').localeCompare(b.sector ?? '~', 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR');

/**
 * Árvore só com os ativos. Responde direto ao dono (raiz) quem não tem chefe, ou cujo chefe saiu da empresa.
 * Ciclo vindo do banco (não deveria acontecer) é cortado: a pessoa vira raiz.
 */
export function orgTree<T extends OrgPerson>(people: T[]): OrgNode<T>[] {
  const active = people.filter((p) => p.active);
  const ids = new Set(active.map((p) => p.id));
  const parentOf = (p: T) => (p.managerId && ids.has(p.managerId) && !wouldCycle(active, p.id, p.managerId) ? p.managerId : null);
  const build = (parent: string | null): OrgNode<T>[] =>
    active
      .filter((p) => parentOf(p) === parent)
      .sort(bySectorThenName)
      .map((p) => ({ person: p, reports: build(p.id) }));
  return build(null);
}

/** Quantas pessoas ativas há em cada setor e quanto custam por mês (o custo vem de fora). */
export function sectorSummary<T extends OrgPerson>(people: T[], monthlyCents: (p: T) => number) {
  const map = new Map<string, { sector: string; people: number; monthlyCents: number }>();
  for (const p of people.filter((x) => x.active)) {
    const sector = p.sector?.trim() || 'Sem setor';
    const row = map.get(sector) ?? { sector, people: 0, monthlyCents: 0 };
    row.people++;
    row.monthlyCents += monthlyCents(p);
    map.set(sector, row);
  }
  return [...map.values()].sort((a, b) => b.monthlyCents - a.monthlyCents || a.sector.localeCompare(b.sector, 'pt-BR'));
}
