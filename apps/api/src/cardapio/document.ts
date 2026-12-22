import { isValidCnpj, isValidCpf } from '@delivery360/shared';

/** Confere os dígitos verificadores de CPF (11) ou CNPJ (14). Devolve só os dígitos, ou null se inválido. */
export function normalizeDocument(raw: string | null | undefined): string | null {
  const d = (raw ?? '').replace(/\D/g, '');
  if (d.length === 11) return isValidCpf(d) ? d : null;
  if (d.length === 14) return isValidCnpj(d) ? d : null;
  return null;
}
