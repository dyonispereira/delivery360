'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ErrorBox } from '@/components/ui';
import { Wordmark } from '@/components/icons';
import { useSession } from '@/lib/session-context';

export default function LoginPage() {
  const { login } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = await login(email, password);
      router.replace(user.staffRole === 'SELLER' ? '/vendas' : user.staffRole ? '/admin' : '/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao entrar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen lg:grid-cols-[minmax(0,1.15fr)_minmax(26rem,1fr)]">
      {/* A lousa com a comanda: o mesmo que a pessoa vai encontrar do lado de dentro. */}
      <section className="flex flex-col justify-between gap-10 bg-[var(--lousa)] px-6 py-6 text-white lg:p-12">
        <Wordmark dark />
        <div className="hidden lg:block">
          <div aria-hidden className="mb-12 flex max-w-xl gap-4 border-t-[10px] border-[var(--lousa-2)] text-zinc-900">
            {[
              ['718', 'Retirada', ['1 Frango com Catupiry', '2 Suco natural'], 'bg-emerald-600 text-white', 'Pronto'],
              ['719', 'Mesa 4', ['1 Quatro Queijos', '4 Cerveja'], 'bg-amber-400', 'Em preparo'],
              ['720', 'Entrega', ['1 Calabresa', '1 Refrigerante 2L'], 'bg-[var(--brand)] text-white', 'Novo'],
            ].map(([n, where, items, tone, label]) => (
              <div key={n as string} className="comanda flex-1">
                <p className={`flex items-baseline justify-between px-3 py-1.5 ${tone}`}>
                  <span className="num text-3xl leading-none">{n}</span>
                  <span className="text-xs font-semibold">{label}</span>
                </p>
                <div className="space-y-1 px-3 py-3 text-sm">
                  <p className="font-semibold">{where}</p>
                  {(items as string[]).map((i) => (
                    <p key={i}>{i}</p>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="max-w-lg text-4xl font-bold leading-tight [font-stretch:112%]">Seu restaurante inteiro, num lugar só.</p>
          <p className="mt-4 max-w-md text-lg text-[var(--lousa-text)]">Do pedido que entra ao dinheiro que sobra no fim do mês.</p>
        </div>
        <p className="hidden text-sm text-[var(--lousa-text)] lg:block">
          Precisa de ajuda?{' '}
          <a className="text-white underline underline-offset-4" href="mailto:contato@restora360.com.br">contato@restora360.com.br</a>
        </p>
      </section>
      <section className="flex flex-col justify-center bg-white px-6 py-10 max-lg:justify-start lg:px-16">
        <form onSubmit={onSubmit} className="w-full max-w-sm space-y-5">
          <h1 className="text-3xl font-bold">Entrar</h1>
          <div>
            <label className="label" htmlFor="email">E-mail</label>
            <input id="email" type="email" className="input min-h-12 text-base" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="password">Senha</label>
            <input id="password" type="password" className="input min-h-12 text-base" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <ErrorBox message={error} />
          <button className="btn-primary min-h-12 w-full text-base" disabled={busy}>{busy ? 'Entrando...' : 'Entrar'}</button>
          <p className="text-sm text-zinc-600 lg:hidden">
            Precisa de ajuda?{' '}
            <a className="underline underline-offset-4" href="mailto:contato@restora360.com.br">contato@restora360.com.br</a>
          </p>
        </form>
      </section>
    </main>
  );
}
