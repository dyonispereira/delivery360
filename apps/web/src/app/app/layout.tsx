'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { isStoreBoss, LIMITED_ROLE_SCREENS, roleRedirect, TENANT_ROLE_LABELS } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { Wordmark } from '@/components/icons';
import { Shell } from '@/components/shell';
import { api, session } from '@/lib/api';
import { setStoreTz } from '@/lib/timezone';
import { useSession } from '@/lib/session-context';
import { CurrentTenant, TenantCtx } from './tenant-context';
import { restaurantMenu } from './menu';
import { OverdueBanner } from './faturas/overdue-banner';
import { FreePlanBanner } from './faturas/plano-gratis';

/** Sistema do restaurante: o menu é montado só com os módulos ativos do restaurante. */
export default function RestaurantLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [tenant, setTenant] = useState<CurrentTenant | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Venda fechada pelo portal de vendas, ainda em implantação: mostra o aviso em vez do sistema. */
  const [onboarding, setOnboarding] = useState<string | null>(null);

  const loadTenant = useCallback(async (tenantId: string) => {
    setError(null);
    try {
      const t = await api<CurrentTenant>('/tenant/context', { tenant: tenantId });
      // Antes de mostrar as telas: as horas do painel saem no fuso da loja.
      setStoreTz(t.timezone);
      setTenant(t);
    } catch (err) {
      setTenant(null);
      setError(err instanceof Error ? err.message : 'Erro ao carregar o restaurante.');
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/login');
      return;
    }
    const stored = session.getTenantId();
    const tenantId = stored ?? user.tenants[0]?.id;
    if (!tenantId) {
      if (user.staffRole) router.replace('/admin');
      else setError('Seu usuário ainda não está vinculado a nenhum restaurante.');
      return;
    }
    session.setTenantId(tenantId);
    if (!user.staffRole && user.tenants.find((t) => t.id === tenantId)?.status === 'ONBOARDING') {
      setOnboarding(user.tenants.find((t) => t.id === tenantId)?.name ?? '');
      return;
    }
    void loadTenant(tenantId);
  }, [user, loading, router, loadTenant]);

  // Garçom, cozinha e caixa que abrirem uma tela fora do cargo voltam para a deles.
  const elsewhere = tenant ? roleRedirect(tenant.role, pathname, tenant.activeModules) : null;
  useEffect(() => {
    if (elsewhere) router.replace(elsewhere);
  }, [elsewhere, router]);

  function switchTenant(id: string) {
    session.setTenantId(id);
    void loadTenant(id);
    router.push('/app');
  }

  if (loading) return <Spinner />;
  if (onboarding !== null)
    return (
      <div className="mx-auto max-w-md space-y-4 p-6 pt-16 text-center">
        <div className="flex justify-center"><Wordmark /></div>
        <div className="card space-y-2">
          <h1 className="text-xl font-semibold">Bem-vindo{onboarding ? `, ${onboarding}` : ''}!</h1>
          <p className="text-sm text-zinc-600">Contrato fechado. Nossa equipe está configurando o seu sistema (aguardando implantação).</p>
          <p className="text-sm text-zinc-600">Avisamos pelo WhatsApp assim que estiver liberado. Aí é só entrar de novo com este e-mail e senha.</p>
        </div>
        <button className="btn-ghost" onClick={logout}>Sair</button>
      </div>
    );
  if (error)
    return (
      <div className="mx-auto max-w-md space-y-3 p-6">
        <ErrorBox message={error} />
        <button className="btn-ghost" onClick={user?.staffRole ? () => router.push('/admin') : logout}>
          {user?.staffRole ? 'Voltar ao admin' : 'Sair'}
        </button>
      </div>
    );
  if (!tenant || !user) return <Spinner />;
  if (elsewhere) return <Spinner />;

  const ownerOrManager = isStoreBoss(tenant.role);
  // Garçom, cozinha e caixa: só as telas do cargo.
  const limited = tenant.role ? LIMITED_ROLE_SCREENS[tenant.role] : undefined;
  // Dono ou gerente de mais de uma loja: painel com todas juntas.
  const manyStores = user.tenants.filter((t) => t.role === 'OWNER' || t.role === 'MANAGER').length > 1;
  const has = (m: (typeof tenant.activeModules)[number]) => tenant.activeModules.includes(m);
  const groups = restaurantMenu(tenant, manyStores);

  return (
    <TenantCtx.Provider value={tenant}>
      <Shell
        home="/app"
        groups={groups}
        shortcuts={
          limited
            ? []
            : [
                ...(has('pdv') ? [{ href: '/app/pdv?aba=telefone', label: 'Pedido por telefone', icon: 'chat' as const }, { href: '/app/pdv?aba=caixa', label: 'Caixa', icon: 'money' as const }] : []),
                ...(has('cardapio') ? [{ href: '/app/cozinha', label: 'Cozinha', icon: 'kitchen' as const }] : []),
                ...(has('entregas') ? [{ href: '/app/motoboy', label: 'Saída dos motoboys', icon: 'bike' as const }] : []),
                ...(has('cardapio') ? [{ href: '/app/cardapio', label: 'Produtos', icon: 'menu' as const }] : []),
                ...(has('cardapio') && ownerOrManager ? [{ href: '/app/clientes', label: 'Clientes', icon: 'users' as const }] : []),
                ...(has('gestao') && ownerOrManager ? [{ href: '/app/gestao?aba=pagar', label: 'Contas a pagar', icon: 'orders' as const }] : []),
                ...(has('entregas') ? [{ href: '/app/entregas', label: 'Mapa', icon: 'map' as const }] : []),
              ]
        }
        quick={limited ? limited.map((s) => s.href) : ['/app', '/app/pedidos', '/app/pdv', '/app/salao', '/app/gestao']}
        links={ownerOrManager && tenant.role ? [{ href: '/dono/app', label: 'App do dono' }] : []}
        user={user.name}
        role={tenant.role ? TENANT_ROLE_LABELS[tenant.role] : 'Equipe Restora360'}
        onLogout={logout}
        place={
          user.tenants.length > 1 ? (
            <select
              aria-label="Trocar de loja"
              className="min-h-10 w-full rounded-xl border border-[var(--menu-line)] bg-[var(--menu-block)] px-2.5 md:min-h-9 text-sm font-medium text-[var(--menu-strong)] [&>option]:text-zinc-900"
              value={tenant.id}
              onChange={(e) => switchTenant(e.target.value)}
            >
              {user.tenants.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          ) : (
            <p className="truncate text-sm font-medium text-[var(--menu-strong)]">{tenant.name}</p>
          )
        }
      >
          {user.staffRole && (
            <div className="flex flex-wrap items-center gap-2 bg-amber-100 px-4 py-2 text-sm text-amber-900">
              Você está dentro de <strong>{tenant.name}</strong> como equipe. Suas alterações ficam registradas na auditoria.
              <Link href="/admin" className="ml-auto font-semibold underline">Voltar ao admin</Link>
            </div>
          )}
          <main className="px-3 py-3 md:px-5 md:py-4">
            {ownerOrManager && <FreePlanBanner tenantId={tenant.id} />}
            {ownerOrManager && <OverdueBanner tenantId={tenant.id} />}
            {children}
          </main>
      </Shell>
    </TenantCtx.Provider>
  );
}
