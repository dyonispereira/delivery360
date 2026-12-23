'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  formatBRL,
  ORDER_STATUS_LABELS,
  parseBRL,
  PDV_PAYMENT_METHODS,
  PHONE_PAY_OPTIONS,
  phoneOrderAction,
  phoneOrderMissing,
  type OrderStatus,
  type PaymentMethod,
  type PdvPayKey,
  type PhoneOrderType,
  type PhonePayMoment,
  type Receipt,
  usesDistance,
  usesZones,
  zonesForCity,
} from '@delivery360/shared';
import { CityField } from '@/components/city-field';
import { ErrorBox, Spinner } from '@/components/ui';
import { openReceiptPdf, printReceipt } from '@/components/receipt';
import { api, wasRefused } from '@/lib/api';
import { useRequestKey } from '@/lib/request-key';
import { lineOptions, lineUnit, type CartLine } from '../salao/menu-picker';
import { storeTz } from '@/lib/timezone';
import { sharedPointLabel, WhatsappLocationInput, type SharedPoint } from '@/components/whatsapp-location';

interface PhoneOptions {
  acceptsDelivery: boolean;
  acceptsPickup: boolean;
  deliveryFeeMode: string;
  city: string | null;
  minOrderCents: number;
  /** Bairros com a cidade de cada um (vazia = sem cidade cadastrada). */
  zones: { id: string; name: string; city: string; feeCents: number }[];
  methods: PaymentMethod[];
  requiresDocument: boolean;
}
interface Quote {
  subtotalCents: number;
  promoDiscountCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  platformDiscountCents: number;
  loyalty: { totalCents: number };
  totalCents: number;
  zonePending: boolean;
}
interface Address {
  postalCode: string;
  street: string;
  number: string;
  zoneId: string;
  neighborhood: string;
  city: string;
  complement: string;
  reference: string;
}
interface Known {
  name: string;
  document: string | null;
  lastAddress: (Partial<Record<keyof Address, string | null>> & { usedAt: string }) | null;
}
export interface PhoneOrderResult {
  orderId: string;
  number: number;
  trackingCode: string;
  type: PhoneOrderType;
  status: OrderStatus;
  totalCents: number;
  paymentMethod: PaymentMethod;
  customerName: string;
  /** Telefone digitado pelo atendente (para mandar o link no WhatsApp). */
  customerPhone?: string;
  /** Entrega: código que o cliente diz ao motoboy. */
  deliveryCode?: string | null;
  /** Fiado que não entrou na conta do cliente (motivo). */
  fiadoError?: string | null;
  payment: { status: string; pixCopyPaste: string | null; pixQrImage: string | null; pixCheckoutUrl: string | null; cardForm: boolean } | null;
}

const OTHER_ZONE = '__outro';
const EMPTY: Address = { postalCode: '', street: '', number: '', zoneId: '', neighborhood: '', city: '', complement: '', reference: '' };
const digits = (v: string) => v.replace(/\D/g, '');

