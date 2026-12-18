import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { configuredGeocoder, geocodeAddress } from './address-geocoding';
import { backgroundJobsEnabled } from '../config/background-jobs';

@Injectable()
export class GeocodingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(GeocodingService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private stopping = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (!configuredGeocoder() || !backgroundJobsEnabled()) return;
    this.timer = setInterval(() => void this.processPending().catch(() => {
      this.log.warn('Falha ao atualizar os destinos de entrega. A fila será verificada novamente.');
    }), 15_000);
  }

  onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
  }

  async processPending() {
    const endpoint = configuredGeocoder();
    if (!endpoint || this.running || this.stopping) return;
    this.running = true;
    try {
      const now = new Date();
      const eligible: Prisma.OrderWhereInput = {
        type: 'DELIVERY', status: { in: ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY'] },
        destinationLat: null, destinationLng: null, addressStreet: { not: null }, addressNumber: { not: null },
        tenant: {
          status: 'ACTIVE',
          store: { city: { not: null } },
          modules: { some: {
            moduleCode: 'entregas', active: true,
            AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
          } },
        },
        AND: [
          { OR: [{ externalId: null }, { externalId: { not: { startsWith: 'fornalha-demo-entregas-v1-' } } }] },
          { OR: [{ destinationLookupResult: null }, { destinationLookupResult: 'RETRY' }] },
          { OR: [{ destinationLookupAt: null }, { destinationLookupAt: { lt: new Date(Date.now() - 5 * 60_000) } }] },
        ],
      };
      const orders = await this.prisma.order.findMany({
        where: eligible, take: 5, orderBy: [{ destinationLookupAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
        select: {
          id: true, addressStreet: true, addressNumber: true, addressPostalCode: true, deliveryZoneName: true,
          tenant: { select: { store: { select: { city: true } } } },
        },
      });
      for (const order of orders) {
        if (this.stopping) break;
        const claimedAt = new Date();
        const claimed = await this.prisma.order.updateMany({
          where: { id: order.id, ...eligible },
          data: { destinationLookupAt: claimedAt },
        });
        if (!claimed.count) continue;
        const result = await geocodeAddress(endpoint, {
          street: order.addressStreet ?? '',
          number: order.addressNumber ?? '',
          neighborhood: order.deliveryZoneName,
          city: order.tenant.store?.city ?? '',
          postalCode: order.addressPostalCode,
        });
        await this.prisma.order.updateMany({
          // Uma correção manual ou um cancelamento pode acontecer enquanto buscamos.
          where: {
            id: order.id, destinationLookupAt: claimedAt, destinationLat: null, destinationLng: null,
            status: { in: ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY'] },
          },
          data: result.kind === 'FOUND'
            ? { destinationLat: result.point.lat, destinationLng: result.point.lng, destinationLookupResult: 'FOUND' }
            : { destinationLookupResult: result.kind },
        });
      }
    } finally {
      this.running = false;
    }
  }
}
