import { mergeOptions, orgTree, sectorSummary, wouldCycle, type OrgPerson } from '@delivery360/shared';

const p = (id: string, managerId: string | null, sector: string | null = null, active = true): OrgPerson => ({ id, name: id, role: 'x', sector, managerId, active });

describe('organograma', () => {
  it('monta a árvore: sem chefe responde ao dono; chefe desligado sobe para o dono', () => {
    const tree = orgTree([p('gerente', null, 'Gestão'), p('pizzaiolo', 'gerente', 'Cozinha'), p('aux', 'pizzaiolo', 'Cozinha'), p('garcom', 'saiu', 'Salão'), p('saiu', null, 'Salão', false)]);
    expect(tree.map((n) => n.person.id)).toEqual(['gerente', 'garcom']);
    expect(tree[0].reports[0].person.id).toBe('pizzaiolo');
    expect(tree[0].reports[0].reports[0].person.id).toBe('aux');
  });

  it('não deixa criar ciclo de chefia', () => {
    const people = [p('a', null), p('b', 'a'), p('c', 'b')];
    expect(wouldCycle(people, 'a', 'c')).toBe(true);
    expect(wouldCycle(people, 'a', 'a')).toBe(true);
    expect(wouldCycle(people, 'c', 'a')).toBe(false);
    // Ciclo já gravado não trava a tela: vira raiz.
    expect(orgTree([p('x', 'y'), p('y', 'x')]).length).toBe(2);
  });

  it('resume pessoas e custo por setor, do mais caro ao mais barato', () => {
    const cost = (x: OrgPerson) => (x.sector === 'Cozinha' ? 300_000 : 200_000);
    expect(sectorSummary([p('a', null, 'Cozinha'), p('b', null, 'Cozinha'), p('c', null, 'Salão'), p('d', null, null), p('e', null, 'Salão', false)], cost)).toEqual([
      { sector: 'Cozinha', people: 2, monthlyCents: 600_000 },
      { sector: 'Salão', people: 1, monthlyCents: 200_000 },
      { sector: 'Sem setor', people: 1, monthlyCents: 200_000 },
    ]);
  });
});

describe('mergeOptions (listas de cargo e setor)', () => {
  it('junta sugestões e valores usados, sem repetir por maiúscula ou acento, em ordem', () => {
    expect(mergeOptions(['Cozinha', 'Salão'], ['cozinha', 'Salao', ' Forno ', null, '', 'Caixa'])).toEqual(['Caixa', 'Cozinha', 'Forno', 'Salão']);
  });
});
