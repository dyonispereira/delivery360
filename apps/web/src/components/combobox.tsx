'use client';

import { useId, useState } from 'react';

const plain = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/**
 * Campo de lista com busca: filtra enquanto digita. Se o texto não existe na lista,
 * mostra "+ Inserir ..." para colocar o novo valor (ele passa a aparecer na lista depois de salvar).
 */
export function Combobox({
  id,
  value,
  onChange,
  options,
  placeholder,
  required,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder?: string;
  required?: boolean;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [added, setAdded] = useState<string[]>([]);
  const all = [...options, ...added.filter((a) => !options.some((o) => plain(o) === plain(a)))];
  const q = plain(value);
  const shown = q ? all.filter((o) => plain(o).includes(q)) : all;
  const exists = all.some((o) => plain(o) === q);
  const canInsert = q.length > 0 && !exists;
  const total = shown.length + (canInsert ? 1 : 0);

  function pick(i: number) {
    if (i < shown.length) onChange(shown[i]);
    else if (canInsert) {
      const v = value.trim();
      setAdded([...added, v]);
      onChange(v);
    }
    setOpen(false);
  }

  return (
    <div className="relative">
      <input
        id={id}
        className="input"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        required={required}
        placeholder={placeholder}
        value={value}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          onChange(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(a + 1, total - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && open && total > 0) {
            e.preventDefault();
            pick(active);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && total > 0 && (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-zinc-200 bg-white py-1 text-sm shadow-lg">
          {shown.map((o, i) => (
            <li
              key={o}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer px-3 py-1.5 ${i === active ? 'bg-zinc-100' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(i);
              }}
            >
              {o}
            </li>
          ))}
          {canInsert && (
            <li
              role="option"
              aria-selected={active === shown.length}
              className={`cursor-pointer border-t border-zinc-100 px-3 py-1.5 font-medium text-[var(--brand)] ${active === shown.length ? 'bg-zinc-100' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(shown.length);
              }}
            >
              + Inserir “{value.trim()}” na lista
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
