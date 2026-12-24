'use client';

import { Icon } from '@/components/icons';
import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatBRL, ORDER_STATUS_LABELS, parseBRL, PAYMENT_METHOD_LABELS, RATING_LABELS, TIP_MAX_CENTS, TIP_MIN_CENTS, type OrderStatus, type OrderTracking } from '@delivery360/shared';
import { api, ApiError } from '@/lib/api';
import { ErrorBox, Spinner } from '@/components/ui';
import { LiveMap } from '@/components/live-map';
import { CardFields, cardError, emptyCard, payOrderCard, type CardState } from '@/components/card-form';
import { LoyaltyOrderCard } from '@/components/loyalty';
import { CustomerDeliveryChat } from '@/components/delivery-chat';
import { setStoreTz, storeTz } from '@/lib/timezone';

const DELIVERY_STEPS: OrderStatus[] = ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED'];

/** Nome da etapa para o cliente (entrega pronta = esperando o motoboy retirar). */
const stepLabel = (s: OrderStatus, type: string) =>
  s === 'COMPLETED' && type === 'PICKUP' ? 'Retirado' : s === 'READY' && type === 'DELIVERY' ? 'Pronto · aguardando motoboy' : s === 'OUT_FOR_DELIVERY' ? 'A caminho' : s === 'COMPLETED' ? 'Entregue' : ORDER_STATUS_LABELS[s];
const PICKUP_STEPS: OrderStatus[] = ['PAID', 'IN_PREPARATION', 'READY', 'COMPLETED'];
const FINAL: OrderStatus[] = ['COMPLETED', 'CANCELLED'];

