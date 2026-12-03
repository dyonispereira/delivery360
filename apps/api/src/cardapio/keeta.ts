import type { ChannelOrderDto } from './cardapio.dto';
import { IfoodPayloadError, cents, type IfoodAmounts } from './ifood';

/**
 * Regras puras da Keeta (padrão Open Delivery): converte o pedido da Keeta para o formato único do sistema.
 * Valores vêm como { value, currency } em reais. Dados do cliente podem vir mascarados (entrega pela Keeta)
 * ou cifrados ("ENC_#...#1#", entrega própria): cifrados ficam de fora até ligarmos o batchDecrypt.
 */

type Money = { value?: number | string; currency?: string } | number | string | undefined | null;

export interface KeetaOption {
  externalCode?: string;
  name?: string;
  quantity?: number;
  unitPrice?: Money;
}

export interface KeetaOrder {
  id: string;
  displayId?: string;
  type?: 'DELIVERY' | 'TAKEOUT' | 'INDOOR';
  merchant?: { id?: string; name?: string };
  customer?: { name?: string; phone?: { number?: string } };
  delivery?: {
    deliveredBy?: string;
    deliveryAddress?: { street?: string; number?: string; complement?: string; reference?: string; district?: string; formattedAddress?: string };
  };
  items?: { externalCode?: string; name?: string; quantity?: number; unitPrice?: Money; specialInstructions?: string; options?: KeetaOption[] }[];
  otherFees?: { type?: string; name?: string; price?: Money; receivedBy?: string }[];
  discounts?: { amount?: Money; sponsorshipValues?: { name?: string; amount?: Money; value?: Money }[] }[];
  total?: { itemsPrice?: Money; otherFees?: Money; discount?: Money; orderAmount?: Money };
  payments?: { prepaid?: Money; pending?: Money; methods?: { value?: Money; type?: 'PREPAID' | 'PENDING'; method?: string; changeFor?: Money }[] };
  extraInfo?: string;
}

/** { value } ou número, em reais, para centavos. */
export const money = (m: Money) => cents(typeof m === 'object' && m !== null ? m.value : m);

const text = (v: unknown, max: number) => (typeof v === 'string' && !v.startsWith('ENC_#') ? v.trim().slice(0, max) : '');

/** Código do evento Open Delivery para o código comum do Hub. */
export function keetaEventCode(eventType: string | undefined) {
  const t = String(eventType ?? '').toUpperCase();
  const map: Record<string, string> = {
    CREATED: 'PLACED',
    CONFIRMED: 'CONFIRMED',
    DISPATCHED: 'DISPATCHED',
    READY_FOR_PICKUP: 'READY_TO_PICKUP',
    PICKUP_AREA_ASSIGNED: 'READY_TO_PICKUP',
    DELIVERED: 'CONCLUDED',
    CONCLUDED: 'CONCLUDED',
    CANCELLED: 'CANCELLED',
    ORDER_CANCELLED: 'CANCELLED',
  };
  return map[t] ?? t;
}

export function keetaOrderToDto(o: KeetaOrder): { dto: ChannelOrderDto; amounts: IfoodAmounts } {
  if (!o?.id) throw new IfoodPayloadError('Pedido sem id.');
  const items = o.items ?? [];
  if (items.length === 0) throw new IfoodPayloadError('O pedido não tem itens.');
  const type = o.type === 'TAKEOUT' || o.type === 'INDOOR' ? 'PICKUP' : 'DELIVERY';
  const addr = o.delivery?.deliveryAddress;
  const street = text(addr?.street, 160) || text(addr?.formattedAddress, 160) || 'Endereço com a Keeta';
  const number = text(addr?.number, 20) || 's/n';

  const deliveryFeeCents = type === 'DELIVERY' ? (o.otherFees ?? []).filter((f) => String(f.type).toUpperCase() === 'DELIVERY_FEE').reduce((s, f) => s + money(f.price), 0) : 0;
  const additionalFeesCents = Math.max(0, money(o.total?.otherFees) - deliveryFeeCents);
  let appDiscountCents = 0;
  let merchantDiscountCents = 0;
  for (const d of o.discounts ?? []) {
    const parts = d.sponsorshipValues ?? [];
    if (parts.length === 0) merchantDiscountCents += money(d.amount);
    for (const p of parts) {
      const v = money(p.amount ?? p.value);
      if (['MARKETPLACE', 'KEETA', 'PLATFORM'].includes(String(p.name).toUpperCase())) appDiscountCents += v;
      else merchantDiscountCents += v;
    }
  }
  const subtotalCents = money(o.total?.itemsPrice);
  const discountCents = Math.max(money(o.total?.discount), appDiscountCents + merchantDiscountCents);
  const orderAmountCents = money(o.total?.orderAmount) || Math.max(0, subtotalCents + deliveryFeeCents + additionalFeesCents - discountCents);

  const methods = o.payments?.methods ?? [];
  const pending = methods.filter((m) => m.type === 'PENDING');
  const cash = pending.find((m) => String(m.method).toUpperCase() === 'CASH');
  const paymentMethod = pending.length === 0 ? 'APP_ONLINE' : cash ? 'CASH_ON_DELIVERY' : 'CARD_ON_DELIVERY';

  const dto: ChannelOrderDto = {
    channel: 'KEETA',
    externalId: String(o.id).slice(0, 80),
    externalCode: text(o.displayId, 20) || undefined,
    type,
    customer: { name: text(o.customer?.name, 120) || 'Cliente Keeta', phone: text(o.customer?.phone?.number, 30) || '0800 000 0000' },
    address:
      type === 'DELIVERY'
        ? {
            street,
            number,
            complement: text(addr?.complement, 80) || undefined,
            reference: text(addr?.reference, 120) || undefined,
            neighborhood: text(addr?.district, 80) || undefined,
          }
        : undefined,
    items: items.map((i) => ({
      pdvCode: text(i.externalCode, 40) || undefined,
      name: text(i.name, 160) || 'Item',
      quantity: Math.max(1, Math.round(Number(i.quantity) || 1)),
      unitPriceCents: money(i.unitPrice),
      notes: text(i.specialInstructions, 300) || undefined,
      options: (i.options ?? []).map((op) => ({
        pdvCode: text(op.externalCode, 40) || undefined,
        name: text(op.name, 120) || 'Adicional',
        priceCents: money(op.unitPrice),
        quantity: Math.max(1, Math.round(Number(op.quantity) || 1)),
      })),
    })),
    deliveryFeeCents,
    discountCents,
    paymentMethod,
    changeForCents: cash?.changeFor ? money(cash.changeFor) : undefined,
    notes: [text(o.extraInfo, 300), o.delivery?.deliveredBy ? `Entrega: ${o.delivery.deliveredBy === 'MARKETPLACE' ? 'Keeta' : 'loja'}` : ''].filter(Boolean).join(' · ') || undefined,
  };
  const amounts: IfoodAmounts = {
    subtotalCents,
    deliveryFeeCents,
    ifoodDiscountCents: appDiscountCents,
    merchantDiscountCents: Math.max(merchantDiscountCents, discountCents - appDiscountCents),
    additionalFeesCents,
    orderAmountCents,
  };
  return { dto, amounts };
}
