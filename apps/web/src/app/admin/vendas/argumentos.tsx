'use client';

import { useEffect, useState } from 'react';
import { Badge, ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';

interface Row {
  kind: 'plan' | 'module';
  key: string;
  name: string;
  active: boolean;
  pitch: string;
  results: string[];
  hook?: string;
  custom: boolean;
}

/** Admin → Vendas: texto que o vendedor vê ao lado de cada plano e módulo. Vazio volta para o padrão. */
export function PitchEditor() {
  const [data, setData] = useState<{ plans: Row[]; modules: Row[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    void api<{ plans: Row[]; modules: Row[] }>('/admin/sales/pitches').then(setData).catch(() => undefined);
  }, []);

  if (!data) return null;
  const update = (row: Row) =>
    setData((d) => d && { plans: d.plans.map((r) => (r.kind === row.kind && r.key === row.key ? row : r)), modules: d.modules.map((r) => (r.kind === row.kind && r.key === row.key ? row : r)) });

  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Argumentos de venda</h2>
        <p className="text-sm text-zinc-500">
          O vendedor vê este texto ao lado do plano ou módulo escolhido. Escreva com foco no resultado para o restaurante, sem prometer número
          (faturamento, pedidos ou lucro dependem de cada operação). Campo vazio usa o texto padrão.
        </p>
      </div>
      {[['Planos', data.plans], ['Módulos avulsos', data.modules]].map(([title, rows]) => (
        <div key={title as string} className="space-y-2">
          <h3 className="text-sm font-semibold text-zinc-600">{title as string}</h3>
          {(rows as Row[]).map((r) => (
            <PitchRow key={`${r.kind}:${r.key}`} row={r} open={open === `${r.kind}:${r.key}`} onToggle={() => setOpen((o) => (o === `${r.kind}:${r.key}` ? null : `${r.kind}:${r.key}`))} onSaved={update} />
          ))}
        </div>
      ))}
    </section>
  );
}

function PitchRow({ row, open, onToggle, onSaved }: { row: Row; open: boolean; onToggle: () => void; onSaved: (r: Row) => void }) {
  const [pitch, setPitch] = useState(row.pitch);
  const [results, setResults] = useState(row.results.join('\n'));
  const [hook, setHook] = useState(row.hook ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function save(body: { pitch: string; results: string[]; hook: string }) {
    if (saving) return;
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      const r = await api<Row>(`/admin/sales/pitches/${row.kind}/${row.key}`, { method: 'PUT', body });
      onSaved(r);
      setPitch(r.pitch);
      setResults(r.results.join('\n'));
      setHook(r.hook ?? '');
      setMsg(r.custom ? 'Salvo.' : 'Voltou ao texto padrão.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={`rounded-xl border border-zinc-200 ${row.active ? '' : 'opacity-60'}`}>
      <button type="button" className="flex w-full items-center justify-between gap-2 p-3 text-left text-sm" onClick={onToggle} aria-expanded={open}>
        <span className="min-w-0">
          <b>{row.name}</b> {row.custom ? <Badge tone="amber">personalizado</Badge> : <Badge>padrão</Badge>}
          {!open && <span className="block truncate text-zinc-500">{row.pitch || 'Sem texto.'}</span>}
        </span>
        <span className="text-zinc-400">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="space-y-2 border-t border-zinc-100 p-3">
          <label className="block">
            <span className="label">Do que se trata</span>
            <textarea className="input" rows={3} maxLength={800} value={pitch} onChange={(e) => setPitch(e.target.value)} />
          </label>
          <label className="block">
            <span className="label">Resultado esperado (um por linha, até 8)</span>
            <textarea className="input" rows={4} value={results} onChange={(e) => setResults(e.target.value)} />
          </label>
          {row.kind === 'plan' && (
            <label className="block">
              <span className="label">Pergunta para puxar a conversa</span>
              <input className="input" maxLength={200} value={hook} onChange={(e) => setHook(e.target.value)} />
            </label>
          )}
          <ErrorBox message={error} />
          {msg && <p className="text-sm text-emerald-700">{msg}</p>}
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={saving} onClick={() => save({ pitch, results: results.split('\n').map((l) => l.trim()).filter(Boolean), hook })}>
              {saving ? 'Salvando...' : 'Salvar texto'}
            </button>
            {row.custom && (
              <button className="btn-ghost" disabled={saving} onClick={() => save({ pitch: '', results: [], hook: '' })}>Voltar ao padrão</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