export default function TrackingPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const [order, setOrder] = useState<OrderTracking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [simulating, setSimulating] = useState(false);
  // Cartão: só em memória. O erro do checkout (cartão recusado) chega pela URL.
  const [cardData, setCardData] = useState<CardState>(() => emptyCard());
  const [cardMsg, setCardMsg] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);

  useEffect(() => {
    const msg = new URLSearchParams(window.location.search).get('cartao');
    if (msg) {
      setCardMsg(msg);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  async function payCard() {
    const bad = cardError(cardData);
    if (bad) return setCardMsg(bad);
    setPaying(true);
    setCardMsg(null);
    try {
      setOrder(await payOrderCard(code, cardData, order?.payment ?? null));
      setCardData(emptyCard());
    } catch (e) {
      setCardMsg((e as ApiError).message);
    } finally {
      setPaying(false);
    }
  }

  const [offline, setOffline] = useState(false);
  const load = useCallback(() => {
    api<OrderTracking>(`/public/orders/${encodeURIComponent(code)}`)
      .then((o) => {
        setStoreTz(o.store?.timezone);
        setOrder(o);
        setError(null);
        setOffline(false);
      })
      .catch((e: ApiError) => {
        // Sem sinal: mantém a última situação na tela e avisa; volta sozinho quando reconectar.
        if (!e.status) setOffline(true);
        else setError(e.status === 404 ? 'Pedido não encontrado.' : e.message);
      });
  }, [code]);

  useEffect(() => {
    load();
    // Ao voltar para a página ou reconectar, busca a situação atual no servidor.
    const resume = () => {
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [load]);

  // Atualiza sozinho enquanto o pedido está em andamento (mais rápido enquanto espera o PIX).
  useEffect(() => {
    // Concluído com PIX de gorjeta aberto: continua atualizando até confirmar.
    const waitingTip = order?.tip?.status === 'PENDING';
    if (!order || (FINAL.includes(order.status) && !waitingTip)) return;
    // Mais rápido enquanto espera o PIX e enquanto o motoboy está a caminho (mapa ao vivo).
    const fast = order.status === 'AWAITING_PAYMENT' || order.status === 'OUT_FOR_DELIVERY' || waitingTip;
    // Entrega em andamento também atualiza rápido, para a etapa avançar sem recarregar a página.
    const t = setInterval(load, fast || order.type === 'DELIVERY' ? 5000 : 15000);
    return () => clearInterval(t);
  }, [order, load]);

  async function simulate() {
    setSimulating(true);
    try {
      setOrder(await api<OrderTracking>(`/public/orders/${encodeURIComponent(code)}/simulate-payment`, { method: 'POST' }));
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setSimulating(false);
    }
  }

  if (error && !order) {
    return (
      <main className="mx-auto max-w-lg p-6">
        <ErrorBox message={error} />
      </main>
    );
  }
  if (!order) return <Spinner />;

  const steps = order.type === 'DELIVERY' ? DELIVERY_STEPS : PICKUP_STEPS;
  /** Horário em que o pedido chegou na etapa (último registro dela no histórico). */
  const stepTime = (s: OrderStatus) => {
    const at = [...order.history].reverse().find((h) => h.status === s)?.createdAt;
    return at ? new Date(at).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' }) : null;
  };
  const current = steps.indexOf(order.status);
  const pix = order.paymentMethod === 'PIX' && order.payment;
  const card = order.paymentMethod === 'CREDIT_CARD' && order.payment;
  const expired = order.payment?.status === 'EXPIRED';

  return (
    <main className="mx-auto max-w-lg space-y-4 p-4 pb-10">
      {/* A resposta que a pessoa veio buscar, em letra grande: onde está o meu pedido. */}
      <header className="-mx-4 -mt-4 bg-[image:var(--grad-night)] px-5 pb-6 pt-4 text-white sm:mx-0 sm:mt-0 sm:rounded-2xl">
        <div className="flex items-center justify-between gap-3 text-sm">
          {order.store ? (
            <Link href={`/loja/${order.store.slug}`} className="inline-flex min-h-10 items-center gap-1 underline underline-offset-4">
              <Icon name="chevronLeft" className="h-4 w-4" /> {order.store.displayName}
            </Link>
          ) : (
            <span />
          )}
          <span className="num text-xl">{order.number}</span>
        </div>
        <p className="mt-4 text-sm text-[var(--noite-text)]">{order.customerName.split(' ')[0]}, seu pedido está assim:</p>
        <h1 className="mt-1 text-3xl font-bold leading-tight">{expired ? 'Pagamento expirado' : stepLabel(order.status, order.type)}</h1>
        {current >= 0 && order.status !== 'CANCELLED' && (
          <div className="mt-4 flex gap-1" aria-hidden>
            {steps.map((s, i) => (
              <span key={s} className={`h-2 flex-1 rounded-sm ${i <= current ? 'bg-amber-300' : 'bg-white/20'}`} />
            ))}
          </div>
        )}
      </header>

      <ErrorBox message={error} />

      {/* Aguardando o Pix sem nada a dizer aqui: não mostra um cartão vazio. */}
      <section className="card empty:hidden">
        {offline && <p role="status" className="mt-1 text-xs font-medium text-red-700">Sem conexão. Atualizamos sozinhos assim que a internet voltar.</p>}
        {order.status !== 'AWAITING_PAYMENT' && order.status !== 'CANCELLED' && (
          <ol className="space-y-3">
            {steps.map((s, i) => (
              <li key={s} className="flex items-center gap-3 text-sm">
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    i <= current ? 'bg-emerald-600 text-white' : 'bg-zinc-200 text-zinc-600'
                  }`}
                >
                  {i < current || order.status === 'COMPLETED' ? <Icon name="check" className="h-4 w-4" strokeWidth={2.6} /> : i + 1}
                </span>
                <span className={i <= current ? 'font-medium' : 'text-zinc-500'}>
                  {stepLabel(s, order.type)}
                </span>
                {i <= current && stepTime(s) && <span className="ml-auto text-xs text-zinc-500">{stepTime(s)}</span>}
              </li>
            ))}
          </ol>
        )}
        {order.deliveryIssue && (
          <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            O entregador não conseguiu concluir a entrega. O restaurante vai falar com você para combinar.
          </p>
        )}
        {order.status === 'OUT_FOR_DELIVERY' && order.courierName && (
          <p className="mt-4 text-sm font-medium"><Icon name="bike" className="mr-1 inline h-5 w-5 align-[-4px]" /> {order.courierName} está levando seu pedido.</p>
        )}
        {order.scheduledFor && !FINAL.includes(order.status) ? (
          <p className="mt-4 rounded-xl bg-sky-50 px-3 py-2 text-sm font-medium text-sky-900">
            {order.type === 'PICKUP' ? 'Retirada' : 'Entrega'} agendada para{' '}
            {new Date(order.scheduledFor).toLocaleString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: storeTz() })}.
            {order.status === 'PAID' && ' A cozinha começa perto do horário.'}
          </p>
        ) : (
          order.store &&
          !FINAL.includes(order.status) &&
          order.status !== 'AWAITING_PAYMENT' && <p className="mt-4 text-sm text-zinc-500">Tempo estimado: cerca de {order.store.estimatedMinutes} minutos.</p>
        )}
      </section>

      {order.type === 'DELIVERY' && order.status === 'OUT_FOR_DELIVERY' && <CustomerDeliveryChat code={code} />}

      {order.map && (
        <section className="card space-y-2">
          <h2 className="font-semibold">Acompanhe no mapa</h2>
          <LiveMap
            courier={order.courierLocation}
            courierName={order.courierName}
            store={order.map.store}
            destination={order.map.destination}
            storeName={order.store?.displayName}
          />
          {order.status !== 'OUT_FOR_DELIVERY' ? (
            <p className="text-xs text-zinc-500">O entregador aparece no mapa, em movimento, assim que sair com o seu pedido.</p>
          ) : order.courierLocation ? (
            <p className="text-xs text-zinc-500">
              Ao vivo · atualizado às {new Date(order.courierLocation.at).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </p>
          ) : (
            <p className="text-xs text-zinc-500">Aguardando o sinal do celular do entregador. O mapa atualiza sozinho.</p>
          )}
        </section>
      )}

      {order.status === 'COMPLETED' && (order.canRate || order.rating) && <RatingCard order={order} code={code} onSaved={setOrder} />}
      {(order.canTip || order.tip?.status === 'PAID') && order.tipCourierName && <TipCard order={order} code={code} onSaved={setOrder} />}
      <LoyaltyOrderCard order={order} />

      {pix && order.status === 'AWAITING_PAYMENT' && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Pague com PIX para confirmar</h2>
          {order.payment?.pixCheckoutUrl && !order.payment.pixCopyPaste ? (
            <a className="btn-primary block text-center" href={order.payment.pixCheckoutUrl} target="_blank" rel="noopener noreferrer">
              Abrir Pix no Asaas
            </a>
          ) : (
            <>
              <p className="text-sm text-zinc-600">
                {order.payment?.pixQrImage ? 'Aponte a câmera do app do banco para o QR Code ou copie o código e cole em “PIX copia e cola”.' : 'Copie o código abaixo e cole no app do seu banco, em “PIX copia e cola”.'}
                {order.payment?.expiresAt && (
                  <> O código vale até {new Date(order.payment.expiresAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })}.</>
                )}
              </p>
              {order.payment?.pixQrImage && <PixQr image={order.payment.pixQrImage} />}
              <textarea readOnly className="input font-mono text-xs" rows={3} value={order.payment?.pixCopyPaste ?? ''} />
              <button
                className="btn-primary w-full"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(order.payment?.pixCopyPaste ?? '');
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2500);
                  } catch {
                    /* sem permissão de área de transferência: o cliente copia manualmente */
                  }
                }}
              >
                {copied ? 'Copiado!' : 'Copiar código PIX'}
              </button>
            </>
          )}
          <p className="text-xs text-zinc-500">Esta página atualiza sozinha quando o pagamento for confirmado.</p>
          {order.payment?.canSimulate && (
            <button className="btn-ghost w-full" disabled={simulating} onClick={simulate}>
              {simulating ? 'Confirmando...' : 'Simular pagamento (ambiente de teste)'}
            </button>
          )}
        </section>
      )}

      {card && order.status === 'AWAITING_PAYMENT' && order.payment?.cardForm && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Pague com cartão para confirmar</h2>
          <p className="text-sm text-zinc-600">
            {cardMsg ? 'O pagamento não foi aprovado. Confira os dados ou use outro cartão.' : 'Digite os dados do cartão para concluir o pedido.'}
            {order.payment?.expiresAt && (
              <> O pagamento fica aberto até {new Date(order.payment.expiresAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })}.</>
            )}
          </p>
          {cardMsg && <ErrorBox message={cardMsg} />}
          <CardFields value={cardData} onChange={setCardData} idPrefix="order-card" />
          <button className="btn-primary w-full" disabled={paying} onClick={payCard}>
            {paying ? 'Processando pagamento...' : `Pagar ${formatBRL(order.totalCents)}`}
          </button>
        </section>
      )}

      <section className="card">
        <h2 className="mb-2 font-semibold">Itens</h2>
        <ul className="divide-y divide-zinc-100 text-sm">
          {order.items.map((i, idx) => (
            <li key={idx} className="flex justify-between gap-3 py-2">
              <div>
                <p>
                  {i.quantity}× {i.name}
                </p>
                {i.options.length > 0 && <p className="text-xs text-zinc-500">{i.options.map((o) => o.name).join(', ')}</p>}
                {i.notes && <p className="text-xs text-zinc-500">Obs.: {i.notes}</p>}
              </div>
              <span className="shrink-0">{formatBRL(i.totalCents)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-2 space-y-1 border-t border-zinc-200 pt-2 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{formatBRL(order.subtotalCents)}</dd></div>
          {order.promoDiscountCents > 0 && (
            <div className="flex justify-between text-emerald-700"><dt>Você economizou com as promoções</dt><dd>{formatBRL(order.promoDiscountCents)}</dd></div>
          )}
          {order.type === 'DELIVERY' && <div className="flex justify-between"><dt>Entrega</dt><dd>{formatBRL(order.deliveryFeeCents)}</dd></div>}
          {order.discountCents > 0 && (
            <div className="flex justify-between text-emerald-700"><dt>Cupom {order.couponCode}</dt><dd>−{formatBRL(order.discountCents)}</dd></div>
          )}
          {order.platformDiscountCents > 0 && (
            <div className="flex justify-between text-emerald-700"><dt>Desconto especial</dt><dd>−{formatBRL(order.platformDiscountCents)}</dd></div>
          )}
          {!!order.clubDiscountCents && (
            <div className="flex justify-between text-emerald-700"><dt>Clube {order.clubLevelName}</dt><dd>−{formatBRL(order.clubDiscountCents)}</dd></div>
          )}
          {!!order.referralDiscountCents && (
            <div className="flex justify-between text-emerald-700"><dt>Indicação de amigo</dt><dd>−{formatBRL(order.referralDiscountCents)}</dd></div>
          )}
          {!!order.cashbackUsedCents && (
            <div className="flex justify-between text-emerald-700"><dt>Cashback usado</dt><dd>−{formatBRL(order.cashbackUsedCents)}</dd></div>
          )}
          {!!order.rewardDiscountCents && (
            <div className="flex justify-between text-emerald-700"><dt>Prêmio: {order.rewardName} ({order.pointsSpent} pts)</dt><dd>−{formatBRL(order.rewardDiscountCents)}</dd></div>
          )}
          <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{formatBRL(order.totalCents)}</dd></div>
          <div className="flex justify-between gap-4 text-zinc-500">
            <dt>Pagamento</dt>
            <dd className="text-right">
              {PAYMENT_METHOD_LABELS[order.paymentMethod]}
              {order.changeForCents ? ` (troco para ${formatBRL(order.changeForCents)})` : ''}
            </dd>
          </div>
        </dl>
      </section>

      <section className="card text-sm">
        <h2 className="mb-1 font-semibold">{order.type === 'DELIVERY' ? 'Entrega' : 'Retirada na loja'}</h2>
        {order.address ? (
          <p className="text-zinc-600">
            {order.address.street}, {order.address.number}
            {order.address.complement ? ` – ${order.address.complement}` : ''} · {order.address.zone}
          </p>
        ) : (
          <p className="text-zinc-600">Retire seu pedido no balcão informando o número #{order.number}.</p>
        )}
        {order.type === 'DELIVERY' && (
          <p className="mt-2 text-zinc-500">Na entrega, informe ao entregador {order.deliveryCode ? <>o código <b className="text-base text-zinc-900">{order.deliveryCode}</b></> : <>os <b>4 últimos dígitos do seu telefone</b></>}: é o código que confirma que o pedido chegou em você.</p>
        )}
      </section>

      {order.store?.whatsapp && (
        <a
          className="btn-ghost w-full"
          href={`https://wa.me/${order.store.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Olá! Sobre o pedido #${order.number}`)}`}
          target="_blank"
          rel="noreferrer"
        >
          Falar com a loja no WhatsApp
        </a>
      )}
    </main>
  );
}

function StarPicker({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <p className="text-sm font-medium">{label}</p>
      <div className="flex items-center gap-1" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} estrela${n > 1 ? 's' : ''}`}
            className={`text-4xl leading-none transition-transform active:scale-90 ${n <= value ? 'text-amber-400' : 'text-zinc-300'}`}
            onClick={() => onChange(n)}
          >
            ★
          </button>
        ))}
        <span className="ml-2 text-sm text-zinc-500">{value ? RATING_LABELS[value] : ''}</span>
      </div>
    </div>
  );
}

/** Depois de receber: o cliente avalia restaurante e entrega (5 estrelas = excelente) e conta o que mais gostou. */
function RatingCard({ order, code, onSaved }: { order: OrderTracking; code: string; onSaved: (o: OrderTracking) => void }) {
  const [store, setStore] = useState(0);
  const [delivery, setDelivery] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDelivery = order.type === 'DELIVERY';

  if (order.rating) {
    const r = order.rating;
    return (
      <section className="card space-y-1 text-center">
        <p className="font-semibold">Obrigado pela avaliação!</p>
        <p className="text-sm text-zinc-600">
          Restaurante: <span className="text-amber-400">{'★'.repeat(r.store)}</span>
          <span className="text-zinc-300">{'★'.repeat(5 - r.store)}</span>
          {r.delivery && (
            <>
              {' · '}Entrega: <span className="text-amber-400">{'★'.repeat(r.delivery)}</span>
              <span className="text-zinc-300">{'★'.repeat(5 - r.delivery)}</span>
            </>
          )}
        </p>
        {r.comment && <p className="text-sm italic text-zinc-500">“{r.comment}”</p>}
      </section>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await api<OrderTracking>(`/public/orders/${encodeURIComponent(code)}/rating`, {
          method: 'POST',
          body: { store, delivery: isDelivery ? delivery : undefined, comment: comment.trim() || undefined },
        }),
      );
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card space-y-4" onSubmit={submit}>
      <div>
        <h2 className="font-semibold">Como foi o seu pedido?</h2>
        <p className="text-sm text-zinc-500">Toque nas estrelas: 5 é excelente.</p>
      </div>
      <StarPicker label={`Restaurante${order.store ? ` (${order.store.displayName})` : ''}`} value={store} onChange={setStore} />
      {isDelivery && <StarPicker label="Entrega" value={delivery} onChange={setDelivery} />}
      <div>
        <label className="label" htmlFor="rating-comment">O que você mais gostou? (opcional)</label>
        <textarea
          id="rating-comment"
          className="input"
          rows={3}
          maxLength={500}
          placeholder="Ex.: chegou quentinho, entregador muito educado..."
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </div>
      <ErrorBox message={error} />
      <button className="btn-primary w-full" disabled={busy || !store || (isDelivery && !delivery)}>
        {busy ? 'Enviando...' : 'Enviar avaliação'}
      </button>
    </form>
  );
}

const TIP_PRESETS = [TIP_MIN_CENTS, 1000, 1500];

/** Gorjeta para o motoboy por PIX. O restaurante recebe e repassa ao entregador. */
function TipCard({ order, code, onSaved }: { order: OrderTracking; code: string; onSaved: (o: OrderTracking) => void }) {
  const [amount, setAmount] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cpf, setCpf] = useState('');
  const tip = order.tip;
  const name = order.tipCourierName;

  async function call(path: string, body?: unknown) {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<OrderTracking>(`/public/orders/${encodeURIComponent(code)}${path}`, { method: 'POST', body }));
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  if (tip?.status === 'PAID') {
    return (
      <section className="card text-center">
        <p className="font-semibold">Gorjeta de {formatBRL(tip.amountCents)} enviada!</p>
        <p className="text-sm text-zinc-500">O restaurante repassa para {name}. Obrigado pelo carinho!</p>
      </section>
    );
  }

  if (tip?.status === 'PENDING') {
    return (
      <section className="card space-y-3">
        <h2 className="font-semibold">Gorjeta de {formatBRL(tip.amountCents)} para {name}</h2>
        <p className="text-sm text-zinc-600">Copie o código e pague no app do banco, em “PIX copia e cola”.</p>
        {tip.pixQrImage && <PixQr image={tip.pixQrImage} />}
        <textarea readOnly className="input font-mono text-xs" rows={3} value={tip.pixCopyPaste ?? ''} />
        <button
          className="btn-primary w-full"
          onClick={() =>
            void navigator.clipboard.writeText(tip.pixCopyPaste ?? '').then(
              () => {
                setCopied(true);
                setTimeout(() => setCopied(false), 2500);
              },
              () => undefined,
            )
          }
        >
          {copied ? 'Copiado!' : 'Copiar código PIX'}
        </button>
        {tip.canSimulate && (
          <button className="btn-ghost w-full" disabled={busy} onClick={() => void call('/tip/simulate-payment')}>
            Simular pagamento da gorjeta (ambiente de teste)
          </button>
        )}
        <ErrorBox message={error} />
      </section>
    );
  }

  const customCents = custom ? parseBRL(custom) : null;
  const chosen = amount ?? customCents;
  const validAmount = chosen !== null && chosen >= TIP_MIN_CENTS && chosen <= TIP_MAX_CENTS;
  const amountError = custom.trim() && !validAmount
    ? `Informe um valor de ${formatBRL(TIP_MIN_CENTS)} a ${formatBRL(TIP_MAX_CENTS)}.`
    : null;
  const askCpf = !!error?.includes('CPF') || cpf !== '';
  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Gostou da entrega? Dê uma gorjeta para {name}</h2>
        <p className="text-sm text-zinc-500">É opcional. O valor vai inteiro para o entregador, pelo restaurante.</p>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {TIP_PRESETS.map((c) => (
          <button
            key={c}
            type="button"
            className={`rounded-lg border py-2 text-sm font-semibold ${amount === c ? 'border-[var(--brand)] bg-[var(--brand-solid)] text-white' : 'border-zinc-300'}`}
            onClick={() => {
              setAmount(c);
              setCustom('');
              setError((current) => current?.includes('CPF') ? current : null);
            }}
          >
            {formatBRL(c)}
          </button>
        ))}
        <input
          aria-label="Outro valor"
          className="input px-2 text-sm"
          inputMode="decimal"
          placeholder="Outro"
          value={custom}
          onChange={(e) => {
            setCustom(e.target.value);
            setAmount(null);
            setError((current) => current?.includes('CPF') ? current : null);
          }}
        />
      </div>
      {askCpf && (
        <label className="block text-sm">
          CPF de quem paga (o banco exige no Pix)
          <input className="input mt-1" inputMode="numeric" placeholder="000.000.000-00" value={cpf} onChange={(e) => setCpf(e.target.value)} />
        </label>
      )}
      <ErrorBox message={amountError ?? error} />
      <button
        className="btn-primary w-full"
        disabled={busy || !validAmount}
        onClick={() => void call('/tip', { amountCents: chosen, ...(cpf.trim() ? { document: cpf.trim() } : {}) })}
      >
        {busy ? 'Gerando PIX...' : chosen ? `Dar ${formatBRL(chosen)} de gorjeta` : 'Escolha um valor'}
      </button>
    </section>
  );
}

/** QR Code do Pix que o gateway gerou (PNG em base64). */
function PixQr({ image }: { image: string }) {
  return (
    <div className="flex justify-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`data:image/png;base64,${image}`} alt="QR Code do Pix" className="h-52 w-52 rounded-xl border border-zinc-200 bg-white p-2" />
    </div>
  );
}
