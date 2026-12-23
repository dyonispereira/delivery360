'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { STAFF_ROLE_LABELS } from '@delivery360/shared';
import { Spinner } from '@/components/ui';
import { Shell, type ShellGroup, type ShellItem } from '@/components/shell';
import { useSession } from '@/lib/session-context';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace('/login');
    else if (!user.staffRole) router.replace('/app');
    else if (user.staffRole === 'SELLER') router.replace('/vendas');
  }, [user, loading, router]);

  if (loading || !user?.staffRole || user.staffRole === 'SELLER') return <Spinner />;

  const isSuper = user.staffRole === 'SUPER_ADMIN';
  const only = (items: ShellItem[]) => (isSuper ? items : []);
  const groups: ShellGroup[] = [
    { title: 'Carteira', items: [{ href: '/admin', label: 'Restaurantes', icon: 'store' }, { href: '/admin/trafego', label: 'Anúncios', icon: 'megaphone' }, ...only([{ href: '/admin/campanhas', label: 'Campanhas da rede', icon: 'tag' }])] },
    { title: 'Comercial', items: only([{ href: '/vendas', label: 'Portal do Vendedor', icon: 'orders' }, { href: '/admin/vendas', label: 'Vendas', icon: 'chart' }, { href: '/admin/vendedores', label: 'Vendedores', icon: 'users' }, { href: '/admin/planos', label: 'Planos', icon: 'ticket' }]) },
    { title: 'Dinheiro', items: only([{ href: '/admin/financeiro', label: 'Financeiro', icon: 'money' }, { href: '/admin/comissao', label: 'Comissão', icon: 'wallet' }]) },
    { title: 'Casa', items: only([{ href: '/admin/equipe', label: 'Equipe', icon: 'users' }, { href: '/admin/auditoria', label: 'Auditoria', icon: 'history' }]) },
  ];
  const isActive = (href: string) => (href === '/admin' ? pathname === '/admin' || pathname.startsWith('/admin/restaurantes') : pathname.startsWith(href));

  return (
    <Shell
      home="/admin"
      groups={groups}
      quick={['/admin', '/admin/vendas', '/admin/financeiro', '/admin/trafego']}
      active={isActive}
      user={user.name}
      role={STAFF_ROLE_LABELS[user.staffRole]}
      onLogout={logout}
      place={<p className="text-sm font-medium text-white">Equipe Restora360</p>}
    >
      <main className="px-3 py-3 md:px-5 md:py-4">{children}</main>
    </Shell>
  );
}
