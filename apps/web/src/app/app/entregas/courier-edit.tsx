'use client';

import { useState } from 'react';
import { parseBRL } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';

const formatPhone = (p: string) => {
  const d = p.replace(/^55/, '');
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : p;
};

interface EditableCourier {
  id: string;
  name: string;
  phone: string;
  feeCents: number;
  plate: string | null;
  vehicle: string | null;
  pixKey: string | null;
  notes: string | null;
}

/**
 * Editar o cadastro do motoboy (item 04): só dono e gerente (o servidor confere). Nome, celular, placa, moto,
 * chave Pix do repasse, valor por entrega e observação interna. CPF e senha do app ficam em "App Restora360 Motoboy".
 */
export function CourierEditForm({ courier, onSaved }: { courier: EditableCourier; onSaved: () => Promise<void> }) {
  const [f, setF] = useState({
    name: courier.name,
    phone: formatPhone(courier.phone),
    plate: courier.plate ?? '',
    vehicle: courier.vehicle ?? '',
    pixKey: courier.pixKey ?? '',
    fee: courier.feeCents ? (courier.feeCents / 100).toFixed(2).replace('.', ',') : '',
    notes: courier.notes ?? '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function save() {
    const feeCents = f.fee.trim() ? parseBRL(f.fee) : 0;
    if (feeCents === null) return setError('Valor por entrega inválido.');
    setSaving(true);
    setError(null);
    try {
      await api(`/entregas/couriers/${courier.id}`, {
        method: 'PATCH',
        tenant: true,
        body: { name: f.name, phone: f.phone, plate: f.plate, vehicle: f.vehicle.trim(), pixKey: f.pixKey.trim(), notes: f.notes.trim(), feeCents },
      });
      await onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="label">Nome</span>
          <input className="input" minLength={2} maxLength={80} value={f.name} onChange={set('name')} />
        </label>
        <label className="block">
          <span className="label">Celular (WhatsApp)</span>
          <input className="input" type="tel" value={f.phone} onChange={set('phone')} />
        </label>
        <label className="block">
          <span className="label">Placa</span>
          <input className="input uppercase" maxLength={8} value={f.plate} onChange={set('plate')} />
        </label>
        <label className="block">
          <span className="label">Moto (modelo e cor)</span>
          <input className="input" maxLength={60} placeholder="Ex.: Honda CG 160 vermelha" value={f.vehicle} onChange={set('vehicle')} />
        </label>
        <label className="block">
          <span className="label">Chave Pix (repasse)</span>
          <input className="input" maxLength={80} value={f.pixKey} onChange={set('pixKey')} />
        </label>
        <label className="block">
          <span className="label">Paga por entrega</span>
          <input className="input" inputMode="decimal" placeholder="R$ 0,00" value={f.fee} onChange={set('fee')} />
        </label>
        <label className="block sm:col-span-2">
          <span className="label">Observação interna (o motoboy não vê)</span>
          <input className="input" maxLength={300} value={f.notes} onChange={set('notes')} />
        </label>
      </div>
      <div className="popup-foot">
        <ErrorBox message={error} />
        <button type="button" className="btn-primary" disabled={saving || f.name.trim().length < 2} onClick={() => void save()}>
          {saving ? 'Salvando...' : 'Salvar cadastro'}
        </button>
      </div>
    </div>
  );
}
