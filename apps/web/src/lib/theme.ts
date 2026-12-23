'use client';

import { useSyncExternalStore } from 'react';
import { THEME_KEY, THEMED } from './theme-boot';

export type Theme = 'claro' | 'escuro';
const CHANGED = 'd360:tema';

function saved(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'escuro' ? 'escuro' : 'claro';
  } catch {
    return 'claro';
  }
}

/** Põe na página o tema guardado neste aparelho. */
export function applyTheme(pathname: string) {
  if (THEMED.test(pathname) && saved() === 'escuro') document.documentElement.dataset.tema = 'escuro';
  else delete document.documentElement.dataset.tema;
}

export function setTheme(t: Theme) {
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {
    /* sem storage: vale só até recarregar */
  }
  if (t === 'escuro') document.documentElement.dataset.tema = 'escuro';
  else delete document.documentElement.dataset.tema;
  window.dispatchEvent(new Event(CHANGED));
}

/** "storage" avisa as outras abas abertas no mesmo aparelho. */
export function watchTheme(cb: () => void) {
  window.addEventListener(CHANGED, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(CHANGED, cb);
    window.removeEventListener('storage', cb);
  };
}

export const useTheme = (): Theme =>
  useSyncExternalStore(watchTheme, () => (document.documentElement.dataset.tema === 'escuro' ? 'escuro' : 'claro'), () => 'claro');