/** CPF/CNPJ: confere os dígitos verificadores quando preenchido (o servidor confere de novo). */
function validDocument(raw: string) {
  const d = digits(raw);
  if (!d) return true;
  const calc = (base: string, weights: number[]) => {
    const sum = base.split('').reduce((s, n, i) => s + Number(n) * weights[i], 0);
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  if (d.length === 11) {
    if (/^(\d)\1+$/.test(d)) return false;
    const a = calc(d.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]);
    const b = calc(d.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    return a === Number(d[9]) && b === Number(d[10]);
  }
  if (d.length === 14) {
    if (/^(\d)\1+$/.test(d)) return false;
    const a = calc(d.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    const b = calc(d.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    return a === Number(d[12]) && b === Number(d[13]);
  }
  return false;
}

/**
 * Pedido por telefone: o atendente já montou os itens; aqui escolhe Retirada ou Entrega, preenche o cliente,
 * vê a conta (itens, desconto, taxa e total) e escolhe pagar agora (Pix ou link seguro) ou no local.
 */
export function PhoneCheckout({
  cart,
  initialType,
  onBack,
  onDone,
  onSend,
  onRefused,
}: {
  cart: CartLine[];
  initialType: PhoneOrderType;
  onBack: () => void;
  onDone: (r: PhoneOrderResult) => void;
  onSend: () => void;
  /** O servidor recusou: o pedido continua em andamento. */
  onRefused: () => void;
}) {
  const [opts, setOpts] = useState<PhoneOptions | null>(null);
  const [type, setType] = useState<PhoneOrderType>(initialType);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [document, setDocument] = useState('');
  const [address, setAddress] = useState<Address>(EMPTY);
  const [known, setKnown] = useState<Known | null>(null);
  const [coupon, setCoupon] = useState('');
  const [notes, setNotes] = useState('');
  const [moment, setMoment] = useState<PhonePayMoment>('ON_SITE');
  const [method, setMethod] = useState<PaymentMethod>('CASH_ON_DELIVERY');
  const [changeFor, setChangeFor] = useState('');
  const [fiadoDue, setFiadoDue] = useState('');
  const [geo, setGeo] = useState<SharedPoint | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const items = cart.map((l) => ({ productId: l.product.id, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes || undefined }));
  const requestKey = useRequestKey(JSON.stringify({ items, type, phone, name, address, method, coupon, geo }));

  useEffect(() => {
    api<PhoneOptions>('/cardapio/pdv/telefone/opcoes', { tenant: true })
      .then((o) => {
        setOpts(o);
        if (!o.acceptsDelivery && initialType === 'DELIVERY') setType('PICKUP');
        // Começa em "pagar no local" (dinheiro); sem isso, na primeira forma disponível.
        if (!o.methods.includes('CASH_ON_DELIVERY')) {
          const first = o.methods[0];
          setMethod(first);
          if (first === 'PIX' || first === 'CREDIT_CARD') setMoment('NOW');
        }
      })
      .catch((e) => setError((e as Error).message));
  }, [initialType]);

  // Prévia da conta: a cada mudança de modalidade, bairro, endereço, forma ou cupom (o servidor recalcula).
  const quoteBody = JSON.stringify({
    type,
    items,
    phone: digits(phone) || undefined,
    paymentMethod: method,
    couponCode: coupon.trim() || undefined,
    address:
      type === 'DELIVERY'
        ? {
            zoneId: address.zoneId || undefined,
            neighborhood: address.neighborhood.trim() || undefined,
            city: address.city.trim() || undefined,
            street: address.street.trim() || undefined,
            number: address.number.trim() || undefined,
            postalCode: /^\d{5}-?\d{3}$/.test(address.postalCode.trim()) ? address.postalCode.trim() : undefined,
            lat: geo?.lat,
            lng: geo?.lng,
          }
        : undefined,
  });
  useEffect(() => {
    if (!opts) return;
    const t = setTimeout(() => {
      api<Quote>('/cardapio/pdv/telefone/previa', { method: 'POST', tenant: true, body: JSON.parse(quoteBody) })
        .then((q) => {
          setQuote(q);
          setQuoteError(null);
        })
        .catch((e) => {
          setQuote(null);
          setQuoteError((e as Error).message);
        });
    }, 350);
    return () => clearTimeout(t);
  }, [quoteBody, opts]);

  async function lookup() {
    if (digits(phone).length < 10) return;
    try {
      const r = await api<{ customer: Known | null }>(`/cardapio/pdv/telefone/cliente?telefone=${encodeURIComponent(digits(phone))}`, { tenant: true });
      setKnown(r.customer);
      if (r.customer) {
        if (!name.trim()) setName(r.customer.name);
        if (!document.trim() && r.customer.document) setDocument(r.customer.document);
      }
    } catch {
      setKnown(null);
    }
  }

  function useLastAddress() {
    const a = known?.lastAddress;
    if (!a) return;
    const zone = a.zoneId && opts?.zones.some((z) => z.id === a.zoneId) ? a.zoneId : '';
    setOtherZone(!zone && !!a.neighborhood);
    setAddress({
      postalCode: a.postalCode ?? '',
      street: a.street ?? '',
      number: a.number ?? '',
      zoneId: zone,
      neighborhood: zone ? '' : a.neighborhood ?? '',
      city: a.city ?? '',
      complement: a.complement ?? '',
      reference: a.reference ?? '',
    });
  }

  function chooseMoment(m: PhonePayMoment) {
    setMoment(m);
    const first = PHONE_PAY_OPTIONS[m].find((o) => opts?.methods.includes(o.method));
    if (first) setMethod(first.method);
  }

  // Ao trocar para retirada, o endereço e a taxa saem do pedido (a prévia já recalcula sem eles).
  function chooseType(t: PhoneOrderType) {
    setType(t);
  }

  // Bairros da cidade digitada (vazia = a da loja). "Bairro e distância": fora da lista, digita o bairro e cobra pelo raio.
  const zoneMode = usesZones(opts?.deliveryFeeMode);
  const distanceMode = usesDistance(opts?.deliveryFeeMode);
  const cityZones = opts ? zonesForCity(opts.zones, address.city, opts.city) : [];
  const [otherZone, setOtherZone] = useState(false);
  const typedZone = !zoneMode || (distanceMode && (otherZone || cityZones.length === 0));
  const cityLabel = address.city.trim() || opts?.city || 'esta cidade';
  const missing = phoneOrderMissing(type, { name, phone, address: { street: address.street, number: address.number, zoneId: address.zoneId, neighborhood: address.neighborhood } });
  const docOk = validDocument(document);
  if (!docOk) missing.push('CPF/CNPJ válido (ou deixe em branco)');
  if (opts?.requiresDocument && moment === 'NOW' && !digits(document)) missing.push('CPF (o Pix/cartão online pede)');
  const changeCents = parseBRL(changeFor);
  if (method === 'CASH_ON_DELIVERY' && changeFor.trim() && quote && (changeCents ?? 0) < quote.totalCents) missing.push('troco maior que o total');

  async function submit() {
    if (saving || missing.length || !quote) return;
    setSaving(true);
    setError(null);
    onSend();
    try {
      const r = await api<PhoneOrderResult>('/cardapio/pdv/telefone/pedidos', {
        method: 'POST',
        tenant: true,
        body: {
          type,
          requestKey,
          customer: { name: name.trim(), phone: digits(phone), document: digits(document) || undefined },
          address:
            type === 'DELIVERY'
              ? {
                  zoneId: address.zoneId || undefined,
                  neighborhood: address.neighborhood.trim() || undefined,
                  street: address.street.trim(),
                  number: address.number.trim(),
                  postalCode: address.postalCode.trim() || undefined,
                  city: address.city.trim() || undefined,
                  complement: address.complement.trim() || undefined,
                  reference: address.reference.trim() || undefined,
                  lat: geo?.lat,
                  lng: geo?.lng,
                }
              : undefined,
          items,
          paymentMethod: method,
          changeForCents: method === 'CASH_ON_DELIVERY' && changeFor.trim() ? changeCents ?? undefined : undefined,
          fiadoDueDate: method === 'FIADO' && fiadoDue ? fiadoDue : undefined,
          couponCode: coupon.trim() || undefined,
          notes: notes.trim() || undefined,
        },
      });
      onDone({ ...r, customerPhone: digits(phone) });
    } catch (e) {
      if (wasRefused(e)) onRefused();
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (!opts) return error ? <ErrorBox message={error} /> : <Spinner />;
  const set = (k: keyof Address) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setAddress((a) => ({ ...a, [k]: e.target.value }));
  // Mudou a cidade: o bairro escolhido só fica se for dela.
  const setCity = (city: string) => {
    setAddress((a) => ({ ...a, city, zoneId: a.zoneId && opts && zonesForCity(opts.zones, city, opts.city).some((z) => z.id === a.zoneId) ? a.zoneId : '' }));
  };
  const chooseZone = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const other = e.target.value === OTHER_ZONE;
    setOtherZone(other);
    setAddress((a) => ({ ...a, zoneId: other ? '' : e.target.value, neighborhood: other ? a.neighborhood : '' }));
  };

  return (
    <div className="card space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Pedido por telefone</h2>
        <button className="text-sm text-zinc-500 underline" onClick={onBack}>
          Voltar aos itens
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1 rounded-xl bg-zinc-100 p-1 text-sm" role="radiogroup" aria-label="Modalidade">
        {(['PICKUP', 'DELIVERY'] as const).map((t) => {
          const off = t === 'DELIVERY' ? !opts.acceptsDelivery : !opts.acceptsPickup;
          return (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={type === t}
              disabled={off}
              onClick={() => chooseType(t)}
              className={`rounded-lg px-3 py-2 font-semibold ${type === t ? 'bg-white shadow-sm' : 'text-zinc-600'} disabled:opacity-40`}
            >
              {t === 'PICKUP' ? 'Retirada no balcão' : 'Entrega'}
            </button>
          );
        })}
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="label">{type === 'DELIVERY' ? 'WhatsApp/telefone' : 'Telefone para contato'}</span>
          <input className="input" inputMode="tel" placeholder="(65) 99999-0000" value={phone} onChange={(e) => setPhone(e.target.value)} onBlur={lookup} />
        </label>
        <label className="block">
          <span className="label">{type === 'DELIVERY' ? 'Nome completo' : 'Nome para chamada'}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block sm:col-span-2">
          <span className="label">CPF na nota (opcional)</span>
          <input className={`input ${docOk ? '' : 'border-red-400'}`} inputMode="numeric" value={document} onChange={(e) => setDocument(e.target.value)} />
        </label>
      </div>

      {type === 'DELIVERY' && (
        <fieldset className="space-y-2 rounded-xl border border-zinc-200 p-3">
          <legend className="px-1 text-sm font-semibold">Endereço de entrega</legend>
          {known?.lastAddress && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">
              <span>
                Último endereço: {[known.lastAddress.street, known.lastAddress.number].filter(Boolean).join(', ')}
                {known.lastAddress.neighborhood ? ` · ${known.lastAddress.neighborhood}` : ''}
              </span>
              <button type="button" className="font-semibold underline" onClick={useLastAddress}>
                Confirmei com o cliente: usar
              </button>
            </div>
          )}
          {geo ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              <span>Localização do WhatsApp: {sharedPointLabel(geo)}. A taxa por distância sai deste ponto e o motoboy vai direto nele.</span>
              <button type="button" className="font-semibold underline" onClick={() => setGeo(null)}>Tirar</button>
            </div>
          ) : (
            <WhatsappLocationInput onResolved={setGeo} />
          )}
          <div className="grid gap-2 sm:grid-cols-[140px_minmax(0,1fr)_100px]">
            <label className="block">
              <span className="label">CEP</span>
              <input className="input" inputMode="numeric" placeholder="78000-000" value={address.postalCode} onChange={set('postalCode')} />
            </label>
            <label className="block">
              <span className="label">Rua</span>
              <input className="input" value={address.street} onChange={set('street')} />
            </label>
            <label className="block">
              <span className="label">Número</span>
              <input className="input" value={address.number} onChange={set('number')} />
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="label">Bairro</span>
              {zoneMode && cityZones.length > 0 && (
                <select className="input" value={otherZone ? OTHER_ZONE : address.zoneId} onChange={chooseZone}>
                  <option value="">Escolha o bairro</option>
                  {cityZones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name} · {formatBRL(z.feeCents)}
                    </option>
                  ))}
                  {distanceMode && <option value={OTHER_ZONE}>Outro bairro (taxa pela distância)</option>}
                </select>
              )}
              {typedZone && (
                <input className={`input ${zoneMode && cityZones.length > 0 ? 'mt-2' : ''}`} placeholder={zoneMode ? 'Digite o bairro' : ''} value={address.neighborhood} onChange={set('neighborhood')} />
              )}
              {zoneMode && !distanceMode && cityZones.length === 0 && (
                <p className="mt-1 text-sm text-red-600">Nenhum bairro cadastrado para {cityLabel}. A loja não entrega nessa cidade (cadastre em Loja online › Taxa de entrega).</p>
              )}
              {zoneMode && distanceMode && cityZones.length === 0 && (
                <p className="mt-1 text-xs text-zinc-500">Sem bairros cadastrados para {cityLabel}: a taxa sai pela distância.</p>
              )}
            </label>
            <label className="block">
              <span className="label">Cidade/UF</span>
              <CityField label="Cidade/UF" placeholder={opts.city ?? ''} near={opts.city} value={address.city} onChange={setCity} />
            </label>
            <label className="block">
              <span className="label">Complemento (opcional)</span>
              <input className="input" value={address.complement} onChange={set('complement')} />
            </label>
            <label className="block">
              <span className="label">Ponto de referência (opcional)</span>
              <input className="input" value={address.reference} onChange={set('reference')} />
            </label>
          </div>
        </fieldset>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="label">Cupom (opcional)</span>
          <input className="input uppercase" value={coupon} onChange={(e) => setCoupon(e.target.value)} />
        </label>
        <label className="block">
          <span className="label">Observação para a cozinha (opcional)</span>
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Pagamento</legend>
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-zinc-100 p-1 text-sm">
          {(['NOW', 'ON_SITE'] as const).map((m) => {
            const off = !PHONE_PAY_OPTIONS[m].some((o) => opts.methods.includes(o.method));
            return (
              <button
                key={m}
                type="button"
                disabled={off}
                onClick={() => chooseMoment(m)}
                className={`rounded-lg px-3 py-2 font-semibold ${moment === m ? 'bg-white shadow-sm' : 'text-zinc-600'} disabled:opacity-40`}
                title={off && m === 'NOW' ? 'Conecte a conta de pagamento da loja para cobrar online' : undefined}
              >
                {m === 'NOW' ? 'Pagar agora' : type === 'DELIVERY' ? 'Pagar na entrega' : 'Pagar na retirada'}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          {PHONE_PAY_OPTIONS[moment]
            .filter((o) => opts.methods.includes(o.method))
            .map((o) => (
              <label key={o.method} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm ${method === o.method ? 'border-zinc-900 bg-zinc-50' : 'border-zinc-200'}`}>
                <input type="radio" name="phone-method" checked={method === o.method} onChange={() => setMethod(o.method)} />
                {o.label}
              </label>
            ))}
        </div>
        {method === 'CASH_ON_DELIVERY' && (
          <label className="block max-w-xs">
            <span className="label">Troco para quanto? (opcional)</span>
            <input className="input" inputMode="decimal" placeholder="50,00" value={changeFor} onChange={(e) => setChangeFor(e.target.value)} />
          </label>
        )}
        {method === 'FIADO' && (
          <div className="space-y-1">
            <label className="block max-w-xs">
              <span className="label">Vencimento do fiado (opcional)</span>
              <input className="input" type="date" value={fiadoDue} onChange={(e) => setFiadoDue(e.target.value)} />
            </label>
            <p className="text-xs text-zinc-500">Sem data, vence em 30 dias. A dívida vai para PDV &gt; Fiado no nome do cliente e o motoboy não cobra na entrega.</p>
          </div>
        )}
        {moment === 'NOW' && <p className="text-xs text-zinc-500">O pedido só vai para a cozinha quando o pagamento for confirmado. O link mandado não conta como pago.</p>}
      </fieldset>

      <div className="space-y-1 rounded-xl bg-zinc-50 p-3 text-sm">
        <ul className="mb-2 space-y-1">
          {cart.map((l) => (
            <li key={l.key} className="flex justify-between gap-2">
              <span>
                {l.quantity}× {l.product.name}
                {lineOptions(l).length > 0 && <span className="text-zinc-500"> ({lineOptions(l).join(', ')})</span>}
              </span>
              <span>{formatBRL(lineUnit(l) * l.quantity)}</span>
            </li>
          ))}
        </ul>
        {quote ? (
          <>
            <Row label="Itens" value={quote.subtotalCents} />
            {quote.discountCents + quote.platformDiscountCents + quote.loyalty.totalCents > 0 && (
              <Row label="Desconto" value={-(quote.discountCents + quote.platformDiscountCents + quote.loyalty.totalCents)} />
            )}
            {type === 'DELIVERY' && <Row label={quote.zonePending ? 'Taxa de entrega (escolha o bairro)' : 'Taxa de entrega'} value={quote.deliveryFeeCents} />}
            <div className="flex justify-between border-t border-zinc-200 pt-2 text-lg font-bold">
              <span>Total</span>
              <span>{formatBRL(quote.totalCents)}</span>
            </div>
          </>
        ) : (
          <ErrorBox message={quoteError} />
        )}
      </div>

      {missing.length > 0 && <p className="text-sm text-amber-700">Falta: {missing.join(', ')}.</p>}
      <ErrorBox message={error} />
      <button className="btn-primary w-full py-3 text-base" disabled={saving || missing.length > 0 || !quote || quote.zonePending} onClick={submit}>
        {saving ? 'Registrando...' : `${phoneOrderAction(type, moment, method)}${quote ? ` · ${formatBRL(quote.totalCents)}` : ''}`}
      </button>
    </div>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between">
      <span className="text-zinc-600">{label}</span>
      <span>{value < 0 ? `− ${formatBRL(-value)}` : formatBRL(value)}</span>
    </div>
  );
}

/** Pedido registrado: número, cobrança (Pix ou link seguro) para mandar ao cliente e o cupom. */
export function PhoneOrderDone({ result, onClose }: { result: PhoneOrderResult; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const link = typeof window !== 'undefined' ? `${window.location.origin}/pedido/${result.trackingCode}` : '';
  const pay = result.payment;
  const remote = pay && pay.status === 'PENDING' && (result.paymentMethod === 'PIX' || result.paymentMethod === 'CREDIT_CARD');
  const text = remote
    ? `Olá, ${result.customerName.split(' ')[0]}! Seu pedido #${result.number} ficou em ${formatBRL(result.totalCents)}. Pague por este link seguro: ${link}`
    : `Olá, ${result.customerName.split(' ')[0]}! Seu pedido #${result.number} foi registrado. Acompanhe aqui: ${link}`;
  const codeText = result.deliveryCode ? ` Código para dizer ao motoboy na entrega: ${result.deliveryCode}.` : '';
  return (
    <div className="card space-y-3 border-emerald-200 bg-emerald-50/60" role="status">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold">
            Pedido #{result.number} registrado · {result.type === 'DELIVERY' ? 'Entrega' : 'Retirada'} · {formatBRL(result.totalCents)}
          </p>
          <p className="text-sm text-zinc-600">
            {remote ? 'Cobrança gerada: o pedido vai para a cozinha quando o pagamento for confirmado.' : result.paymentMethod === 'FIADO' ? 'Foi para a cozinha. Não cobrar na entrega: é fiado.' : result.type === 'DELIVERY' ? 'Foi para a cozinha. Cobrar na entrega.' : 'Foi para a cozinha. Cobrar na retirada.'}
          </p>
        </div>
        <button className="text-sm text-zinc-500 underline" onClick={onClose}>
          Fechar
        </button>
      </div>
      {result.fiadoError && (
        <p className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900" role="alert">
          O fiado ainda não entrou na conta do cliente: {result.fiadoError} Lance em <b>Pedidos por telefone</b>.
        </p>
      )}
      {result.deliveryCode && (
        <p className="rounded-lg bg-white p-3 text-sm">
          🔑 Diga ao cliente o código de entrega: <b className="text-lg tracking-widest">{result.deliveryCode}</b>. O motoboy vai pedir na porta.
        </p>
      )}
      {remote && pay?.pixQrImage && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={pay.pixQrImage.startsWith('data:') ? pay.pixQrImage : `data:image/png;base64,${pay.pixQrImage}`} alt="QR Code do Pix" className="h-40 w-40 rounded-lg bg-[#fff] p-2" />
      )}
      {remote && pay?.pixCopyPaste && (
        <div className="space-y-1">
          <p className="text-xs text-zinc-600">Pix copia e cola</p>
          <div className="flex gap-2">
            <input readOnly className="input font-mono text-xs" value={pay.pixCopyPaste} />
            <button
              className="btn-ghost shrink-0"
              onClick={() => {
                void navigator.clipboard.writeText(pay.pixCopyPaste ?? '');
                setCopied(true);
              }}
            >
              {copied ? 'Copiado' : 'Copiar'}
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <a className="btn-primary" target="_blank" rel="noreferrer" href={`https://wa.me/${result.customerPhone ? (result.customerPhone.length <= 11 ? `55${result.customerPhone}` : result.customerPhone) : ''}?text=${encodeURIComponent(text + codeText)}`}>
          Mandar {remote ? 'link de pagamento' : 'acompanhamento'} no WhatsApp
        </a>
        <a className="btn-ghost" target="_blank" rel="noreferrer" href={link}>
          Abrir página do pedido
        </a>
      </div>
    </div>
  );
}

interface PhoneRow {
  id: string;
  number: number;
  trackingCode: string;
  type: PhoneOrderType;
  status: OrderStatus;
  createdAt: string;
  customerName: string;
  customerPhone: string;
  deliveryCode: string | null;
  totalCents: number;
  paymentMethod: PaymentMethod;
  changeForCents: number | null;
  payment: { paid: boolean; label: string; toCollectCents: number; changeCents: number; methodLabel: string };
  canReceive: boolean;
  canSwitchToOnSite: boolean;
  received: string | null;
  courierName: string | null;
  attendant: string | null;
}

/**
 * Pedidos por telefone de hoje: a produção e o pagamento andam separados. "Receber" registra no caixa
 * o que o cliente pagou na retirada ou o que o motoboy trouxe (prestação de contas).
 */
export function PhoneOrders({ nfceAvailable, onChange }: { nfceAvailable: boolean; onChange: () => void }) {
  const [rows, setRows] = useState<PhoneRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => {
    api<PhoneRow[]>('/cardapio/pdv/telefone/pedidos', { tenant: true })
      .then((r) => {
        setRows(r);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);

  if (!rows) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <div className="card space-y-3">
      <h2 className="font-semibold">Pedidos por telefone (hoje)</h2>
      <ErrorBox message={error} />
      {rows.length === 0 && <p className="py-4 text-center text-sm text-zinc-500">Nenhum pedido por telefone nas últimas horas.</p>}
      <ul className="divide-y divide-zinc-100">
        {rows.map((o) => (
          <li key={o.id} className="space-y-2 py-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium">
                  #{o.number} {o.customerName}{' '}
                  <span className={`ml-1 rounded px-1.5 py-0.5 text-xs font-bold ${o.type === 'DELIVERY' ? 'bg-orange-100 text-orange-800' : 'bg-emerald-100 text-emerald-800'}`}>
                    {o.type === 'DELIVERY' ? 'ENTREGA' : 'RETIRADA'}
                  </span>
                </p>
                <p className="text-sm text-zinc-500">
                  {new Date(o.createdAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })} · {statusLabel(o)}
                  {o.courierName ? ` · ${o.courierName}` : ''}
                </p>
                {o.type === 'DELIVERY' && o.deliveryCode && o.status !== 'COMPLETED' && o.status !== 'CANCELLED' && (
                  <p className="text-sm text-zinc-600">🔑 Código de entrega do cliente: <b>{o.deliveryCode}</b></p>
                )}
              </div>
              <div className="shrink-0 text-right max-md:max-w-[40%]">
                <p className="font-semibold">{formatBRL(o.totalCents)}</p>
                <p className={`text-xs font-semibold ${o.payment.paid && !(o.paymentMethod === 'FIADO' && o.canReceive) ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {o.paymentMethod === 'FIADO' && o.payment.paid ? (o.canReceive ? 'Fiado · falta lançar na conta do cliente' : 'Fiado · na conta do cliente') : o.payment.paid ? `Pago${o.received ? `: ${o.received}` : ''}` : `${o.payment.methodLabel} · pendente`}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {/* O cliente que ligou acompanha pelo mesmo link de rastreio do cardápio. */}
              <CopyTrackingLink code={o.trackingCode} />
              {o.canReceive && (
                <button className="btn-primary max-md:flex-auto" onClick={() => setOpen(open === o.id ? null : o.id)}>
                  {o.paymentMethod === 'FIADO' ? 'Lançar no fiado ou receber' : `Receber ${formatBRL(o.totalCents)}`}
                </button>
              )}
              {o.canSwitchToOnSite && <SwitchToOnSite row={o} onDone={load} />}
            </div>
            {open === o.id && (
              <ReceiveForm
                row={o}
                nfceAvailable={nfceAvailable}
                onDone={() => {
                  setOpen(null);
                  load();
                  onChange();
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function statusLabel(o: PhoneRow) {
  if (o.status === 'READY') return o.type === 'DELIVERY' ? 'Aguardando motoboy' : 'Aguardando retirada';
  return ORDER_STATUS_LABELS[o.status];
}

function ReceiveForm({ row, nfceAvailable, onDone }: { row: PhoneRow; nfceAvailable: boolean; onDone: () => void }) {
  const [key, setKey] = useState<PdvPayKey>(row.paymentMethod === 'FIADO' ? 'FIADO' : row.paymentMethod === 'CASH_ON_DELIVERY' ? 'CASH' : 'DEBIT');
  const [received, setReceived] = useState(row.changeForCents ? (row.changeForCents / 100).toFixed(2).replace('.', ',') : '');
  const [receipt, setReceipt] = useState<'NAO_FISCAL' | 'NFCE'>('NAO_FISCAL');
  const [fiadoDue, setFiadoDue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const receivedCents = parseBRL(received);
  const change = key === 'CASH' && receivedCents ? receivedCents - row.totalCents : 0;

  async function submit() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ receipt: Receipt; fiscalError: string | null }>(`/cardapio/pdv/telefone/pedidos/${row.id}/receber`, {
        method: 'POST',
        tenant: true,
        body: { payments: [{ key, amountCents: row.totalCents, ...(key === 'CASH' && receivedCents ? { receivedCents } : {}) }], receipt, fiadoDueDate: key === 'FIADO' && fiadoDue ? fiadoDue : undefined },
      });
      if (r.fiscalError) setError(`Recebido. A nota não saiu: ${r.fiscalError}`);
      void printReceipt(r.receipt).catch(() => undefined);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 p-3">
      <p className="text-sm">
        {row.type === 'DELIVERY' ? `Prestação de contas${row.courierName ? ` de ${row.courierName}` : ' do motoboy'}` : 'Recebimento na retirada'}: forma que o cliente pagou de fato.
      </p>
      <div className="flex flex-wrap gap-2">
        {PDV_PAYMENT_METHODS.map((m) => (
          <label key={m.key} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm ${key === m.key ? 'border-zinc-900 bg-zinc-50' : 'border-zinc-200'}`}>
            <input type="radio" name={`rcv-${row.id}`} checked={key === m.key} onChange={() => setKey(m.key)} />
            {m.label}
          </label>
        ))}
      </div>
      {key === 'CASH' && (
        <label className="block max-w-xs">
          <span className="label">Valor entregue pelo cliente</span>
          <input className="input" inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} placeholder={(row.totalCents / 100).toFixed(2).replace('.', ',')} />
          {change > 0 && <span className="text-sm text-emerald-700">Troco: {formatBRL(change)}</span>}
        </label>
      )}
      {key === 'FIADO' && (
        <label className="block max-w-xs">
          <span className="label">Vencimento do fiado (opcional, padrão 30 dias)</span>
          <input className="input" type="date" value={fiadoDue} onChange={(e) => setFiadoDue(e.target.value)} />
          <span className="text-xs text-zinc-500">O cliente não pagou: a dívida vai para PDV &gt; Fiado no nome dele.</span>
        </label>
      )}
      {nfceAvailable && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={receipt === 'NFCE'} onChange={(e) => setReceipt(e.target.checked ? 'NFCE' : 'NAO_FISCAL')} /> Emitir NFC-e
        </label>
      )}
      <ErrorBox message={error} />
      <button className="btn-primary" disabled={saving} onClick={submit}>
        {saving ? 'Registrando...' : key === 'FIADO' ? `Lançar ${formatBRL(row.totalCents)} no fiado` : `Confirmar recebimento de ${formatBRL(row.totalCents)}`}
      </button>
      <button className="btn-ghost ml-2" onClick={() => void openReceiptPdf(row.id)}>
        Ver cupom
      </button>
    </div>
  );
}

function SwitchToOnSite({ row, onDone }: { row: PhoneRow; onDone: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(method: 'CASH_ON_DELIVERY' | 'CARD_ON_DELIVERY') {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/cardapio/pdv/telefone/pedidos/${row.id}/pagar-no-local`, { method: 'POST', tenant: true, body: { method } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-zinc-500">Não pagou online?</span>
      <button className="btn-ghost" disabled={saving} onClick={() => go('CASH_ON_DELIVERY')}>
        Cancelar cobrança e pagar em dinheiro no local
      </button>
      <button className="btn-ghost" disabled={saving} onClick={() => go('CARD_ON_DELIVERY')}>
        … na maquininha
      </button>
      <ErrorBox message={error} />
    </span>
  );
}

function CopyTrackingLink({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const link = typeof window !== 'undefined' ? `${window.location.origin}/pedido/${code}` : '';
  return (
    <button
      type="button"
      className="btn-ghost py-1.5 text-sm max-md:flex-auto"
      onClick={() =>
        void navigator.clipboard.writeText(link).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          },
          () => window.prompt('Copie o link de rastreio:', link),
        )
      }
    >
      {copied ? 'Link copiado!' : 'Copiar rastreio'}
    </button>
  );
}
