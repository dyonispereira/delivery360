'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CloseX } from '@/components/ui';

const WIDTH = { md: 'max-w-2xl', lg: 'max-w-4xl', xl: 'max-w-6xl' };

/**
 * Janela grande no centro da tela, para tudo que se abre a partir de uma lista (editar, criar, ver detalhe).
 * Só fecha no X ou nos botões de dentro: tocar fora e a tecla Esc não fazem nada, para ninguém perder o que digitou.
 * O título e os botões ficam sempre à vista; só o meio rola. Botões: em `footer` ou, dentro do formulário, num bloco `popup-foot`.
 */
export function Popup({
  title,
  label,
  subtitle,
  onClose,
  footer,
  size = 'lg',
  children,
}: {
  title: React.ReactNode;
  /** Nome da janela para o leitor de tela, quando o título não é só texto. */
  label?: string;
  subtitle?: React.ReactNode;
  onClose: () => void;
  footer?: React.ReactNode;
  size?: keyof typeof WIDTH;
  children: React.ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    // O teclado entra na janela ao abrir e volta para o botão que a abriu ao fechar.
    const before = document.activeElement as HTMLElement | null;
    if (!panel.current?.contains(before)) panel.current?.focus();
    return () => before?.focus?.();
  }, []);

  /** Tab anda só dentro da janela. */
  function keepFocus(e: React.KeyboardEvent) {
    if (e.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex="0"]')].filter((el) => !el.matches(':disabled') && el.offsetParent);
    const first = items[0];
    const last = items[items.length - 1];
    const now = document.activeElement;
    if (e.shiftKey && (now === first || now === panel.current)) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && now === last) {
      e.preventDefault();
      first?.focus();
    }
  }

  if (typeof document === 'undefined') return null;
  // Direto no body: dentro de cartão animado, o `fixed` ficaria preso ao cartão.
  return createPortal(
    <div className="veil fixed inset-0 z-50 flex items-center justify-center p-2 md:p-6" onClick={(e) => e.stopPropagation()} onSubmit={(e) => e.stopPropagation()} onKeyDown={keepFocus}>
      <section
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label ?? (typeof title === 'string' ? title : undefined)}
        tabIndex={-1}
        className={`flex max-h-full w-full flex-col overflow-hidden rounded-2xl bg-white shadow-lift outline-none ${WIDTH[size]}`}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-zinc-200/70 px-4 py-3 md:px-6 md:py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-bold leading-tight md:text-xl">{title}</h2>
            {subtitle && <div className="truncate text-sm text-zinc-600" title={typeof subtitle === 'string' ? subtitle : undefined}>{subtitle}</div>}
          </div>
          <div className="ml-auto shrink-0"><CloseX onClick={onClose} /></div>
        </header>
        <div className="panel-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="popup-body space-y-4">{children}</div>
        </div>
        {footer && <footer className="shrink-0 border-t border-zinc-200/70 px-4 py-3 md:px-6">{footer}</footer>}
      </section>
    </div>,
    document.body,
  );
}
