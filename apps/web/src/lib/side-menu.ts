'use client';

import { useSyncExternalStore } from 'react';

const KEY = 'd360.menu';
const CHANGED = 'd360:menu';

function saved(): boolean {
  try {
    return localStorage.getItem(KEY) === 'recolhido';
  } catch {
    return false;
  }
}

/** Recolhe ou expande o menu lateral do computador. A escolha fica guardada neste aparelho. */
export function setSideMenuClosed(closed: boolean) {
  try {
    localStorage.setItem(KEY, closed ? 'recolhido' : 'aberto');
  } catch {
    /* sem storage: o menu fica aberto */
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** "storage" avisa as outras abas abertas no mesmo aparelho. */
function watch(cb: () => void) {
  window.addEventListener(CHANGED, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(CHANGED, cb);
    window.removeEventListener('storage', cb);
  };
}

export const useSideMenuClosed = () => useSyncExternalStore(watch, saved, () => false);
