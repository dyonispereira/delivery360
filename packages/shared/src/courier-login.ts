/**
 * Entrada do motoboy no app (Restora360 Motoboy): CPF e senha de 6 números.
 * Regras puras, usadas pela API (valida de verdade) e pela tela (máscara e aviso antes de enviar).
 */

/** Só os números do CPF ("123.456.789-09" -> "12345678909"). */
export function normalizeCpf(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\D/g, '').slice(0, 11);
}

/** CPF com 11 números e dígitos verificadores certos (CPF com todos os números iguais não vale). */
export function isValidCpf(raw: string | null | undefined): boolean {
  const cpf = normalizeCpf(raw);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  const digit = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(cpf[i]) * (len + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return digit(9) === Number(cpf[9]) && digit(10) === Number(cpf[10]);
}

/** Máscara enquanto digita: "1234567" -> "123.456.7". */
export function formatCpf(raw: string | null | undefined): string {
  const d = normalizeCpf(raw);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/** CPF escondido para listas e avisos: "***.456.789-**". */
export function maskCpf(raw: string | null | undefined): string {
  const d = normalizeCpf(raw);
  return d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : '';
}

/** Exatamente 6 números (zero à esquerda vale: "012345"). */
export function isPinFormat(pin: string | null | undefined): boolean {
  return typeof pin === 'string' && /^\d{6}$/.test(pin);
}

/** Senha fácil de adivinhar: todos iguais (111111) ou em sequência (123456, 654321). */
export function isWeakPin(pin: string): boolean {
  if (!isPinFormat(pin)) return true;
  if (/^(\d)\1{5}$/.test(pin)) return true;
  const steps = [...pin].slice(1).map((c, i) => (Number(c) - Number(pin[i]) + 10) % 10);
  return steps.every((s) => s === 1) || steps.every((s) => s === 9);
}

/** Mensagem do problema da senha nova, ou null se está boa. */
export function newPinProblem(pin: string, current?: string | null): string | null {
  if (!isPinFormat(pin)) return 'A senha precisa ter 6 números.';
  if (isWeakPin(pin)) return 'Senha fácil demais. Evite números iguais ou em sequência.';
  if (current && pin === current) return 'Escolha uma senha diferente da atual.';
  return null;
}
