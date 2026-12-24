'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  formatBRL,
  formatCnpj,
  MODULES,
  normalizeCnpj,
  parseBRL,
  TENANT_ROLES,
  TENANT_ROLE_LABELS,
  type PlanSummary,
  type TenantModuleState,
  type TenantRole,
  type TenantSummary,
} from '@delivery360/shared';
import { Popup } from '@/components/popup';
import { Badge, ErrorBox, Notice, STATUS_LABEL, STATUS_TONE, Spinner, Toggle } from '@/components/ui';
import { api, session } from '@/lib/api';
import { useSession } from '@/lib/session-context';
import { CouponsEditor } from '@/app/app/cardapio/coupons-editor';
import { CnpjInput } from '@/components/cnpj-input';
import { SegmentField } from '@/components/segment-field';
import { UserStoresEditor } from './user-stores-editor';
import { PaymentAccount } from '@/app/app/cardapio/payment-account';

interface TenantDetail extends TenantSummary {
  phone: string | null;
  email: string | null;
  monthlyDiscountCents: number;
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
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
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

  const toggleModule = (m: TenantModuleState, active: boolean) => {
    if (!active && !window.confirm(`Desligar ${m.name} de ${tenant?.name}? O restaurante deixa de ver este módulo agora. Os dados ficam guardados.`)) return;
    void run(() => api(`/admin/tenants/${id}/modules/${m.code}`, { method: 'PUT', body: { active } }));
  };
  const setPlan = (planId: string) => {
    const next = plans.find((p) => p.id === planId);
    if (!tenant || !next) return;
    const off = tenant.modules.filter((m) => m.active && !next.modules.includes(m.code)).map((m) => m.name);
    const lines = [
      `Trocar o plano de ${tenant.name} para ${next.name} (${next.monthlyCents ? `${formatBRL(next.monthlyCents)}/mês` : 'sem mensalidade'})?`,
      off.length ? `Serão desligados: ${off.join(', ')}.` : '',
      tenant.monthlyDiscountCents ? `O desconto mensal de ${formatBRL(tenant.monthlyDiscountCents)} continua valendo.` : '',
    ];
    if (!window.confirm(lines.filter(Boolean).join('\n\n'))) return;
    void run(() => api(`/admin/tenants/${id}/plan`, { method: 'PUT', body: { planId } }));
  };
  const setStatus = (status: 'ACTIVE' | 'ONBOARDING' | 'SUSPENDED' | 'CANCELLED') => {
    const effect = status === 'ACTIVE' ? 'Os usuários do restaurante passam a ter acesso.' : 'Os usuários do restaurante perdem o acesso agora e a loja para de receber pedidos.';
    if (!window.confirm(`Mudar ${tenant?.name} para "${STATUS_LABEL[status]}"? ${effect}`)) return;
    void run(() => api(`/admin/tenants/${id}`, { method: 'PATCH', body: { status } }));
  };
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
            {[tenant.segment, tenant.legalName, tenant.cnpj && `CNPJ ${formatCnpj(tenant.cnpj)}`, tenant.phone, tenant.email].filter(Boolean).join(' · ') || 'Sem dados cadastrais'}
          </p>
          <button className="text-sm underline" onClick={() => setEditing(true)}>Editar cadastro</button>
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
      {notice && <Notice onClose={() => setNotice(null)}>{notice}</Notice>}
      {editing && <EditTenantForm tenant={tenant} isSuper={isSuper} onClose={() => setEditing(false)} onDone={(t) => { setTenant(t); setEditing(false); }} />}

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
                  {m.endsAt && <div className="text-xs text-amber-700">{new Date(m.endsAt) > new Date() ? `Teste grátis até ${fmtDate(m.endsAt)}, sem cobrança` : `Teste grátis terminou em ${fmtDate(m.endsAt)}. Ligar de novo passa a cobrar`}</div>}
                </div>
                <Toggle checked={m.active} disabled={!isSuper || busy} onChange={(v) => toggleModule(m, v)} />
              </li>
            ))}
          </ul>
          {tenant.monthlyDiscountCents > 0 && <p className="text-sm text-zinc-600">Desconto do contrato: {formatBRL(tenant.monthlyDiscountCents)} por mês.</p>}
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
                    <div className="min-w-0 flex-1 max-md:basis-full">
                      <div className="font-medium">{u.name}</div>
                      <div className="truncate text-xs text-zinc-500">{u.email}</div>
                    </div>
                    <Badge>{TENANT_ROLE_LABELS[u.role]}</Badge>
                    {isSuper && (
                      <button className="text-xs font-medium hover:underline" disabled={busy} onClick={() => setEditingUserId(u.id)}>
                        Editar
                      </button>
                    )}
                    {isSuper && u.active && (
                      <button
                        type="button"
                        className="text-xs font-medium hover:underline"
                        disabled={busy}
                        onClick={() => setLinkingUserId(u.id)}
                      >
                        Vincular lojas
                      </button>
                    )}
                    {(isSuper || !['OWNER', 'MANAGER'].includes(u.role)) && (
                      <button className="text-xs text-red-600 hover:underline" disabled={busy} onClick={() => removeUser(u.id)}>Remover</button>
                    )}
                  </div>
                  {isSuper && linkingUserId === u.id && <Popup title="Vincular lojas" subtitle={u.name} onClose={() => setLinkingUserId(null)}><UserStoresEditor tenantId={id} userId={u.id} /></Popup>}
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
          <AddUserForm tenantId={id} isSuper={isSuper} onDone={(t, userNotice) => { setTenant(t); setNotice(userNotice); }} />
        </section>

        {isSuper && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Status do restaurante</h2>
            <p className="text-sm text-zinc-500">Suspenso ou cancelado: os usuários do restaurante perdem o acesso; a equipe continua entrando.</p>
            <div className="flex flex-wrap gap-2">
              {(['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CANCELLED'] as const).map((s) => (
                <button key={s} className={tenant.status === s ? 'btn-dark' : 'btn-ghost'} disabled={busy || tenant.status === s} onClick={() => setStatus(s)}>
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

function EditTenantForm({ tenant, isSuper, onDone, onClose }: { tenant: TenantDetail; isSuper: boolean; onDone: (t: TenantDetail) => void; onClose: () => void }) {
  const [form, setForm] = useState({
    name: tenant.name, legalName: tenant.legalName ?? '', segment: tenant.segment ?? '', cnpj: formatCnpj(tenant.cnpj), phone: tenant.phone ?? '', email: tenant.email ?? '',
    discount: (tenant.monthlyDiscountCents / 100).toFixed(2).replace('.', ','),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = (key: 'name' | 'legalName' | 'phone' | 'email', label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label className="label" htmlFor={`cad-${key}`}>{label}</label>
      <input id={`cad-${key}`} className="input" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} {...extra} />
    </div>
  );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const discountCents = parseBRL(form.discount || '0');
    if (discountCents === null) return setError('Desconto inválido.');
    const cnpj = normalizeCnpj(form.cnpj);
    if (tenant.cnpj && cnpj !== tenant.cnpj && !window.confirm('Trocar o CNPJ? As próximas faturas da Restora360 saem no CNPJ novo.')) return;
    setSaving(true);
    setError(null);
    try {
      onDone(await api<TenantDetail>(`/admin/tenants/${tenant.id}`, {
        method: 'PATCH',
        body: {
          name: form.name.trim(), legalName: form.legalName.trim(), segment: form.segment, phone: form.phone.trim() || null, email: form.email.trim() || null,
          // Só vai quando muda: cadastro antigo com CNPJ errado ainda pode trocar o telefone.
          ...(cnpj !== (tenant.cnpj ?? '') ? { cnpj: cnpj || null } : {}),
          ...(isSuper ? { monthlyDiscountCents: discountCents } : {}),
        },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
      setSaving(false);
    }
  }

  return (
    <Popup title="Cadastro do restaurante" subtitle={tenant.name} onClose={onClose}>
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {field('name', 'Nome do restaurante', { required: true, minLength: 2, maxLength: 120 })}
        <div>
          <label className="label" htmlFor="ramo">Ramo</label>
          <SegmentField id="ramo" value={form.segment} onChange={(segment) => setForm((f) => ({ ...f, segment }))} />
        </div>
        {field('legalName', 'Razão social', { maxLength: 160 })}
        <div>
          <label className="label" htmlFor="cad-cnpj">CNPJ</label>
          <CnpjInput id="cad-cnpj" value={form.cnpj} onChange={(cnpj) => setForm((f) => ({ ...f, cnpj }))} />
        </div>
        {field('phone', 'Telefone', { type: 'tel', maxLength: 30 })}
        {field('email', 'E-mail', { type: 'email' })}
        {isSuper && (
          <div>
            <label className="label" htmlFor="cad-desconto">Desconto na mensalidade (R$)</label>
            <input id="cad-desconto" className="input" inputMode="decimal" value={form.discount} onChange={(e) => setForm({ ...form, discount: e.target.value })} />
            <p className="mt-1 text-xs text-zinc-500">Sai de toda fatura mensal. Vem do contrato assinado; use 0 para tirar.</p>
          </div>
        )}
      </div>
      <div className="popup-foot">
        <ErrorBox message={error} />
        <div className="flex gap-2">
          <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar cadastro'}</button>
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>Cancelar</button>
        </div>
      </div>
    </form>
    </Popup>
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
    <Popup title="Editar usuário" subtitle={user.name} onClose={onClose}>
    <form className="space-y-3" onSubmit={async (event) => {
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
        <div className="popup-foot">
          <ErrorBox message={error} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-primary">{busy ? 'Salvando…' : 'Salvar usuário'}</button>
            <button type="button" className="btn-ghost" onClick={onClose}>Cancelar</button>
          </div>
        </div>
      </fieldset>
    </form>
    </Popup>
  );
}

/** Dono e gerente mandam no caixa e na conta de recebimento: só o super admin dá esse acesso. */
function AddUserForm({ tenantId, isSuper, onDone }: { tenantId: string; isSuper: boolean; onDone: (t: TenantDetail, notice: string | null) => void }) {
  const roles = TENANT_ROLES.filter((r) => isSuper || !['OWNER', 'MANAGER'].includes(r));
  const empty = { name: '', email: '', password: '', role: roles[0] };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { ...form, password: form.password || undefined };
      const { userNotice, ...tenant } = await api<TenantDetail & { userNotice: string | null }>(`/admin/tenants/${tenantId}/users`, { method: 'POST', body });
      onDone(tenant, userNotice);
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
        {roles.map((r) => (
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
