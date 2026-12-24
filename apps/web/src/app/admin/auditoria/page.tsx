'use client';

import { useEffect, useState } from 'react';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { ACTION_LABEL } from './labels';

interface Log {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  tenantId: string | null;
  createdAt: string;
  after: { reason?: string; via?: string; ip?: string; } | null;
  user: { name: string; email: string } | null;
}

export default function AuditPage() {
  const [logs, setLogs] = useState<Log[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [kind, setKind] = useState<'mudancas' | 'acessos'>('mudancas');

  useEffect(() => {
    let current = true;
    setLogs(null);
    setError(null);
    api<Log[]>(`/admin/audit-logs?take=200&tipo=${kind}`)
      .then((l) => current && setLogs(l))
      .catch((e) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [kind]);

  const detail = (l: Log) =>
    kind === 'acessos'
      ? [l.after?.reason, l.after?.via === 'google' ? 'pelo Google' : null, l.after?.ip && `IP ${l.after.ip}`].filter(Boolean).join(' · ')
      : `${l.entity}${l.entityId ? ` · ${l.entityId}` : ''}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Auditoria</h1>
        <div className="flex gap-2" role="group" aria-label="O que mostrar">
          <button className={kind === 'mudancas' ? 'btn-dark' : 'btn-ghost'} aria-pressed={kind === 'mudancas'} onClick={() => setKind('mudancas')}>Mudanças</button>
          <button className={kind === 'acessos' ? 'btn-dark' : 'btn-ghost'} aria-pressed={kind === 'acessos'} onClick={() => setKind('acessos')}>Acessos ao sistema</button>
        </div>
      </div>
      <ErrorBox message={error} />
      {!logs ? (
        !error && <Spinner />
      ) : logs.length === 0 ? (
        <p className="card text-sm text-zinc-500">Nada registrado ainda.</p>
      ) : (
        <div className="card overflow-x-auto p-0">
          <CardTable titleCol={2} className="w-full text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-left text-zinc-600">
              <tr>
                <th className="px-4 py-2 font-medium">Quando</th>
                <th className="px-4 py-2 font-medium">Quem</th>
                <th className="px-4 py-2 font-medium">O quê</th>
                <th className="px-4 py-2 font-medium">Detalhe</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id} className="border-b border-zinc-100 last:border-0">
                  <td className="whitespace-nowrap px-4 py-2">{new Date(l.createdAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</td>
                  <td className="px-4 py-2">{l.user?.name ?? 'Sistema'}{kind === 'acessos' && l.user && <span className="block text-xs text-zinc-500">{l.user.email}</span>}</td>
                  <td className="px-4 py-2">{ACTION_LABEL[l.action] ?? l.action}</td>
                  <td className="px-4 py-2 text-xs text-zinc-500">{detail(l)}</td>
                </tr>
              ))}
            </tbody>
          </CardTable>
        </div>
      )}
    </div>
  );
}
