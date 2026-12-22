'use client';

import { PageHeader } from '@/components/shell';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { MotoboyPanel, type PanelCourier } from '../entregas/motoboy-panel';
import { useCurrentTenant } from '../tenant-context';

/** Painel Motoboy em tela cheia (para deixar aberto no balcão de expedição). */
export default function PainelMotoboyPage() {
  const tenant = useCurrentTenant();
  const [couriers, setCouriers] = useState<PanelCourier[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canManage = tenant.role === null || tenant.role === 'OWNER' || tenant.role === 'MANAGER';
  useEffect(() => {
    api<PanelCourier[]>('/entregas/couriers', { tenant: true }).then(setCouriers).catch((e) => setError(e.message));
  }, []);

  if (!tenant.activeModules.includes('entregas')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo Entregas não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-zinc-900 underline underline-offset-4">Voltar ao início</Link>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <PageHeader title="Saída dos motoboys" note="Só pedidos de entrega. A retirada no balcão fica na tela de pedidos.">
        <Link href="/app/entregas?aba=motoboys" className="btn-ghost">Motoboys, mapa e gorjetas</Link>
      </PageHeader>
      <ErrorBox message={error} />
      {couriers ? <MotoboyPanel couriers={couriers} canManage={canManage} /> : !error && <Spinner />}
    </div>
  );
}
