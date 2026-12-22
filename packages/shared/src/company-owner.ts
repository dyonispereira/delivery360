import { normalizeCpf } from './courier-login';

/**
 * O CPF do responsável é de um sócio, administrador ou titular do CNPJ?
 * A base pública da Receita esconde parte do CPF dos sócios ("***456789**"): comparamos os 6 números visíveis.
 * MEI não tem quadro de sócios: o titular aparece na razão social, com o CPF (padrão antigo) ou só o nome (atual).
 */

/** Pedaço usado da consulta pública de CNPJ (formato da Minha Receita e da BrasilAPI). */
export interface CompanyRecord {
  razao_social?: string | null;
  qsa?: {
    nome_socio?: string | null;
    cnpj_cpf_do_socio?: string | null;
    cpf_representante_legal?: string | null;
  }[] | null;
}

/** MATCH = confere; MISMATCH = é de outra pessoa (trava); UNKNOWN = a base não permite saber (segue com aviso). */
export type OwnerCheckStatus = 'MATCH' | 'MISMATCH' | 'UNKNOWN';
export interface OwnerCheck {
  status: OwnerCheckStatus;
  message: string;
}

export const OWNER_UNKNOWN: OwnerCheck = {
  status: 'UNKNOWN',
  message: 'Não deu para conferir na Receita se este CPF é do dono do CNPJ. Confira o documento do cliente antes de assinar.',
};

/** true/false quando dá para comparar; null quando a base não traz o CPF. */
function sameCpf(fromBase: string | null | undefined, cpf: string): boolean | null {
  const raw = (fromBase ?? '').trim();
  if (/^\d{11}$/.test(raw)) return raw === cpf;
  const middle = /^\*{3}(\d{6})\*{2}$/.exec(raw)?.[1];
  // "***000000**" é como a Receita marca "sem representante".
  return !middle || middle === '000000' ? null : middle === cpf.slice(3, 9);
}

const nameParts = (name: string) =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^A-Z]+/).filter((w) => w && !['DE', 'DA', 'DO', 'DAS', 'DOS', 'E'].includes(w));

export function checkCompanyOwner(record: CompanyRecord, rawCpf: string, responsibleName: string): OwnerCheck {
  const cpf = normalizeCpf(rawCpf);
  const partners = record.qsa ?? [];
  if (partners.length) {
    const checks = partners.map((p) => {
      const own = sameCpf(p.cnpj_cpf_do_socio, cpf);
      const representative = sameCpf(p.cpf_representante_legal, cpf);
      return own || representative ? true : own ?? representative;
    });
    if (checks.includes(true)) return { status: 'MATCH', message: 'CPF confere com o quadro de sócios deste CNPJ.' };
    // Sócio sem CPF na base (ex.: outra empresa): o responsável pode ser quem a representa.
    if (checks.includes(null)) return OWNER_UNKNOWN;
    const names = partners.map((p) => p.nome_socio?.trim()).filter(Boolean).slice(0, 5).join(', ');
    return { status: 'MISMATCH', message: `Este CPF não é de sócio nem administrador deste CNPJ.${names ? ` Na Receita: ${names}.` : ''}` };
  }

  const legalName = (record.razao_social ?? '').trim();
  const oldMei = /^\D+\s(\d{11})$/.exec(legalName);
  if (oldMei) {
    return oldMei[1] === cpf
      ? { status: 'MATCH', message: 'CPF confere com o titular deste CNPJ.' }
      : { status: 'MISMATCH', message: 'Este CPF não é do titular deste CNPJ.' };
  }
  const holder = /^[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\s+(\D+)$/.exec(legalName)?.[1]?.trim();
  if (holder) {
    const typed = nameParts(responsibleName);
    const official = nameParts(holder);
    return typed.length >= 2 && typed.every((w) => official.includes(w))
      ? { status: 'MATCH', message: 'Nome confere com o titular deste CNPJ (MEI). A Receita não mostra o CPF do MEI.' }
      : { status: 'MISMATCH', message: `Este CNPJ é de MEI, em nome de ${holder}. O responsável precisa ser o titular, com nome completo.` };
  }
  return OWNER_UNKNOWN;
}
