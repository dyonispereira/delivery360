import type { OrdersService } from './orders.service';

type BoardOrder = Awaited<ReturnType<OrdersService['listBoard']>>[number];

/**
 * Pedido como o cargo Cozinha recebe: o que preparar e para quem chamar.
 * É uma lista do que PODE sair: campo novo no pedido (valor, telefone, endereço) não vaza sozinho.
 */
export const kitchenView = (o: BoardOrder) => ({
  id: o.id,
  number: o.number,
  status: o.status,
  type: o.type,
  tableName: o.tableName,
  waiterName: o.waiterName,
  customerName: o.customerName.split(' ')[0],
  notes: o.notes,
  scheduledFor: o.scheduledFor,
  releaseAt: o.releaseAt,
  held: o.held,
  channel: o.channel,
  externalCode: o.externalCode,
  totemId: o.totemId,
  viaPhone: o.viaPhone,
  ticket: o.ticket,
  consumption: o.consumption,
  printedAt: o.printedAt,
  createdAt: o.createdAt,
  items: o.items.map((i) => ({
    id: i.id,
    name: i.name,
    quantity: i.quantity,
    notes: i.notes,
    station: i.station,
    options: i.options.map((x) => ({ name: x.name, station: x.station })),
  })),
  statusHistory: o.statusHistory,
  stations: o.stations,
});
