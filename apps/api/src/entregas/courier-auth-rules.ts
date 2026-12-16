/**
 * Segurança da entrada do motoboy no app (CPF + senha de 6 números).
 * Seis números são poucos: limitamos tentativas por CPF e por origem (IP), com espera que cresce.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { isWeakPin } from '@delivery360/shared';

/** Erros livres antes da primeira espera: por CPF e por origem (uma rede pode ter vários motoboys). */
export const FREE_FAILURES = { cpf: 5, ip: 20 } as const;
/** Espera depois de cada erro além do limite: 1, 5, 15 e 60 minutos (daí em diante, 60). */
const WAIT_MINUTES = [1, 5, 15, 60];
/** Sem erro por 24 horas, a contagem zera. */
export const FAILURE_MEMORY_MS = 24 * 60 * 60_000;

/** Sessão no celular: 30 dias sem usar e ela vence (cada uso renova). */
export const SESSION_IDLE_MS = 30 * 86_400_000;
/** Código de "Esqueci minha senha": 10 minutos e 5 tentativas. */
export const RESET_TTL_MS = 10 * 60_000;
export const RESET_MAX_ATTEMPTS = 5;

/** Quanto esperar (ms) depois de `failures` erros seguidos; 0 = pode tentar já. */
export function lockMs(failures: number, free: number): number {
  if (failures < free) return 0;
  return WAIT_MINUTES[Math.min(failures - free, WAIT_MINUTES.length - 1)] * 60_000;
}

/** Contagem de erros que ainda vale (some depois de 24 h sem erro). */
export function liveFailures(guard: { failures: number; updatedAt: Date } | null, now: Date): number {
  if (!guard) return 0;
  return now.getTime() - guard.updatedAt.getTime() > FAILURE_MEMORY_MS ? 0 : guard.failures;
}

/** Texto da espera ("1 minuto", "15 minutos"). */
export function waitText(until: Date, now: Date): string {
  const min = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000));
  return min === 1 ? '1 minuto' : `${min} minutos`;
}

/** Senha provisória que a loja passa ao motoboy (nunca fácil, nunca padrão). */
export function temporaryPin(): string {
  for (;;) {
    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
    if (!isWeakPin(pin)) return pin;
  }
}

/** Chave da sessão (vai para o celular) e o hash que fica no banco. */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(`motoboy:${token}`).digest('base64url');
}
