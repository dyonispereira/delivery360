'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { setSideMenuClosed, useSideMenuClosed } from '@/lib/side-menu';
import { ThemeButton } from './theme';
import { BrandMark, Icon, Wordmark, type IconName } from './icons';

/** Parte de uma área (Balcão tem Vender, Caixa, Fiado...). O endereço pode ter ?aba=. */
export interface ShellSection {
  href: string;
  label: string;
  /** Outras palavras que levam até aqui na pesquisa do menu. */
  words?: string;
}
export interface ShellItem {
  href: string;
  label: string;
  icon: IconName;
  words?: string;
  /** Abrem dentro do próprio menu, embaixo da área. */
  sections?: ShellSection[];
}
/** Blocos separados só por um respiro, sem título. */
export interface ShellGroup {
  items: ShellItem[];
}

/** Onde a pessoa está: primeiro o endereço com a mesma aba; sem ela, a tela de endereço mais próximo (o Início só vale nele mesmo). */
function whereIs(items: ShellItem[], pathname: string, aba: string | null) {
  const spots = items.flatMap((item) => (item.sections ?? [{ href: item.href, label: item.label }]).map((section) => ({ item, section })));
  return (
    spots.find((s) => s.section.href === `${pathname}?aba=${aba}`) ??
    spots
      .filter((s) => !s.section.href.includes('?') && (pathname === s.section.href || (s.section.href !== '/app' && pathname.startsWith(`${s.section.href}/`))))
      .sort((a, b) => b.section.href.length - a.section.href.length)[0]
  );
}

const USE_KEY = 'd360.uso';
const readUse = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(USE_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
};

/** Palavras de um texto, sem acento, maiúscula nem pontuação: "Resultado (DRE)" vira resultado e dre. */
const wordsOf = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** Palavrinhas que não ajudam a achar ("fechar o caixa" procura fechar e caixa). */
const SMALL = new Set(['a', 'o', 'e', 'as', 'os', 'de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no', 'por', 'para', 'com']);

/** Pesquisa do menu: pelo nome da tela, da área ou por palavras parecidas ("sangria" acha o Caixa). Nome vem antes. */
function findPlaces(items: ShellItem[], query: string) {
  const typed = wordsOf(query);
  const useful = typed.filter((w) => !SMALL.has(w));
  const asked = useful.length ? useful : typed;
  if (!asked.length) return [];
  return items
    .flatMap((item) => (item.sections ?? [{ href: item.href, label: item.label, words: item.words }]).map((section) => ({ item, section })))
    .map((p, k) => {
      const name = wordsOf(p.section.label);
      const all = [...name, ...wordsOf(`${p.item.label} ${p.section.words ?? ''}`)];
      const hit = asked.every((a) => all.some((w) => w.startsWith(a)));
      return { ...p, k, hit, first: asked.every((a) => name.some((w) => w.startsWith(a))) ? 0 : 1 };
    })
    .filter((p) => p.hit)
    .sort((a, b) => a.first - b.first || a.k - b.k)
    .slice(0, 8);
}

/**
 * Moldura do sistema (loja e equipe), com um menu só. No computador ele fica ao lado e a área aberta
 * mostra as suas partes ali mesmo; recolhido, sobram os ícones, e o mesmo menu se abre por cima da tela ao
 * passar o mouse, tocar ou chegar pelo teclado. No celular, abre no topo e empurra a tela para baixo; embaixo, a
 * barra do dedão sobe com os atalhos mais usados.
 */
