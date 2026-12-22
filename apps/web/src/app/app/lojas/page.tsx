'use client';

import { useEffect, useState } from 'react';
import { Cardapio } from './cardapio';
import { Clientes } from './clientes';
import { Comparar } from './comparar';
import { Estoque } from './estoque';
import { Resultado } from './resultado';
import { Resumo } from './resumo';

const TABS = [
  { key: 'resumo', label: 'Resumo', view: Resumo },
  { key: 'comparar', label: 'Comparar', view: Comparar },
  { key: 'resultado', label: 'Resultado', view: Resultado },
  { key: 'cardapio', label: 'Copiar cardápio', view: Cardapio },
  { key: 'estoque', label: 'Estoque', view: Estoque },
  { key: 'clientes', label: 'Clientes', view: Clientes },
] as const;
type Tab = (typeof TABS)[number]['key'];

/** Minhas lojas: o dono (ou gerente) de mais de uma loja vê e cuida de todas juntas, sem trocar de loja. */
export default function MyStoresPage() {
  const [tab, setTab] = useState<Tab>('resumo');

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('aba');
    const found = TABS.find((x) => x.key === t);
    if (found) setTab(found.key);
  }, []);
  const go = (t: Tab) => {
    setTab(t);
    window.history.replaceState(null, '', `?aba=${t}`);
  };
  const View = TABS.find((t) => t.key === tab)!.view;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Minhas lojas</h1>
        <nav className="flex flex-wrap gap-1 rounded-lg bg-zinc-100 p-1">
          {TABS.map((t) => (
            <button key={t.key} onClick={() => go(t.key)} aria-current={tab === t.key ? 'page' : undefined} className={`rounded-md px-3 py-1.5 text-sm ${tab === t.key ? 'bg-white font-medium shadow-sm' : 'text-zinc-600'}`}>
              {t.label}
            </button>
          ))}
        </nav>
      </div>
      <View />
    </div>
  );
}
