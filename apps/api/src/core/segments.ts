import { mergeSegments, normalizeSegment } from '@delivery360/shared';
import type { PrismaService } from '../prisma/prisma.service';

/** Ramos para escolher no cadastro: a lista padrão + os que a equipe já cadastrou em restaurantes e leads. */
export async function listSegments(prisma: PrismaService): Promise<string[]> {
  const where = { segment: { not: null } };
  const [tenants, leads] = await Promise.all([
    prisma.tenant.findMany({ where, distinct: ['segment'], select: { segment: true }, orderBy: { segment: 'asc' } }),
    prisma.lead.findMany({ where, distinct: ['segment'], select: { segment: true }, orderBy: { segment: 'asc' } }),
  ]);
  return mergeSegments([...tenants, ...leads].map((r) => r.segment));
}

/** Valor a gravar: não enviado = não mexe; vazio = sem ramo; parecido com um da lista = o da lista. */
export async function resolveSegment(prisma: PrismaService, value?: string): Promise<string | null | undefined> {
  if (value === undefined) return undefined;
  return value.trim() ? normalizeSegment(value, await listSegments(prisma)) : null;
}
