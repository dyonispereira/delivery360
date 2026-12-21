'use client';

import { useEffect, useState } from 'react';
import { monthOf } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { MonthPicker, SellerPerformanceView, type Performance } from '@/components/seller-performance';
import { api } from '@/lib/api';
import type { Route } from './tipos';

/** Meu desempenho: metas, funil, faturamento e comissão do próprio vendedor (a API só devolve os dados de quem está logado). */
export function DesempenhoTab({ route, go }: { route: Route; go: (r: Route) => void }) {
  const month = route.mes ?? monthOf(new Date());
  const [data, setData] = useState<Performance | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    api<Performance>(`/sales/performance?month=${month}`)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'Erro ao carregar.'));
    return () => {
      alive = false;
    };
  }, [month]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Meu desempenho</h1>
        <MonthPicker month={month} onChange={(m) => go({ aba: 'desempenho', mes: m })} />
      </div>
      <ErrorBox message={error} />
      {!data && !error ? <Spinner /> : data && <SellerPerformanceView data={data} />}
    </div>
  );
}
