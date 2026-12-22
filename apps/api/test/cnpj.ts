import { isValidCnpj } from '@delivery360/shared';

/** CNPJ de teste com dígitos verificadores certos, a partir de até 12 números. */
export function testCnpj(seed: string | number): string {
  const base = String(seed).slice(-12).padStart(12, '1');
  for (let dv = 0; dv < 100; dv++) {
    const cnpj = base + String(dv).padStart(2, '0');
    if (isValidCnpj(cnpj)) return cnpj;
  }
  throw new Error(`Sem dígito verificador para ${base}`);
}
