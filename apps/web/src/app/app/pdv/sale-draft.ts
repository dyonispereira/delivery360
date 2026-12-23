import type { PhoneOrderType, PublicProduct } from '@delivery360/shared';
import type { CartLine } from '../salao/menu-picker';

export type SaleMode = 'COUNTER' | PhoneOrderType;
interface SaleDraft {
  /** De quem é a venda: loja, pessoa e caixa aberto. Mudou um deles, ela não volta. */
  owner: string;
  cart: CartLine[];
  mode: SaleMode;
}

/**
 * Venda em andamento, para sair do Balcão e voltar sem perder os itens. Fica só na memória da página:
 * some ao recarregar, fechar ou sair da conta. O caixa é de um dia só, então a de outro dia também não volta.
 */
let draft: SaleDraft | null = null;

export const draftOwner = (tenantId: string, userId: string, cashSessionId: string) => `${tenantId}/${userId}/${cashSessionId}`;

export function keepDraft(owner: string, cart: CartLine[], mode: SaleMode) {
  draft = cart.length ? { owner, cart, mode } : null;
}

export function forgetDraft() {
  draft = null;
}

/**
 * Venda guardada, refeita com o cardápio de agora: o preço é o de hoje e o que saiu do cardápio não volta.
 * changed = algum item saiu ou mudou de preço (a tela avisa).
 */
export function recallDraft(owner: string, products: PublicProduct[]): { cart: CartLine[]; mode: SaleMode; changed: boolean } | null {
  if (!draft) return null;
  if (draft.owner !== owner) {
    draft = null;
    return null;
  }
  const price = (p: PublicProduct, ids: string[]) =>
    p.priceCents + p.optionGroups.flatMap((g) => g.options).filter((o) => ids.includes(o.id)).reduce((s, o) => s + o.priceCents, 0);
  let changed = false;
  const cart = draft.cart.flatMap((line) => {
    const product = products.find((p) => p.id === line.product.id);
    const options = new Set(product?.optionGroups.flatMap((g) => g.options.map((o) => o.id)));
    if (!product?.available || line.optionIds.some((id) => !options.has(id))) {
      changed = true;
      return [];
    }
    if (price(product, line.optionIds) !== price(line.product, line.optionIds)) changed = true;
    return [{ ...line, product }];
  });
  return { cart, mode: draft.mode, changed };
}
