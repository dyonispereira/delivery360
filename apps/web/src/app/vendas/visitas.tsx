'use client';

import { useState, type FormEvent } from 'react';
import { VISIT_OUTCOMES, type VisitOutcome } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';

export interface VisitDraft {
  outcome: VisitOutcome | '';
  notes: string;
}

export interface Visit extends VisitDraft {
  id: string;
  createdAt: string;
  author: { name: string };
}

export const emptyVisit: VisitDraft = { outcome: '', notes: '' };

export function VisitFields({ value, onChange, optional = false }: {
  value: VisitDraft;
  onChange: (value: VisitDraft) => void;
  optional?: boolean;
}) {
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="label">Resultado da visita{optional ? ' (opcional)' : ''}</span>
        <select className="input" value={value.outcome} required={!optional || !!value.notes.trim()}
          onChange={(e) => onChange({ ...value, outcome: e.target.value as VisitDraft['outcome'] })}>
          <option value="">Selecione o resultado</option>
          {Object.entries(VISIT_OUTCOMES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="block">
        <span className="label">Observação da visita</span>
        <textarea className="input" rows={3} maxLength={2000} value={value.notes} onChange={(e) => onChange({ ...value, notes: e.target.value })} />
      </label>
    </div>
  );
}

export function Visits({ leadId, visits, onSaved }: { leadId: string; visits: Visit[]; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptyVisit);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft.outcome || saving) return;
    setSaving(true);
    setError(null);
    const key = requestId ?? crypto.randomUUID();
    setRequestId(key);
    try {
      await api(`/sales/leads/${leadId}/visits`, { method: 'POST', body: { ...draft, requestId: key } });
      setOpen(false);
      setDraft(emptyVisit);
      setRequestId(null);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar visita.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Visitas ao cliente</h3>
        <button className="btn-ghost" disabled={saving} onClick={() => setOpen(!open)}>{open ? 'Fechar visita' : 'Cadastrar visita'}</button>
      </div>
      {open && (
        <form onSubmit={save}>
          <fieldset className="space-y-3" disabled={saving}>
            <VisitFields value={draft} onChange={(value) => { setDraft(value); setRequestId(null); }} />
            <ErrorBox message={error} />
            <button className="btn-primary" disabled={saving || !draft.outcome}>{saving ? 'Salvando…' : 'Salvar visita'}</button>
          </fieldset>
        </form>
      )}
      {visits.length === 0 && !open && <p className="text-sm text-zinc-500">Nenhuma visita registrada.</p>}
      {visits.length > 0 && <ul className="max-h-80 divide-y divide-zinc-100 overflow-y-auto">
        {visits.map((visit) => (
          <li key={visit.id} className="space-y-1 py-2 text-sm">
            <p className="font-medium">{VISIT_OUTCOMES[visit.outcome as VisitOutcome] ?? visit.outcome}</p>
            <p className="text-xs text-zinc-500">{new Date(visit.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · {visit.author.name}</p>
            {visit.notes && <p className="whitespace-pre-wrap break-words text-zinc-700">{visit.notes}</p>}
          </li>
        ))}
      </ul>}
    </section>
  );
}
