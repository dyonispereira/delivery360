'use client';

import { PageHeader } from '@/components/shell';
import { useAba } from '@/lib/use-aba';
import { Cardapio } from './cardapio';
import { Clientes } from './clientes';
import { Comparar } from './comparar';
import { Estoque } from './estoque';
import { Resultado } from './resultado';
import { Resumo } from './resumo';

const TABS = [
  { key: 'resumo', title: 'Minhas lojas', view: Resumo },
  { key: 'comparar', title: 'Comparar as lojas', view: Comparar },
  { key: 'resultado', title: 'Resultado das lojas', view: Resultado },
  { key: 'cardapio', title: 'Copiar cardápio', view: Cardapio },
  { key: 'estoque', title: 'Estoque das lojas', view: Estoque },
  { key: 'clientes', title: 'Clientes das lojas', view: Clientes },
] as const;
const KEYS = TABS.map((t) => t.key);

/** Minhas lojas: o dono (ou gerente) de mais de uma loja vê e cuida de todas juntas, sem trocar de loja. */
export default function MyStoresPage() {
  const [tab] = useAba(KEYS, 'resumo');
  const { view: View, title } = TABS.find((t) => t.key === tab)!;

  return (
    <div className="space-y-3">
      <PageHeader title={title} />
      <View />
    </div>
  );
}
