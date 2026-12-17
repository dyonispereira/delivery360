import { mergeWriteOffLines, writeOffReclass } from './write-off-rules';

describe('writeOffReclass', () => {
  it('tira o custo da conta da compra e põe em 3.4 Perdas', () => {
    const r = writeOffReclass('PERDA', [
      { costCents: 1000, accountCode: '3.1' },
      { costCents: 250, accountCode: '3.2' },
      { costCents: 500, accountCode: '3.1' },
    ]);
    expect(r.target).toEqual({ code: '3.4', amountCents: 1750 });
    expect(r.sources).toEqual([{ code: '3.1', amountCents: 1500 }, { code: '3.2', amountCents: 250 }]);
  });

  it('uso e consumo vai para 8.6 e item sem conta conhecida sai de Alimentos', () => {
    const r = writeOffReclass('USO_CONSUMO', [{ costCents: 300, accountCode: '' }]);
    expect(r.target).toEqual({ code: '8.6', amountCents: 300 });
    expect(r.sources).toEqual([{ code: '3.1', amountCents: 300 }]);
  });

  it('item sem custo não lança nada', () => {
    const r = writeOffReclass('PERDA', [{ costCents: 0, accountCode: '3.1' }]);
    expect(r.target.amountCents).toBe(0);
    expect(r.sources).toEqual([]);
  });
});

describe('mergeWriteOffLines', () => {
  it('soma o mesmo item e ordena (trava sempre na mesma ordem)', () => {
    expect(mergeWriteOffLines([{ itemId: 'b', qty: 1 }, { itemId: 'a', qty: 2 }, { itemId: 'b', qty: 0.5 }])).toEqual([
      { itemId: 'a', qty: 2 },
      { itemId: 'b', qty: 1.5 },
    ]);
  });
});
