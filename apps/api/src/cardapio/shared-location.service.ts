import { BadRequestException, Injectable } from '@nestjs/common';
import { distanceMeters, isGeoPoint, MAPS_HOSTS, parseSharedLocation, pointInUrl, type GeoPoint } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { roadDistance } from '../entregas/delivery-map';

/**
 * Localização que o cliente mandou pelo WhatsApp: acha o ponto (abre link curto do Google Maps,
 * só em hosts do Google) e mede a distância da loja em linha reta e pela rota.
 */
@Injectable()
export class SharedLocationService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(tenantId: string, text: string) {
    const parsed = parseSharedLocation(text);
    const point = parsed.kind === 'POINT' ? parsed.point : parsed.kind === 'SHORT_LINK' ? await followShortLink(parsed.url) : null;
    if (!point) {
      throw new BadRequestException(
        parsed.kind === 'SHORT_LINK'
          ? 'Não consegui abrir esse link do Google Maps. Peça ao cliente para mandar a localização de novo ou cole as coordenadas.'
          : 'Não achei a localização. Cole o link do Google Maps ou a localização que o cliente mandou no WhatsApp.',
      );
    }
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { storeLat: true, storeLng: true } });
    const from = { lat: store?.storeLat ?? NaN, lng: store?.storeLng ?? NaN };
    if (!isGeoPoint(from)) return { ...point, straightMeters: null, roadMeters: null };
    return {
      ...point,
      straightMeters: distanceMeters(from, point),
      roadMeters: await roadDistance(process.env.DELIVERY_ROUTING_URL, from, point),
    };
  }
}

/** Segue o link curto (até 5 saltos) só por hosts do Google, sem ler o corpo da página. */
export async function followShortLink(start: string, fetcher: typeof fetch = fetch): Promise<GeoPoint | null> {
  let url = new URL(start);
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== 'https:' || !MAPS_HOSTS.includes(url.hostname.toLowerCase())) return null;
    const found = pointInUrl(url) ?? consentTarget(url);
    if (found) return found;
    let response: Response;
    try {
      response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(5_000), headers: { 'user-agent': 'Mozilla/5.0' } });
    } catch {
      return null;
    }
    const next = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    await response.body?.cancel().catch(() => undefined);
    if (!next) return null;
    url = new URL(next, url);
  }
  return null;
}

/** A página de cookies do Google guarda o destino em "continue". */
function consentTarget(url: URL): GeoPoint | null {
  const target = url.hostname === 'consent.google.com' ? url.searchParams.get('continue') : null;
  if (!target) return null;
  try {
    return pointInUrl(new URL(target));
  } catch {
    return null;
  }
}
