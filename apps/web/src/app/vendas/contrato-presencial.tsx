'use client';

import { useRef, useState, type PointerEvent } from 'react';
import { ErrorBox } from '@/components/ui';
import { api, apiBlobUrl } from '@/lib/api';

type Point = [number, number];
const fields = [
  ['legalName', 'Razão social'], ['cnpj', 'CNPJ'], ['address', 'Endereço completo'],
  ['responsibleName', 'Nome do responsável'], ['responsibleCpf', 'CPF do responsável'],
  ['responsibleEmail', 'E-mail do cliente'], ['responsiblePhone', 'WhatsApp'], ['password', 'Senha de acesso do cliente'],
] as const;

export function ContractActions({ proposalId, signed, emailSent: initialEmailSent, paymentLink, free, onSigned, defaults }: {
  proposalId: string;
  signed: boolean;
  emailSent: boolean;
  paymentLink: string;
  /** Plano grátis: não há pagamento depois da assinatura. */
  free: boolean;
  onSigned: () => void;
  defaults: { name: string; email: string; phone: string };
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    legalName: '', cnpj: '', address: '', responsibleName: defaults.name, responsibleCpf: '',
    responsibleEmail: defaults.email, responsiblePhone: defaults.phone, password: '',
  });
  const [review, setReview] = useState<{ body: string; reviewHash: string } | null>(null);
  const [strokes, setStrokes] = useState<Point[][]>([]);
  const [consent, setConsent] = useState(false);
  const [emailSent, setEmailSent] = useState(initialEmailSent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pointer = useRef<number | null>(null);
  const path = `/sales/proposals/${proposalId}/contract`;
  const data = {
    ...form, cnpj: form.cnpj.replace(/\D/g, ''), responsibleCpf: form.responsibleCpf.replace(/\D/g, ''),
    responsiblePhone: form.responsiblePhone.replace(/\D/g, ''),
  };

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir.');
    } finally {
      setBusy(false);
    }
  }

  function point(e: PointerEvent<SVGSVGElement>): Point {
    const box = e.currentTarget.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)),
    ];
  }

  function down(e: PointerEvent<SVGSVGElement>) {
    if (pointer.current !== null || busy || e.button !== 0) return;
    pointer.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    const next = point(e);
    setStrokes((prev) => [...prev, [next]]);
  }

  function move(e: PointerEvent<SVGSVGElement>) {
    if (pointer.current !== e.pointerId || busy) return;
    const next = point(e);
    setStrokes((prev) => [...prev.slice(0, -1), [...prev[prev.length - 1]!, next]]);
  }

  function finish(e: PointerEvent<SVGSVGElement>) {
    if (pointer.current === e.pointerId) pointer.current = null;
  }

  return (
    <div className="mt-3 space-y-3">
      <ErrorBox message={error} />
      {signed ? (
        <>
          <p>{emailSent ? 'PDF enviado por e-mail.' : 'PDF guardado. Envio por e-mail pendente.'}</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost" disabled={busy} onClick={() => void run(async () => {
              const url = await apiBlobUrl(`${path}.pdf`);
              const link = document.createElement('a');
              link.href = url;
              link.download = 'contrato-restora360.pdf';
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            })}>Baixar contrato assinado</button>
            {!emailSent && <button className="btn-ghost" disabled={busy} onClick={() => void run(async () => {
              const result = await api<{ emailSent: boolean; emailError?: string }>(`${path}/email`, { method: 'POST' });
              if (!result.emailSent) throw new Error(result.emailError ?? 'O serviço de e-mail não enviou o PDF. Tente novamente.');
              setEmailSent(true);
            })}>Tentar enviar por e-mail</button>}
            <a className="btn-primary" href={paymentLink} target="_blank" rel="noreferrer">{free ? 'Abrir página do cliente' : 'Abrir proposta para pagamento'}</a>
          </div>
        </>
      ) : !open ? (
        <button className="btn-primary" onClick={() => setOpen(true)}>Coletar assinatura presencial</button>
      ) : !review ? (
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            setReview(await api(`${path}/review`, { method: 'POST', body: data }));
            setStrokes([]);
            setConsent(false);
          });
        }}>
          {fields.map(([key, label]) => (
            <label key={key} className="label">{label}
              <input className="input" required value={form[key]} minLength={key === 'password' ? 8 : undefined}
                autoComplete={key === 'password' ? 'new-password' : undefined}
                type={key === 'password' ? 'password' : key === 'responsibleEmail' ? 'email' : 'text'}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            </label>
          ))}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <button className="btn-primary" disabled={busy}>Revisar contrato com o cliente</button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => {
              setForm({ ...form, password: '' });
              setOpen(false);
            }}>Fechar</button>
          </div>
        </form>
      ) : (
        <section className="space-y-3">
          <h4 className="font-semibold">Contrato para leitura do cliente</h4>
          <div tabIndex={0} className="max-h-80 overflow-auto whitespace-pre-wrap rounded border border-zinc-200 bg-white p-3">{review.body}</div>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={consent} disabled={busy} onChange={(e) => setConsent(e.target.checked)} />
            Li o contrato, concordo com os termos e confirmo que vou assinar como responsável.
          </label>
          <h4 className="font-semibold">Assinatura do cliente</h4>
          <svg aria-label="Área para desenhar a assinatura" className="block aspect-[5/2] w-full max-w-lg touch-none rounded border border-zinc-300 bg-white"
            viewBox="0 0 500 200" preserveAspectRatio="none" onPointerDown={down} onPointerMove={move}
            onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
            {strokes.map((stroke, i) => <polyline key={i} points={stroke.map(([x, y]) => `${x * 500},${y * 200}`).join(' ')}
              stroke="#18181b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />)}
          </svg>
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost" disabled={busy} onClick={() => setStrokes([])}>Limpar</button>
            <button className="btn-ghost" disabled={busy} onClick={() => setReview(null)}>Editar dados</button>
            <button className="btn-primary" disabled={busy || !consent || !strokes.some((s) => s.length > 2)}
              onClick={() => void run(async () => {
                const result = await api<{ emailSent: boolean }>(`${path}/sign`, {
                  method: 'POST', body: { ...data, accepted: consent, reviewHash: review.reviewHash, signature: strokes.filter((s) => s.length > 1) },
                });
                setEmailSent(result.emailSent);
                setForm({ ...form, password: '' });
                onSigned();
              })}>Confirmar contrato</button>
          </div>
        </section>
      )}
    </div>
  );
}
