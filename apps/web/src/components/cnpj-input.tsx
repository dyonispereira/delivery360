'use client';

import { formatCnpj, isValidCnpj, normalizeCnpj } from '@delivery360/shared';

/** CNPJ com pontuação automática; aceita letras (formato novo) e avisa quando os dígitos não conferem. */
export function CnpjInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const wrong = normalizeCnpj(value).length >= 14 && !isValidCnpj(value);
  return (
    <>
      <input id={id} className="input" autoComplete="off" placeholder="00.000.000/0000-00" value={value} aria-invalid={wrong} aria-describedby={wrong ? `${id}-erro` : undefined} onChange={(e) => onChange(formatCnpj(e.target.value))} />
      {wrong && <p id={`${id}-erro`} className="mt-1 text-xs text-red-700">CNPJ inválido. Confira os números.</p>}
    </>
  );
}
