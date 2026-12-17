import { DEFAULT_TIMEZONE, isBrTimezone } from '@delivery360/shared';

/**
 * Fuso da loja aberta na tela (pela cidade da loja ou escolhido nas configurações).
 * O painel grava ao carregar o restaurante; a loja online, o rastreio e o app do motoboy, ao carregar a loja.
 * Até lá, Brasília.
 */
let current = DEFAULT_TIMEZONE;

export const storeTz = () => current;

export function setStoreTz(tz: string | null | undefined) {
  current = isBrTimezone(tz) ? tz : DEFAULT_TIMEZONE;
}
