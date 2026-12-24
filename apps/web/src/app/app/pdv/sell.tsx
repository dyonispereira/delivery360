'use client';

import { Icon, type IconName } from '@/components/icons';
import { useEffect, useRef, useState } from 'react';
import { formatBRL, parseBRL, PDV_PAYMENT_METHODS, splitAmong, type FiadoCustomerRow, type PdvPayKey, type PublicProduct, type Receipt, type ReceiptKind, type TotemPendingOrder } from '@delivery360/shared';
import { TotemQueue } from './totem-queue';
import { PhoneCheckout, PhoneOrderDone, type PhoneOrderResult } from './phone';
import { ErrorBox, Spinner, Toggle } from '@/components/ui';
import { openReceiptPdf, printReceipt } from '@/components/receipt';
import { api, wasRefused } from '@/lib/api';
import { useSession } from '@/lib/session-context';
import { useRequestKey } from '@/lib/request-key';
import { lineOptions, lineUnit, MenuPicker, type CartLine } from '../salao/menu-picker';
import { PointPay, PointLoose, type MachinePaid, type PointState } from './point';
import type { PdvState } from './page';
import { useCurrentTenant } from '../tenant-context';
import { draftOwner, forgetDraft, keepDraft, recallDraft, type SaleMode } from './sale-draft';

type Menu = { categories: { id: string; name: string; products: PublicProduct[] }[]; topProductIds: string[] };
interface PayLine extends PixState, PointState {
  id: number;
  key: PdvPayKey;
  amount: string;
  received: string;
  /** Rateio: de quem é (vazio = pagamento único). */
  label: string;
}
/** Pix com QR Code: cobrança gerada, já caiu, ou registrado sem QR (recebido por fora). */
interface PixState {
  pixId?: string;
  pixPaid?: boolean;
  pixManual?: boolean;
}
interface SaleResult {
  orderId: string;
  number: number;
  totalCents: number;
  changeCents: number;
  fiscalError: string | null;
  receipt: Receipt;
}

const ICON: Record<PdvPayKey, IconName> = { CASH: 'money', PIX: 'qr', DEBIT: 'wallet', CREDIT: 'wallet', FIADO: 'orders' };
const isCard = (k: PdvPayKey): k is 'DEBIT' | 'CREDIT' => k === 'DEBIT' || k === 'CREDIT';
const cents = (v: string) => parseBRL(v) ?? 0;
const money = (c: number) => (c / 100).toFixed(2).replace('.', ',');