export function Shell({
  home,
  groups,
  quick,
  shortcuts,
  place,
  user,
  role,
  links = [],
  onLogout,
  children,
}: {
  home: string;
  groups: ShellGroup[];
  /** Endereços que ficam na barra de baixo do celular (até 4). */
  quick: string[];
  /** Ações que sobem no botão do meio; sem isso, entram as telas que não couberam na barra. */
  shortcuts?: ShellItem[];
  /** Nome da loja, ou o seletor quando há mais de uma. */
  place: React.ReactNode;
  user: string;
  role: string;
  /** Endereços pequenos no pé do menu, ao lado do suporte. */
  links?: ShellSection[];
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const aba = useSearchParams().get('aba');
  const [menu, setMenu] = useState(false);
  const [tray, setTray] = useState(false);
  /** Área aberta no menu do celular, antes de escolher a parte. */
  const [peek, setPeek] = useState<string | null>(null);
  const [use, setUse] = useState<Record<string, number>>({});
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(0);
  const searchBox = useRef<HTMLInputElement>(null);
  const sideNav = useRef<HTMLElement>(null);
  /** Menu do computador recolhido (só ícones) e, nesse caso, aberto por um momento por cima da tela. */
  const closed = useSideMenuClosed();
  const [peeking, setPeeking] = useState(false);
  const mini = closed && !peeking;
  const side = useRef<HTMLElement>(null);
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const touching = useRef(false);
  const router = useRouter();
  const all = groups.flatMap((g) => g.items);
  const here = whereIs(all, pathname, aba);
  const found = findPlaces(all, query);
  const bar = quick.map((h) => all.find((i) => i.href === h)).filter((i): i is ShellItem => !!i).slice(0, 4);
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
    setQuery('');
  }, [pathname, aba]);
  // Janela muito baixa: a parte aberta nunca fica escondida no fim do menu.
  useEffect(() => {
    const t = setTimeout(() => sideNav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }), 400);
    return () => clearTimeout(t);
  }, [here?.section.href, mini]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || !searchBox.current?.offsetParent) return;
      // Com uma janela aberta, o teclado continua nela.
      if (document.querySelector('.veil')) return;
      e.preventDefault();
      searchBox.current.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => () => clearTimeout(hover.current), []);
  // Aberto por cima da tela: tocar fora ou Esc recolhe de novo.
  useEffect(() => {
    if (!peeking) return;
    const onDown = (e: PointerEvent) => {
      if (!side.current?.contains(e.target as Node)) setPeeking(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPeeking(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [peeking]);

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
    if (!menu) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setPeek(here?.item.sections ? here.item.href : null);
    }
    setMenu(!menu);
  }

  /** Tocar na parte em que a pessoa já está só fecha o menu. */
  const go = (href: string) => () => {
    count(href);
    setMenu(false);
    setTray(false);
    setQuery('');
  };

  const search = (id: string, wide: boolean) => (
    <div className="relative">
      <Icon name="search" className={`pointer-events-none absolute ${wide && mini ? 'left-2' : 'left-2.5'} top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--menu-dim)]`} />
      <input
        ref={wide ? searchBox : undefined}
        type="search"
        role="combobox"
        aria-label="Pesquisar no menu"
        aria-expanded={!!query}
        aria-controls={id}
        aria-activedescendant={found[picked] ? `${id}-${picked}` : undefined}
        autoComplete="off"
        placeholder="Pesquisar"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setPicked(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQuery('');
          else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (found.length) setPicked((picked + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
          } else if (e.key === 'Enter' && found[picked]) {
            const { href } = found[picked].section;
            go(href)();
            e.currentTarget.blur();
            router.push(href);
          }
        }}
        className={`w-full rounded-xl border border-[var(--menu-line)] bg-[var(--menu-block)] pl-8 text-[var(--menu-strong)] outline-none transition placeholder:text-[var(--menu-dim)] focus:border-[var(--brand)] focus:ring-4 focus:ring-[var(--brand)]/15 [&::-webkit-search-cancel-button]:hidden ${wide ? `h-[clamp(2rem,4.4vh,2.25rem)] text-sm ${mini ? 'cursor-pointer pr-0 placeholder:text-transparent' : 'pr-14'}` : 'h-11 pr-3 text-base'}`}
      />
      {wide && !mini && !query && <kbd aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-sans text-xs text-[var(--menu-dim)]">Ctrl K</kbd>}
    </div>
  );
  const results = (id: string) => (
    <ul id={id} role="listbox" aria-label="Resultados da pesquisa" className="space-y-0.5">
      {found.map((p, k) => (
        <li key={p.section.href} id={`${id}-${k}`} role="option" aria-selected={k === picked}>
          <Link href={p.section.href} onClick={go(p.section.href)} tabIndex={-1} onMouseEnter={() => setPicked(k)} className={`flex min-h-11 items-center gap-2.5 rounded-xl px-2.5 py-1 text-sm leading-tight ${k === picked ? 'bg-[var(--menu-block)] text-[var(--menu-strong)]' : 'text-[var(--menu-text)]'}`}>
            <Icon name={p.item.icon} className="h-[18px] w-[18px] shrink-0 text-[var(--menu-icon)]" />
            <span>
              <b className="block font-semibold">{p.section.label}</b>
              {p.item.sections && <span className="text-xs text-[var(--menu-dim)]">{p.item.label}</span>}
            </span>
          </Link>
        </li>
      ))}
      {!found.length && <li className="px-2.5 py-2 text-sm text-[var(--menu-dim)]">Nenhuma tela com esse nome. Tente outra palavra, como caixa, estoque ou pix.</li>}
    </ul>
  );

  const sectionLink = (s: ShellSection, size: string) => {
    const on = here?.section.href === s.href;
    return (
      <Link
        key={s.href}
        href={s.href}
        onClick={() => {
          go(s.href)();
          if (touching.current) setPeeking(false);
        }}
        aria-current={on ? 'page' : undefined}
        className={`flex items-center justify-between gap-2 rounded-lg px-2.5 leading-tight transition ${size} ${on ? 'bg-[var(--menu-pill)] font-semibold text-[var(--menu-pill-text)]' : 'text-[var(--menu-text)] hover:bg-[var(--menu-hover)] hover:text-[var(--menu-strong)]'}`}
      >
        {s.label}
        {on && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />}
      </Link>
    );
  };

  const foot = (small: boolean) => (
    <div className="overflow-hidden">
      <div className="flex items-center gap-2.5 text-sm">
        <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[image:var(--grad-fire)] text-xs font-bold text-zinc-950">
          {user.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}
        </span>
        <Link href="/conta" title="Segurança da conta" className="group min-w-0 flex-1 rounded-lg leading-tight">
          <div className="truncate font-semibold text-[var(--menu-strong)] group-hover:underline">{user}</div>
          <div className="truncate text-xs text-[var(--menu-dim)]">{role}</div>
        </Link>
        <button className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--menu-text)] transition hover:bg-[var(--menu-hover)] hover:text-[var(--menu-strong)]" onClick={onLogout} title="Sair" aria-label="Sair">
          <Icon name="logout" />
        </button>
      </div>
      <div className={`mt-1 flex justify-between gap-1 whitespace-nowrap text-xs max-md:justify-start max-md:gap-4 text-[var(--menu-dim)] [&>a]:underline-offset-4 [&>a:hover]:text-[var(--menu-strong)] [&>a:hover]:underline ${small ? 'opacity-0' : ''}`}>
        {links.map((l) => <Link key={l.href} href={l.href}>{l.label}</Link>)}
        <Link href="/conta" aria-label="Segurança da conta">Segurança</Link>
        <a href="mailto:contato@restora360.com.br">Suporte</a>
      </div>
    </div>
  );
  const half = Math.ceil(bar.length / 2);
  const dockItem = (n: ShellItem) => {
    const on = here?.item.href === n.href;
    return (
      <Link key={n.href} href={n.href} onClick={() => count(n.href)} aria-current={on ? 'page' : undefined} className={`flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-[0.6875rem] transition active:scale-90 min-[400px]:text-xs ${on ? 'font-semibold text-[var(--menu-strong)]' : 'text-[var(--menu-text)]'}`}>
        <span className={`flex h-7 w-12 items-center justify-center rounded-full transition ${on ? 'bg-[image:var(--grad-ember)] text-white' : ''}`}>
          <Icon name={n.icon} className="h-5 w-5" />
        </span>
        {n.label.replace(/ \(.*\)$/, '')}
      </Link>
    );
  };
  const opened = all.find((i) => i.href === peek);

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      {/* As alturas seguem a altura da janela: o menu cabe inteiro, sem barra de rolagem. */}
      <aside
        ref={side}
        className={`relative hidden transition-[width] duration-[240ms] ease-fluid md:sticky md:top-0 md:z-30 md:block md:h-screen md:shrink-0 ${closed ? 'md:w-[3.75rem]' : 'md:w-[14.5rem]'}`}
        onPointerEnter={(e) => {
          if (!closed || e.pointerType !== 'mouse') return;
          clearTimeout(hover.current);
          hover.current = setTimeout(() => setPeeking(true), 160);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'mouse') return;
          clearTimeout(hover.current);
          // Quem está digitando na pesquisa não perde o menu porque o mouse saiu.
          if (document.activeElement !== searchBox.current) setPeeking(false);
        }}
        onPointerDownCapture={(e) => {
          touching.current = e.pointerType !== 'mouse';
        }}
        onFocus={(e) => {
          if (closed && e.target.matches(':focus-visible') && !e.target.matches('[data-recolher]')) setPeeking(true);
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) setPeeking(false);
        }}
      >
      <div className={`absolute inset-y-0 left-0 flex flex-col overflow-hidden whitespace-nowrap border-r border-[var(--menu-line)] bg-[image:var(--menu-bg)] transition-[width,box-shadow] duration-[240ms] ease-fluid ${mini ? 'w-[3.75rem]' : 'w-[14.5rem]'} ${closed && peeking ? 'shadow-[16px_0_40px_-16px_rgb(27_20_17/0.45)]' : ''}`}>
        <div className="space-y-[clamp(0.375rem,1vh,0.625rem)] px-3.5 pb-2.5 pt-2.5">
          <div className="flex h-10 items-center justify-between">
            <Link href={home} className="inline-block shrink-0 rounded-lg" aria-label="Início">
              {mini ? <BrandMark className="h-8 w-8" /> : <Wordmark />}
            </Link>
            {!mini && <ThemeButton className="text-[var(--menu-text)] hover:bg-[var(--menu-hover)]" />}
          </div>
          <div className={`overflow-hidden transition-opacity ${mini ? 'opacity-0' : ''}`}>{place}</div>
          {search('achados', true)}
        </div>
        <nav ref={sideNav} className="min-h-0 flex-1 space-y-[clamp(0.25rem,0.8vh,0.75rem)] overflow-y-auto px-2.5 pb-2 [scrollbar-width:none]" aria-label="Menu principal">
          {query && !mini ? results('achados') : groups.filter((g) => g.items.length).map((g) => (
            <ul key={g.items[0].href}>
              {g.items.map((n) => {
                const on = here?.item === n;
                return (
                  <li key={n.href} className={`rounded-xl transition ${on ? 'bg-[var(--menu-block)]' : ''}`}>
                    <Link
                      href={n.href}
                      onClick={() => {
                        go(n.href)();
                        // No toque não há mouse para abrir o menu: a área abre as suas partes por cima da tela.
                        if (closed && touching.current) setPeeking(!!n.sections);
                      }}
                      aria-current={on && (mini || !n.sections) ? 'page' : undefined}
                      title={mini ? n.label : undefined}
                      className={`group flex h-[clamp(1.625rem,3.8vh,2.375rem)] items-center gap-2.5 rounded-xl px-2 text-sm transition ${on ? 'font-semibold text-[var(--menu-strong)]' : 'text-[var(--menu-text)] hover:bg-[var(--menu-hover)] hover:text-[var(--menu-strong)]'}`}
                    >
                      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg transition ${on ? 'bg-[image:var(--grad-ember)] text-white' : 'text-[var(--menu-dim)] group-hover:text-[var(--menu-icon)]'}`}>
                        <Icon name={n.icon} className="h-4 w-4" />
                      </span>
                      <span className={`transition-opacity ${mini ? 'opacity-0' : ''}`}>{n.label}</span>
                    </Link>
                    {n.sections && (
                      <div className="unfold" data-open={on && !mini} inert={!on || mini}>
                        <div>
                          <div className="pb-1.5 pl-9 pr-1.5">{n.sections.map((s) => sectionLink(s, 'h-[clamp(1.375rem,3.25vh,1.875rem)] text-[0.8125rem]'))}</div>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ))}
        </nav>
        <div className="mx-3.5 border-t border-[var(--menu-line)] pb-3 pt-2.5">{foot(mini)}</div>
      </div>
        <button
          type="button"
          data-recolher
          onClick={() => {
            clearTimeout(hover.current);
            setPeeking(false);
            setSideMenuClosed(!closed);
          }}
          aria-expanded={!closed}
          aria-label={closed ? 'Expandir o menu' : 'Recolher o menu'}
          title={closed ? 'Expandir o menu' : 'Recolher o menu'}
          className={`absolute top-12 z-10 flex h-7 w-7 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--menu-line)] bg-white text-[var(--menu-text)] shadow-sm transition-[left,color,border-color] duration-[240ms] ease-fluid before:absolute before:-inset-1.5 hover:border-[var(--brand)] hover:text-[var(--brand)] ${mini ? 'left-[3.75rem]' : 'left-[14.5rem]'}`}
        >
          <Icon name="chevronLeft" className={`h-4 w-4 transition duration-[240ms] ${closed ? 'rotate-180' : ''}`} strokeWidth={2.4} />
        </button>
      </aside>

      <header className="border-b border-[var(--menu-line)] bg-[image:var(--menu-bg)] md:hidden">
        <div className="flex items-center gap-2.5 px-3 py-2">
          <Link href={home} className="shrink-0" aria-label="Início">
            <BrandMark className="h-9 w-9" />
          </Link>
          {/* Um botão só: diz onde a pessoa está e abre o menu. */}
          <button type="button" onClick={toggleMenu} aria-expanded={menu} aria-controls="menu-celular" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl bg-[var(--menu-block)] pl-3 pr-1 text-left text-sm text-[var(--menu-strong)] transition active:scale-[0.98]">
            <span className="min-w-0 flex-1 truncate">
              {here?.item.sections && <span className="text-[var(--menu-dim)]">{here.item.label} / </span>}
              <b className="font-semibold">{here?.section.label ?? 'Menu'}</b>
            </span>
            <span className="sr-only">{menu ? 'Fechar menu' : 'Abrir menu'}</span>
            <span aria-hidden className="icon-swap h-9 w-9 shrink-0 place-items-center">
              <span data-off={menu}><Icon name="more" /></span>
              <span data-off={!menu}><Icon name="x" /></span>
            </span>
          </button>
        </div>
        <div id="menu-celular" className="unfold" data-open={menu} inert={!menu}>
          <div>
            <nav className="px-3 pt-1" aria-label="Menu principal">
              <div className="mb-2 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">{place}</div>
                  <ThemeButton className="text-[var(--menu-text)]" />
                </div>
                {search('achados-celular', false)}
              </div>
              {query ? results('achados-celular') : (
              <>
              <ul className="grid grid-cols-4 gap-1">
                {all.map((n) => {
                  const on = opened ? opened === n : here?.item === n;
                  const cls = `flex min-h-[4.25rem] w-full flex-col items-center justify-center gap-1 rounded-xl px-0.5 text-center text-xs leading-tight transition active:scale-95 ${on ? 'bg-[var(--menu-block)] font-semibold text-[var(--menu-strong)]' : 'text-[var(--menu-text)]'}`;
                  const face = (
                    <>
                      <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${on ? 'bg-[image:var(--grad-ember)] text-white' : 'text-[var(--menu-icon)]'}`}><Icon name={n.icon} className="h-5 w-5" /></span>
                      {n.label}
                    </>
                  );
                  return (
                    <li key={n.href}>
                      {n.sections ? (
                        <button type="button" className={cls} aria-expanded={opened === n} onClick={() => setPeek(n.href)}>{face}</button>
                      ) : (
                        <Link href={n.href} className={cls} onClick={go(n.href)}>{face}</Link>
                      )}
                    </li>
                  );
                })}
              </ul>
              {opened?.sections && (
                <div key={opened.href} className="enter mt-1.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--menu-block)] p-1.5">
                  {opened.sections.map((s) => sectionLink(s, 'min-h-11 text-sm'))}
                </div>
              )}
              </>
              )}
            </nav>
            <div className="mx-3 mt-2.5 border-t border-[var(--menu-line)] pb-3 pt-2.5">{foot(false)}</div>
          </div>
        </div>
      </header>

      <div className="min-w-0 flex-1 pb-24 md:pb-0">
        <div key={pathname} className="enter">{children}</div>
      </div>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] md:hidden">
        <div className="pointer-events-auto mx-auto max-w-md rounded-3xl border border-[var(--menu-line)] bg-[image:var(--menu-bg)] p-1 shadow-[0_16px_36px_-12px_rgb(27_20_17/0.65)]">
          {extra.length > 0 && (
            <div id="atalhos" className="unfold" data-open={tray} inert={!tray}>
              <ul className="grid grid-cols-4 gap-1 pb-1">
                {extra.map((n) => (
                  <li key={n.href}>
                    <Link href={n.href} onClick={() => { count(n.href); setTray(false); }} className="flex h-full min-h-[4.75rem] flex-col items-center justify-start gap-1.5 rounded-2xl px-1 pt-2.5 text-center text-xs leading-tight text-[var(--menu-text)] transition active:scale-95 active:bg-[var(--menu-block)]">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--menu-block)] text-[var(--menu-icon)]"><Icon name={n.icon} className="h-5 w-5" /></span>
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
              <button type="button" onClick={() => { setMenu(false); setTray(!tray); }} aria-expanded={tray} aria-controls="atalhos" className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-[0.6875rem] text-[var(--menu-strong)] transition active:scale-90 min-[400px]:text-xs">
                <span className="flex h-7 w-12 items-center justify-center rounded-full bg-[var(--menu-pill)] text-[var(--menu-pill-text)]">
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
