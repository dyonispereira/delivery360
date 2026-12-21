'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ErrorBox } from '@/components/ui';
import { useCurrentTenant } from '../tenant-context';
import { MenuEditor } from './menu-editor';
import { PrepsEditor } from './preps-editor';
import { EstoquePanel } from './estoque-panel';
import { StoreSettings } from './store-settings';
import { ZonesEditor } from './zones-editor';
import { MarketingPanel } from './marketing-panel';
import { TrackingSettings } from './tracking-settings';
import { DistanceSettings } from './distance-settings';
import { ChannelsEditor } from './channels';
import { CampaignsPanel } from './campaigns-panel';
import { PaymentAccount } from './payment-account';
import { WhatsappAccount } from './whatsapp-account';
import { OrderBotCard } from './order-bot-card';
import { CouponsEditor } from './coupons-editor';
import { SchedulingSettings } from './scheduling-settings';
import { ProductionSettings } from './production-settings';

const TABS = [
  { id: 'menu', label: 'Cardápio' },
  { id: 'preparos', label: 'Preparos' },
  { id: 'estoque', label: 'Estoque' },
  { id: 'loja', label: 'Loja online' },
  { id: 'cupons', label: 'Cupons' },
  { id: 'bairros', label: 'Taxa de entrega' },
  { id: 'canais', label: 'Canais de venda' },
  { id: 'marketing', label: 'WhatsApp marketing' },
  { id: 'producao', label: 'Produção e impressão' },
] as const;

export default function CardapioPage() {
  const tenant = useCurrentTenant();
  // ?aba=canais abre direto numa aba (ex.: o link "Usar a minha taxa" da Home).
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('menu');
  useEffect(() => {
    const aba = new URLSearchParams(window.location.search).get('aba');
    const found = TABS.find((t) => t.id === aba);
    if (found) setTab(found.id);
  }, []);

  if (!tenant.activeModules.includes('cardapio')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo Cardápio e pedidos não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-[var(--brand)] underline">Voltar ao início</Link>
      </div>
    );
  }

  const canEdit = tenant.role === null || tenant.role === 'OWNER' || tenant.role === 'MANAGER';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Cardápio e loja</h1>
        <div className="flex gap-1 overflow-x-auto rounded-lg bg-zinc-100 p-1">
          {TABS.filter((t) => !['canais', 'marketing', 'preparos', 'estoque', 'producao'].includes(t.id) || canEdit).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm ${tab === t.id ? 'bg-white font-medium shadow-sm' : 'text-zinc-600'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {tab === 'menu' && <MenuEditor canEdit={canEdit} />}
      {tab === 'preparos' && canEdit && <PrepsEditor />}
      {tab === 'estoque' && canEdit && <EstoquePanel />}
      {tab === 'producao' && canEdit && <ProductionSettings />}
      {tab === 'loja' && (
        <div className="space-y-4">
          <StoreSettings canEdit={canEdit} />
          <SchedulingSettings canEdit={canEdit} />
          <TrackingSettings canEdit={canEdit} />
          {canEdit && <PaymentAccount canConnect={tenant.role === null || tenant.role === 'OWNER'} />}
          {canEdit && <WhatsappAccount canDisconnect={tenant.role === null || tenant.role === 'OWNER'} />}
          {canEdit && <OrderBotCard />}
        </div>
      )}
      {tab === 'cupons' && (
        <div className="space-y-4">
          <CouponsEditor canEdit={canEdit} platform={tenant.role === null} />
          <CampaignsPanel canEdit={canEdit} />
        </div>
      )}
      {tab === 'bairros' && (
        <div className="space-y-4">
          <DistanceSettings canEdit={canEdit} />
          <ZonesEditor canEdit={canEdit} />
        </div>
      )}
      {tab === 'canais' && canEdit && <ChannelsEditor />}
      {tab === 'marketing' && canEdit && <MarketingPanel />}
    </div>
  );
}
