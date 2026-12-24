'use client';

import { useEffect, useRef } from 'react';

/** Faixa de abas que rola de lado no celular: traz a parte escolhida (`aria-current`) para a vista, sem mexer na rolagem da página. */
export function useVisibleTab<T extends HTMLElement>(current: string) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const strip = ref.current;
    const active = strip?.querySelector<HTMLElement>('[aria-current]');
    if (!strip || !active) return;
    const a = active.getBoundingClientRect();
    const s = strip.getBoundingClientRect();
    strip.scrollLeft += a.left - s.left - (s.width - a.width) / 2;
  }, [current]);
  return ref;
}
