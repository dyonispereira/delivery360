'use client';

import { useEffect, useState } from 'react';
import { BR_TIMEZONES, PAYMENT_METHOD_LABELS, formatBRL, timezoneForCity, parseBRL, type PaymentMethod } from '@delivery360/shared';
import { CityField } from '@/components/city-field';
import { ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import { setStoreTz } from '@/lib/timezone';
import type { Store } from './types';
import { ImageField } from '@/components/image-field';
import { OpeningHoursEditor, whenLabel } from './opening-hours-editor';

const METHODS: PaymentMethod[] = ['PIX', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY'];

export function StoreSettings({ canEdit }: { canEdit: boolean }) {
  const [store, setStore] = useState<Store | null>(null);
  const [form, setForm] = useState<Store & { minOrder: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Store>('/cardapio/store', { tenant: true })
      .then((s) => {
        setStore(s);
        setForm({ ...s, minOrder: (s.minOrderCents / 100).toFixed(2).replace('.', ',') });
      })
      .catch((e) => setError(e.message));
  }, []);

  if (!form || !store) return error ? <ErrorBox message={error} /> : <Spinner />;
  // Horário automático: a API diz se está aberta agora; o botão vira "fechar até o próximo turno".
  const auto = !!store.hours?.auto;
  const openNow = store.hours ? store.hours.open : store.isOpen;
  const statusText = !auto
    ? openNow
      ? 'Recebendo pedidos agora.'
      : 'Nenhum pedido novo entra: site, totem, telefone, balcão e mesa nova. iFood, 99Food e Keeta seguem o horário do app.'
    : openNow
      ? `Pelo horário, fecha ${store.hours?.closesAt ? whenLabel(store.hours.closesAt) : 'no fim do turno'}. Desligue para fechar agora até o próximo horário.`
      : store.hours?.closedEarly
        ? `Fechada antes da hora. Abre de novo ${store.hours.opensAt ? whenLabel(store.hours.opensAt) : 'no próximo horário'} (ou ligue para reabrir já).`
        : `Fora do horário. Abre ${store.hours?.opensAt ? whenLabel(store.hours.opensAt) : 'quando houver um horário cadastrado'}.`;
  const storeUrl = typeof window !== 'undefined' ? `${window.location.origin}/loja/${store.slug}` : `/loja/${store.slug}`;

  async function save(patch?: Partial<Store>) {
    if (!form) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const minOrderCents = parseBRL(form.minOrder);
      if (minOrderCents === null) throw new Error('Pedido mínimo inválido.');
      const body = patch ?? {
        slug: form.slug,
        displayName: form.displayName,
        description: form.description || undefined,
        logoUrl: form.logoUrl || undefined,
        coverUrl: form.coverUrl || undefined,
        whatsapp: form.whatsapp?.replace(/\D/g, '') || undefined,
        city: form.city?.trim() || undefined,
        timezone: form.timezone ?? '',
        acceptsDelivery: form.acceptsDelivery,
        acceptsPickup: form.acceptsPickup,
        minOrderCents,
        paymentMethods: form.paymentMethods,
        estimatedMinutes: Number(form.estimatedMinutes),
      };
      const s = await api<Store>('/cardapio/store', { method: 'PUT', body, tenant: true });
      setStore(s);
      setStoreTz(s.effectiveTimezone);
      setForm({ ...s, minOrder: (s.minOrderCents / 100).toFixed(2).replace('.', ',') });
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm({ ...form, [k]: v });

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_320px]">
      <section className="card space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Nome na loja</label>
            <input className="input" disabled={!canEdit} value={form.displayName} onChange={(e) => set('displayName', e.target.value)} />
          </div>
          <div>
            <label className="label">Link da loja na internet</label>
            <div className="flex items-center gap-1 text-sm text-zinc-500">
              /loja/
              <input
                className="input"
                disabled={!canEdit}
                maxLength={60}
                placeholder="pizzaria-do-ze"
                value={form.slug}
                // Só o que vale num link: minúsculas sem acento, números e hífen.
                onChange={(e) =>
                  set(
                    'slug',
                    e.target.value
                      .normalize('NFD')
                      .replace(/[\u0300-\u036f]/g, '')
                      .toLowerCase()
                      .replace(/[^a-z0-9-]+/g, '-')
                      .replace(/-{2,}/g, '-'),
                  )
                }
              />
            </div>
            <p className="mt-1 text-xs text-zinc-500">Não é o endereço da rua: é o nome que aparece no link que você divulga.</p>
          </div>
          <div className="sm:col-span-2">
            <label className="label">Descrição</label>
            <input className="input" disabled={!canEdit} value={form.description ?? ''} onChange={(e) => set('description', e.target.value)} placeholder="Ex.: Pizzas artesanais no forno a lenha" />
          </div>
          <div>
            <label className="label">Cidade e UF</label>
            <CityField label="Cidade e UF" disabled={!canEdit} value={form.city ?? ''} onChange={(city) => set('city', city)} placeholder="Ex.: Cuiabá - MT" />
            <p className="mt-1 text-xs text-zinc-500">Usada na rota do motoboy e para acertar o fuso horário da loja.</p>
          </div>
          <div>
            <label className="label">Fuso horário</label>
            <select className="input" disabled={!canEdit} value={form.timezone ?? ''} onChange={(e) => set('timezone', e.target.value || null)}>
              <option value="">Automático pela cidade ({BR_TIMEZONES.find((t) => t.id === timezoneForCity(form.city))?.label.split(':')[0]})</option>
              {BR_TIMEZONES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-zinc-500">Vale para o horário de funcionamento, o agendamento, o dia do caixa e as horas das telas.</p>
          </div>
          <div>
            <label className="label">WhatsApp da loja</label>
            <input className="input" disabled={!canEdit} value={form.whatsapp ?? ''} onChange={(e) => set('whatsapp', e.target.value)} placeholder="11987654321" />
          </div>
          <div className="grid grid-cols-2 items-end gap-3">
            <div>
              <label className="label">Pedido mínimo (R$)</label>
              <input className="input" inputMode="decimal" disabled={!canEdit} value={form.minOrder} onChange={(e) => set('minOrder', e.target.value)} />
            </div>
            <div>
              <label className="label">Tempo estimado (min)</label>
              <input className="input" type="number" min={5} max={240} disabled={!canEdit} value={form.estimatedMinutes} onChange={(e) => set('estimatedMinutes', Number(e.target.value))} />
            </div>
          </div>
          <div>
            <label className="label">Logo</label>
            <ImageField value={form.logoUrl ?? ''} disabled={!canEdit} onChange={(v) => set('logoUrl', v)} max={800} hint="Quadrado, de preferência com fundo." />
          </div>
          <div>
            <label className="label">Foto de capa</label>
            <ImageField value={form.coverUrl ?? ''} disabled={!canEdit} onChange={(v) => set('coverUrl', v)} aspect="aspect-[3/1]" max={2000} hint="Horizontal, cerca de 1200 × 400." />
          </div>
        </div>
        <div className="flex flex-wrap gap-3 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!canEdit} checked={form.acceptsDelivery} onChange={(e) => set('acceptsDelivery', e.target.checked)} /> Faz entrega
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!canEdit} checked={form.acceptsPickup} onChange={(e) => set('acceptsPickup', e.target.checked)} /> Retirada no balcão
          </label>
        </div>
        <div>
          <div className="label">Formas de pagamento</div>
          <div className="flex flex-wrap gap-4 text-sm">
            {METHODS.map((m) => (
              <label key={m} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={form.paymentMethods.includes(m)}
                  onChange={(e) => set('paymentMethods', e.target.checked ? [...form.paymentMethods, m] : form.paymentMethods.filter((x) => x !== m))}
                />
                {PAYMENT_METHOD_LABELS[m]}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-zinc-500">Pix e cartão de crédito online só aparecem na loja depois de conectar a conta de pagamento (card Pagamento online, abaixo).</p>
        </div>
        <ErrorBox message={error} />
        {saved && <p className="text-sm text-emerald-700">Salvo.</p>}
        {canEdit && <button className="btn-primary" disabled={busy} onClick={() => save()}>Salvar</button>}
      </section>

      <aside className="card h-fit space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <div className="font-semibold">{openNow ? 'Loja aberta' : 'Loja fechada'}</div>
            <div className="text-xs text-zinc-500">{statusText}</div>
          </div>
          <Toggle checked={openNow} disabled={!canEdit || busy || (auto && !openNow && !store.hours?.closedEarly)} onChange={(v) => save({ isOpen: v })} />
        </div>
        <OpeningHoursEditor store={store} canEdit={canEdit} onSaved={setStore} />
        <div className="space-y-1 text-sm">
          <div className="label">Link da loja</div>
          <a href={`/loja/${store.slug}`} target="_blank" className="break-all text-zinc-900 underline underline-offset-4">{storeUrl}</a>
          <p className="text-xs text-zinc-500">Use no Instagram, no WhatsApp e no QR Code das mesas. Pedido mínimo: {formatBRL(store.minOrderCents)}.</p>
        </div>
      </aside>
    </div>
  );
}
