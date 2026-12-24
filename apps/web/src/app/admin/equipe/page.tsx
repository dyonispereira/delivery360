'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { STAFF_ROLE_LABELS, type StaffRole } from '@delivery360/shared';
import { Popup } from '@/components/popup';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session-context';

interface Staff {
  id: string;
  name: string;
  email: string;
  staffRole: StaffRole;
  active: boolean;
  twoFactor?: boolean;
}

export default function StaffPage() {
  const { user } = useSession();
  const [editing, setEditing] = useState<string | null>(null);
  const [staff, setStaff] = useState<Staff[] | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '', staffRole: 'ACCOUNT_MANAGER' as StaffRole });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api<Staff[]>('/admin/staff').then(setStaff).catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/admin/staff', { method: 'POST', body: form });
      setForm({ name: '', email: '', password: '', staffRole: 'ACCOUNT_MANAGER' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold">Equipe</h1>
      <form onSubmit={submit} className="card grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <input className="input" placeholder="Nome" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className="input" type="email" placeholder="E-mail" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input className="input" type="password" placeholder="Senha (mín. 8)" required minLength={8} maxLength={72} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <select className="input" value={form.staffRole} onChange={(e) => setForm({ ...form, staffRole: e.target.value as StaffRole })}>
          <RoleOptions />
        </select>
        <button className="btn-primary" disabled={busy}>Adicionar</button>
        <div className="sm:col-span-2 lg:col-span-5"><ErrorBox message={error} /></div>
      </form>
      <ResetTwoFactor />
      {!staff ? (
        <Spinner />
      ) : (
        <div className="card p-0">
          <ul className="divide-y divide-zinc-100">
            {staff.map((s) => (
              <li key={s.id} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="min-w-0 flex-1 basis-48">
                    <div className="font-medium">{s.name}{s.id === user?.id && ' (você)'}</div>
                    <div className="truncate text-xs text-zinc-500">{s.email}</div>
                  </div>
                  {!s.active && <Badge tone="red">Desativado</Badge>}
                  {s.active && s.staffRole === 'SUPER_ADMIN' && !s.twoFactor && <Badge tone="red">Sem 2 fatores</Badge>}
                  <Badge tone={s.staffRole === 'SUPER_ADMIN' ? 'amber' : 'zinc'}>{STAFF_ROLE_LABELS[s.staffRole]}</Badge>
                  <button className="btn-ghost" onClick={() => setEditing(s.id)}>Editar</button>
                </div>
                {editing === s.id && (
                  <EditStaff person={s} self={s.id === user?.id} onClose={() => setEditing(null)} onDone={(u) => { setStaff(staff.map((x) => (x.id === u.id ? u : x))); setEditing(null); }} />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const RoleOptions = () => (
  <>
    <option value="ACCOUNT_MANAGER">Gestor de conta</option>
    <option value="SUPER_ADMIN">Super admin</option>
    <option value="SELLER">Vendedor</option>
  </>
);

/** Nome, função, senha nova e acesso. Na própria conta só muda o nome: ninguém se tranca fora. */
function EditStaff({ person, self, onDone, onClose }: { person: Staff; self: boolean; onDone: (u: Staff) => void; onClose: () => void }) {
  const [form, setForm] = useState({ name: person.name, staffRole: person.staffRole, password: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(body: object) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      onDone(await api<Staff>(`/admin/staff/${person.id}`, { method: 'PATCH', body }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
      setSaving(false);
    }
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (form.staffRole !== person.staffRole && !window.confirm(`Mudar ${person.name} de ${STAFF_ROLE_LABELS[person.staffRole]} para ${STAFF_ROLE_LABELS[form.staffRole]}?`)) return;
    void send({ name: form.name.trim(), ...(self ? {} : { staffRole: form.staffRole, ...(form.password ? { password: form.password } : {}) }) });
  };
  const toggle = () => {
    if (person.active && !window.confirm(`Desativar ${person.name}? O acesso cai agora, em todos os aparelhos. O histórico fica guardado e dá para ativar de novo.`)) return;
    void send({ active: !person.active });
  };

  return (
    <Popup title="Editar pessoa" subtitle={person.name} onClose={onClose}>
    <form onSubmit={submit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="eq-nome">Nome</label>
          <input id="eq-nome" className="input" required minLength={2} maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        {!self && (
          <>
            <div>
              <label className="label" htmlFor="eq-funcao">Função</label>
              <select id="eq-funcao" className="input" value={form.staffRole} onChange={(e) => setForm({ ...form, staffRole: e.target.value as StaffRole })}><RoleOptions /></select>
            </div>
            <div>
              <label className="label" htmlFor="eq-senha">Senha nova (vazio = não muda)</label>
              <input id="eq-senha" className="input" type="password" autoComplete="new-password" minLength={8} maxLength={72} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </div>
          </>
        )}
      </div>
      {self && <p className="text-sm text-zinc-600">Para trocar a sua senha, use <Link className="underline" href="/conta">Segurança da conta</Link>. A sua função só outro super admin muda.</p>}
      <div className="popup-foot">
        <ErrorBox message={error} />
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</button>
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>Cancelar</button>
          {!self && <button type="button" className={`btn-ghost ml-auto ${person.active ? 'text-red-700' : ''}`} disabled={saving} onClick={toggle}>{person.active ? 'Desativar acesso' : 'Ativar acesso'}</button>}
        </div>
      </div>
    </form>
    </Popup>
  );
}

/** Quem perdeu o celular e os códigos de reserva fica de fora: o super admin desliga os 2 fatores da conta. */
function ResetTwoFactor() {
  const [email, setEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!window.confirm(`Desligar os 2 fatores de ${email}? Só faça isso depois de confirmar por telefone que é a própria pessoa.`)) return;
    setSaving(true);
    setError(null);
    setDone(null);
    try {
      const { name } = await api<{ name: string }>('/admin/two-factor/reset', { method: 'POST', body: { email } });
      setDone(`Pronto. ${name} já entra só com a senha e pode ligar os 2 fatores de novo.`);
      setEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-2">
      <h2 className="font-semibold">Perdeu o celular dos 2 fatores?</h2>
      <p className="text-sm text-zinc-600">Vale para a equipe e para os usuários dos restaurantes. Confirme por telefone que é a própria pessoa.</p>
      <div className="flex flex-wrap gap-2">
        <input className="input max-w-sm" type="email" aria-label="E-mail da pessoa" placeholder="E-mail da pessoa" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <button className="btn-ghost" disabled={saving}>{saving ? 'Desligando...' : 'Desligar os 2 fatores'}</button>
      </div>
      <ErrorBox message={error} />
      {done && <p role="status" className="text-sm font-medium text-emerald-700">{done}</p>}
    </form>
  );
}
