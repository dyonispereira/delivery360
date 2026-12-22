"use client";

import { useEffect, useRef } from "react";

/** Respiro (px) entre o painel e as bordas da tela, igual ao `lg:top-4`. */
const GAP = 16;
/** Em tela muito baixa o painel não encolhe além disto (px). */
const MIN_HEIGHT = 280;

/**
 * Formulário lateral (produto, combo): rolagem própria e botões de salvar sempre à vista.
 * No computador fica preso ao lado do cardápio, da altura da tela. No celular abre por cima,
 * em tela cheia, para não precisar descer até o fim do cardápio para salvar.
 */
export function SidePanel({
  title,
  subtitle,
  onClose,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    // Abriu (ou trocou de produto): começa do topo do formulário, no campo do nome.
    body.current?.scrollTo({ top: 0 });
    // No celular o painel cobre a tela: a página de trás não rola junto.
    const mobile = window.matchMedia("(max-width: 1023px)").matches;
    if (!mobile) {
      // No computador, se o painel ficou fora da tela (página rolada), traz ele para a vista.
      const top = panel.current?.getBoundingClientRect().top ?? 0;
      if (top < 0 || top > window.innerHeight)
        panel.current?.scrollIntoView({ block: "start" });
      return;
    }
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  useEffect(() => {
    // No computador, a altura vai de onde o painel está até o fim da tela. Com a página no topo ele
    // começa abaixo do título e das abas: com altura fixa, os botões de salvar ficavam fora da tela.
    const el = panel.current;
    if (!el) return;
    const fit = () => {
      const top = Math.max(el.getBoundingClientRect().top, GAP);
      const height = Math.max(window.innerHeight - top - GAP, MIN_HEIGHT);
      el.style.setProperty("--panel-max-h", `${Math.floor(height)}px`);
    };
    fit();
    window.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", fit);
    // Avisos que aparecem depois no topo da página empurram o painel para baixo.
    const watcher = new ResizeObserver(fit);
    watcher.observe(document.body);
    return () => {
      window.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
      watcher.disconnect();
    };
  }, []);

  return (
    <aside
      ref={panel}
      aria-label={title}
      className="fixed inset-0 z-40 flex flex-col bg-white lg:sticky lg:inset-auto lg:top-4 lg:z-auto lg:max-h-[var(--panel-max-h,calc(100dvh-2rem))] lg:self-start lg:rounded-2xl lg:border lg:border-zinc-200/70 lg:shadow-[0_1px_2px_rgba(20,17,15,0.04),0_8px_24px_-12px_rgba(20,17,15,0.12)]"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-zinc-100 px-5 py-3">
        <div className="min-w-0">
          <h2 className="font-semibold">{title}</h2>
          {subtitle && <p className="truncate text-sm text-zinc-600" title={subtitle}>{subtitle}</p>}
        </div>
        <button
          type="button"
          className="ml-auto shrink-0 text-sm text-zinc-500 hover:text-zinc-800"
          onClick={onClose}
        >
          Fechar
        </button>
      </header>
      <div
        ref={body}
        className="panel-scroll min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4"
      >
        {children}
      </div>
      {footer && (
        <footer className="shrink-0 border-t border-zinc-100 bg-white lg:rounded-b-2xl px-5 py-3">
          {footer}
        </footer>
      )}
    </aside>
  );
}
