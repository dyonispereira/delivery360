import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Código de 6 números do app autenticador (TOTP, RFC 6238: SHA-1, 30 s), o padrão que Google Authenticator,
 * Microsoft Authenticator, Authy e o gerenciador de senhas do iPhone entendem.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

export function base32(bytes: Buffer) {
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? []).map((g) => ALPHABET[parseInt(g.padEnd(5, '0'), 2)]).join('');
}

export function fromBase32(text: string) {
  const bits = [...text].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((g) => parseInt(g, 2)));
}

export const newTotpSecret = () => base32(randomBytes(20));
export const totpStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_SECONDS);

export function totpAt(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Intervalo em que o código vale (aceita o relógio do celular 30 s adiantado ou atrasado), ou null se não vale. */
export function matchTotp(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const step = totpStep(now);
  return [step, step - 1, step + 1].find((s) => timingSafeEqual(Buffer.from(totpAt(secret, s)), Buffer.from(code))) ?? null;
}

/** Endereço que vira o QR lido pelo app autenticador. */
export const totpUri = (secret: string, email: string) =>
  `otpauth://totp/${encodeURIComponent(`Restora360:${email}`)}?secret=${secret}&issuer=Restora360`;

/** Código de reserva: 10 letras e números (50 bits), mostrado como ABCDE-FGHIJ. */
export function newRecoveryCode() {
  const raw = base32(randomBytes(7)).slice(0, 10);
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}
export const cleanRecoveryCode = (text: string) => text.toUpperCase().replace(/[^A-Z2-7]/g, '');
