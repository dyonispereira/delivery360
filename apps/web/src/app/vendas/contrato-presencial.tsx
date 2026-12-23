'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { contractPartyProblems, formatCnpj, formatCpf, isValidCnpj, isValidCpf, normalizeBrPhone, normalizeCnpj, normalizeCpf, OWNER_UNKNOWN, type OwnerCheck } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api, apiBlobUrl } from '@/lib/api';

type Point = [number, number];
const fields = [
  ['legalName', 'Razão social'], ['cnpj', 'CNPJ'], ['address', 'Endereço completo'],
  ['responsibleName', 'Nome do responsável'], ['responsibleCpf', 'CPF do responsável'],
  ['responsibleEmail', 'E-mail do cliente'], ['responsiblePhone', 'WhatsApp'], ['password', 'Senha de acesso do cliente'],
] as const;
type FieldKey = (typeof fields)[number][0];

/** CPF e CNPJ ganham a máscara enquanto digita. */
const typed = (key: FieldKey, value: string) => (key === 'cnpj' ? formatCnpj(value) : key === 'responsibleCpf' ? formatCpf(value) : value);
/** Já dá para avisar do erro antes de sair do campo: CPF ou CNPJ com todos os números. */
const complete = (key: FieldKey, value: string) =>
  (key === 'cnpj' && normalizeCnpj(value).length === 14) || (key === 'responsibleCpf' && normalizeCpf(value).length === 11);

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
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [owner, setOwner] = useState<{ pair: string; check: OwnerCheck | null } | null>(null);
  const [review, setReview] = useState<{ body: string; reviewHash: string } | null>(null);
  const [strokes, setStrokes] = useState<Point[][]>([]);
  const [consent, setConsent] = useState(false);
  const [emailSent, setEmailSent] = useState(initialEmailSent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pointer = useRef<number | null>(null);
  const path = `/sales/proposals/${proposalId}/contract`;
  const data = {
    ...form, cnpj: normalizeCnpj(form.cnpj), responsibleCpf: normalizeCpf(form.responsibleCpf),
    responsiblePhone: normalizeBrPhone(form.responsiblePhone),
  };
  const problems = contractPartyProblems(form);
  const missing = fields.filter(([key]) => problems[key]);

  // CPF e CNPJ certos: confere na Receita se o responsável é dono da empresa.
  const { cnpj, responsibleCpf: cpf } = data;
  const name = form.responsibleName.trim();
  const pair = open && isValidCnpj(cnpj) && isValidCpf(cpf) ? `${cnpj}|${cpf}|${name}` : null;
  const ownerCheck = pair && owner?.pair === pair ? owner.check : null;
  const checking = !!pair && owner?.pair !== pair;
  useEffect(() => {
    if (!pair) return;
    let live = true;
    const timer = setTimeout(() => {
      api<OwnerCheck>('/sales/owner-check', { method: 'POST', body: { cnpj, cpf, name } })
        .then((check) => { if (live) setOwner({ pair, check }); })
        // Sem resposta não trava aqui: o servidor confere de novo na revisão.
        .catch(() => { if (live) setOwner({ pair, check: null }); });
    }, 500);
    return () => { live = false; clearTimeout(timer); };
  }, [pair, cnpj, cpf, name]);
  const blocked = missing.length > 0 || checking || ownerCheck?.status === 'MISMATCH';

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
          if (blocked) return;
          void run(async () => {
            setReview(await api(`${path}/review`, { method: 'POST', body: data }));
            setStrokes([]);
            setConsent(false);
          });
        }}>
          {fields.map(([key, label]) => {
            const problem = touched[key] || complete(key, form[key]) ? problems[key] : undefined;
            return (
            <label key={key} className="label">{label}
              <input className="input" required value={form[key]} minLength={key === 'password' ? 8 : undefined}
                autoComplete={key === 'password' ? 'new-password' : undefined}
                type={key === 'password' ? 'password' : key === 'responsibleEmail' ? 'email' : 'text'}
                inputMode={key === 'responsibleCpf' ? 'numeric' : key === 'responsiblePhone' ? 'tel' : undefined}
                aria-invalid={!!problem}
                onBlur={() => setTouched((prev) => ({ ...prev, [key]: true }))}
                onChange={(e) => setForm({ ...form, [key]: typed(key, e.target.value) })} />
              {problem && <span className="mt-1 block text-xs font-normal text-red-600">{problem}</span>}
            </label>
            );
          })}
          {pair && (
            <p role="status" className={`rounded-lg border p-2 sm:col-span-2 ${
              ownerCheck?.status === 'MATCH' ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : ownerCheck?.status === 'MISMATCH' ? 'border-red-200 bg-red-50 text-red-700'
              : checking ? 'border-zinc-200 text-zinc-600' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
              {checking ? 'Conferindo na Receita se o CPF é do dono do CNPJ…' : (ownerCheck ?? OWNER_UNKNOWN).message}
            </p>
          )}
          {missing.length > 0 && (
            <p className="text-xs text-zinc-500 sm:col-span-2">Para continuar, falta acertar: {missing.map(([, label]) => label).join(', ')}.</p>
          )}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <button className="btn-primary" disabled={busy || blocked}>Revisar contrato com o cliente</button>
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
          <svg aria-label="Área para desenhar a assinatura" className="block aspect-[5/2] w-full max-w-lg touch-none rounded border border-zinc-300 bg-[#fff]"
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
