'use client';

import { useEffect, useState } from 'react';
import { brazilDayOf, CONTACT_SITUATIONS, contactSituationLabel, DAY_MS, durationLabel, followUpError, situationNeedsDate, type ContactSituation } from '@delivery360/shared';
import { Badge, ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';
import { brDateTime, type Lead, type LeadDetail } from './tipos';

const brDay = (iso: string) => brazilDayOf(new Date(iso)).split('-').reverse().join('/');
const inDays = (n: number) => brazilDayOf(new Date(Date.now() + n * DAY_MS));
const WAIT_DAYS = [1, 2, 3, 5, 7, 15, 30];

/** O lead chegou de outro vendedor e ainda não teve contato do novo dono. */
export const justReceived = (l: Lead) => !!l.transferredAt && (!l.lastFollowUpAt || l.lastFollowUpAt < l.transferredAt) && l.status !== 'WON' && l.status !== 'LOST';

/** A data combinada com o decisor já passou: hora de cobrar. */
export const waitIsOver = (l: Lead) => l.status !== 'WON' && l.status !== 'LOST' && situationNeedsDate(l.contactSituation) && !!l.contactUntil && new Date(l.contactUntil) < new Date();

/** Situação do contato em uma linha: "Decisor pediu tempo para decidir até 26/12/2026". */
export function situationText(l: Lead) {
  if (!l.contactSituation) return 'sem acompanhamento registrado';
  const day = l.contactUntil ? brDay(l.contactUntil) : '';
  return `${contactSituationLabel(l.contactSituation)}${day ? (l.contactSituation === 'MEETING' ? ` para ${day}` : ` até ${day}`) : ''}`;
}

/** Quanto falta para o lead sair da carteira. */
export function DeadlineBadge({ deadline }: { deadline: string | null }) {
  if (!deadline) return null;
  const left = new Date(deadline).getTime() - Date.now();
  if (left <= 0) return <Badge tone="red">prazo vencido</Badge>;
  return <Badge tone={left < DAY_MS ? 'red' : 'zinc'}>{durationLabel(left)} para fechar</Badge>;
}

/** Registrar o que aconteceu no contato, com o tempo que o decisor pediu. */
export function FollowUpForm({ lead, onSaved }: { lead: LeadDetail; onSaved: () => void }) {
  const [situation, setSituation] = useState<ContactSituation | ''>('');
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsDate = situationNeedsDate(situation);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const problem = followUpError({ situation, until });
    if (problem) return setError(problem);
    setSaving(true);
    setError(null);
    try {
      await api(`/sales/leads/${lead.id}/follow-ups`, { method: 'POST', body: { situation, until: needsDate ? until : undefined, note: note.trim() || undefined } });
      setSituation('');
      setUntil('');
      setNote('');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="card space-y-3 text-sm">
      <h3 className="font-semibold">Registrar contato</h3>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Situação do contato">
        {CONTACT_SITUATIONS.map((s) => (
          <button key={s.code} type="button" role="radio" aria-checked={situation === s.code} onClick={() => { setSituation(s.code); setError(null); }}
            className={`rounded-full border px-3 py-1.5 ${situation === s.code ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'}`}>
            {s.label}
          </button>
        ))}
      </div>
      {needsDate && (
        <div className="space-y-2 rounded-lg bg-zinc-50 p-3">
          <span className="label">{situation === 'ASKED_TIME' ? 'Quanto tempo ele pediu?' : 'Daqui a quanto tempo?'}</span>
          <div className="flex flex-wrap items-center gap-2">
            {WAIT_DAYS.map((n) => (
              <button key={n} type="button" aria-pressed={until === inDays(n)} onClick={() => setUntil(inDays(n))}
                className={`rounded-lg border px-2.5 py-1 ${until === inDays(n) ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white'}`}>
                {n === 1 ? '1 dia' : `${n} dias`}
              </button>
            ))}
            <input className="input w-40" type="date" aria-label={situation === 'ASKED_TIME' ? 'Até o dia' : 'Dia da reunião'} min={inDays(0)} value={until} onChange={(e) => setUntil(e.target.value)} />
          </div>
        </div>
      )}
      <textarea className="input" rows={2} maxLength={1000} placeholder="O que foi conversado e o próximo passo (opcional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <ErrorBox message={error} />
      <button className="btn-primary" disabled={saving || !situation}>{saving ? 'Salvando...' : 'Salvar contato'}</button>
    </form>
  );
}

export function LeadHistory({ lead }: { lead: LeadDetail }) {
  if (!lead.history.length) return null;
  return (
    <div className="card space-y-2 text-sm">
      <h3 className="font-semibold">Histórico do contato</h3>
      <ul className="divide-y divide-zinc-100">
        {lead.history.map((h) => (
          <li key={h.id} className="py-2">
            <span className="block text-xs text-zinc-500">{brDateTime(h.at)} · {h.by ?? 'sistema'}</span>
            {h.kind === 'FOLLOW_UP' ? (
              <b className="font-medium">{contactSituationLabel(h.situation)}{h.until ? ` (${h.situation === 'MEETING' ? 'dia' : 'até'} ${brDay(h.until)})` : ''}</b>
            ) : (
              <b className="font-medium">{h.kind === 'AUTO_TRANSFER' ? 'Prazo vencido: passou' : 'Transferido'} de {h.from ?? '?'} para {h.to ?? '?'}</b>
            )}
            {h.note && <span className="block whitespace-pre-line text-zinc-600">{h.note}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Só o admin: passar o lead para a carteira de outro vendedor. */
export function TransferLead({ lead, onSaved }: { lead: LeadDetail; onSaved: () => void }) {
  const [sellers, setSellers] = useState<{ id: string; name: string }[]>([]);
  const [sellerId, setSellerId] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<{ id: string; name: string }[]>('/sales/sellers').then(setSellers).catch((e: Error) => setError(e.message));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !sellerId) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/admin/sales/leads/${lead.id}/transfer`, { method: 'POST', body: { sellerId, note: note.trim() || undefined } });
      setSellerId('');
      setNote('');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao transferir.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="card space-y-2 text-sm">
      <h3 className="font-semibold">Transferir para outro vendedor</h3>
      <p className="text-zinc-500">Hoje está na carteira de <b>{lead.seller.name}</b>. Só o admin vê esta opção.</p>
      <div className="flex flex-wrap gap-2">
        <select className="input w-full sm:w-52" aria-label="Novo vendedor" value={sellerId} onChange={(e) => setSellerId(e.target.value)}>
          <option value="">Escolha o vendedor</option>
          {sellers.filter((s) => s.id !== lead.seller.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input className="input w-full sm:w-56" placeholder="Motivo (opcional)" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="btn-ghost" disabled={saving || !sellerId}>{saving ? 'Transferindo...' : 'Transferir'}</button>
      </div>
      <ErrorBox message={error} />
    </form>
  );
}
