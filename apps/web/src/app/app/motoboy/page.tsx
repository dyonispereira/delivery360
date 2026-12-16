'use client';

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
        <Link href="/app" className="text-sm text-[var(--brand)] underline">Voltar ao início</Link>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Painel Motoboy</h1>
        <Link href="/app/entregas?aba=motoboys" className="text-sm text-[var(--brand)] underline">Motoboys, mapa e gorjetas</Link>
      </div>
      <ErrorBox message={error} />
      {couriers ? <MotoboyPanel couriers={couriers} canManage={canManage} /> : !error && <Spinner />}
    </div>
  );
}
