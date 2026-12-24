'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';

interface Issue {
  id: string;
  issue: 'CNPJ_EXISTS' | 'UNMATCHED' | 'REVERSED';
  note: string;
  at: string;
  valueCents: number;
  asaasPaymentId: string | null;
  restaurantName: string;
  seller: string;
  planName: string | null;
  billingMode: 'MONTHLY' | 'ANNUAL';
  tenant: { id: string; name: string } | null;
  openedTenantId: string | null;
}
type Action = 'LINK' | 'END_COVERAGE' | 'DONE';

/** Aviso para o super admin: pagamento do fechamento que não seguiu o caminho normal e precisa de uma decisão. */
export function PaymentIssues() {
  const [list, setList] = useState<Issue[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Issue[]>('/admin/sales/payment-issues').then(setList).catch(() => setList([]));
  }, []);
  if (!list.length) return null;

  async function resolve(i: Issue, action: Action) {
    const question = {
      LINK: `Ligar este contrato ao restaurante "${i.tenant?.name}"? Ele passa a ter o plano e os módulos contratados (os outros módulos são desligados), a mensalidade do contrato e o acesso do dono.`,
      END_COVERAGE: `Acabar com o período pago de ${i.restaurantName}? A mensalidade volta a contar a partir de hoje. O acesso continua: para tirar, suspenda o restaurante na ficha dele.`,
      DONE: 'Já resolveu por fora (devolveu ou acertou com o cliente)? O aviso some daqui e fica na auditoria.',
    }[action];
    if (saving || !window.confirm(question)) return;
    setSaving(true);
    setError(null);
    try {
      setList(await api<Issue[]>(`/admin/sales/payment-issues/${i.id}/resolve`, { method: 'POST', body: { action } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card border-red-200 bg-red-50 p-4" aria-labelledby="t-pagamentos">
      <h2 id="t-pagamentos" className="font-bold text-red-700">{list.length === 1 ? '1 pagamento de venda para resolver' : `${list.length} pagamentos de venda para resolver`}</h2>
      <ErrorBox message={error} />
      <ul className="mt-3 space-y-2 text-sm">
        {list.map((i) => (
          <li key={i.id} className="space-y-2 rounded-xl bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">{i.restaurantName}</span>
              <span className="font-semibold">{formatBRL(i.valueCents)}</span>
            </div>
            <p>{i.note}</p>
            <p className="text-xs text-zinc-600">
              {i.planName ?? 'Módulos avulsos'}{i.billingMode === 'ANNUAL' ? ' (anual à vista)' : ''} · vendedor {i.seller} · {new Date(i.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
              {i.asaasPaymentId && <> · cobrança {i.asaasPaymentId} no Asaas</>}
            </p>
            <div className="flex flex-wrap gap-2">
              {i.tenant && <button className="btn-primary" disabled={saving} onClick={() => void resolve(i, 'LINK')}>Ligar a {i.tenant.name}</button>}
              {i.issue === 'REVERSED' && i.openedTenantId && (
                <>
                  <Link className="btn-ghost" href={`/admin/restaurantes/${i.openedTenantId}`}>Abrir restaurante</Link>
                  <button className="btn-ghost" disabled={saving} onClick={() => void resolve(i, 'END_COVERAGE')}>Acabar com o período pago</button>
                </>
              )}
              <button className="btn-ghost" disabled={saving} onClick={() => void resolve(i, 'DONE')}>Já resolvi</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
