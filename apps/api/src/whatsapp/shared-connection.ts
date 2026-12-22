import type { PrismaService } from '../prisma/prisma.service';
import { whatsappNumber } from './order-messages';

/**
 * WhatsApp emprestado (WHATSAPP_SHARED_CONNECTIONS, ex.: Fornalha usando o número da Lobão).
 *
 * A loja que pega emprestado é de teste e aberta ao público: qualquer pessoa pode fazer um pedido com o
 * telefone de outra pessoa, e o número real da loja dona mandaria mensagem para um estranho (risco de
 * denúncia e bloqueio do número). Por isso, numa conexão emprestada, só saem mensagens para os números
 * de teste em WHATSAPP_SHARED_TEST_PHONES (separados por vírgula). Vazio = não sai nada para fora.
 * A loja dona do número (a primeira a usar a conexão) não muda nada.
 */
export const SHARED_BLOCKED_NOTE = 'Loja usando o WhatsApp de outra loja: só manda para os números de teste.';

/** Números de teste liberados na conexão emprestada, já no formato 55DDDNÚMERO. */
export function sharedTestNumbers(raw = process.env.WHATSAPP_SHARED_TEST_PHONES): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((p) => whatsappNumber(p.trim()))
      .filter((n): n is string => !!n),
  );
}

/** Regra pura: a mensagem pode sair por esta conexão? */
export function sharedAllows(borrowed: boolean, number: string | null, allowed: Set<string>): boolean {
  if (!borrowed) return true;
  return !!number && allowed.has(number);
}

type AccountRef = { tenantId: string; instanceName: string; createdAt: Date };

/** A conexão desta loja é de outra (outra loja usa o mesmo número desde antes)? */
export async function isBorrowed(prisma: Pick<PrismaService, 'whatsappAccount'>, a: AccountRef): Promise<boolean> {
  const owner = await prisma.whatsappAccount.findFirst({
    where: { instanceName: a.instanceName, tenantId: { not: a.tenantId }, createdAt: { lt: a.createdAt } },
    select: { id: true },
  });
  return !!owner;
}

/** Atalho: confere a conexão e o número de uma vez. */
export async function sharedBlocks(prisma: Pick<PrismaService, 'whatsappAccount'>, a: AccountRef, number: string | null): Promise<boolean> {
  return !sharedAllows(await isBorrowed(prisma, a), number, sharedTestNumbers());
}
