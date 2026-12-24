'use client';

import { useLayoutEffect, useRef, type ComponentProps } from 'react';

/**
 * Tabela normal no computador e um cartão por linha no celular, sem rolar de lado.
 * O nome da coluna vai em cada valor (`data-label`), lido do próprio cabeçalho; o desenho está em `.card-table` no globals.css.
 * Valores em 2 ou 3 por linha conforme a quantidade; `cols` fixa.
 * `titleCol` = coluna que vira o título do cartão; as que vêm antes sem ser o título ficam ao lado dele quando `leadCol` aponta.
 */
export function CardTable({ titleCol = 0, leadCol, cols, className = '', children, ...props }: ComponentProps<'table'> & { titleCol?: number; leadCol?: number; cols?: 2 | 3 }) {
  const ref = useRef<HTMLTableElement>(null);
  // Sem lista de dependências: as linhas mudam com a tela. Só escreve o que mudou.
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table) return;
    const heads = [...(table.tHead?.rows[0]?.cells ?? [])].map((c) => c.textContent?.trim() ?? '');
    const first = table.querySelector('td, th');
    put(table, 'data-pad', first && /(^|\s)px-/.test(first.className) ? 'true' : null);
    const values = (table.tBodies[0]?.rows[0]?.cells.length ?? 0) - 1 - (leadCol === undefined ? 0 : 1);
    put(table, 'data-cols', String(cols ?? (heads.length && (values === 3 || values > 4) ? 3 : 2)));
    for (const section of [...table.tBodies, table.tFoot]) {
      for (const row of section?.rows ?? []) {
        let col = 0;
        for (const td of row.cells) {
          const at = col;
          col += td.colSpan;
          const blank = !td.childElementCount && !td.textContent?.trim();
          const kind = blank ? 'empty' : at === titleCol ? 'title' : at === leadCol ? 'lead' : td.colSpan > 1 ? 'full' : !heads[at] ? 'action' : null;
          put(td, 'data-cell', heads.length || at === titleCol || blank ? kind : null);
          put(td, 'data-label', !kind && heads[at] ? heads[at] : null);
        }
      }
    }
  });
  return (
    <table ref={ref} className={`card-table ${className}`} {...props}>
      {children}
    </table>
  );
}

function put(el: Element, name: string, value: string | null) {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
}
