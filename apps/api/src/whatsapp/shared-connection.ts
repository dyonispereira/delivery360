import type { PrismaService } from '../prisma/prisma.service';
import { whatsappNumber } from './order-messages';

/**
 * WhatsApp emprestado (WHATSAPP_SHARED_CONNECTIONS, ex.: Fornalha usando o número da Lobão).
 *
 * A loja que pega emprestado é de teste e aberta ao público: qualquer pessoa pode fazer um pedido com o
 * telefone de outra pessoa, e o número real da loja dona mandaria mensagem para um estranho (risco de
 * denúncia e bloqueio do número). Por isso, numa conexão emprestada, só saem mensagens para os números
 * de teste em WHATSAPP_SHARED_TEST_PHONES (separados por vírgula). Vazio = não sai nada para fora.
 * Para a loja dona do número não muda nada.
 *
 * Quem é a dona sai da própria variável ({"loja-que-usa":"loja-dona"}), nunca só da data de criação: a conta
 * da loja que pega emprestado pode ser mais antiga que a da dona (é o caso da Fornalha com a Lobão).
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

/** Lojas (slug) que usam o WhatsApp de outra, segundo WHATSAPP_SHARED_CONNECTIONS. Variável inválida = nenhuma. */
export function sharedBorrowers(raw = process.env.WHATSAPP_SHARED_CONNECTIONS): Set<string> {
  try {
    const map: unknown = JSON.parse(raw?.trim() || '{}');
    if (!map || typeof map !== 'object' || Array.isArray(map)) return new Set();
    return new Set(Object.entries(map).filter(([user, owner]) => user !== owner).map(([user]) => user));
  } catch {
    return new Set();
  }
}

type SharingAccount = { tenantId: string; slug: string | null; createdAt: Date };

/**
 * Regra pura: qual das contas na mesma conexão é a dona do número? Loja que está na variável como "quem usa"
 * nunca é dona. Se sobrar mais de uma (variável retirada sem desconectar), vale a mais antiga.
 */
export function connectionOwner<T extends SharingAccount>(accounts: T[], borrowers: Set<string>): T | null {
  return accounts
    .filter((a) => !a.slug || !borrowers.has(a.slug))
    .reduce<T | null>((first, a) => (!first || a.createdAt < first.createdAt ? a : first), null);
}

type AccountRef = { tenantId: string; instanceName: string };

/** Conta dona do número desta conexão (null = só há lojas que pegam emprestado). */
export async function findConnectionOwner(prisma: Pick<PrismaService, 'whatsappAccount'>, instanceName: string) {
  const rows = await prisma.whatsappAccount.findMany({
    where: { instanceName },
    select: { tenantId: true, createdAt: true, tenant: { select: { store: { select: { slug: true } } } } },
  });
  return connectionOwner(rows.map((r) => ({ tenantId: r.tenantId, createdAt: r.createdAt, slug: r.tenant.store?.slug ?? null })), sharedBorrowers());
}

/** A conexão desta loja é de outra? */
export async function isBorrowed(prisma: Pick<PrismaService, 'whatsappAccount'>, a: AccountRef): Promise<boolean> {
  const owner = await findConnectionOwner(prisma, a.instanceName);
  return owner?.tenantId !== a.tenantId;
}

/** Atalho: confere a conexão e o número de uma vez. */
export async function sharedBlocks(prisma: Pick<PrismaService, 'whatsappAccount'>, a: AccountRef, number: string | null): Promise<boolean> {
  return !sharedAllows(await isBorrowed(prisma, a), number, sharedTestNumbers());
}
