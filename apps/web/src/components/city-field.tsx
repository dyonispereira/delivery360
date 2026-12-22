'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildCities, resolveCity, searchCities, ufOfCity, type BrCity, type CitiesByUf } from '@delivery360/shared';

/** Quantas cidades entram na lista por vez; rolando até o fim aparecem mais. */
const PAGE = 80;

let loading: Promise<BrCity[]> | null = null;

/** Lista do IBGE, baixada uma vez por visita. Se falhar, tenta de novo no próximo toque no campo. */
function loadCities(): Promise<BrCity[]> {
  loading ??= fetch('/cidades-br.json')
    .then((r) => {
      if (!r.ok) throw new Error('Lista de cidades indisponível');
      return r.json() as Promise<CitiesByUf>;
    })
    .then(buildCities)
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}

/**
 * Campo de cidade: mostra todas as cidades do Brasil e filtra enquanto digita. Grava "Sinop - MT".
 * Texto que não está na lista (distrito, cadastro antigo sem UF) continua valendo como foi digitado.
 */
export function CityField({
  label,
  value,
  onChange,
  onPick,
  near,
  placeholder,
  disabled,
}: {
  /** Nome do campo para leitor de tela. */
  label: string;
  value: string;
  onChange: (city: string) => void;
  /** Para telas com a UF em campo separado: recebe nome e UF no lugar do texto "Sinop - MT". */
  onPick?: (city: BrCity) => void;
  /** Cidade ou UF de referência (a da loja): as do mesmo estado aparecem primeiro. */
  near?: string | null;
  placeholder?: string;
  disabled?: boolean;
}) {
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const typed = useRef(false);
  const [cities, setCities] = useState<BrCity[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [limit, setLimit] = useState(PAGE);
  // Loja antiga sem UF no cadastro ("Rio de Janeiro"): descobre o estado pela própria lista.
  const uf = useMemo(() => ufOfCity(near) ?? resolveCity(cities, near ?? '')?.uf ?? null, [cities, near]);
  const found = useMemo(() => (open ? searchCities(cities, value, uf) : []), [open, cities, value, uf]);
  const shown = found.slice(0, limit);
  const expanded = open && shown.length > 0;

  useEffect(() => {
    if (active >= 0) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function start() {
    setOpen(true);
    setActive(-1);
    setLimit(PAGE);
    loadCities().then(setCities).catch(() => undefined);
  }

  function pick(c: BrCity) {
    typed.current = false;
    if (onPick) onPick(c);
    else onChange(c.label);
    setOpen(false);
  }

  function leave() {
    setOpen(false);
    // Digitou o nome inteiro e saiu sem escolher: completa com a UF quando não há dúvida.
    const c = typed.current ? resolveCity(cities, value, uf) : null;
    if (c) pick(c);
    typed.current = false;
  }

  return (
    <div className="relative">
      <input
        className="input"
        role="combobox"
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        maxLength={80}
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        onFocus={start}
        onClick={() => !open && start()}
        onBlur={leave}
        onChange={(e) => {
          typed.current = true;
          onChange(e.target.value);
          setActive(e.target.value.trim() ? 0 : -1);
          setLimit(PAGE);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) return start();
            setActive((a) => Math.min(a + 1, shown.length - 1));
            if (active >= shown.length - 2) setLimit((l) => l + PAGE);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && expanded && active >= 0) {
            e.preventDefault();
            pick(shown[active]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {expanded && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Cidades"
          className="absolute z-20 mt-1 max-h-56 w-full min-w-48 overflow-auto rounded-lg border border-zinc-200 bg-white py-1 text-sm font-normal text-zinc-900 shadow-lg"
          // Rolar ou tocar na lista não tira o foco do campo.
          onMouseDown={(e) => e.preventDefault()}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (limit < found.length && el.scrollTop + el.clientHeight > el.scrollHeight - 120) setLimit(limit + PAGE);
          }}
        >
          {shown.map((c, i) => (
            <li
              key={c.label}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer px-3 py-2 hover:bg-zinc-100 ${i === active ? 'bg-zinc-100' : ''}`}
              onClick={(e) => {
                e.preventDefault(); // dentro de <label>, o clique não volta para o campo
                pick(c);
              }}
            >
              {c.name} <span className="whitespace-nowrap text-zinc-500">- {c.uf}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
