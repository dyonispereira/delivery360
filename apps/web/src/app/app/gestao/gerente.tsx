'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { PROFIT_AI_DAILY_LIMIT, PROFIT_MENU } from '@delivery360/shared';
import { CloseX, ErrorBox, Spinner } from '@/components/ui';
import { api, apiBlobUrl } from '@/lib/api';

interface Config {
  phones: string[];
  menuEnabled: boolean;
  menuHour: number;
  whatsappConnected: boolean;
  usage: { questions: number; aiQuestions: number; costMicros: number; aiLeftToday: number; aiEnabled: boolean };
}
interface Reply {
  answer: string;
  usedAi: boolean;
  aiLeft: number;
}

/** Mesmas perguntas (e a mesma ordem) do menu que chega no WhatsApp. */
export const QUICK = PROFIT_MENU.map((o) => o.question);

const INCOMING: Record<string, string> = {
  ON: 'Pronto: o WhatsApp da loja já responde esses números.',
  NO_WHATSAPP: 'Salvo. Conecte o WhatsApp da loja (Loja online > Dados da loja) e salve de novo para ligar as respostas.',
  NOT_CONFIGURED: 'Salvo. Falta a Restora360 ligar o recebimento de mensagens no servidor; avise o suporte.',
  FAILED: 'Salvo, mas o servidor de WhatsApp não respondeu agora. Tente salvar de novo em instantes.',
  OFF: 'Salvo. Nenhum celular autorizado: o gerente responde só aqui no painel.',
};

/** Texto do WhatsApp (*negrito* e _itálico_) na tela. */
export function ZapText({ text }: { text: string }) {
  return (
    <div className="space-y-0.5 text-sm leading-relaxed">
      {text.split('\n').map((line, i) => (
        <p key={i} className={line ? '' : 'h-2'}>
          {line.split(/(\*[^*]+\*|_[^_]+_)/g).map((part, j) => (
            <Fragment key={j}>
              {part.startsWith('*') && part.endsWith('*') && part.length > 2 ? (
                <strong>{part.slice(1, -1)}</strong>
              ) : part.startsWith('_') && part.endsWith('_') && part.length > 2 ? (
                <em className="text-zinc-500">{part.slice(1, -1)}</em>
              ) : (
                part
              )}
            </Fragment>
          ))}
        </p>
      ))}
    </div>
  );
}

