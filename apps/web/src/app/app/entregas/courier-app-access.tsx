'use client';

import { useState } from 'react';
import { formatCpf, isValidCpf, normalizeCpf } from '@delivery360/shared';
import { Popup } from '@/components/popup';
import { api } from '@/lib/api';

export interface AppAccess { courierId: string; cpf: string; status: 'PENDING' | 'ACTIVE' }
interface Grant { cpf: string; tempPin: string | null; reused: boolean }

const appUrl = () => `${window.location.origin}/motoboy`;

/**
 * Acesso do motoboy ao app Restora360 Motoboy (CPF + senha de 6 números), no cartão do motoboy.
 * Só dono e gerente. A senha provisória aparece uma vez; o motoboy troca no primeiro acesso.
 */
export function CourierAppAccess({ courier, access, onChange }: {
  courier: { id: string; name: string; phone: string; active: boolean };
  access: AppAccess | undefined;
  onChange: () => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const [cpf, setCpf] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [grant, setGrant] = useState<Grant | null>(null);

  async function run(fn: () => Promise<Grant | unknown>) {
    setSaving(true);
    setError(null);
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'reused' in res) setGrant(res as Grant);
      setEditing(false);
      setCpf('');
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const first = courier.name.split(' ')[0];
  const msg = grant?.tempPin
    ? `Olá ${first}! Seu acesso ao app Restora360 Motoboy está liberado.\n\n1. Abra ${appUrl()} e toque em Instalar app (no iPhone: Compartilhar > Adicionar à Tela de Início).\n2. Entre com seu CPF e a senha provisória ${grant.tempPin}.\n3. Crie a sua senha de 6 números.`
    : `Olá ${first}! Seu acesso ao app Restora360 Motoboy foi ligado à nossa loja. Abra ${appUrl()} e entre com seu CPF e a senha que você já usa.`;

  return (
    <div className="space-y-2 rounded-lg bg-zinc-50 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <b>App do motoboy:</b>{' '}
          {access ? (
            <>
              CPF {access.cpf} ·{' '}
              <span className={access.status === 'ACTIVE' ? 'font-medium text-emerald-700' : 'font-medium text-amber-700'}>
                {access.status === 'ACTIVE' ? 'senha criada' : 'aguardando o primeiro acesso'}
              </span>
            </>
          ) : (
            <span className="text-zinc-500">não liberado</span>
          )}
        </span>
        {courier.active && (
          <span className="flex flex-wrap gap-2">
            {!access && <button className="btn-ghost py-1.5" onClick={() => setEditing(true)}>Liberar app</button>}
            {access && (
              <button
                className="btn-ghost py-1.5"
                disabled={saving}
                onClick={() => {
                  if (window.confirm(`Gerar uma senha provisória nova para ${courier.name}? A senha atual para de funcionar e ele sai do app.`)) {
                    void run(() => api(`/entregas/couriers/${courier.id}/app-access/reset`, { method: 'POST', tenant: true }));
                  }
                }}
              >
                Gerar senha provisória
              </button>
            )}
            {access && (
              <button
                className="btn-ghost py-1.5 text-zinc-500"
                disabled={saving}
                onClick={() => {
                  if (window.confirm(`Tirar o acesso de ${courier.name} ao app nesta loja? O link de entregas continua como está.`)) {
                    setGrant(null);
                    void run(() => api(`/entregas/couriers/${courier.id}/app-access`, { method: 'DELETE', tenant: true }));
                  }
                }}
              >
                Tirar acesso
              </button>
            )}
          </span>
        )}
      </div>

      {editing && (
        <Popup size="md" title="Liberar o app do motoboy" subtitle={courier.name} onClose={() => { setEditing(false); setError(null); }}>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!isValidCpf(cpf)) return setError('CPF inválido. Confira os 11 números.');
            void run(() => api<Grant>(`/entregas/couriers/${courier.id}/app-access`, { method: 'POST', tenant: true, body: { cpf } }));
          }}
        >
          <div className="min-w-40 flex-1">
            <label className="label" htmlFor={`cpf-${courier.id}`}>CPF do motoboy</label>
            <input
              id={`cpf-${courier.id}`}
              className="input"
              inputMode="numeric"
              autoFocus
              placeholder="000.000.000-00"
              value={formatCpf(cpf)}
              onChange={(e) => setCpf(normalizeCpf(e.target.value))}
            />
          </div>
          <button className="btn-primary" disabled={saving}>{saving ? 'Liberando...' : 'Liberar'}</button>
          <button type="button" className="btn-ghost" onClick={() => { setEditing(false); setError(null); }}>Cancelar</button>
        </form>
        {error && <p className="text-sm text-red-700">{error}</p>}
        </Popup>
      )}

      {error && !editing && <p className="text-red-700">{error}</p>}

      {grant && (
        <Popup size="md" title="App liberado" subtitle={courier.name} onClose={() => setGrant(null)}>
        <div role="status" className="space-y-2 rounded-lg bg-emerald-50 p-3 text-emerald-900">
          {grant.tempPin ? (
            <p>
              Senha provisória de {first}: <b className="font-mono text-lg tracking-widest">{grant.tempPin}</b>
              <br />
              <span className="text-xs">Aparece só agora. Ele entra em <b>{appUrl()}</b> com o CPF {grant.cpf} e cria a própria senha no primeiro acesso.</span>
            </p>
          ) : (
            <p>Este CPF já usa o app em outra loja. {first} entra com a senha que já tem e passa a ver as entregas desta loja também.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <a className="btn-ghost bg-white py-1.5" target="_blank" rel="noreferrer" href={`https://wa.me/${courier.phone}?text=${encodeURIComponent(msg)}`}>
              Enviar no WhatsApp
            </a>
            <button className="btn-ghost py-1.5" onClick={() => setGrant(null)}>Fechar</button>
          </div>
        </div>
        </Popup>
      )}
    </div>
  );
}
