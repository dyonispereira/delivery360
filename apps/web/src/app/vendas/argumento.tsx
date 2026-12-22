'use client';

import { commissionPitch, type CommissionRate } from '@delivery360/shared';

export interface Pitch {
  pitch: string;
  results: string[];
  hook?: string;
}

/**
 * Painel ao lado do plano escolhido: do que se trata e o que o restaurante ganha,
 * para o vendedor apresentar com o cliente olhando a mesma tela.
 */
export function PitchPanel({ plan, extras, commission }: {
  plan: { name: string; pitch?: Pitch } | null;
  extras: { name: string; pitch?: Pitch }[];
  commission: CommissionRate;
}) {
  const fee = commissionPitch(commission);
  const main = plan?.pitch?.pitch ? plan : null;
  const mods = extras.filter((m) => m.pitch?.pitch);
  if (!main && mods.length === 0) {
    return (
      <aside className="rounded-2xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-500">
        Escolha um plano ou módulos para ver como apresentar ao cliente.
      </aside>
    );
  }
  return (
    <aside
      key={`${main?.name ?? ''}|${mods.map((m) => m.name).join(',')}`}
      className="space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-4 text-sm"
      aria-live="polite"
    >
      {main && (
        <>
          <div>
            <p className="font-semibold text-zinc-900">Por que o {main.name}</p>
            <p className="mt-1 leading-relaxed text-zinc-800">{main.pitch!.pitch}</p>
          </div>
          {main.pitch!.results.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-zinc-500">O que o restaurante ganha</p>
              <ul className="mt-1 space-y-1.5">
                {main.pitch!.results.map((r) => (
                  <li key={r} className="flex gap-2">
                    <span aria-hidden className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded bg-emerald-600 text-xs font-bold text-white">✓</span>
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {mods.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-zinc-500">{main ? 'E com os avulsos' : 'O que o restaurante ganha'}</p>
          <ul className="mt-1 space-y-2">
            {mods.map((m) => (
              <li key={m.name}>
                <b>{m.name}:</b> {m.pitch!.pitch}
                {m.pitch!.results.length > 0 && <span className="block text-zinc-600">{m.pitch!.results.join(' ')}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="rounded-xl bg-emerald-50 p-2 text-emerald-900 ring-1 ring-emerald-200">
        <p className="font-semibold">{fee.title}</p>
        <p>{fee.text}</p>
      </div>
      {main?.pitch?.hook && (
        <p className="rounded-xl bg-white/80 p-2 text-zinc-700 ring-1 ring-orange-100">
          <span className="font-semibold">Pergunte ao cliente:</span> “{main.pitch.hook}”
        </p>
      )}
      <p className="text-xs text-zinc-400">O resultado depende da operação de cada restaurante: mostre o caminho, sem prometer número.</p>
    </aside>
  );
}