/** Gestão > Gerente de lucro: pergunte o lucro aqui ou pelo WhatsApp da loja. */
export function Gerente() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [chat, setChat] = useState<{ q: string; r: Reply }[]>([]);
  const [asking, setAsking] = useState(false);
  const [phones, setPhones] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [menuEnabled, setMenuEnabled] = useState(true);
  const [menuHour, setMenuHour] = useState(9);
  const [busy, setBusy] = useState<'previa' | 'enviar' | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Config>('/gestao/gerente', { tenant: true })
      .then((c) => {
        setCfg(c);
        setPhones(c.phones.map((p) => p.replace(/^55/, '')).join('\n'));
        setMenuEnabled(c.menuEnabled);
        setMenuHour(c.menuHour);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const ask = async (q: string) => {
    if (!q.trim() || asking) return;
    setAsking(true);
    setError(null);
    try {
      const r = await api<Reply>('/gestao/gerente/perguntar', { method: 'POST', tenant: true, body: { question: q } });
      setChat((c) => [{ q, r }, ...c].slice(0, 10));
      setQuestion('');
      setCfg((c) => (c ? { ...c, usage: { ...c.usage, aiLeftToday: r.aiLeft } } : c));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAsking(false);
    }
  };

  const savePhones = async () => {
    setSaving(true);
    setSaved(null);
    setError(null);
    try {
      const list = phones.split(/[\n,;]/).map((p) => p.trim()).filter(Boolean);
      const r = await api<{ phones: string[]; incoming: string }>('/gestao/gerente', { method: 'PUT', tenant: true, body: { phones: list, menuEnabled, menuHour } });
      setSaved(INCOMING[r.incoming] ?? 'Salvo.');
      setCfg((c) => (c ? { ...c, phones: r.phones, menuEnabled, menuHour } : c));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openPreview = async () => {
    setBusy('previa');
    setError(null);
    try {
      setPreview(await apiBlobUrl('/gestao/gerente/imagem.jpg'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const closePreview = () => {
    if (preview) URL.revokeObjectURL(preview);
    setPreview(null);
  };

  const sendNow = async () => {
    setBusy('enviar');
    setSaved(null);
    setError(null);
    try {
      const r = await api<{ sent: number; failed: number }>('/gestao/gerente/menu/enviar', { method: 'POST', tenant: true });
      if (r.failed) setError(`O menu saiu para ${r.sent} celular(es) e falhou em ${r.failed}. Confira o número e o WhatsApp da loja.`);
      else setSaved(`Menu enviado para ${r.sent} celular(es). Responda com um número para testar.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!cfg && !error) return <Spinner />;

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_340px]" data-testid="gerente-lucro">
      <section className="card space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Gerente de lucro</h2>
          <p className="text-sm text-zinc-600">
            Pergunte sobre lucro, vendas por dia, estoque, contas, clientes e entregas. As contas são feitas pelo sistema com os dados da loja. Comece pela análise geral: ela mostra também o que falta cadastrar.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {QUICK.map((q) => (
            <button key={q} onClick={() => ask(q)} disabled={asking} className="rounded-full border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-50">
              {q}
            </button>
          ))}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            ask(question);
          }}
        >
          <input
            className="input flex-1"
            maxLength={500}
            placeholder="Ex.: qual prato devo divulgar esta semana?"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button className="btn-primary" disabled={asking || !question.trim()}>
            {asking ? 'Pensando…' : 'Perguntar'}
          </button>
        </form>
        <ErrorBox message={error} />
        <div className="space-y-3">
          {chat.map((c, i) => (
            <div key={i} className="space-y-2">
              <div className="on-dark ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-[var(--noite)] px-3 py-2 text-sm text-white">{c.q}</div>
              <div className="w-fit max-w-[90%] rounded-2xl rounded-bl-sm bg-emerald-50 px-3 py-2 ring-1 ring-emerald-100">
                <ZapText text={c.r.answer} />
                <p className="mt-1 text-xs text-zinc-400">{c.r.usedAi ? 'Resposta escrita pela IA com os números do sistema' : 'Resposta pronta do sistema'}</p>
              </div>
            </div>
          ))}
          {!chat.length && <p className="text-sm text-zinc-500">Toque numa pergunta pronta ou escreva a sua.</p>}
        </div>
      </section>

      {cfg && (
        <aside className="space-y-4">
          <div className="card space-y-3">
            <h3 className="font-semibold">Perguntar pelo WhatsApp</h3>
            <p className="text-sm text-zinc-600">
              Os celulares abaixo podem mandar a pergunta para o WhatsApp da loja e recebem a resposta na hora. Os outros clientes seguem no atendimento normal.
            </p>
            {!cfg.whatsappConnected && <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-800">O WhatsApp da loja não está conectado.</p>}
            <label className="label" htmlFor="gerente-phones">Celulares do dono e do gerente (DDD + número, um por linha)</label>
            <textarea id="gerente-phones" className="input h-24" value={phones} onChange={(e) => setPhones(e.target.value)} placeholder="65 99999-0000" />
            <div className="space-y-2 rounded-lg border border-zinc-200 p-3">
              <label className="flex items-start gap-2 text-sm font-medium">
                <input type="checkbox" className="mt-1" checked={menuEnabled} onChange={(e) => setMenuEnabled(e.target.checked)} />
                <span>
                  Mandar o menu todo dia para esses celulares
                  <span className="block font-normal text-zinc-600">Chega em imagem, com a sua logo. Responda com o número (ou vários: 1, 3 e 5) e receba cada resumo em imagem.</span>
                </span>
              </label>
              {menuEnabled && (
                <div className="flex items-center gap-2 text-sm">
                  <label htmlFor="gerente-hora">Horário</label>
                  <select id="gerente-hora" className="input w-auto" value={menuHour} onChange={(e) => setMenuHour(Number(e.target.value))}>
                    {Array.from({ length: 15 }, (_, i) => i + 6).map((h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, '0')}:00
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <button className="btn-primary w-full" onClick={savePhones} disabled={saving}>
              {saving ? 'Salvando…' : 'Salvar'}
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button className="btn-ghost" onClick={openPreview} disabled={!!busy}>
                {busy === 'previa' ? 'Montando…' : 'Ver o menu'}
              </button>
              <button className="btn-ghost" onClick={sendNow} disabled={!!busy || !cfg.whatsappConnected || !cfg.phones.length}>
                {busy === 'enviar' ? 'Enviando…' : 'Enviar agora'}
              </button>
            </div>
            {saved && <p className="text-sm text-emerald-700">{saved}</p>}
          </div>
          <div className="card space-y-1 text-sm text-zinc-600">
            <h3 className="font-semibold text-zinc-900">Uso este mês</h3>
            <p>{cfg.usage.questions} pergunta(s), {cfg.usage.aiQuestions} com IA.</p>
            <p>
              {cfg.usage.aiEnabled
                ? `Perguntas livres com IA hoje: ${cfg.usage.aiLeftToday} de ${PROFIT_AI_DAILY_LIMIT}. Depois disso a resposta sai pronta.`
                : 'IA desligada: as respostas saem prontas do sistema.'}
            </p>
            <p className="text-xs text-zinc-400">Lucro dos pratos = venda − custo da ficha técnica − taxas. Não inclui aluguel e salários.</p>
          </div>
        </aside>
      )}

      {preview && (
        <div className="veil fixed inset-0 z-40 flex items-end justify-center sm:items-center">
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 sm:rounded-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-semibold">Como o menu chega no WhatsApp</h3>
              <CloseX onClick={closePreview} />
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={preview} alt="Menu do gerente de lucro com as opções numeradas" className="w-full rounded-lg" />
          </div>
        </div>
      )}
    </div>
  );
}
