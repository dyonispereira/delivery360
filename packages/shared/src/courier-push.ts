import { formatBRL } from './orders';

/**
 * Aviso no celular do motoboy (notificação do navegador/app instalado), que chega com o app fechado.
 * O texto aparece na tela bloqueada: nunca leva nome, telefone nem endereço do cliente.
 */
export type CourierPushKind = 'CALL' | 'ORDER' | 'NOTICE' | 'TIP' | 'SETTLEMENT' | 'TEST';
export interface CourierPush {
  kind: CourierPushKind;
  title: string;
  body: string;
  /** Por quanto tempo o serviço de avisos tenta entregar (celular sem internet). */
  ttlSeconds: number;
}

/** Endereços dos serviços de avisos dos navegadores. O servidor só manda para eles, nunca para outro endereço. */
export function isPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  const h = url.hostname;
  return h === 'fcm.googleapis.com' || h === 'jmt17.google.com' || h.endsWith('.push.services.mozilla.com') || h.endsWith('.push.apple.com') || h.endsWith('.notify.windows.com');
}

export function callPush(input: { feeCents: number; neighborhoods: (string | null)[]; seconds: number }): CourierPush {
  const places = [...new Set(input.neighborhoods.filter((n): n is string => !!n))].join(', ');
  return {
    kind: 'CALL',
    title: `Nova corrida: ${formatBRL(input.feeCents)}`,
    body: `${places ? `${places}. ` : ''}Toque para aceitar em até ${input.seconds} segundos.`,
    ttlSeconds: input.seconds,
  };
}

export function assignedPush(storeName: string, numbers: number[]): CourierPush {
  const list = numbers.map((n) => `#${n}`).join(', ');
  return {
    kind: 'ORDER',
    title: numbers.length > 1 ? `${numbers.length} pedidos para você` : 'Pedido novo para você',
    body: `${storeName}: ${numbers.length > 1 ? 'pedidos' : 'pedido'} ${list}. Toque para ver.`,
    ttlSeconds: 30 * 60,
  };
}

export function noticePush(storeName: string, title: string): CourierPush {
  return { kind: 'NOTICE', title: `Aviso de ${storeName}`, body: title, ttlSeconds: 12 * 3600 };
}

export function tipPush(storeName: string, amountCents: number): CourierPush {
  return { kind: 'TIP', title: `Gorjeta de ${formatBRL(amountCents)}`, body: `Um cliente de ${storeName} deixou uma gorjeta no Pix. A loja repassa no acerto.`, ttlSeconds: 12 * 3600 };
}

/** netCents positivo: o motoboy entregou dinheiro à loja. Negativo: a loja pagou a ele. */
export function settlementPush(storeName: string, s: { netCents: number; payout: string | null }): CourierPush {
  const result = s.netCents > 0 ? `Você entregou ${formatBRL(s.netCents)}.` : s.netCents < 0 ? `Você recebeu ${formatBRL(-s.netCents)} ${s.payout === 'PIX' ? 'por Pix' : 'em dinheiro'}.` : 'Ficou sem diferença.';
  return { kind: 'SETTLEMENT', title: `Acerto feito com ${storeName}`, body: `${result} Toque para ver o comprovante.`, ttlSeconds: 12 * 3600 };
}

export function testPush(): CourierPush {
  return { kind: 'TEST', title: 'Avisos funcionando', body: 'É assim que uma corrida vai chegar, mesmo com o app fechado.', ttlSeconds: 60 };
}