/** Venda de balcão: escolhe os itens, cobra (pode dividir e calcular o troco) e sai o cupom. */
export function SellView({ state, onSold }: { state: PdvState; onSold: () => void }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [autoPrint, setAutoPrint] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [step, setStep] = useState<'cart' | 'pay'>('cart');
  /** Última venda finalizada: aviso no topo com troco e botões de cupom (não trava a próxima venda). */
  const [last, setLast] = useState<SaleResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Pedido do totem sendo recebido no caixa (no lugar do carrinho). */
  const [totem, setTotem] = useState<TotemPendingOrder | null>(null);
  /** Balcão (venda presencial, atalho de sempre) ou pedido por telefone (retirada ou entrega). */
  const [mode, setMode] = useState<SaleMode>('COUNTER');
  const [phoneDone, setPhoneDone] = useState<PhoneOrderResult | null>(null);
  /** A venda guardada voltou com item a menos ou preço novo. */
  const [changed, setChanged] = useState(false);
  const owner = draftOwner(useCurrentTenant().id, useSession().user?.id ?? '', state.session?.id ?? '');
  const open = useRef(true);

  useEffect(() => {
    Promise.all([
      api<Menu>('/cardapio/salao/menu', { tenant: true }),
      api<{ receiptAutoPrint: boolean }>('/cardapio/store', { tenant: true }).catch(() => ({ receiptAutoPrint: false })),
    ])
      .then(([m, s]) => {
        if (!open.current) return;
        const kept = recallDraft(owner, m.categories.flatMap((c) => c.products));
        if (kept) {
          setCart(kept.cart);
          setMode(kept.mode);
          setChanged(kept.changed);
        }
        setMenu(m);
        setAutoPrint(s.receiptAutoPrint);
      })
      .catch((e) => setError((e as Error).message));
    // Só ao abrir a tela: a venda guardada volta uma vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  // Guarda a venda em andamento para quem sai do Balcão e volta.
  useEffect(() => {
    if (menu) keepDraft(owner, cart, mode);
  }, [menu, owner, cart, mode]);
  /** Enquanto a venda é enviada ela não fica guardada: se a pessoa sair agora, não volta uma venda já feita. */
  const sending = {
    onSend: forgetDraft,
    onRefused: () => {
      if (open.current) keepDraft(owner, cart, mode);
    },
  };

  const subtotal = cart.reduce((s, l) => s + lineUnit(l) * l.quantity, 0);
  const items = cart.reduce((s, l) => s + l.quantity, 0);
  const panel = useRef<HTMLDivElement>(null);
  // Tela estreita: ao cobrar, voltar ou finalizar, a página recomeça do topo (é onde estão o pagamento e o aviso da venda).
  const seen = useRef(step);
  useEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    if (window.matchMedia('(max-width: 1023px)').matches) window.scrollTo({ top: 0 });
  }, [step]);

  function add(line: Omit<CartLine, 'key'>) {
    setCart((c) => {
      const same = c.find((l) => l.product.id === line.product.id && l.optionIds.join() === line.optionIds.join() && l.notes === line.notes);
      if (same) return c.map((l) => (l === same ? { ...l, quantity: Math.min(50, l.quantity + line.quantity) } : l));
      return [...c, { ...line, key: `${line.product.id}-${Date.now()}-${Math.random()}` }];
    });
  }
  const setQty = (key: string, q: number) => setCart((c) => (q <= 0 ? c.filter((l) => l.key !== key) : c.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, q) } : l))));

  if (!menu) return error ? <ErrorBox message={error} /> : <Spinner />;

  return (
    <div className="space-y-3">
    {changed && cart.length === 0 && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Os itens da venda que estava aberta saíram do cardápio.</p>}
    {changed && cart.length > 0 && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">O cardápio mudou desde que você começou esta venda. Confira os itens e o total.</p>}
    {last && <LastSale key={last.orderId} result={last} onClose={() => setLast(null)} />}
    {phoneDone && <PhoneOrderDone key={phoneDone.orderId} result={phoneDone} onClose={() => setPhoneDone(null)} />}
    {state.machines.length > 0 && <PointLoose key={`${last?.orderId ?? ''}${step}`} canUse={step === 'cart'} />}
    <TotemQueue
      activeId={totem?.id ?? null}
      onReceive={(o) => {
        setTotem(o);
        setStep('pay');
      }}
    />
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_23rem]">
      <div className={step === 'pay' ? 'hidden lg:block' : ''}>
        <MenuPicker categories={menu.categories} topIds={menu.topProductIds} cart={cart} onAdd={add} />
        {/* Celular: a venda fica depois da lista; a barra leva até ela sem rolar tudo. */}
        {step === 'cart' && cart.length > 0 && (
          <button type="button" className="btn-primary sticky bottom-24 z-10 mt-3 flex min-h-12 w-full justify-between px-4 text-base lg:hidden" onClick={() => panel.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>
            <span>Ver venda · {items} {items === 1 ? 'item' : 'itens'}</span>
            <span className="figure">{formatBRL(subtotal)}</span>
          </button>
        )}
      </div>
      <div ref={panel} className="scroll-mt-3 lg:sticky lg:top-4 lg:self-start">
        {step === 'cart' ? (
          <div className="card flex flex-col gap-2.5 lg:min-h-[calc(100dvh-10.5rem)]">
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-zinc-100 p-1 text-xs" role="radiogroup" aria-label="Tipo de venda">
              {([
                ['COUNTER', 'Balcão'],
                ['PICKUP', 'Telefone, retirada'],
                ['DELIVERY', 'Telefone, entrega'],
              ] as const).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => setMode(m)}
                  className={`rounded-lg px-2 py-1.5 font-semibold ${mode === m ? 'bg-white shadow-sm' : 'text-zinc-600'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{mode === 'COUNTER' ? 'Venda' : 'Pedido por telefone'}</h2>
              {cart.length > 0 && (
                <button className="text-sm text-zinc-500 underline" onClick={() => {
                  setCart([]);
                  setChanged(false);
                }}>
                  Limpar
                </button>
              )}
            </div>
            {cart.length === 0 && <p className="rounded-xl border border-dashed border-zinc-300 px-3 py-5 text-center text-sm text-zinc-500">Toque nos produtos para adicionar.</p>}
            <ul className="flex-1 divide-y divide-zinc-100">
              {cart.map((l) => (
                <li key={l.key} className="reveal flex items-center gap-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{l.product.name}</p>
                    {lineOptions(l).length > 0 && <p className="text-xs text-zinc-500">{lineOptions(l).join(', ')}</p>}
                    <p className="text-sm text-zinc-600">{formatBRL(lineUnit(l) * l.quantity)}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button className="h-10 w-10 rounded-full bg-zinc-100 text-lg transition hover:bg-orange-100 active:scale-90 md:h-9 md:w-9" aria-label={`Tirar um ${l.product.name}`} onClick={() => setQty(l.key, l.quantity - 1)}>
                      −
                    </button>
                    <span key={l.quantity} className="pulse-ok w-6 text-center font-semibold">{l.quantity}</span>
                    <button className="h-10 w-10 rounded-full bg-zinc-100 text-lg transition hover:bg-orange-100 active:scale-90 md:h-9 md:w-9" aria-label={`Mais um ${l.product.name}`} onClick={() => setQty(l.key, l.quantity + 1)}>
                      +
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between border-t border-zinc-200 pt-2.5">
              <span className="font-semibold">Total</span>
              <span className="figure text-3xl">{formatBRL(subtotal)}</span>
            </div>
            <button className="btn-primary min-h-12 w-full text-base md:min-h-12" disabled={!cart.length} onClick={() => setStep('pay')}>
              {mode === 'COUNTER' ? `Cobrar ${formatBRL(subtotal)}` : `Continuar: ${mode === 'DELIVERY' ? 'entrega' : 'retirada'} e pagamento`}
            </button>
          </div>
        ) : mode !== 'COUNTER' && !totem ? (
          <PhoneCheckout
            cart={cart}
            initialType={mode}
            {...sending}
            onBack={() => setStep('cart')}
            onDone={(r) => {
              setPhoneDone(r);
              setChanged(false);
              setCart([]);
              setMode('COUNTER');
              setStep('cart');
              onSold();
            }}
          />
        ) : (
          <Checkout
            key={totem?.id ?? 'balcao'}
            cart={cart}
            subtotal={totem ? totem.totalCents : subtotal}
            totem={totem}
            nfce={state.nfce}
            pixQr={state.pixQr}
            machines={state.machines}
            {...(totem ? {} : sending)}
            onBack={() => {
              setTotem(null);
              setStep('cart');
            }}
            onDone={(r) => {
              // Finalizou: já volta para uma venda nova. O cupom fica no aviso do topo.
              setLast(r);
              if (!totem) {
                setCart([]);
                setChanged(false);
              }
              setTotem(null);
              setStep('cart');
              onSold();
              if (autoPrint) void printReceipt(r.receipt).catch(() => undefined);
            }}
          />
        )}
      </div>
    </div>
    </div>
  );
}

const HINT_KEY: Record<string, PdvPayKey | null> = { PIX: 'PIX', CASH: 'CASH', CARD: null };

function Checkout({
  cart,
  subtotal,
  totem,
  nfce,
  pixQr,
  machines,
  onBack,
  onDone,
  onSend,
  onRefused,
}: {
  cart: CartLine[];
  subtotal: number;
  /** Recebendo um pedido do totem: total fixo, sem desconto e sempre vai para a cozinha. */
  totem: TotemPendingOrder | null;
  nfce: PdvState['nfce'];
  /** A loja gera Pix com QR Code no caixa (conta Asaas conectada). */
  pixQr: boolean;
  /** Maquininhas integradas ao caixa: débito e crédito vão para a máquina. */
  machines: PdvState['machines'];
  onBack: () => void;
  onDone: (r: SaleResult) => void;
  /** A venda começou a ser enviada. */
  onSend?: () => void;
  /** O servidor recusou: a venda continua em andamento. */
  onRefused?: () => void;
}) {
  const [customer, setCustomer] = useState('');
  const [doc, setDoc] = useState('');
  const [discount, setDiscount] = useState('');
  const [kitchen, setKitchen] = useState(true);
  const [receipt, setReceipt] = useState<ReceiptKind>(nfce.available ? nfce.defaultReceipt : 'NAO_FISCAL');
  const hint = totem?.payHint ? HINT_KEY[totem.payHint] : null;
  /** Pagamento único (padrão): uma forma, valor = total. */
  const [method, setMethod] = useState<PdvPayKey | null>(hint);
  const [received, setReceived] = useState('');
  const [single, setSingle] = useState<PixState & PointState>({});
  /** Dividir: várias formas/cartões ou rateio entre clientes. Só liga quando o caixa pede. */
  const [divide, setDivide] = useState(false);
  const [pays, setPays] = useState<PayLine[]>([]);
  const [people, setPeople] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Fiado: telefone, nome e vencimento do cliente que vai pagar depois. */
  const [fiado, setFiado] = useState<FiadoInfo>({ phone: '', name: '', dueDate: '' });

  const discountCents = Math.min(subtotal, cents(discount));
  // Desconto digitado errado (negativo, texto ou maior que a venda): avisa e trava o finalizar, em vez de ajustar calado.
  const discountRaw = discount.trim() ? parseBRL(discount) : 0;
  const discountError =
    discountRaw === null ? 'Desconto inválido: use só números, sem sinal de menos.' : discountRaw > subtotal ? `O desconto passa do valor da venda (${formatBRL(subtotal)}).` : null;
  const total = subtotal - discountCents;
  const lines: PayLine[] = divide ? pays : method ? [{ id: 0, key: method, amount: money(total), received, label: '', ...single }] : [];
  // Com QR Code, a venda só fecha quando o Pix cai (ou o caixa marca que recebeu por fora).
  const waitingPix = pixQr && total > 0 && lines.some((p) => p.key === 'PIX' && !p.pixPaid && !p.pointPaid && !p.pixManual);
  // Com maquininha integrada, idem para débito e crédito.
  const waitingCard = machines.length > 0 && total > 0 && lines.some((p) => isCard(p.key) && !p.pointPaid && !p.pointManual);
  const paid = lines.reduce((s, p) => s + cents(p.amount), 0);
  const left = total - paid;
  const hasFiado = lines.some((p) => p.key === 'FIADO');
  const fiadoMissing = hasFiado && (fiado.phone.replace(/\D/g, '').length < 10 || fiado.name.trim().length < 2);
  const change = lines.filter((p) => p.key === 'CASH').reduce((s, p) => s + Math.max(0, cents(p.received) - cents(p.amount)), 0);

  const addPay = (key: PdvPayKey) => setPays((ps) => [...ps, { id: Date.now(), key, amount: money(Math.max(0, total - ps.reduce((s, p) => s + cents(p.amount), 0))), received: '', label: '' }]);
  // Rateio entre clientes: uma linha por pessoa, cada uma escolhe a forma (pode ser um cartão para cada).
  const split = () => setPays(splitAmong(total, people).map((c, i) => ({ id: Date.now() + i, key: method ?? 'CREDIT', amount: money(c), received: '', label: `Cliente ${i + 1}` })));
  function startDivide() {
    // Leva o que já foi escolhido como primeira linha; o caixa completa com as outras formas.
    setPays(method ? [{ id: Date.now(), key: method, amount: money(total), received, label: '', pixManual: single.pixManual, pointManual: single.pointManual }] : []);
    setDivide(true);
  }
  const setPay = (id: number, patch: Partial<PayLine>) => setPays((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  /** Uma linha por cartão que passou na máquina, com o valor e a forma de verdade. */
  const paidLines = (paid: MachinePaid[], label = ''): PayLine[] =>
    paid.map((x, i) => ({ id: Date.now() + i, key: x.kind, amount: money(x.amountCents), received: '', label, pointId: x.id, pointPaid: true }));
  function singlePaid(paid: MachinePaid[]) {
    if (paid.length === 1 && paid[0].amountCents === total) {
      setMethod(paid[0].kind);
      return setSingle((s) => ({ ...s, pointId: paid[0].id, pointPaid: true, pointManual: false }));
    }
    // Vários cartões ou só uma parte: vira pagamento dividido para o caixa completar o que falta.
    setPays(paidLines(paid));
    setSingle({});
    setDivide(true);
  }

  // Pagamento único em Pix ou na maquininha: quando o dinheiro cai, a venda fecha sozinha (o caixa não precisa tocar em nada).
  const pixPaidSingle = !divide && ((method === 'PIX' && !!single.pixPaid) || !!single.pointPaid);
  const autoFinished = useRef(false);
  useEffect(() => {
    if (pixPaidSingle && !autoFinished.current && left === 0) {
      autoFinished.current = true;
      void finish();
    }
  });
  /** Já entrou dinheiro por Pix ou pela maquininha: não pode largar a venda sem finalizar. */
  const pixLocked = lines.some((p) => p.pixPaid || p.pointPaid);
  /** Cobrança na tela da máquina: cancele antes de sair daqui. */
  const pointWaiting = lines.some((p) => p.pointId && !p.pointPaid);

  // Mesma venda mandada de novo (a resposta se perdeu, duplo clique): o servidor devolve a que já existe.
  const requestKey = useRequestKey(JSON.stringify(cart.map((l) => [l.product.id, l.quantity, l.optionIds, l.notes])));
  async function finish() {
    setError(null);
    if (left > 0) return setError(`Falta receber ${formatBRL(left)}.`);
    setBusy(true);
    if (waitingPix || waitingCard) {
      setBusy(false);
      return setError(waitingPix ? 'Espere o Pix cair para finalizar.' : 'Espere a maquininha confirmar para finalizar.');
    }
    if (fiadoMissing) {
      setBusy(false);
      return setError('Fiado: informe o telefone (com DDD) e o nome do cliente.');
    }
    const pixChargeIds = lines.filter((p) => p.key === 'PIX' && p.pixPaid && p.pixId).map((p) => p.pixId!);
    const pointChargeIds = lines.filter((p) => p.pointPaid && p.pointId).map((p) => p.pointId!);
    const payments = lines.map((p) => ({ key: p.key, amountCents: cents(p.amount), receivedCents: p.key === 'CASH' && p.received ? cents(p.received) : undefined, label: p.label.trim() || undefined }));
    onSend?.();
    try {
      if (totem) {
        onDone(await api<SaleResult>(`/cardapio/pdv/totem/pedidos/${totem.id}/receber`, { method: 'POST', tenant: true, body: { payments, receipt, document: doc.trim() || undefined, pixChargeIds, pointChargeIds } }));
        return;
      }
      const r = await api<SaleResult>('/cardapio/pdv/vendas', {
        method: 'POST',
        tenant: true,
        body: {
          items: cart.map((l) => ({ productId: l.product.id, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes || undefined })),
          payments,
          customerName: customer.trim() || (hasFiado ? fiado.name.trim() : undefined),
          document: doc.trim() || undefined,
          discountCents: discountCents || undefined,
          kitchen,
          receipt,
          pixChargeIds,
          pointChargeIds,
          requestKey,
          fiado: hasFiado ? { phone: fiado.phone, name: fiado.name.trim(), dueDate: fiado.dueDate || undefined } : undefined,
        },
      });
      onDone(r);
    } catch (e) {
      if (wasRefused(e)) onRefused?.();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3">
      <div className="flex items-center justify-between">
        <button className="text-sm text-zinc-500 underline disabled:no-underline disabled:opacity-40" disabled={pixLocked || pointWaiting} title={pixLocked ? 'O pagamento já entrou: finalize a venda.' : pointWaiting ? 'Cancele a cobrança na maquininha antes de voltar.' : undefined} onClick={onBack}>
          ← Itens
        </button>
        <h2 className="font-semibold">{totem ? `Totem · senha ${totem.ticket}` : 'Pagamento'}</h2>
      </div>

      {totem && (
        <div className="rounded-xl bg-amber-50 p-3 text-sm">
          <p className="font-semibold">Pedido #{totem.number} · {totem.consumption === 'EAT_IN' ? 'Comer aqui' : 'Levar'}</p>
          <ul className="mt-1 text-zinc-700">
            {totem.items.map((i, k) => (
              <li key={k}>{i.quantity}x {i.name}{i.options.length ? ` (${i.options.join(', ')})` : ''}</li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-zinc-500">Recebeu? Registre abaixo o que o cliente pagou. Aí o pedido vai para a cozinha.</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        {!totem && <label className="col-span-2 block">
          <span className="label">Cliente (opcional)</span>
          <input className="input" value={customer} maxLength={60} onChange={(e) => setCustomer(e.target.value)} placeholder="Nome para chamar no balcão" />
        </label>}
        <label className="block">
          <span className="label">CPF/CNPJ na nota</span>
          <input className="input" inputMode="numeric" value={doc} maxLength={20} onChange={(e) => setDoc(e.target.value)} placeholder="Opcional" />
        </label>
        {!totem && <label className="block">
          <span className="label">Desconto (R$)</span>
          <input className={`input ${discountError ? 'border-red-400' : ''}`} inputMode="decimal" value={discount} disabled={lines.some((p) => p.pixId || p.pointId)} onChange={(e) => setDiscount(e.target.value)} placeholder="0,00" aria-invalid={!!discountError} />
          {discountError && <span className="mt-1 block text-xs text-red-600">{discountError}</span>}
        </label>}
      </div>

      <div className="space-y-2 rounded-xl bg-zinc-50 p-3 text-sm">
        {!totem && <div className="flex items-center justify-between gap-3">
          <span>
            <b>Mandar para a cozinha</b>
            <span className="block text-xs text-zinc-500">Desligue para bebida ou item pronto (sai entregue).</span>
          </span>
          <Toggle checked={kitchen} onChange={setKitchen} />
        </div>}
        <div>
          <p className="mb-1 font-semibold">Cupom</p>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Tipo de cupom">
            {(['NAO_FISCAL', 'NFCE'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={receipt === k}
                disabled={k === 'NFCE' && !nfce.available}
                onClick={() => setReceipt(k)}
                className={`rounded-xl border px-3 py-2 text-left transition disabled:opacity-50 ${receipt === k ? 'border-orange-600 bg-orange-50 ring-1 ring-orange-600' : 'border-zinc-200 bg-white'}`}
              >
                <span className="block font-semibold">{k === 'NFCE' ? 'NFC-e' : 'Não fiscal'}</span>
                <span className="block text-xs text-zinc-500">
                  {k === 'NFCE' ? (nfce.available ? (nfce.environment === 'PRODUCAO' ? 'Nota fiscal' : 'Homologação (teste)') : 'Configure em Nota fiscal') : 'Comprovante simples'}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="space-y-1 text-sm">
        <div className="flex justify-between">
          <span>Itens</span>
          <span>{formatBRL(subtotal)}</span>
        </div>
        {discountCents > 0 && (
          <div className="flex justify-between text-emerald-700">
            <span>Desconto</span>
            <span>-{formatBRL(discountCents)}</span>
          </div>
        )}
        <div className="flex justify-between text-lg font-bold">
          <span>Total</span>
          <span>{formatBRL(total)}</span>
        </div>
      </div>

      {divide ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Pagamento dividido</p>
            <button type="button" className="text-sm text-zinc-500 underline disabled:opacity-40" disabled={pixLocked || pointWaiting} onClick={() => setDivide(false)}>
              Voltar para pagamento único
            </button>
          </div>
          <p className="text-xs text-zinc-500">Toque numa forma para somar mais um pagamento (ex.: dois cartões).</p>
          <MethodButtons onPick={addPay} noFiado={!!totem} />
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-zinc-50 p-2 text-sm">
            <span className="font-medium">Ratear entre</span>
            <div className="flex items-center rounded-lg border border-zinc-200 bg-white">
              <button type="button" className="px-2.5 py-1" aria-label="Menos pessoas" onClick={() => setPeople((n) => Math.max(2, n - 1))}>
                −
              </button>
              <span className="w-6 text-center font-semibold">{people}</span>
              <button type="button" className="px-2.5 py-1" aria-label="Mais pessoas" onClick={() => setPeople((n) => Math.min(20, n + 1))}>
                +
              </button>
            </div>
            <span>clientes</span>
            <button type="button" className="btn-ghost ml-auto px-3 py-1 text-sm" onClick={split}>
              Ratear {formatBRL(total)}
            </button>
          </div>
          {pays.length > 0 && (
            <ul className="space-y-2">
              {pays.map((p) => {
                const label = PDV_PAYMENT_METHODS.find((m) => m.key === p.key)!.label;
                return (
                  <li key={p.id} className="rounded-xl border border-zinc-200 p-2">
                    <input className="input mb-2 py-1 text-sm" aria-label="De quem é este pagamento" placeholder="De quem? (opcional, ex.: Ana)" maxLength={40} value={p.label} onChange={(e) => setPay(p.id, { label: e.target.value })} />
                    <div className="flex items-center gap-2">
                      <select className="input w-24 py-1.5 text-sm font-semibold" aria-label="Forma de pagamento" disabled={!!p.pixId || !!p.pointId} value={p.key} onChange={(e) => setPay(p.id, { key: e.target.value as PdvPayKey })}>
                        {PDV_PAYMENT_METHODS.filter((m) => !totem || m.key !== 'FIADO').map((m) => (
                          <option key={m.key} value={m.key}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <input className="input flex-1 py-1.5" inputMode="decimal" aria-label={`Valor em ${label}`} disabled={!!p.pixId || !!p.pointId} value={p.amount} onChange={(e) => setPay(p.id, { amount: e.target.value })} />
                      <button className="h-8 w-8 rounded-full text-zinc-400 hover:bg-zinc-100 disabled:opacity-30" aria-label={`Tirar ${label}`} disabled={!!p.pixPaid || !!p.pointId} onClick={() => setPays((ps) => ps.filter((x) => x.id !== p.id))}>
                        ✕
                      </button>
                    </div>
                    {p.key === 'CASH' && <CashReceived amount={cents(p.amount)} received={p.received} onChange={(v) => setPay(p.id, { received: v })} />}
                    {p.key === 'PIX' && !p.pointPaid && pixQr && cents(p.amount) > 0 && (
                      <PixQr totemOrderId={totem?.id} amountCents={cents(p.amount)} document={doc} state={p} onChange={(patch) => setPay(p.id, patch)} />
                    )}
                    {isCard(p.key) && machines.length > 0 && cents(p.amount) > 0 && (
                      <PointPay totemOrderId={totem?.id} machines={machines} kind={p.key} amountCents={cents(p.amount)} state={p} usedIds={pays.flatMap((x) => (x.pointId ? [x.pointId] : []))} onChange={(patch) => setPay(p.id, patch)} onPaid={(paid) => setPays((ps) => ps.flatMap((x) => (x.id === p.id ? paidLines(paid, x.label).map((l, i) => (i ? l : { ...l, id: x.id })) : [x])))} />
                    )}
                    {p.key === 'PIX' && p.pointPaid && <PaidByMachine />}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Forma de pagamento</p>
          <MethodButtons selected={method} locked={!!single.pixId || !!single.pointId} onPick={setMethod} noFiado={!!totem} />
          {method === 'CASH' && <CashReceived amount={total} received={received} onChange={setReceived} />}
          {method === 'PIX' && !single.pointPaid && pixQr && total > 0 && (
            <PixQr totemOrderId={totem?.id} amountCents={total} document={doc} state={single} onChange={(patch) => setSingle((s) => ({ ...s, ...patch }))} />
          )}
          {method && isCard(method) && machines.length > 0 && total > 0 && (
            <PointPay
              totemOrderId={totem?.id}
              machines={machines}
              kind={method}
              amountCents={total}
              state={single}
              usedIds={[]}
              onChange={(patch) => setSingle((s) => ({ ...s, ...patch }))}
              onPaid={singlePaid}
            />
          )}
          {method === 'PIX' && single.pointPaid && <PaidByMachine />}
          <button type="button" className="text-sm text-zinc-600 underline disabled:opacity-40" disabled={!!single.pixId || !!single.pointId} onClick={startDivide}>
            Dividir pagamento (vários cartões ou clientes)
          </button>
        </div>
      )}

      {hasFiado && !totem && <FiadoFields value={fiado} onChange={setFiado} />}

      {change > 0 && (
        <div className="rounded-xl bg-emerald-50 p-3 text-center">
          <p className="text-sm text-emerald-800">Troco</p>
          <p className="text-3xl font-bold text-emerald-700">{formatBRL(change)}</p>
        </div>
      )}
      {divide && pays.length > 0 && left !== 0 && <p className={`text-sm font-medium ${left > 0 ? 'text-amber-700' : 'text-red-700'}`}>{left > 0 ? `Falta ${formatBRL(left)}` : `Passou ${formatBRL(-left)} do total`}</p>}
      {waitingPix && <p className="text-sm font-medium text-amber-700">Esperando o Pix cair para finalizar.</p>}
      {waitingCard && <p className="text-sm font-medium text-amber-700">{pointWaiting ? 'Esperando a maquininha confirmar para finalizar.' : 'Cobre na maquininha para finalizar.'}</p>}
      <ErrorBox message={error} />
      <button className="btn-primary sticky bottom-24 z-10 w-full md:bottom-3 py-3 text-base" disabled={busy || !lines.length || left !== 0 || waitingPix || waitingCard || !!discountError || fiadoMissing} onClick={() => void finish()}>
        {busy ? 'Finalizando...' : `${totem ? 'Recebido, mandar para a cozinha' : 'Finalizar venda'} · ${receipt === 'NFCE' ? 'NFC-e' : 'cupom não fiscal'}`}
      </button>
    </div>
  );
}

/** O cliente escolheu Pix na própria maquininha. */
const PaidByMachine = () => <p className="mt-2 rounded-xl bg-emerald-50 p-3 text-center font-semibold text-emerald-700">✓ Pix recebido na maquininha</p>;

/** Botões das formas de pagamento. Com `selected`, funcionam como escolha única (o escolhido fica marcado). */
function MethodButtons({ selected, locked, onPick, noFiado }: { selected?: PdvPayKey | null; locked?: boolean; onPick: (k: PdvPayKey) => void; noFiado?: boolean }) {
  const methods = PDV_PAYMENT_METHODS.filter((m) => !noFiado || m.key !== 'FIADO');
  return (
    <div className={`grid gap-2 ${methods.length > 4 ? 'grid-cols-3 sm:grid-cols-5' : 'grid-cols-4'}`} role={selected !== undefined ? 'radiogroup' : undefined} aria-label="Forma de pagamento">
      {methods.map((m) => {
        const on = selected === m.key;
        return (
          <button
            key={m.key}
            type="button"
            role={selected !== undefined ? 'radio' : undefined}
            aria-checked={selected !== undefined ? on : undefined}
            disabled={locked && !on}
            className={`rounded-xl border px-2 py-2 text-sm font-medium transition hover:border-zinc-500 disabled:opacity-40 ${on ? 'border-orange-600 bg-orange-50 ring-1 ring-orange-600' : 'border-zinc-200 bg-white'}`}
            onClick={() => onPick(m.key)}
          >
            <span className="mb-0.5 flex justify-center" aria-hidden>
              <Icon name={ICON[m.key]} />
            </span>
            {m.label}
          </button>
        );
      })}
    </div>
  );
}

interface FiadoInfo {
  phone: string;
  name: string;
  /** AAAA-MM-DD; vazio = 30 dias. */
  dueDate: string;
}

/**
 * Fiado: o cliente leva e paga depois. A dívida fica no nome dele (pelo telefone), com vencimento.
 * Cliente já cadastrado: o nome e o saldo em aberto aparecem sozinhos.
 */
function FiadoFields({ value, onChange }: { value: FiadoInfo; onChange: (v: FiadoInfo) => void }) {
  const [open, setOpen] = useState<{ openCents: number; overdueCents: number; creditLimitCents: number | null } | null>(null);
  const digits = value.phone.replace(/\D/g, '');
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    setOpen(null);
    if (digits.length < 10) return;
    let alive = true;
    void Promise.all([
      api<{ customer: { name: string } | null }>(`/cardapio/pdv/telefone/cliente?telefone=${digits}`, { tenant: true }).catch(() => ({ customer: null })),
      api<FiadoCustomerRow[]>('/cardapio/pdv/fiado', { tenant: true }).catch(() => [] as FiadoCustomerRow[]),
    ]).then(([c, list]) => {
      if (!alive) return;
      if (c.customer && !latest.current.name.trim()) onChange({ ...latest.current, name: c.customer.name });
      const row = list.find((r) => r.phone === digits || r.phone === digits.replace(/^55/, ''));
      if (row) setOpen(row);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digits]);
  const in30 = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  return (
    <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
      <p className="font-semibold">Fiado: quem vai pagar depois?</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="label">Telefone (com DDD)</span>
          <input className="input" inputMode="tel" value={value.phone} maxLength={20} onChange={(e) => onChange({ ...value, phone: e.target.value })} placeholder="(65) 99999-0000" />
        </label>
        <label className="block">
          <span className="label">Nome</span>
          <input className="input" value={value.name} maxLength={60} onChange={(e) => onChange({ ...value, name: e.target.value })} placeholder="Nome do cliente" />
        </label>
        <label className="col-span-2 block">
          <span className="label">Vence em</span>
          <input className="input" type="date" value={value.dueDate || in30} min={new Date().toISOString().slice(0, 10)} onChange={(e) => onChange({ ...value, dueDate: e.target.value })} />
          <span className="mt-1 block text-xs text-zinc-500">Padrão: 30 dias. O cliente pode pagar aos poucos na aba Fiado.</span>
        </label>
      </div>
      {open && open.openCents > 0 && (
        <p className={`rounded-lg px-2 py-1 ${open.overdueCents > 0 ? 'bg-red-100 text-red-800' : 'bg-white text-zinc-700'}`}>
          Já deve {formatBRL(open.openCents)}
          {open.overdueCents > 0 ? ` (${formatBRL(open.overdueCents)} vencido)` : ''}
          {open.creditLimitCents != null ? ` · limite ${formatBRL(open.creditLimitCents)}` : ''}
        </p>
      )}
    </div>
  );
}

/** Dinheiro: quanto o cliente entregou, com atalhos de notas (o troco aparece embaixo). */
function CashReceived({ amount, received, onChange }: { amount: number; received: string; onChange: (v: string) => void }) {
  const notes = [amount, ...[2000, 5000, 10000, 20000].filter((n) => n > amount)].slice(0, 4);
  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center gap-2">
        <span className="w-20 text-xs text-zinc-500">Recebido</span>
        <input className="input flex-1 py-1.5" inputMode="decimal" aria-label="Valor entregue pelo cliente" placeholder="Quanto o cliente deu" value={received} onChange={(e) => onChange(e.target.value)} />
      </div>
      <div className="flex flex-wrap gap-1 pl-[5.5rem]">
        {notes.map((n, i) => (
          <button key={n} type="button" className="rounded-full border border-zinc-200 px-2 py-0.5 text-xs" onClick={() => onChange(money(n))}>
            {i === 0 ? 'Exato' : formatBRL(n)}
          </button>
        ))}
      </div>
    </div>
  );
}

interface PixCharge {
  id: string;
  amountCents: number;
  status: 'PENDING' | 'PAID' | 'EXPIRED';
  pixCopyPaste: string | null;
  pixQrImage: string | null;
  expiresAt: string | null;
  test: boolean;
}

/**
 * Pix com QR Code na tela do caixa (conta Asaas da loja). Fica conferindo até o Pix cair.
 * "Recebi por fora" registra sem QR (ex.: Pix na chave da loja, conferido no app do banco).
 */
function PixQr({ amountCents, totemOrderId, document, state, onChange }: { amountCents: number; totemOrderId?: string; document: string; state: PixState; onChange: (patch: Partial<PixState>) => void }) {
  const [charge, setCharge] = useState<PixCharge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const notify = useRef(onChange);
  notify.current = onChange;

  // Voltou para esta tela com um Pix já gerado: carrega de novo (não gera outro).
  const pixId = state.pixId;
  useEffect(() => {
    if (pixId && !charge) api<PixCharge>(`/cardapio/pdv/pix/${pixId}`, { tenant: true }).then(setCharge).catch(() => undefined);
  }, [pixId, charge]);

  // Confere a cada 3 s enquanto espera (o aviso do Asaas costuma chegar em segundos).
  const pendingId = charge?.status === 'PENDING' ? charge.id : null;
  useEffect(() => {
    if (!pendingId) return;
    const t = setInterval(() => {
      api<PixCharge>(`/cardapio/pdv/pix/${pendingId}`, { tenant: true })
        .then((c) => {
          setCharge(c);
          if (c.status === 'PAID') notify.current({ pixPaid: true });
        })
        .catch(() => undefined);
    }, 3000);
    return () => clearInterval(t);
  }, [pendingId]);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const c = await api<PixCharge>('/cardapio/pdv/pix', { method: 'POST', tenant: true, body: { amountCents, document: document.trim() || undefined, totemOrderId } });
      setCharge(c);
      onChange({ pixId: c.id, pixPaid: false, pixManual: false });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (charge) await api(`/cardapio/pdv/pix/${charge.id}/cancelar`, { method: 'POST', tenant: true, body: {} }).catch(() => undefined);
    setCharge(null);
    onChange({ pixId: undefined, pixPaid: false });
  }
  async function simulate() {
    if (!charge) return;
    const c = await api<PixCharge>(`/cardapio/pdv/pix/${charge.id}/simular`, { method: 'POST', tenant: true, body: {} }).catch((e) => {
      setError((e as Error).message);
      return null;
    });
    if (c) {
      setCharge(c);
      if (c.status === 'PAID') onChange({ pixPaid: true });
    }
  }

  if (state.pixManual) {
    return (
      <p className="mt-2 rounded-xl bg-zinc-50 p-2 text-xs text-zinc-600">
        Pix registrado sem QR Code (recebido por fora).{' '}
        <button type="button" className="underline" onClick={() => onChange({ pixManual: false })}>
          Gerar QR Code
        </button>
      </p>
    );
  }
  if (state.pixPaid) {
    return <p className="mt-2 rounded-xl bg-emerald-50 p-3 text-center font-semibold text-emerald-700">✓ Pix {charge ? `de ${formatBRL(charge.amountCents)} ` : ''}recebido</p>;
  }
  if (!charge && pixId) return <Spinner />;
  if (!charge) {
    return (
      <div className="mt-2 space-y-1">
        <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => void generate()}>
          {busy ? 'Gerando Pix...' : `Gerar QR Code do Pix · ${formatBRL(amountCents)}`}
        </button>
        <button type="button" className="w-full text-xs text-zinc-500 underline" onClick={() => onChange({ pixManual: true })}>
          Já recebi o Pix por fora (chave da loja)
        </button>
        <ErrorBox message={error} />
      </div>
    );
  }
  const changed = charge.amountCents !== amountCents;
  return (
    <div className="mt-2 space-y-2 rounded-xl border border-zinc-200 bg-white p-3 text-center">
      {charge.status === 'EXPIRED' ? (
        <p className="text-sm text-amber-800">Este Pix venceu sem pagamento.</p>
      ) : changed ? (
        <p className="text-sm text-amber-800">O valor mudou depois de gerar o Pix. Cancele e gere de novo.</p>
      ) : (
        <>
          <p className="text-sm font-semibold">Mostre o QR Code para o cliente · {formatBRL(charge.amountCents)}</p>
          {charge.pixQrImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`data:image/png;base64,${charge.pixQrImage}`} alt="QR Code do Pix" className="mx-auto h-52 w-52" />
          ) : (
            <p className="rounded-lg bg-zinc-50 p-2 text-xs text-zinc-500">Pix de teste: sem imagem de QR Code.</p>
          )}
          {charge.pixCopyPaste && (
            <button
              type="button"
              className="btn-ghost w-full text-sm"
              onClick={() => void navigator.clipboard?.writeText(charge.pixCopyPaste!).then(() => setCopied(true)).catch(() => undefined)}
            >
              {copied ? 'Código copiado' : 'Copiar Pix copia e cola'}
            </button>
          )}
          <p className="flex items-center justify-center gap-2 text-sm text-zinc-600">
            <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" aria-hidden /> Esperando o pagamento...
          </p>
          {charge.test && (
            <button type="button" className="text-xs text-zinc-500 underline" onClick={() => void simulate()}>
              Simular pagamento (teste)
            </button>
          )}
        </>
      )}
      <ErrorBox message={error} />
      <button type="button" className="mx-auto block text-sm text-zinc-500 underline" onClick={() => void cancel()}>
        {charge.status === 'EXPIRED' || changed ? 'Gerar outro Pix' : 'Cancelar Pix'}
      </button>
    </div>
  );
}

/** Aviso da última venda no topo do PDV: troco, NFC-e e botões do cupom, sem travar a próxima venda. */
function LastSale({ result, onClose }: { result: SaleResult; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState(result.receipt);
  const [busy, setBusy] = useState(false);
  const fiscal = receipt.fiscal;

  async function retry() {
    setBusy(true);
    setError(null);
    try {
      await api(`/cardapio/pdv/pedidos/${result.orderId}/nfce`, { method: 'POST', tenant: true, body: {} });
      const r = await api<Receipt>(`/cardapio/pdv/pedidos/${result.orderId}/cupom`, { tenant: true });
      setReceipt(r);
      void printReceipt(r).catch(() => undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3 border-emerald-200 bg-emerald-50/60" role="status">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xl text-emerald-700" aria-hidden>
          ✓
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Venda #{result.number} finalizada · {formatBRL(result.totalCents)}</p>
          {receipt.kind === 'NFCE' && fiscal && (
            <p className="text-sm text-zinc-600">
              NFC-e nº {fiscal.number} autorizada{receipt.test ? ' (homologação, sem valor fiscal)' : ''}.
            </p>
          )}
        </div>
        {result.changeCents > 0 && (
          <div className="text-right">
            <p className="text-xs text-emerald-800">Troco</p>
            <p className="text-2xl font-bold text-emerald-700">{formatBRL(result.changeCents)}</p>
          </div>
        )}
        <button className="h-8 w-8 shrink-0 rounded-full text-zinc-400 hover:bg-white" aria-label="Fechar aviso" onClick={onClose}>
          ✕
        </button>
      </div>
      {!(receipt.kind === 'NFCE' && fiscal) && result.fiscalError && (
        <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            <b>A NFC-e não saiu:</b> {result.fiscalError} A venda está registrada.
          </p>
          <button className="btn-ghost w-full" disabled={busy} onClick={retry}>
            {busy ? 'Emitindo...' : 'Tentar emitir de novo'}
          </button>
        </div>
      )}
      <ErrorBox message={error} />
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost bg-white text-sm" onClick={() => void printReceipt(receipt).catch((e) => setError((e as Error).message))}>
          <Icon name="printer" className="h-4 w-4" /> Imprimir cupom
        </button>
        <button className="btn-ghost bg-white text-sm" onClick={() => void openReceiptPdf(result.orderId).catch((e) => setError((e as Error).message))}>
          Ver PDF
        </button>
      </div>
    </div>
  );
}
