'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { STAFF_ROLE_LABELS, type AccountSecurity } from '@delivery360/shared';
import { Spinner } from '@/components/ui';
import { Shell, type ShellGroup, type ShellItem } from '@/components/shell';
import { api } from '@/lib/api';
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
    { items: [{ href: '/admin', label: 'Restaurantes', icon: 'store' }, { href: '/admin/trafego', label: 'Anúncios', icon: 'megaphone' }, ...only([{ href: '/admin/campanhas', label: 'Campanhas da rede', icon: 'tag' }])] },
    { items: only([{ href: '/vendas', label: 'Portal do Vendedor', icon: 'orders' }, { href: '/admin/vendas', label: 'Vendas', icon: 'chart' }, { href: '/admin/vendedores', label: 'Vendedores', icon: 'users' }, { href: '/admin/planos', label: 'Planos', icon: 'ticket' }]) },
    { items: only([{ href: '/admin/financeiro', label: 'Financeiro', icon: 'money' }, { href: '/admin/comissao', label: 'Comissão', icon: 'wallet' }]) },
    { items: only([{ href: '/admin/equipe', label: 'Equipe', icon: 'users' }, { href: '/admin/auditoria', label: 'Auditoria', icon: 'history' }]) },
  ];

  return (
    <Shell
      home="/admin"
      groups={groups}
      quick={['/admin', '/admin/vendas', '/admin/financeiro', '/admin/trafego']}
      user={user.name}
      role={STAFF_ROLE_LABELS[user.staffRole]}
      onLogout={logout}
      place={<p className="text-sm font-medium text-[var(--menu-strong)]">Equipe Restora360</p>}
    >
      <main className="space-y-3 px-3 py-3 md:px-5 md:py-4">
        {isSuper && <TwoFactorWarning />}
        {children}
      </main>
    </Shell>
  );
}

/** Super admin sem 2 fatores: quem descobrir a senha manda em todas as lojas. O aviso só some quando liga. */
function TwoFactorWarning() {
  const [off, setOff] = useState(false);
  useEffect(() => {
    api<AccountSecurity>('/auth/security').then((s) => setOff(!s.twoFactor.enabled)).catch(() => undefined);
  }, []);
  if (!off) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="min-w-0 flex-1 basis-64"><strong>Proteja o seu acesso.</strong> A sua conta manda em todos os restaurantes e hoje entra só com a senha. Ligue os 2 fatores.</p>
      <Link className="btn-primary" href="/conta">Ligar os 2 fatores</Link>
    </div>
  );
}
