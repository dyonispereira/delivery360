'use client';

import { useCallback } from 'react';
import { useSearchParams } from 'next/navigation';

/** Parte da tela escolhida no menu, guardada no endereço (?aba=caixa): o menu e a tela leem do mesmo lugar. */
export function useAba<T extends string>(valid: readonly T[], first: T): [T, (t: T) => void] {
  const asked = useSearchParams().get('aba') as T | null;
  const go = useCallback((t: T) => window.history.pushState(null, '', `?aba=${t}`), []);
  return [asked && valid.includes(asked) ? asked : first, go];
}
