'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { applyTheme, setTheme, useTheme } from '@/lib/theme';
import { Icon } from './icons';

/** Mantém o tema certo ao trocar de tela e quando ele muda em outra aba. */
export function ThemeKeeper() {
  const pathname = usePathname();
  useEffect(() => {
    const sync = () => applyTheme(pathname);
    sync();
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [pathname]);
  return null;
}

/** Botão de sol e lua: troca entre claro e escuro. A escolha fica guardada no aparelho. */
export function ThemeButton({ className = '' }: { className?: string }) {
  const dark = useTheme() === 'escuro';
  const label = dark ? 'Usar o tema claro' : 'Usar o tema escuro';
  return (
    <button type="button" onClick={() => setTheme(dark ? 'claro' : 'escuro')} aria-label={label} title={label} className={`icon-swap h-10 w-10 shrink-0 place-items-center rounded-xl transition active:scale-90 ${className}`}>
      <span data-off={dark}><Icon name="moon" /></span>
      <span data-off={!dark}><Icon name="sun" /></span>
    </button>
  );
}
