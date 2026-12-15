import { useMemo } from 'react';

/** Chave aleatória que identifica uma tentativa de pedido. */
export function newRequestKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Chave do pedido que está na tela: mandar de novo o mesmo pedido (a resposta se perdeu, toque duplo) usa a mesma
 * chave e o servidor devolve o pedido que já existe, sem duplicar. Muda quando o conteúdo muda (é outro pedido).
 */
export function useRequestKey(content: string) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => newRequestKey(), [content]);
}
