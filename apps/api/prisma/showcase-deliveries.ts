import { randomBytes } from 'node:crypto';
import type { PaymentMethod, PrismaClient } from '@prisma/client';
import { planRoute } from '../src/entregas/route-order';

const scenarios = [
  { name: 'Wellington Santos', phone: '5521988887777', plate: 'RIO2B26', stops: 1 },
  { name: 'Júlia Nascimento', phone: '5521000009020', plate: 'RIO3D20', stops: 2 },
  { name: 'Rafael Lima', phone: '5521000009030', plate: 'RIO4D30', stops: 3 },
  { name: 'Camila Rocha', phone: '5521000009040', plate: 'RIO5D40', stops: 4 },
];

const destinations = [
  { name: 'Marina Campos', zone: 'Irajá', street: 'Rua das Flores', number: '124', wait: 18 },
  { name: 'Joana Costa', zone: 'Vila da Penha', street: 'Rua das Palmeiras', number: '80', wait: 15 },
  { name: 'André Ribeiro', zone: 'Irajá', street: 'Rua das Flores', number: '160', wait: 12 },
  { name: 'Lúcia Alves', zone: 'Irajá', street: 'Rua das Flores', number: '140', wait: 10 },
];

const paymentMethods: PaymentMethod[] = ['PIX', 'CARD_ON_DELIVERY', 'CASH_ON_DELIVERY'];

export async function seedShowcaseDeliveries(prisma: PrismaClient, tenantId: string) {
  const prefix = 'fornalha-demo-entregas-v1-';
  await prisma.$transaction(async (tx) => {
    if (await tx.order.findFirst({ where: { tenantId, channel: 'LOJA', externalId: prefix + '0' }, select: { id: true } })) return;

    const products = await tx.product.findMany({ where: { tenantId, active: true, isCombo: false, priceCents: { gte: 3000 } }, orderBy: { name: 'asc' }, take: 4 });
    const zones = await tx.deliveryZone.findMany({ where: { tenantId } });
    if (!products.length || !zones.length) return;

    const now = Date.now();
    const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000);
    let orderNumber = (await tx.order.aggregate({ where: { tenantId }, _max: { number: true } }))._max.number ?? 0;
    let batchNumber = (await tx.deliveryBatch.aggregate({ where: { tenantId }, _max: { number: true } }))._max.number ?? 0;
    let index = 0;

    async function createOrder(stop: number, status: 'READY' | 'OUT_FOR_DELIVERY', batchId?: string) {
      const destination = destinations[stop];
      const externalId = prefix + index;
      const phone = `2190000${String(1200 + index).padStart(4, '0')}`;
      const item = products[index % products.length];
      const method = paymentMethods[index % paymentMethods.length];
      const zone = zones.find((candidate) => candidate.name === destination.zone) ?? zones[0];
      const totalCents = item.priceCents + zone.feeCents;
      const createdAt = minutesAgo(destination.wait + 20);
      const history = [
        { status: 'PAID' as const, createdAt },
        { status: 'READY' as const, createdAt: minutesAgo(destination.wait) },
      ];
      const customer = await tx.customer.upsert({
        where: { tenantId_phone: { tenantId, phone } },
        update: {},
        create: { tenantId, phone, name: destination.name },
      });
      index++;
      return tx.order.create({
        data: {
          tenantId, batchId, externalId, number: ++orderNumber, trackingCode: randomBytes(9).toString('hex'),
          type: 'DELIVERY', status, customerId: customer.id, customerName: destination.name, customerPhone: phone,
          addressStreet: destination.street, addressNumber: destination.number, deliveryZoneId: zone.id,
          deliveryZoneName: zone.name, addressReference: stop === 1 ? 'Portaria, bloco B' : null,
          notes: 'Pedido de demonstração', createdAt, subtotalCents: item.priceCents, deliveryFeeCents: zone.feeCents,
          totalCents, paymentMethod: method,
          changeForCents: method === 'CASH_ON_DELIVERY' ? Math.ceil((totalCents + 1000) / 5000) * 5000 : null,
          items: { create: [{ productId: item.id, name: item.name, unitPriceCents: item.priceCents, quantity: 1, totalCents: item.priceCents }] },
          statusHistory: { create: batchId ? [...history, { status: 'OUT_FOR_DELIVERY', createdAt: minutesAgo(4) }] : history },
        },
        include: { statusHistory: { orderBy: { createdAt: 'asc' } } },
      });
    }

    for (const scenario of scenarios) {
      const { stops, ...details } = scenario;
      const existing = await tx.courier.findFirst({ where: { tenantId, phone: details.phone, name: details.name, active: true } });
      const courier = existing ?? await tx.courier.create({
        data: { tenantId, ...details, feeCents: 700, accessToken: randomBytes(18).toString('base64url') },
      });
      const batch = await tx.deliveryBatch.create({
        data: { tenantId, courierId: courier.id, number: ++batchNumber, createdAt: minutesAgo(4) },
      });
      const orders = [];
      for (let stop = 0; stop < stops; stop++) orders.push(await createOrder(stop, 'OUT_FOR_DELIVERY', batch.id));
      const readyStops = orders.map((order) => ({ ...order, status: 'READY' }));
      await tx.deliveryBatch.update({
        where: { id: batch.id },
        data: { routeOrderIds: planRoute(readyStops).map((order) => order.id) },
      });
    }
    for (let stop = 0; stop < 3; stop++) await createOrder(stop, 'READY');
  });
}
