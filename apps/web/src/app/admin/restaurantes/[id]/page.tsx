'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  formatBRL,
  MODULES,
  TENANT_ROLES,
  TENANT_ROLE_LABELS,
  type PlanSummary,
  type TenantModuleState,
  type TenantRole,
  type TenantSummary,
} from '@delivery360/shared';
import { Badge, ErrorBox, STATUS_LABEL, STATUS_TONE, Spinner, Toggle } from '@/components/ui';
import { api, session } from '@/lib/api';
import { useSession } from '@/lib/session-context';
import { CouponsEditor } from '@/app/app/cardapio/coupons-editor';
import { SegmentField } from '@/components/segment-field';
import { UserStoresEditor } from './user-stores-editor';
import { PaymentAccount } from '@/app/app/cardapio/payment-account';

interface TenantDetail extends TenantSummary {
  phone: string | null;
  email: string | null;
  modules: TenantModuleState[];
  store: { slug: string } | null;
  users: { id: string; name: string; email: string; active: boolean; role: TenantRole }[];
  accountManagers: { id: string; name: string; email: string }[];
}

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('pt-BR') : null);

export default function TenantDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useSession();
  const router = useRouter();
  const isSuper = user?.staffRole === 'SUPER_ADMIN';
  const [tenant, setTenant] = useState<TenantDetail | null>(null);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [segment, setSegment] = useState<string | null>(null);
  const [linkingUserId, setLinkingUserId] = useState<string | null>(null);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTenant(await api<TenantDetail>(`/admin/tenants/${id}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar.');
    }
  }, [id]);

  useEffect(() => {
    void load();
    api<PlanSummary[]>('/admin/plans').then(setPlans).catch(() => setPlans([]));
  }, [load]);

  async function run(fn: () => Promise<TenantDetail>) {
    setBusy(true);
    setError(null);
    try {
      setTenant(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setBusy(false);
    }
  }

  const toggleModule = (m: TenantModuleState, active: boolean) =>
    run(() => api(`/admin/tenants/${id}/modules/${m.code}`, { method: 'PUT', body: { active } }));
  const setPlan = (planId: string) => run(() => api(`/admin/tenants/${id}/plan`, { method: 'PUT', body: { planId } }));
  const setStatus = (status: string) => run(() => api(`/admin/tenants/${id}`, { method: 'PATCH', body: { status } }));
  const removeUser = (userId: string) => {
    if (!window.confirm('Remover o acesso deste usuário ao restaurante?')) return;
    void run(() => api(`/admin/tenants/${id}/users/${userId}`, { method: 'DELETE' }));
  };

  function enterAsClient() {
    session.setTenantId(id);
    router.push('/app');
  }

  if (!tenant) return error ? <ErrorBox message={error} /> : <Spinner />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/admin" className="text-sm text-zinc-500 hover:text-zinc-800">← Restaurantes</Link>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-xl font-semibold">{tenant.name}</h1>
          <p className="text-sm text-zinc-500">
            {[tenant.segment, tenant.legalName, tenant.cnpj && `CNPJ ${tenant.cnpj}`, tenant.phone, tenant.email].filter(Boolean).join(' · ') || 'Sem dados cadastrais'}
          </p>
          {segment === null ? (
            <button className="text-sm underline" onClick={() => setSegment(tenant.segment ?? '')}>{tenant.segment ? 'Trocar ramo' : 'Informar ramo'}</button>
          ) : (
            <div className="mt-2 flex flex-wrap items-start gap-2">
              <div className="w-72"><SegmentField id="ramo" value={segment} onChange={setSegment} /></div>
              <button className="btn-primary" disabled={busy} onClick={() => run(async () => {
                const saved = await api<TenantDetail>(`/admin/tenants/${id}`, { method: 'PATCH', body: { segment } });
                setSegment(null);
                return saved;
              })}>{busy ? 'Salvando...' : 'Salvar ramo'}</button>
              <button className="btn-ghost" disabled={busy} onClick={() => setSegment(null)}>Cancelar</button>
            </div>
          )}
        </div>
        <Badge tone={STATUS_TONE[tenant.status]}>{STATUS_LABEL[tenant.status]}</Badge>
        <div className="ml-auto flex flex-wrap gap-2">
          {tenant.store && (
            <Link className="btn-ghost" href={`/loja/${encodeURIComponent(tenant.store.slug)}`} target="_blank" rel="noopener noreferrer">
              Abrir loja pública
            </Link>
          )}
          <button className="btn-primary" onClick={enterAsClient}>Inspecionar painel do restaurante</button>
        </div>
      </div>

      <ErrorBox message={error} />

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="card space-y-4">
          <div>
            <h2 className="font-semibold">Plano e módulos</h2>
            <p className="text-sm text-zinc-500">
              Trocar o plano liga os módulos dele e desliga os demais. Desligar um módulo não apaga dados.
            </p>
          </div>
          <div>
            <label className="label">Plano</label>
            <select className="input" value={tenant.plan?.id ?? ''} disabled={!isSuper || busy} onChange={(e) => e.target.value && setPlan(e.target.value)}>
              <option value="" disabled>Sem plano</option>
              {plans
                .filter((p) => p.active || p.id === tenant.plan?.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.monthlyCents ? `${formatBRL(p.monthlyCents)}/mês` : 'sem mensalidade'}
                  </option>
                ))}
            </select>
          </div>
          <ul className="divide-y divide-zinc-100">
            {tenant.modules.map((m) => (
              <li key={m.code} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{m.name}</div>
                  <div className="text-xs text-zinc-500">{MODULES[m.code].description}</div>
                  {m.endsAt && <div className="text-xs text-amber-700">Termina em {fmtDate(m.endsAt)}</div>}
                </div>
                <Toggle checked={m.active} disabled={!isSuper || busy} onChange={(v) => toggleModule(m, v)} />
              </li>
            ))}
          </ul>
          {!isSuper && <p className="text-xs text-zinc-500">Só o super admin altera plano e módulos.</p>}
        </section>

        <section className="card space-y-4">
          <div>
            <h2 className="font-semibold">Usuários do restaurante</h2>
            <p className="text-sm text-zinc-500">Quem acessa o sistema deste restaurante.</p>
          </div>
          {tenant.users.length === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum usuário ainda. Cadastre o dono abaixo.</p>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {tenant.users.map((u) => (
                <li key={u.id} className="py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{u.name}</div>
                      <div className="truncate text-xs text-zinc-500">{u.email}</div>
                    </div>
                    <Badge>{TENANT_ROLE_LABELS[u.role]}</Badge>
                    {isSuper && editingUserId !== u.id && (
                      <button className="text-xs font-medium hover:underline" disabled={busy || linkingUserId === u.id} onClick={() => setEditingUserId(u.id)}>
                        Editar
                      </button>
                    )}
                    {isSuper && u.active && (
                      <button
                        type="button"
                        className="text-xs font-medium hover:underline"
                        disabled={busy || editingUserId === u.id}
                        aria-expanded={linkingUserId === u.id}
                        onClick={() => setLinkingUserId(linkingUserId === u.id ? null : u.id)}
                      >
                        {linkingUserId === u.id ? 'Fechar vínculos' : 'Vincular lojas'}
                      </button>
                    )}
                    <button className="text-xs text-red-600 hover:underline" disabled={busy || editingUserId === u.id || linkingUserId === u.id} onClick={() => removeUser(u.id)}>Remover</button>
                  </div>
                  {isSuper && linkingUserId === u.id && <UserStoresEditor tenantId={id} userId={u.id} />}
                  {isSuper && editingUserId === u.id && (
                    <EditUserForm tenantId={id} user={u} onClose={() => setEditingUserId(null)} onDone={(updated) => {
                      setTenant(updated);
                      setEditingUserId(null);
                    }} />
                  )}
                </li>
              ))}
            </ul>
          )}
          <AddUserForm tenantId={id} onDone={setTenant} />
        </section>

        {isSuper && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Status do restaurante</h2>
            <p className="text-sm text-zinc-500">Suspenso ou cancelado: os usuários do restaurante perdem o acesso; a equipe continua entrando.</p>
            <div className="flex flex-wrap gap-2">
              {(['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CANCELLED'] as const).map((s) => (
                <button key={s} className={tenant.status === s ? 'btn-primary' : 'btn-ghost'} disabled={busy || tenant.status === s} onClick={() => setStatus(s)}>
                  {STATUS_LABEL[s]}
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="card space-y-2">
          <h2 className="font-semibold">Gestores de conta</h2>
          {tenant.accountManagers.length === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum gestor na carteira deste restaurante.</p>
          ) : (
            <ul className="text-sm">
              {tenant.accountManagers.map((a) => (
                <li key={a.id}>{a.name} <span className="text-zinc-500">({a.email})</span></li>
              ))}
            </ul>
          )}
          {isSuper && <AccountManagersEditor tenantId={id} current={tenant.accountManagers.map((a) => a.id)} onDone={setTenant} />}
        </section>
      </div>

      {tenant.modules.some((m) => m.code === 'cardapio' && m.active) && (
        <section id="asaas" className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold">Conta de pagamento do restaurante</h2>
            <p className="text-sm text-zinc-500">
              A nossa equipe conecta aqui a conta Asaas ou Mercado Pago do restaurante e entrega a loja pronta para receber Pix e cartão. A comissão da Restora360 sai
              pelo split, com a taxa de Admin → Comissão.
            </p>
          </div>
          <PaymentAccount canConnect team tenantId={id} />
        </section>
      )}

      {tenant.modules.some((m) => m.code === 'cardapio' && m.active) && (
        <section id="cupons" className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold">Impulso Restora360 e cupons</h2>
            <p className="text-sm text-zinc-500">
              Impulso criado aqui é um desconto automático bancado pela Restora360, para alavancar este restaurante (de preferência em um produto ou
              combo). Entra sozinho nos pedidos, sem código, e soma com o cupom do restaurante. O restaurante recebe de nós o valor e não pode alterar o
              impulso. Os cupons do próprio restaurante aparecem na mesma lista e são custo dele.
            </p>
          </div>
          <CouponsEditor canEdit platform tenantId={id} />
        </section>
      )}
    </div>
  );
}

function EditUserForm({ tenantId, user, onDone, onClose }: {
  tenantId: string;
  user: TenantDetail['users'][number];
  onDone: (tenant: TenantDetail) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({ name: user.name, email: user.email, role: user.role, password: '' });
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <form className="mt-3 space-y-3 rounded-xl border border-zinc-200 p-3" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      setError(null);
      try {
        onDone(await api<TenantDetail>(`/admin/tenants/${tenantId}/users/${user.id}`, {
          method: 'PATCH',
          body: { ...form, name: form.name.trim(), email: form.email.trim(), password: form.password || undefined },
        }));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Erro ao salvar usuário.');
      } finally {
        setBusy(false);
      }
    }}>
      <fieldset disabled={busy} className="space-y-3">
        <label className="label">Nome
          <input className="input" required minLength={2} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="label">E-mail
          <input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </label>
        <label className="label">Função no restaurante
          <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as TenantRole })}>
            {TENANT_ROLES.map((role) => <option key={role} value={role}>{TENANT_ROLE_LABELS[role]}</option>)}
          </select>
        </label>
        <label className="label">Nova senha
          <input className="input" type={visible ? 'text' : 'password'} autoComplete="new-password"
            minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </label>
        <button type="button" className="text-xs underline" onClick={() => setVisible(!visible)}>
          {visible ? 'Ocultar nova senha' : 'Mostrar nova senha'}
        </button>
        <p className="text-xs text-zinc-500">Deixe em branco para manter a senha. Nome, e-mail e senha valem para todos os restaurantes vinculados à conta.</p>
        <ErrorBox message={error} />
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary">{busy ? 'Salvando…' : 'Salvar usuário'}</button>
          <button type="button" className="btn-ghost" onClick={onClose}>Cancelar</button>
        </div>
      </fieldset>
    </form>
  );
}

function AddUserForm({ tenantId, onDone }: { tenantId: string; onDone: (t: TenantDetail) => void }) {
  const empty = { name: '', email: '', password: '', role: 'OWNER' as TenantRole };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { ...form, password: form.password || undefined };
      onDone(await api<TenantDetail>(`/admin/tenants/${tenantId}/users`, { method: 'POST', body }));
      setForm(empty);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 border-t border-zinc-100 pt-4 sm:grid-cols-2">
      <input className="input" placeholder="Nome" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      <input className="input" type="email" placeholder="E-mail" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
      <input className="input" type="password" placeholder="Senha (mín. 8; vazio se já tem conta)" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
      <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as TenantRole })}>
        {TENANT_ROLES.map((r) => (
          <option key={r} value={r}>{TENANT_ROLE_LABELS[r]}</option>
        ))}
      </select>
      <div className="space-y-2 sm:col-span-2">
        <ErrorBox message={error} />
        <button className="btn-ghost" disabled={busy}>{busy ? 'Salvando...' : 'Adicionar usuário'}</button>
      </div>
    </form>
  );
}

function AccountManagersEditor({ tenantId, current, onDone }: { tenantId: string; current: string[]; onDone: (t: TenantDetail) => void }) {
  const [staff, setStaff] = useState<{ id: string; name: string; staffRole: string }[]>([]);
  const [selected, setSelected] = useState<string[]>(current);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ id: string; name: string; staffRole: string }[]>('/admin/staff')
      .then((s) => setStaff(s.filter((u) => u.staffRole === 'ACCOUNT_MANAGER')))
      .catch(() => setStaff([]));
  }, []);

  if (staff.length === 0) return <p className="text-xs text-zinc-500">Cadastre gestores de conta em Equipe para atribuí-los.</p>;

  async function save() {
    setError(null);
    try {
      onDone(await api<TenantDetail>(`/admin/tenants/${tenantId}/account-managers`, { method: 'PUT', body: { userIds: selected } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    }
  }

  return (
    <div className="space-y-2 border-t border-zinc-100 pt-3">
      {staff.map((s) => (
        <label key={s.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={selected.includes(s.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, s.id] : selected.filter((x) => x !== s.id))} />
          {s.name}
        </label>
      ))}
      <ErrorBox message={error} />
      <button className="btn-ghost" onClick={save}>Salvar carteira</button>
    </div>
  );
}
