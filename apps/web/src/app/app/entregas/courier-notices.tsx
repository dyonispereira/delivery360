'use client';

import { useCallback, useEffect, useState } from 'react';
import { COURIER_NOTICE_ICONS, COURIER_NOTICE_KINDS, COURIER_NOTICE_LABELS, type CourierNoticeAdminView, type CourierNoticeKind } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';

/**
 * Avisos para os motoboys: avisos, orientações e incentivos/bônus. Aparecem no app do motoboy
 * (com "Entendi") e, se marcar, também no WhatsApp deles pelo número da loja.
 */
export function CourierNotices({ couriers, canManage }: { couriers: { id: string; name: string; active: boolean }[]; canManage: boolean }) {
  const [rows, setRows] = useState<CourierNoticeAdminView[] | null>(null);
  const [kind, setKind] = useState<CourierNoticeKind>('AVISO');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [to, setTo] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [whatsapp, setWhatsapp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api<CourierNoticeAdminView[]>('/entregas/avisos', { tenant: true }).then(setRows).catch((e) => setError((e as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);

  async function send() {
    setError(null);
    setMsg(null);
    setSaving(true);
    try {
      const r = await api<{ whatsappSent: number | null; whatsappUnavailable: boolean }>('/entregas/avisos', {
        method: 'POST',
        tenant: true,
        body: { kind, title, body, courierId: to || undefined, expiresOn: expiresOn || undefined, whatsapp },
      });
      setMsg(
        r.whatsappUnavailable
          ? 'Aviso publicado no app. O WhatsApp da loja está desconectado, então não saiu no WhatsApp.'
          : r.whatsappSent != null
            ? `Aviso publicado no app e enviado no WhatsApp de ${r.whatsappSent} motoboy(s).`
            : 'Aviso publicado no app dos motoboys.',
      );
      setTitle('');
      setBody('');
      setExpiresOn('');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function archive(id: string) {
    if (!window.confirm('Tirar este aviso do app dos motoboys?')) return;
    try {
      await api(`/entregas/avisos/${id}`, { method: 'DELETE', tenant: true });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      {canManage && (
        <div className="card space-y-3">
          <h2 className="font-semibold">Novo aviso</h2>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Tipo de aviso">
            {COURIER_NOTICE_KINDS.map((k) => (
              <button
                key={k.kind}
                type="button"
                role="radio"
                aria-checked={kind === k.kind}
                onClick={() => setKind(k.kind)}
                className={`rounded-xl border px-2 py-2 text-sm ${kind === k.kind ? 'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900' : 'border-zinc-200 bg-white'}`}
              >
                <span className="block text-lg">{k.icon}</span>
                {k.label}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="label">Título</span>
            <input className="input" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'INCENTIVO' ? 'Ex.: Bônus de sexta' : 'Ex.: Chuva forte hoje'} />
          </label>
          <label className="block">
            <span className="label">Mensagem</span>
            <textarea className="input min-h-24" maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={kind === 'INCENTIVO' ? 'Ex.: R$ 20 a mais para quem fizer 15 entregas na sexta.' : 'Ex.: Use capa e vá com calma.'} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="label">Para</span>
              <select className="input" value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">Todos os motoboys</option>
                {couriers
                  .filter((c) => c.active)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Vale até (opcional)</span>
              <input className="input" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
            </label>
          </div>
          <label className="flex items-center justify-between gap-3 rounded-xl bg-zinc-50 p-3 text-sm">
            <span>
              <b>Mandar também no WhatsApp</b>
              <span className="block text-xs text-zinc-500">Sai pelo WhatsApp da loja, um motoboy por vez.</span>
            </span>
            <Toggle checked={whatsapp} onChange={setWhatsapp} />
          </label>
          <ErrorBox message={error} />
          {msg && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{msg}</p>}
          <button type="button" className="btn-primary w-full" disabled={saving || title.trim().length < 3 || body.trim().length < 3} onClick={() => void send()}>
            {saving ? 'Publicando...' : 'Publicar aviso'}
          </button>
        </div>
      )}
      <div className="card space-y-3">
        <h2 className="font-semibold">Avisos publicados</h2>
        {!rows ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <p className="text-sm text-zinc-500">Nenhum aviso ainda. Use para avisos do dia, orientações e incentivos/bônus.</p>
        ) : (
          <ul className="space-y-2">
            {rows.map((n) => (
              <li key={n.id} className={`rounded-xl border border-zinc-200 p-3 text-sm ${n.active ? '' : 'opacity-60'}`}>
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold">
                    {COURIER_NOTICE_ICONS[n.kind]} {n.title}
                  </p>
                  <span className="shrink-0">{n.active ? <Badge tone={n.readCount >= n.targetCount ? 'green' : 'amber'}>{n.readCount}/{n.targetCount} leram</Badge> : <Badge>Fora do app</Badge>}</span>
                </div>
                <p className="whitespace-pre-line text-zinc-700">{n.body}</p>
                <p className="mt-1 text-xs text-zinc-500">
                  {COURIER_NOTICE_LABELS[n.kind]} · {n.courierName ? `só para ${n.courierName}` : 'todos'} ·{' '}
                  {new Date(n.createdAt).toLocaleString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  {n.userName ? ` · ${n.userName}` : ''}
                  {n.expiresAt ? ` · vale até ${new Date(n.expiresAt).toLocaleDateString('pt-BR', { timeZone: storeTz() })}` : ''}
                  {n.whatsappSent != null ? ` · WhatsApp: ${n.whatsappSent}` : ''}
                </p>
                {n.readers.length > 0 && <p className="text-xs text-emerald-700">Leram: {n.readers.join(', ')}</p>}
                {canManage && n.active && (
                  <button type="button" className="mt-1 text-xs text-red-600 underline" onClick={() => void archive(n.id)}>
                    Tirar do app
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
