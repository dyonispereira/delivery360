import { isValidCpf } from './courier-login';

/**
 * CNPJ do contratante. Desde julho de 2026 a Receita também emite CNPJ com letras nas 12 primeiras posições;
 * os 2 dígitos do fim continuam números e os CNPJs antigos seguem valendo.
 */

/** Só letras e números, em maiúsculas ("12.abc.345/01de-35" -> "12ABC34501DE35"). */
export function normalizeCnpj(raw: string | null | undefined): string {
  return (raw ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 14);
}

/** 14 posições e dígitos verificadores certos (tudo igual não vale). Cada caractere vale o código ASCII menos 48. */
export function isValidCnpj(raw: string | null | undefined): boolean {
  const cnpj = normalizeCnpj(raw);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj) || /^(.)\1{13}$/.test(cnpj)) return false;
  const digit = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += (cnpj.charCodeAt(i) - 48) * (2 + ((len - 1 - i) % 8));
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return digit(12) === Number(cnpj[12]) && digit(13) === Number(cnpj[13]);
}

/** Máscara enquanto digita: "112223330001" -> "11.222.333/0001". */
export function formatCnpj(raw: string | null | undefined): string {
  const d = normalizeCnpj(raw);
  let out = d.slice(0, 2);
  if (d.length > 2) out += `.${d.slice(2, 5)}`;
  if (d.length > 5) out += `.${d.slice(5, 8)}`;
  if (d.length > 8) out += `/${d.slice(8, 12)}`;
  if (d.length > 12) out += `-${d.slice(12)}`;
  return out;
}

/** Telefone do Brasil só com DDD e número ("+55 (65) 99999-0000" -> "65999990000"). */
export function normalizeBrPhone(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
}

/** DDD + 9 e 8 números (celular) ou DDD + 8 números (WhatsApp em número fixo). */
export function isValidBrPhone(raw: string | null | undefined): boolean {
  const d = normalizeBrPhone(raw);
  return /^[1-9][1-9](9\d{8}|[2-5]\d{7})$/.test(d) && !/^(\d)\1+$/.test(d.slice(2));
}

const isEmail = (raw: string) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(raw.trim());

export interface ContractParty {
  legalName: string;
  cnpj: string;
  address: string;
  responsibleName: string;
  responsibleCpf: string;
  responsibleEmail: string;
  responsiblePhone: string;
  password: string;
}

/** O que falta ou está errado nos dados do contrato, campo a campo. Vazio = pode seguir. */
export function contractPartyProblems(p: ContractParty): Partial<Record<keyof ContractParty, string>> {
  const out: Partial<Record<keyof ContractParty, string>> = {};
  if (p.legalName.trim().length < 2) out.legalName = 'Informe a razão social.';
  if (!isValidCnpj(p.cnpj)) out.cnpj = normalizeCnpj(p.cnpj).length < 14 ? 'Informe o CNPJ completo.' : 'CNPJ inválido. Confira os números.';
  if (p.address.trim().length < 5) out.address = 'Informe o endereço completo.';
  if (p.responsibleName.trim().length < 2) out.responsibleName = 'Informe o nome do responsável.';
  if (!isValidCpf(p.responsibleCpf)) out.responsibleCpf = p.responsibleCpf.replace(/\D/g, '').length < 11 ? 'Informe o CPF completo.' : 'CPF inválido. Confira os números.';
  if (!isEmail(p.responsibleEmail)) out.responsibleEmail = p.responsibleEmail.trim() ? 'E-mail inválido.' : 'Informe o e-mail do cliente.';
  if (!isValidBrPhone(p.responsiblePhone)) out.responsiblePhone = p.responsiblePhone.trim() ? 'WhatsApp inválido. Use DDD + número.' : 'Informe o WhatsApp do cliente.';
  if (p.password.length < 8) out.password = 'A senha precisa ter pelo menos 8 caracteres.';
  return out;
}
