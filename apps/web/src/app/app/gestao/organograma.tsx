'use client';

import { useEffect, useState } from 'react';
import { formatBRL, orgTree, sectorSummary, type OrgNode } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useCurrentTenant } from '../tenant-context';
import { br } from './shared';

interface Person {
  id: string;
  name: string;
  role: string;
  type: 'CLT' | 'PJ' | 'DIARISTA' | 'ESTAGIO';
  sector: string | null;
  managerId: string | null;
  active: boolean;
  salaryCents: number;
  dailyRateCents: number;
  transportCents: number;
  mealCents: number;
  admissionDate: string;
}

const TYPE: Record<Person['type'], string> = { CLT: 'CLT', PJ: 'PJ', DIARISTA: 'Diarista', ESTAGIO: 'Estágio' };
/** Custo fixo do mês: salário + vale-transporte + vale-alimentação. Diarista entra pela diária, fora deste total. */
const monthly = (p: Person) => (p.type === 'DIARISTA' ? 0 : p.salaryCents + p.transportCents + p.mealCents);
const pay = (p: Person) => (p.type === 'DIARISTA' ? `${formatBRL(p.dailyRateCents)}/dia` : formatBRL(p.salaryCents));

/** Organograma do restaurante e a relação de funcionários com salários. */
export function Organograma() {
  const tenant = useCurrentTenant();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Person[]>('/gestao/employees', { tenant: true })
      .then(setPeople)
      .catch((e) => setError(e.message));
  }, []);
  if (error) return <ErrorBox message={error} />;
  if (!people) return <Spinner />;

  const active = people.filter((p) => p.active);
  const tree = orgTree(active);
  const sectors = sectorSummary(active, monthly);
  const byId = new Map(people.map((p) => [p.id, p]));
  const list = [...active].sort((a, b) => (a.sector ?? '~').localeCompare(b.sector ?? '~', 'pt-BR') || b.salaryCents - a.salaryCents);
  const sum = (f: (p: Person) => number) => active.reduce((s, p) => s + f(p), 0);
  const daily = active.filter((p) => p.type === 'DIARISTA');

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 font-semibold">Organograma</h2>
          <span className="text-xs text-zinc-500">Para mudar, edite o funcionário (setor e &quot;responde a&quot;).</span>
        </div>
        {active.length === 0 ? (
          <p className="text-sm text-zinc-500">Cadastre os funcionários para montar o organograma.</p>
        ) : (
          <div className="overflow-x-auto">
            <div className="inline-block min-w-full">
              <div className="mb-3 inline-flex rounded-lg bg-zinc-900 px-4 py-2 text-white">
                <div>
                  <div className="text-sm font-semibold">Dono</div>
                  <div className="text-xs text-zinc-300">{tenant.name}</div>
                </div>
              </div>
              <Tree nodes={tree} />
            </div>
          </div>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Pessoas e custo por setor</h2>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {sectors.map((s) => (
            <div key={s.sector} className="rounded-lg border border-zinc-200 p-3">
              <p className="text-sm text-zinc-500">{s.sector}</p>
              <p className="text-lg font-semibold">{formatBRL(s.monthlyCents)}</p>
              <p className="text-xs text-zinc-500">{s.people} pessoa(s) por mês</p>
            </div>
          ))}
        </div>
      </section>

      <section className="card print-only-area space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 font-semibold">Relação de funcionários</h2>
          <button className="btn-ghost px-3 py-1 text-sm print:hidden" onClick={() => window.print()}>Imprimir</button>
        </div>
        <div className="overflow-x-auto">
          <CardTable className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="py-1">Nome</th>
                <th className="py-1">Cargo</th>
                <th className="py-1">Setor</th>
                <th className="py-1">Responde a</th>
                <th className="py-1">Contrato</th>
                <th className="py-1">Admissão</th>
                <th className="py-1 text-right">Salário</th>
                <th className="py-1 text-right">VT + VA</th>
                <th className="py-1 text-right">Custo/mês</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} className="border-t border-zinc-100">
                  <td className="py-1.5 font-medium">{p.name}</td>
                  <td className="py-1.5">{p.role}</td>
                  <td className="py-1.5">{p.sector ?? '—'}</td>
                  <td className="py-1.5 text-zinc-600">{p.managerId ? (byId.get(p.managerId)?.name ?? 'Dono') : 'Dono'}</td>
                  <td className="py-1.5">{TYPE[p.type]}</td>
                  <td className="py-1.5">{br(p.admissionDate)}</td>
                  <td className="py-1.5 text-right">{pay(p)}</td>
                  <td className="py-1.5 text-right">{formatBRL(p.transportCents + p.mealCents)}</td>
                  <td className="py-1.5 text-right font-medium">{p.type === 'DIARISTA' ? '—' : formatBRL(monthly(p))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-zinc-200 font-semibold">
                <td className="py-2" colSpan={6}>{active.length} ativo(s)</td>
                <td className="py-2 text-right">{formatBRL(sum((p) => (p.type === 'DIARISTA' ? 0 : p.salaryCents)))}</td>
                <td className="py-2 text-right">{formatBRL(sum((p) => p.transportCents + p.mealCents))}</td>
                <td className="py-2 text-right">{formatBRL(sum(monthly))}</td>
              </tr>
            </tfoot>
          </CardTable>
        </div>
        <p className="text-xs text-zinc-500">
          Custo/mês = salário + vale-transporte + vale-alimentação, sem encargos (FGTS, férias e 13º aparecem na folha).
          {daily.length > 0 && ` ${daily.length} diarista(s) ficam fora do total: pagam pela diária.`}
        </p>
      </section>
    </div>
  );
}

function Tree({ nodes }: { nodes: OrgNode<Person>[] }) {
  return (
    <ul className="space-y-2 border-l-2 border-zinc-200 pl-4">
      {nodes.map((n) => (
        <li key={n.person.id} className="relative">
          <span className="absolute -left-4 top-4 h-0.5 w-4 bg-zinc-200" aria-hidden />
          <div className="inline-flex min-w-56 items-center gap-3 rounded-lg border border-zinc-200 bg-white px-3 py-2">
            <div className="flex-1">
              <div className="text-sm font-semibold">{n.person.name}</div>
              <div className="text-xs text-zinc-500">
                {n.person.role}
                {n.person.sector && ` · ${n.person.sector}`}
              </div>
            </div>
            <div className="text-right text-xs text-zinc-600">{pay(n.person)}</div>
          </div>
          {n.reports.length > 0 && (
            <div className="mt-2">
              <Tree nodes={n.reports} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
