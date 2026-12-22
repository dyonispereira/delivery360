'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Icon, Wordmark, type IconName } from './icons';

export interface ShellItem {
  href: string;
  label: string;
  icon: IconName;
}
export interface ShellGroup {
  /** Vazio = sem título (Início). */
  title?: string;
  items: ShellItem[];
}

/**
 * Moldura do sistema (loja e equipe): a lousa ao lado no computador; no celular, uma barra embaixo
 * com as telas do dia a dia e "Mais" para o resto.
 */
export function Shell({
  home,
  groups,
  active,
  quick,
  place,
  user,
  role,
  onLogout,
  children,
}: {
  home: string;
  groups: ShellGroup[];
  active: (href: string) => boolean;
  /** Endereços que ficam na barra de baixo do celular (até 4). */
  quick: string[];
  /** Nome da loja, ou o seletor quando há mais de uma. */
  place: React.ReactNode;
  user: string;
  role: string;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [more, setMore] = useState(false);
  const all = groups.flatMap((g) => g.items);
  const bar = quick.map((h) => all.find((i) => i.href === h)).filter((i): i is ShellItem => !!i).slice(0, 4);
  const inBar = bar.some((i) => active(i.href));

  useEffect(() => {
    if (!more) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMore(false);
    window.addEventListener('keydown', esc);
    return () => {
      document.body.style.overflow = before;
      window.removeEventListener('keydown', esc);
    };
  }, [more]);

  const list = (onPick?: () => void) =>
    groups
      .filter((g) => g.items.length)
      .map((g, k) => (
        <div key={g.title ?? k}>
          {g.title && <p className="px-3 pb-1 text-xs text-[#9db3a9]">{g.title}</p>}
          <ul>
            {g.items.map((n) => {
              const on = active(n.href);
              return (
                <li key={n.href}>
                  <Link
                    href={n.href}
                    onClick={onPick}
                    aria-current={on ? 'page' : undefined}
                    className={`flex min-h-9 items-center gap-3 rounded-lg px-3 py-1.5 text-sm transition-colors ${on ? 'bg-white font-semibold text-zinc-900' : 'text-[var(--lousa-text)] hover:bg-[var(--lousa-2)] hover:text-white'}`}
                  >
                    <Icon name={n.icon} className="h-[18px] w-[18px] shrink-0" />
                    {n.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ));

  const foot = (
    <div className="flex items-center gap-2 text-sm">
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold text-white">{user}</div>
        <div className="truncate text-xs text-[#9db3a9]">{role}</div>
      </div>
      <button className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--lousa-text)] hover:bg-[var(--lousa-2)] hover:text-white" onClick={onLogout} title="Sair" aria-label="Sair">
        <Icon name="logout" />
      </button>
    </div>
  );

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="hidden bg-[var(--lousa)] md:sticky md:top-0 md:flex md:h-screen md:w-60 md:shrink-0 md:flex-col">
        <div className="space-y-4 px-4 pb-4 pt-5">
          <Link href={home} className="inline-block rounded-md">
            <Wordmark dark />
          </Link>
          {place}
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-4" aria-label="Menu principal">
          {list()}
        </nav>
        <div className="border-t border-white/10 px-4 py-3">
          {foot}
          <a href="mailto:contato@restora360.com.br" className="mt-1 inline-block text-xs text-[#9db3a9] underline-offset-4 hover:text-white hover:underline">
            Falar com o suporte
          </a>
        </div>
      </aside>

      <header className="flex items-center justify-between gap-3 bg-[var(--lousa)] px-4 py-3 md:hidden">
        <Link href={home}>
          <Wordmark dark />
        </Link>
        <div className="min-w-0 max-w-[55%]">{place}</div>
      </header>

      <div className="min-w-0 flex-1 pb-20 md:pb-0">{children}</div>

      <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-zinc-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="Atalhos">
        {bar.map((n) => {
          const on = active(n.href);
          return (
            <Link key={n.href} href={n.href} aria-current={on ? 'page' : undefined} className={`flex min-h-16 flex-1 flex-col items-center justify-center gap-1 text-xs ${on ? 'font-semibold text-zinc-900 [&>svg]:stroke-[2.4]' : 'text-zinc-500'}`}>
              <Icon name={n.icon} className="h-[22px] w-[22px]" />
              {n.label.replace(/ \(.*\)$/, '')}
            </Link>
          );
        })}
        {all.length > bar.length && (
          <button className={`flex min-h-16 flex-1 flex-col items-center justify-center gap-1 text-xs ${inBar ? 'text-zinc-500' : 'font-semibold text-zinc-900'}`} onClick={() => setMore(true)} aria-haspopup="dialog">
            <Icon name="more" className="h-[22px] w-[22px]" />
            Mais
          </button>
        )}
      </nav>

      {more && (
        <div className="fixed inset-0 z-50 flex flex-col bg-[var(--lousa)] md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="flex items-center justify-between px-4 py-3">
            <Wordmark dark />
            <button className="flex h-11 w-11 items-center justify-center rounded-lg text-white" onClick={() => setMore(false)} aria-label="Fechar menu">
              <Icon name="x" />
            </button>
          </div>
          <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-4 [&_a]:min-h-11">{list(() => setMore(false))}</nav>
          <div className="border-t border-white/10 px-4 py-3">{foot}</div>
        </div>
      )}
    </div>
  );
}

/** Título da tela, com uma linha de apoio e as ações à direita. */
export function PageHeader({ title, note, children }: { title: React.ReactNode; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold">{title}</h1>
        {note && <p className="mt-0.5 max-w-3xl text-sm text-zinc-500">{note}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Seções de uma tela (até umas sete): uma linha só, com rolagem no celular. */
export function Tabs<T extends string>({ items, value, onChange, label }: { items: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <nav className="-mx-4 flex gap-1 overflow-x-auto border-b border-zinc-300 px-4 [scrollbar-width:none] md:mx-0 md:px-0" aria-label={label}>
      {items.map((t) => {
        const on = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onChange(t.id)}
            aria-current={on ? 'page' : undefined}
            className={`-mb-px min-h-11 whitespace-nowrap border-b-[3px] px-3 text-sm transition-colors ${on ? 'border-zinc-900 font-semibold text-zinc-900' : 'border-transparent text-zinc-600 hover:text-zinc-900'}`}
          >
            {t.label}
          </button>
        );
      })}
    </nav>
  );
}

/** Muitas seções: lista por assunto ao lado do conteúdo; no celular vira uma caixa de escolha. */
export function SectionNav<T extends string>({
  groups,
  value,
  onChange,
  label,
  children,
}: {
  groups: { title: string; items: { id: T; label: string }[] }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  children: React.ReactNode;
}) {
  const shown = groups.filter((g) => g.items.length);
  return (
    <div className="gap-8 lg:grid lg:grid-cols-[11.5rem_minmax(0,1fr)]">
      <label className="mb-4 block lg:hidden">
        <span className="sr-only">{label}</span>
        <select className="input min-h-12 font-semibold" value={value} onChange={(e) => onChange(e.target.value as T)}>
          {shown.map((g) => (
            <optgroup key={g.title} label={g.title}>
              {g.items.map((i) => (
                <option key={i.id} value={i.id}>{i.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <nav className="hidden space-y-5 self-start lg:sticky lg:top-8 lg:block" aria-label={label}>
        {shown.map((g) => (
          <div key={g.title}>
            <p className="mb-1 text-xs text-zinc-500">{g.title}</p>
            <ul className="border-l border-zinc-300">
              {g.items.map((i) => {
                const on = i.id === value;
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      onClick={() => onChange(i.id)}
                      aria-current={on ? 'page' : undefined}
                      className={`-ml-px w-full border-l-[3px] py-1.5 pl-3 text-left text-sm transition-colors ${on ? 'border-zinc-900 font-semibold text-zinc-900' : 'border-transparent text-zinc-600 hover:text-zinc-900'}`}
                    >
                      {i.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
