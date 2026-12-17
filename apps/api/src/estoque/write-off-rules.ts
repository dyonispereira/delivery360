import { WRITE_OFF_ACCOUNT, type WriteOffKind } from '@delivery360/shared';

export interface WriteOffCostLine {
  costCents: number;
  /** Conta da compra do item (3.1, 3.2 ou 3.3). */
  accountCode: string;
}

/**
 * Reclassificação na DRE de uma baixa interna (perda ou uso e consumo).
 * O dinheiro já saiu na compra (3.1/3.2/3.3); aqui o custo só muda de linha:
 * sai da conta da compra (a receber, memo) e entra em 3.4 Perdas ou 8.6 Uso e consumo (a pagar, memo).
 * O lucro do mês não muda e o caixa não é tocado.
 */
export function writeOffReclass(kind: WriteOffKind, lines: WriteOffCostLine[]) {
  const target = WRITE_OFF_ACCOUNT[kind];
  const byAccount = new Map<string, number>();
  for (const l of lines) {
    if (!(l.costCents > 0)) continue;
    const code = l.accountCode || '3.1';
    byAccount.set(code, (byAccount.get(code) ?? 0) + l.costCents);
  }
  const total = [...byAccount.values()].reduce((s, v) => s + v, 0);
  const sources = [...byAccount]
    .filter(([code]) => code !== target)
    .map(([code, amountCents]) => ({ code, amountCents }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const kept = byAccount.get(target) ?? 0;
  return { target: { code: target, amountCents: total - kept }, sources };
}

/** Junta linhas repetidas do mesmo item (a tela pode mandar o mesmo item duas vezes). */
export function mergeWriteOffLines(lines: { itemId: string; qty: number }[]) {
  const map = new Map<string, number>();
  for (const l of lines) map.set(l.itemId, (map.get(l.itemId) ?? 0) + l.qty);
  return [...map].map(([itemId, qty]) => ({ itemId, qty })).sort((a, b) => a.itemId.localeCompare(b.itemId));
}
