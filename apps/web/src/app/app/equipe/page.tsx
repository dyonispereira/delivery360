'use client';

import { useCallback, useEffect, useState } from 'react';
import { BRAND_NAME, TEAM_ROLES, TENANT_ROLE_HINTS, TENANT_ROLE_LABELS, type TeamMember, type TeamRole } from '@delivery360/shared';
import { PageHeader } from '@/components/shell';
import { Badge, CloseX, ConfirmButton, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useCurrentTenant } from '../tenant-context';

/** Dados para passar à pessoa: aparecem uma vez, logo depois de salvar. */
interface Access {
  name: string;
  email: string;
  /** null = conta que já existia: a senha continua a mesma. */
  password: string | null;
}

/** Senha fácil de ditar: sem 0/O, 1/l/i. */
function easyPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint32Array(10)), (n) => chars[n % chars.length]).join('');
}

/** Equipe da loja: o dono cria os acessos e escolhe o cargo de cada pessoa. */
export default function EquipePage() {
  const tenant = useCurrentTenant();
  const allowed = tenant.role === null || tenant.role === 'OWNER';
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 'new' = pessoa nova; id = editando. */
  const [open, setOpen] = useState<string | null>(null);
  const [access, setAccess] = useState<Access | null>(null);

  const load = useCallback(() => api<TeamMember[]>('/equipe', { tenant: true }).then(setTeam).catch((e: Error) => setError(e.message)), []);
  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (!allowed) return <ErrorBox message="Só o dono cria e altera os acessos da equipe." />;
  if (!team) return error ? <ErrorBox message={error} /> : <Spinner />;

  const saved = (next: TeamMember[], a: Access | null) => {
    setTeam(next);
    setAccess(a);
    setOpen(null);
    setError(null);
  };

  async function remove(m: TeamMember) {
    try {
      saved(await api<TeamMember[]>(`/equipe/${m.id}`, { method: 'DELETE', tenant: true }), null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title="Equipe" note="Crie o acesso de cada pessoa e escolha o cargo. Sem limite de pessoas.">
        {open !== 'new' && <button className="btn-primary" onClick={() => { setOpen('new'); setAccess(null); }}>Adicionar pessoa</button>}
      </PageHeader>
      <ErrorBox message={error} />
      {access && <AccessCard access={access} store={tenant.name} onClose={() => setAccess(null)} />}
      {open === 'new' && (
        <section className="card">
          <h2 className="mb-3 font-semibold">Nova pessoa</h2>
          <MemberForm onSaved={saved} onCancel={() => setOpen(null)} />
        </section>
      )}
      <ul className="card divide-y divide-zinc-100 py-1">
        {team.map((m) => (
          <li key={m.id} className="py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {m.name}
                  <Badge tone={m.role === 'OWNER' ? 'amber' : 'zinc'}>{TENANT_ROLE_LABELS[m.role]}</Badge>
                  {m.me && <span className="text-xs font-normal text-zinc-500">você</span>}
                </p>
                <p className="truncate text-sm text-zinc-600">{m.email}</p>
              </div>
              {m.canEdit && open !== m.id && (
                <div className="flex items-center gap-4">
                  <button className="btn-ghost" onClick={() => { setOpen(m.id); setAccess(null); }}>Editar</button>
                  <ConfirmButton label="Tirar acesso" question={`Tirar o acesso de ${m.name.split(' ')[0]}?`} onConfirm={() => remove(m)} className="min-h-10 text-sm text-red-700 hover:underline" />
                </div>
              )}
            </div>
            {open === m.id && <div className="mt-3 rounded-xl border border-zinc-200 p-3"><MemberForm member={m} onSaved={saved} onCancel={() => setOpen(null)} /></div>}
          </li>
        ))}
      </ul>
      <p className="px-1 text-xs text-zinc-500">Tem um sócio que também precisa entrar como dono? Fale com a equipe {BRAND_NAME}.</p>
    </div>
  );
}

function MemberForm({ member, onSaved, onCancel }: { member?: TeamMember; onSaved: (team: TeamMember[], access: Access | null) => void; onCancel: () => void }) {
  const [form, setForm] = useState({
    name: member?.name ?? '',
    email: member?.email ?? '',
    password: '',
    role: (member?.role ?? 'CASHIER') as TeamRole,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lockLogin = !!member && !member.canEditLogin;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    const body = { ...form, password: form.password || undefined };
    const access = { name: form.name.trim(), email: form.email.trim().toLowerCase(), password: form.password || null };
    try {
      if (member) {
        const team = await api<TeamMember[]>(`/equipe/${member.id}`, { method: 'PATCH', tenant: true, body });
        onSaved(team, form.password ? access : null);
      } else {
        const r = await api<{ sameLogin: boolean; team: TeamMember[] }>('/equipe', { method: 'POST', tenant: true, body });
        onSaved(r.team, r.sameLogin ? { ...access, password: null } : access);
      }
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset disabled={saving} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="label">Nome
            <input className="input" required minLength={2} maxLength={80} autoComplete="off" disabled={lockLogin} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="label">E-mail para entrar
            <input className="input" type="email" required autoComplete="off" disabled={lockLogin} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
        </div>
        {lockLogin ? (
          <p className="text-sm text-zinc-600">Esta pessoa também entra em outra loja. Aqui dá para mudar só o cargo dela.</p>
        ) : (
          <div>
            <label className="label" htmlFor="senha-equipe">{member ? 'Nova senha (vazio mantém a atual)' : 'Senha (8 caracteres ou mais)'}</label>
            <div className="flex gap-2">
              <input id="senha-equipe" className="input" minLength={8} maxLength={60} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              <button type="button" className="btn-ghost shrink-0" onClick={() => setForm({ ...form, password: easyPassword() })}>Gerar senha</button>
            </div>
            {!member && <p className="mt-1 text-xs text-zinc-500">Só fica vazia se a pessoa já trabalha em outra loja sua: ela usa a mesma senha.</p>}
          </div>
        )}
        <fieldset>
          <legend className="label">Cargo</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {TEAM_ROLES.map((r) => (
              <label key={r} className={`flex cursor-pointer gap-3 rounded-xl border p-3 transition ${form.role === r ? 'border-orange-400 bg-orange-50' : 'border-zinc-200 hover:border-zinc-300'}`}>
                <input type="radio" name={`cargo-${member?.id ?? 'novo'}`} className="mt-1" checked={form.role === r} onChange={() => setForm({ ...form, role: r })} />
                <span>
                  <span className="block text-sm font-semibold">{TENANT_ROLE_LABELS[r]}</span>
                  <span className="block text-xs text-zinc-600">{TENANT_ROLE_HINTS[r]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <ErrorBox message={error} />
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary">{saving ? 'Salvando…' : member ? 'Salvar' : 'Criar acesso'}</button>
          <button type="button" className="btn-ghost" onClick={onCancel}>Cancelar</button>
        </div>
      </fieldset>
    </form>
  );
}

/** Logo depois de salvar: o que a pessoa precisa para entrar, pronto para colar no WhatsApp. */
function AccessCard({ access, store, onClose }: { access: Access; store: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = [
    `Olá, ${access.name.split(' ')[0]}! Seu acesso ao sistema da ${store}:`,
    `${window.location.origin}/login`,
    `E-mail: ${access.email}`,
    access.password ? `Senha: ${access.password}` : 'Senha: a mesma que você já usa',
  ].join('\n');
  return (
    <section className="card border-emerald-200 bg-emerald-50" role="status">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-semibold text-emerald-900">Acesso pronto. Mande para {access.name.split(' ')[0]}:</h2>
        <CloseX onClick={onClose} />
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-white p-3 text-sm">{text}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button className="btn-primary" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined)}>{copied ? 'Copiado' : 'Copiar mensagem'}</button>
        {access.password && <span className="text-xs text-emerald-900">A senha não aparece de novo depois de fechar.</span>}
      </div>
    </section>
  );
}
