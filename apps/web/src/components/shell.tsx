'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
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

const USE_KEY = 'd360.uso';
const readUse = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(USE_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
};

/** Marca que desliza até o item escolhido (menu e abas), em vez de apagar num lugar e acender no outro. */
function useGlide(deps: unknown[]) {
  const box = useRef<HTMLElement>(null);
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>('[aria-current="page"]');
      if (!on || !on.offsetParent) return setAt(null);
      const a = el.getBoundingClientRect();
      const b = on.getBoundingClientRect();
      setAt({ x: b.left - a.left + el.scrollLeft, y: b.top - a.top + el.scrollTop, w: b.width, h: b.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { box, at };
}

/**
 * Moldura do sistema (loja e equipe). No computador, o menu fica ao lado. No celular, o menu abre
 * no topo e empurra a tela para baixo; embaixo, a barra do dedão sobe com os atalhos mais usados.
 */
export function Shell({
  home,
  groups,
  active,
  quick,
  shortcuts,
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
  /** Ações que sobem no botão do meio; sem isso, entram as telas que não couberam na barra. */
  shortcuts?: ShellItem[];
  /** Nome da loja, ou o seletor quando há mais de uma. */
  place: React.ReactNode;
  user: string;
  role: string;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const [tray, setTray] = useState(false);
  const [use, setUse] = useState<Record<string, number>>({});
  const all = groups.flatMap((g) => g.items);
  const bar = quick.map((h) => all.find((i) => i.href === h)).filter((i): i is ShellItem => !!i).slice(0, 4);
  const side = useGlide([pathname, groups.length, all.length]);
  // Os mais usados neste aparelho vêm primeiro; a barra de baixo não muda de lugar, para a mão decorar.
  const extra = (shortcuts ?? all.filter((i) => !bar.includes(i)))
    .map((s, k) => ({ s, k }))
    .sort((a, b) => (use[b.s.href] ?? 0) - (use[a.s.href] ?? 0) || a.k - b.k)
    .map(({ s }) => s)
    .slice(0, 8);

  useEffect(() => setUse(readUse()), []);
  useEffect(() => {
    setMenu(false);
    setTray(false);
  }, [pathname]);

  function count(href: string) {
    const next = { ...readUse() };
    next[href] = (next[href] ?? 0) + 1;
    try {
      localStorage.setItem(USE_KEY, JSON.stringify(next));
    } catch {
      /* sem storage: fica a ordem padrão */
    }
    setUse(next);
  }

  function toggleMenu() {
    setTray(false);
    if (!menu) window.scrollTo({ top: 0, behavior: 'smooth' });
    setMenu(!menu);
  }

  const list = (glide: boolean) =>
    groups
      .filter((g) => g.items.length)
      .map((g, k) => (
        <div key={g.title ?? k}>
          {g.title && <p className="px-3 pb-0.5 text-xs text-[#a89a90]">{g.title}</p>}
          <ul>
            {g.items.map((n) => {
              const on = active(n.href);
              return (
                <li key={n.href}>
                  <Link
                    href={n.href}
                    onClick={() => count(n.href)}
                    aria-current={on ? 'page' : undefined}
                    className={`group relative flex min-h-11 items-center gap-2.5 rounded-xl px-3 text-sm transition md:min-h-[2.125rem] ${on ? `font-semibold text-white ${glide ? '' : 'bg-[image:var(--grad-ember)]'}` : 'text-[var(--noite-text)] hover:bg-white/7 hover:text-white'}`}
                  >
                    <Icon name={n.icon} className={`h-[18px] w-[18px] shrink-0 transition ease-spring group-hover:scale-110 ${on ? '' : 'text-[#a89a90] group-hover:text-orange-300'}`} />
                    {n.label}
                    {on && <span aria-hidden className="ml-auto h-2 w-2 rounded-full bg-emerald-300 ring-2 ring-emerald-900/50" />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ));

  const foot = (
    <div className="flex items-center gap-2.5 text-sm">
      <span aria-hidden className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[image:var(--grad-fire)] text-xs font-bold text-zinc-950">
        <i className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[#1f1612] bg-emerald-400" />
        {user.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}
      </span>
      <Link href="/conta" title="Segurança da conta" className="group min-w-0 flex-1 rounded-lg leading-tight">
        <div className="truncate font-semibold text-white group-hover:underline">{user}</div>
        <div className="truncate text-xs text-[#a89a90]">{role}</div>
      </Link>
      <button className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--noite-text)] transition hover:bg-white/10 hover:text-white" onClick={onLogout} title="Sair" aria-label="Sair">
        <Icon name="logout" />
      </button>
    </div>
  );
  const support = (
    <span className="flex flex-wrap gap-x-3">
    <Link href="/conta" className="inline-block text-xs text-[#a89a90] underline-offset-4 hover:text-white hover:underline">
      Segurança da conta
    </Link>
    <a href="mailto:contato@restora360.com.br" className="inline-block text-xs text-[#a89a90] underline-offset-4 hover:text-white hover:underline">
      Falar com o suporte
    </a>
    </span>
  );
  const half = Math.ceil(bar.length / 2);
  const dockItem = (n: ShellItem) => {
    const on = active(n.href);
    return (
      <Link key={n.href} href={n.href} onClick={() => count(n.href)} aria-current={on ? 'page' : undefined} className={`flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs transition active:scale-90 ${on ? 'font-semibold text-white' : 'text-[var(--noite-text)]'}`}>
        <span className={`flex h-7 w-12 items-center justify-center rounded-full transition ${on ? 'bg-[image:var(--grad-ember)]' : ''}`}>
          <Icon name={n.icon} className="h-5 w-5" />
        </span>
        {n.label.replace(/ \(.*\)$/, '')}
      </Link>
    );
  };

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="hidden bg-[image:var(--grad-night)] md:sticky md:top-0 md:flex md:h-screen md:w-56 md:shrink-0 md:flex-col">
        <div className="space-y-3 px-4 pb-3 pt-4">
          <Link href={home} className="inline-block rounded-lg">
            <Wordmark dark />
          </Link>
          {place}
        </div>
        <nav ref={side.box} className="relative flex-1 space-y-2.5 overflow-y-auto px-2.5 pb-3 [scrollbar-width:thin]" aria-label="Menu principal">
          {side.at && (
            <span
              aria-hidden
              className="absolute left-0 top-0 rounded-xl bg-[image:var(--grad-ember)] shadow-[0_8px_20px_-8px_rgb(229_37_42/0.8)] transition-[transform,height] duration-[380ms] ease-spring"
              style={{ width: side.at.w, height: side.at.h, transform: `translate(${side.at.x}px, ${side.at.y}px)` }}
            />
          )}
          {list(!!side.at)}
        </nav>
        <div className="mx-2.5 mb-2.5 rounded-2xl bg-white/6 p-2.5">
          {foot}
          <div className="mt-1.5 pl-0.5">{support}</div>
        </div>
      </aside>

      <header className="bg-[image:var(--grad-night)] md:hidden">
        <div className="flex items-center gap-3 px-3 py-2">
          <Link href={home} className="shrink-0">
            <Wordmark dark />
          </Link>
          <div className="min-w-0 flex-1 text-right">{place}</div>
          <button type="button" onClick={toggleMenu} aria-expanded={menu} aria-controls="menu-celular" aria-label={menu ? 'Fechar menu' : 'Abrir menu'} className="icon-swap h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/10 text-white transition active:scale-90">
            <span data-off={menu}><Icon name="more" /></span>
            <span data-off={!menu}><Icon name="x" /></span>
          </button>
        </div>
        <div id="menu-celular" className="unfold" data-open={menu} inert={!menu}>
          <div>
            <nav className="columns-2 gap-2 px-2 pt-1 [&>div]:mb-2 [&>div]:break-inside-avoid [&_a]:min-h-10" aria-label="Menu principal">{list(false)}</nav>
            <div className="m-2 mt-3 rounded-2xl bg-white/6 p-2.5">{foot}<div className="mt-1.5">{support}</div></div>
          </div>
        </div>
      </header>

      <div className="min-w-0 flex-1 pb-24 md:pb-0">
        <div key={pathname} className="enter">{children}</div>
      </div>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] md:hidden">
        <div className="pointer-events-auto mx-auto max-w-md rounded-3xl bg-[image:var(--grad-night)] p-1 shadow-[0_16px_36px_-12px_rgb(27_20_17/0.65)]">
          {extra.length > 0 && (
            <div id="atalhos" className="unfold" data-open={tray} inert={!tray}>
              <ul className="grid grid-cols-4 gap-1 pb-1">
                {extra.map((n) => (
                  <li key={n.href}>
                    <Link href={n.href} onClick={() => { count(n.href); setTray(false); }} className="flex h-full min-h-[4.75rem] flex-col items-center justify-start gap-1.5 rounded-2xl px-1 pt-2.5 text-center text-xs leading-tight text-[var(--noite-text)] transition active:scale-95 active:bg-white/10">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-orange-300"><Icon name={n.icon} className="h-5 w-5" /></span>
                      {n.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <nav className="flex items-center gap-0.5" aria-label="Barra de baixo">
            {bar.slice(0, half).map(dockItem)}
            {extra.length > 0 && (
              <button type="button" onClick={() => { setMenu(false); setTray(!tray); }} aria-expanded={tray} aria-controls="atalhos" className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs text-white transition active:scale-90">
                <span className="flex h-7 w-12 items-center justify-center rounded-full bg-white text-zinc-900">
                  <Icon name="plus" className={`h-5 w-5 transition duration-[320ms] ease-spring ${tray ? 'rotate-[135deg]' : ''}`} strokeWidth={2.4} />
                </span>
                {tray ? 'Fechar' : 'Atalhos'}
              </button>
            )}
            {bar.slice(half).map(dockItem)}
          </nav>
        </div>
      </div>
    </div>
  );
}

/** Título da tela, com uma linha de apoio e as ações à direita. */
export function PageHeader({ title, note, children }: { title: React.ReactNode; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h1 className="text-xl font-bold md:text-2xl">{title}</h1>
        {note && <p className="max-w-3xl text-sm text-zinc-500">{note}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Seções de uma tela (até umas sete): uma linha só, com rolagem no celular. A pílula desliza até a escolhida. */
export function Tabs<T extends string>({ items, value, onChange, label }: { items: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  const { box, at } = useGlide([value, items.length]);
  return (
    <nav ref={box} className="relative -mx-3 flex overflow-x-auto px-3 [scrollbar-width:none] md:mx-0 md:w-fit md:max-w-full md:rounded-2xl md:bg-zinc-200/55 md:p-1" aria-label={label}>
      {at && (
        <span aria-hidden className="absolute left-0 top-0 rounded-xl bg-white shadow-soft transition-[transform,width] duration-[360ms] ease-spring" style={{ width: at.w, height: at.h, transform: `translate(${at.x}px, ${at.y}px)` }} />
      )}
      {items.map((t) => {
        const on = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onChange(t.id)}
            aria-current={on ? 'page' : undefined}
            className={`relative min-h-11 whitespace-nowrap rounded-xl px-3 text-sm transition md:min-h-8 ${on ? 'font-semibold text-[var(--brand)]' : 'font-medium text-zinc-600 hover:text-zinc-900'}`}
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
    <div className="gap-4 lg:grid lg:grid-cols-[10.5rem_minmax(0,1fr)]">
      <label className="mb-3 block lg:hidden">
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
      <nav className="hidden space-y-3 self-start lg:sticky lg:top-5 lg:block" aria-label={label}>
        {shown.map((g) => (
          <div key={g.title}>
            <p className="mb-0.5 px-2.5 text-xs text-zinc-500">{g.title}</p>
            <ul>
              {g.items.map((i) => {
                const on = i.id === value;
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      onClick={() => onChange(i.id)}
                      aria-current={on ? 'page' : undefined}
                      className={`w-full rounded-xl px-2.5 py-1.5 text-left text-sm transition ${on ? 'bg-orange-100 font-semibold text-orange-800' : 'text-zinc-600 hover:bg-white hover:text-zinc-900'}`}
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
      <div key={value} className="enter min-w-0">{children}</div>
    </div>
  );
}
