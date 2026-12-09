import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MARKETING_CONSENT_VERSION, consentChange, validBirthday, type ConsentSource, type ConsentStatus } from '@delivery360/shared';

/** Origens de mensagem que são oferta (precisam da autorização). Avisos do pedido e avaliação não entram. */
export const PROMO_SOURCES = ['CAMPAIGN', 'WINBACK', 'BIRTHDAY'] as const;

/**
 * Grava a escolha do cliente sobre ofertas no WhatsApp desta loja (com histórico).
 * Sem escolha (undefined), nada muda. Revogou: o que estava na fila de ofertas não sai mais.
 * Autorizou de novo: volta a receber (marcar a opção é a ação explícita).
 */
export async function applyConsent(
  tx: Prisma.TransactionClient,
  customer: { id: string; tenantId: string; marketingConsent: ConsentStatus | null },
  choice: boolean | undefined,
  source: ConsentSource,
  now = new Date(),
): Promise<ConsentStatus | null> {
  const next = consentChange(customer.marketingConsent, choice);
  if (!next) return customer.marketingConsent;
  await tx.customer.update({
    where: { id: customer.id },
    data: {
      marketingConsent: next,
      marketingConsentAt: now,
      marketingConsentSource: source,
      marketingConsentVersion: MARKETING_CONSENT_VERSION,
      // O link "não quero mais receber" tira de tudo (também do pedido de avaliação); autorizar de novo devolve.
      ...(next === 'GRANTED' ? { marketingOptOut: false } : source === 'LINK_SAIR' ? { marketingOptOut: true } : {}),
    },
  });
  await tx.customerConsentLog.create({ data: { tenantId: customer.tenantId, customerId: customer.id, status: next, source, version: MARKETING_CONSENT_VERSION, createdAt: now } });
  if (next === 'REVOKED') {
    await tx.whatsappOutbox.updateMany({
      where: { customerId: customer.id, status: 'PENDING', source: { in: [...PROMO_SOURCES] } },
      data: { status: 'SKIPPED', error: 'Cliente não quer receber ofertas' },
    });
  }
  return next;
}

/** Aniversário do formulário: vazio apaga; data que não existe é recusada. */
export function birthdayData(day: number | null | undefined, month: number | null | undefined) {
  if (day === undefined && month === undefined) return {};
  if (!day && !month) return { birthDay: null, birthMonth: null };
  if (!day || !month || !validBirthday(day, month)) throw new BadRequestException('Aniversário: essa data não existe. Use dia/mês, ex.: 25/03.');
  return { birthDay: day, birthMonth: month };
}

/** Dois cadastros do mesmo número ao mesmo tempo: o segundo encontra o primeiro e atualiza. */
export async function withUniqueRetry<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return run();
    throw e;
  }
}
