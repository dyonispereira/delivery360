'use client';

import { PageHeader, SectionNav } from '@/components/shell';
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

type Aba = 'menu' | 'preparos' | 'estoque' | 'loja' | 'cupons' | 'bairros' | 'canais' | 'marketing' | 'producao';
const GROUPS: { title: string; items: { id: Aba; label: string; manager?: boolean }[] }[] = [
  {
    title: 'O que você vende',
    items: [
      { id: 'menu', label: 'Cardápio' },
      { id: 'cupons', label: 'Cupons' },
    ],
  },
  {
    title: 'Cozinha',
    items: [
      { id: 'preparos', label: 'Preparos', manager: true },
      { id: 'estoque', label: 'Estoque', manager: true },
      { id: 'producao', label: 'Produção e impressão', manager: true },
    ],
  },
  {
    title: 'Sua loja',
    items: [
      { id: 'loja', label: 'Loja online' },
      { id: 'bairros', label: 'Taxa de entrega' },
    ],
  },
  {
    title: 'Fora da loja',
    items: [
      { id: 'canais', label: 'Canais de venda', manager: true },
      { id: 'marketing', label: 'WhatsApp marketing', manager: true },
    ],
  },
];
const TABS = GROUPS.flatMap((g) => g.items);

export default function CardapioPage() {
  const tenant = useCurrentTenant();
  // ?aba=canais abre direto numa aba (ex.: o link "Usar a minha taxa" da Home).
  const [tab, setTab] = useState<Aba>('menu');
  useEffect(() => {
    const aba = new URLSearchParams(window.location.search).get('aba');
    const found = TABS.find((t) => t.id === aba);
    if (found) setTab(found.id);
  }, []);

  if (!tenant.activeModules.includes('cardapio')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo Cardápio e pedidos não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-zinc-900 underline underline-offset-4">Voltar ao início</Link>
      </div>
    );
  }

  const canEdit = tenant.role === null || tenant.role === 'OWNER' || tenant.role === 'MANAGER';

  return (
    <div className="space-y-5">
      <PageHeader title="Cardápio e loja" />
      <SectionNav groups={GROUPS.map((g) => ({ ...g, items: g.items.filter((t) => !t.manager || canEdit) }))} value={tab} onChange={setTab} label="Seções do cardápio e da loja">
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
      </SectionNav>
    </div>
  );
}
