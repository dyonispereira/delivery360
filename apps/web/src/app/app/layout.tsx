'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { TENANT_ROLE_LABELS } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { Wordmark, type IconName } from '@/components/icons';
import { Shell, type ShellGroup, type ShellItem } from '@/components/shell';
import { api, session } from '@/lib/api';
import { setStoreTz } from '@/lib/timezone';
import { useSession } from '@/lib/session-context';
import { CurrentTenant, TenantCtx } from './tenant-context';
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

  // Garçom que abrir outra tela volta para o salão.
  useEffect(() => {
    if (tenant?.role === 'WAITER' && !pathname.startsWith('/app/salao')) router.replace('/app/salao');
  }, [tenant, pathname, router]);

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
  if (tenant.role === 'WAITER' && !pathname.startsWith('/app/salao')) return <Spinner />;

  const ICONS: Record<string, IconName> = {
    '/app': 'home',
    '/app/pedidos': 'orders',
    '/app/cozinha': 'kitchen',
    '/app/salao': 'table',
    '/app/pdv': 'register',
    '/app/fidelidade': 'star',
    '/app/clientes': 'users',
    '/app/gestao': 'wallet',
    '/app/cardapio': 'menu',
    '/app/entregas': 'map',
    '/app/motoboy': 'bike',
    '/app/trafego': 'megaphone',
    '/app/faturas': 'orders',
    '/app/lojas': 'store',
    '/dono/app': 'phone',
  };
  const ownerOrManager = !tenant.role || tenant.role === 'OWNER' || tenant.role === 'MANAGER';
  // Garçom: só o salão (mesas, prontos para servir e conta da mesa).
  const waiter = tenant.role === 'WAITER';
  // Dono ou gerente de mais de uma loja: painel com todas juntas.
  const manyStores = user.tenants.filter((t) => t.role === 'OWNER' || t.role === 'MANAGER').length > 1;
  const has = (m: (typeof tenant.activeModules)[number]) => tenant.activeModules.includes(m);
  const item = (href: string, label: string): ShellItem => ({ href, label, icon: ICONS[href] ?? 'spark' });
  // O menu segue o dia da loja: o que está acontecendo, onde se vende, quem compra e quanto sobra.
  const groups: ShellGroup[] = waiter
    ? [{ items: [item('/app/salao', 'Salão')] }]
    : [
        { items: [item('/app', 'Início'), ...(manyStores ? [item('/app/lojas', 'Minhas lojas')] : [])] },
        {
          title: 'Acontecendo agora',
          items: [
            ...(has('cardapio') ? [item('/app/pedidos', 'Pedidos'), item('/app/cozinha', 'Cozinha')] : []),
            ...(has('entregas') ? [item('/app/motoboy', 'Saída dos motoboys')] : []),
          ],
        },
        {
          title: 'Vender',
          items: [
            ...(has('pdv') ? [item('/app/pdv', 'Balcão')] : []),
            ...(has('salao') ? [item('/app/salao', 'Salão')] : []),
            ...(has('cardapio') ? [item('/app/cardapio', 'Cardápio e loja')] : []),
            ...(has('entregas') ? [item('/app/entregas', 'Motoboys e mapa')] : []),
          ],
        },
        {
          title: 'Trazer de volta',
          items: [
            ...(has('cardapio') && ownerOrManager ? [item('/app/clientes', 'Clientes')] : []),
            ...(has('cardapio') ? [item('/app/fidelidade', 'Fidelidade')] : []),
            ...(has('trafego') ? [item('/app/trafego', 'Anúncios')] : []),
          ],
        },
        {
          title: 'Dinheiro',
          items: [
            // Financeiro (Gestão) é só do dono e do gerente.
            ...(has('gestao') && tenant.role !== 'STAFF' ? [item('/app/gestao', 'Gestão')] : []),
            ...(ownerOrManager ? [item('/app/faturas', 'Faturas Restora360')] : []),
            ...(ownerOrManager && tenant.role ? [item('/dono/app', 'App do dono')] : []),
          ],
        },
      ];

  return (
    <TenantCtx.Provider value={tenant}>
      <Shell
        home="/app"
        groups={groups}
        shortcuts={
          waiter
            ? []
            : [
                ...(has('pdv') ? [{ href: '/app/pdv?aba=telefone', label: 'Pedido por telefone', icon: 'chat' as const }, { href: '/app/pdv?aba=caixa', label: 'Caixa', icon: 'money' as const }] : []),
                ...(has('cardapio') ? [item('/app/cozinha', 'Cozinha')] : []),
                ...(has('entregas') ? [item('/app/motoboy', 'Saída dos motoboys')] : []),
                ...(has('cardapio') ? [item('/app/cardapio', 'Cardápio e loja')] : []),
                ...(has('cardapio') && ownerOrManager ? [item('/app/clientes', 'Clientes')] : []),
                ...(has('gestao') && tenant.role !== 'STAFF' ? [{ href: '/app/gestao?aba=pagar', label: 'Contas a pagar', icon: 'orders' as const }] : []),
                ...(has('entregas') ? [item('/app/entregas', 'Mapa')] : []),
              ]
        }
        quick={waiter ? ['/app/salao'] : ['/app', '/app/pedidos', '/app/pdv', '/app/salao', '/app/gestao']}
        active={(href) => (href === '/app' ? pathname === '/app' : pathname.startsWith(href))}
        user={user.name}
        role={tenant.role ? TENANT_ROLE_LABELS[tenant.role] : 'Equipe Restora360'}
        onLogout={logout}
        place={
          user.tenants.length > 1 ? (
            <select
              aria-label="Trocar de loja"
              className="min-h-10 w-full rounded-xl border border-white/15 bg-white/8 px-2.5 md:min-h-9 text-sm font-medium text-white [&>option]:text-zinc-900"
              value={tenant.id}
              onChange={(e) => switchTenant(e.target.value)}
            >
              {user.tenants.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          ) : (
            <p className="truncate text-sm font-medium text-white">{tenant.name}</p>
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
