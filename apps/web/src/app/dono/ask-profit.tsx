'use client';

import { useState } from 'react';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';
import { QUICK, ZapText } from '../app/gestao/gerente';

/** Gerente de lucro no app: as mesmas perguntas do painel e do WhatsApp. */
export function AskProfit({ tenantId }: { tenantId: string }) {
  const [question, setQuestion] = useState('');
  const [chat, setChat] = useState<{ q: string; answer: string }[]>([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function ask(q: string) {
    if (!q.trim() || asking) return;
    setAsking(true);
    setError(null);
    try {
      const r = await api<{ answer: string }>('/gestao/gerente/perguntar', { method: 'POST', tenant: tenantId, body: { question: q } });
      setChat((c) => [{ q, answer: r.answer }, ...c].slice(0, 10));
      setQuestion('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível responder agora.');
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {QUICK.map((q) => (
          <button key={q} onClick={() => void ask(q)} disabled={asking} className="rounded-full border border-zinc-300 bg-white px-3.5 py-2 text-sm disabled:opacity-50">{q}</button>
        ))}
      </div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(question); }}>
        <input className="input min-w-0 flex-1 py-3 text-base" aria-label="Sua pergunta" maxLength={500} placeholder="Qual prato devo divulgar?" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <button className="btn-primary" disabled={asking || !question.trim()}>{asking ? 'Vendo…' : 'Enviar'}</button>
      </form>
      <ErrorBox message={error} />
      {!chat.length && <p className="text-sm text-zinc-600">Toque numa pergunta pronta ou escreva a sua sobre lucro, vendas, estoque, contas e clientes.</p>}
      {chat.map((c, i) => (
        <div key={chat.length - i} className="space-y-2">
          <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-zinc-900 px-3 py-2 text-sm text-white">{c.q}</p>
          <div className="w-fit max-w-[92%] rounded-2xl rounded-bl-sm border border-zinc-200 bg-white px-3 py-2"><ZapText text={c.answer} /></div>
        </div>
      ))}
    </div>
  );
}
