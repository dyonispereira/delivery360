'use client';

import Link from 'next/link';
import { ErrorBox } from '@/components/ui';
import { TrafficReportView } from '@/components/traffic-report';
import { useCurrentTenant } from '../tenant-context';

/** Marketing (tráfego pago): o dono vê o resultado das campanhas que a equipe Restora360 roda. */
export default function TrafegoPage() {
  const tenant = useCurrentTenant();
  if (!tenant.activeModules.includes('trafego'))
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo Tráfego não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-zinc-900 underline underline-offset-4">Voltar ao início</Link>
      </div>
    );
  if (tenant.role === 'STAFF' || tenant.role === 'WAITER') return <ErrorBox message="O resultado das campanhas é visto só pelo dono e pelo gerente." />;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Resultado das campanhas</h1>
        <p className="text-sm text-zinc-600">Quanto foi investido nos anúncios e quanto voltou em pedidos de verdade.</p>
      </div>
      <TrafficReportView key={tenant.id} path="/trafego" tenant />
    </div>
  );
}
