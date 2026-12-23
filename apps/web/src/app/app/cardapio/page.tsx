'use client';

import { PageHeader } from '@/components/shell';
import { useAba } from '@/lib/use-aba';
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
/** Título de cada parte. O menu (../menu.ts) é quem mostra e leva até elas. */
const TITLES: Record<Aba, string> = {
  menu: 'Cardápio',
  cupons: 'Cupons',
  preparos: 'Preparos',
  estoque: 'Estoque',
  producao: 'Produção e impressão',
  loja: 'Loja online',
  bairros: 'Taxa de entrega',
  canais: 'iFood e outros apps',
  marketing: 'WhatsApp marketing',
};
const TABS = Object.keys(TITLES) as Aba[];
/** Funcionário: sem as partes do dono e do gerente (pelo endereço direto, cai nos produtos). */
const STAFF_TABS: Aba[] = ['menu', 'cupons', 'loja', 'bairros'];

export default function CardapioPage() {
  const tenant = useCurrentTenant();
  const canEdit = tenant.role === null || tenant.role === 'OWNER' || tenant.role === 'MANAGER';
  const [tab] = useAba(canEdit ? TABS : STAFF_TABS, 'menu');

  if (!tenant.activeModules.includes('cardapio')) {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message={`O módulo Cardápio e pedidos não está contratado para ${tenant.name}.`} />
        <Link href="/app" className="text-sm text-zinc-900 underline underline-offset-4">Voltar ao início</Link>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader title={TITLES[tab]} />
      <div key={tab} className="enter min-w-0">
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
    </div>
  );
}
