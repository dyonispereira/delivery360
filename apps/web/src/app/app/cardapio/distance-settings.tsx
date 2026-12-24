'use client';

import { useEffect, useState } from 'react';
import { formatBRL, parseBRL, usesDistance, type DeliveryFeeMode } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

interface DistanceStore {
  deliveryFeeMode: DeliveryFeeMode;
  storeLat: number | null;
  storeLng: number | null;
  deliveryDistanceTiers: { upToKm: number; feeCents: number }[];
}
interface Row {
  km: string;
  fee: string;
}

const kmText = (n: number) => String(n).replace('.', ',');
const toRows = (s: DistanceStore): Row[] =>
  s.deliveryDistanceTiers.length
    ? s.deliveryDistanceTiers.map((t) => ({ km: kmText(t.upToKm), fee: formatBRL(t.feeCents).replace('R$', '').trim() }))
    : [{ km: '3', fee: '5,00' }, { km: '6', fee: '8,00' }];

/** "-15.59, -56.09" (como o Google Maps copia) vira { lat, lng }. */
function parsePoint(text: string) {
  const m = text.trim().match(/^(-?\d{1,2}(?:[.,]\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:[.,]\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1].replace(',', '.'));
  const lng = Number(m[2].replace(',', '.'));
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

const MODE_LABEL: Record<DeliveryFeeMode, string> = { ZONE: 'Por bairro', DISTANCE: 'Por distância (raio)', BOTH: 'Bairro e distância' };
const MODE_HELP: Record<DeliveryFeeMode, string> = {
  ZONE: 'O cliente escolhe o bairro da lista abaixo e paga a taxa dele. Bairro fora da lista não recebe entrega.',
  DISTANCE: 'A taxa sai pela distância da loja até o cliente, nas faixas abaixo. A lista de bairros não é usada.',
  BOTH: 'Bairro da lista paga a taxa dele. Quem mora em outro bairro paga pela distância, nas faixas abaixo.',
};

/** Como cobrar a entrega: por bairro (lista abaixo) ou por distância da loja até o cliente. */
export function DistanceSettings({ canEdit }: { canEdit: boolean }) {
  const [store, setStore] = useState<DistanceStore | null>(null);
  const [mode, setMode] = useState<DeliveryFeeMode>('ZONE');
  const [point, setPoint] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [locating, setLocating] = useState(false);

  const fill = (s: DistanceStore) => {
    setStore(s);
    setMode(s.deliveryFeeMode === 'DISTANCE' || s.deliveryFeeMode === 'BOTH' ? s.deliveryFeeMode : 'ZONE');
    setPoint(s.storeLat != null && s.storeLng != null ? `${s.storeLat}, ${s.storeLng}` : '');
    setRows(toRows(s));
  };
  useEffect(() => {
    api<DistanceStore>('/cardapio/store', { tenant: true }).then(fill).catch((e) => setError(e.message));
  }, []);
  if (!store) return error ? <ErrorBox message={error} /> : <Spinner />;

  const changed = () => setSaved(false);

  function here() {
    if (!navigator.geolocation) return setError('Este aparelho não informa a localização. Cole a localização do Google Maps.');
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPoint(`${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`);
        setLocating(false);
        changed();
      },
      () => {
        setLocating(false);
        setError('Não deu para pegar a localização. Libere a localização no navegador ou cole a do Google Maps.');
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setError(null);
    const body: Record<string, unknown> = { deliveryFeeMode: mode };
    if (usesDistance(mode)) {
      const p = parsePoint(point);
      if (!p) return setError('Localização da loja: use "Usar a localização deste aparelho" ou cole do Google Maps (ex.: -15.5961, -56.0967).');
      const tiers = [];
      for (const r of rows) {
        if (!r.km.trim() && !r.fee.trim()) continue;
        const upToKm = Number(r.km.replace(',', '.'));
        const feeCents = parseBRL(r.fee || '0');
        if (!Number.isFinite(upToKm) || upToKm <= 0) return setError('Confira a distância de cada faixa (ex.: 3 ou 2,5).');
        if (feeCents === null) return setError('Confira a taxa de cada faixa (ex.: 5,00).');
        tiers.push({ upToKm, feeCents });
      }
      if (!tiers.length) return setError('Cadastre pelo menos uma faixa.');
      Object.assign(body, { storeLat: p.lat, storeLng: p.lng, deliveryDistanceTiers: tiers });
    }
    setSaving(true);
    try {
      fill(await api<DistanceStore>('/cardapio/store', { method: 'PUT', tenant: true, body }));
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const p = parsePoint(point);
  return (
    <form onSubmit={save} className="card max-w-5xl space-y-3">
      <div>
        <h2 className="font-semibold">Como cobrar a entrega</h2>
        <p className="text-sm text-zinc-500">Por bairro (lista abaixo), pela distância da loja até o cliente (raio) ou pelos dois.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {(['ZONE', 'DISTANCE', 'BOTH'] as const).map((m) => (
          <button key={m} type="button" disabled={!canEdit} className={mode === m ? 'btn-dark' : 'btn-ghost'} onClick={() => { setMode(m); changed(); }}>
            {MODE_LABEL[m]}
          </button>
        ))}
      </div>
      <p className="text-xs text-zinc-500">{MODE_HELP[mode]}</p>

      {usesDistance(mode) && (
        <>
          <div>
            <label className="label" htmlFor="ds-point">Onde fica a loja</label>
            <div className="flex flex-wrap gap-2">
              <input id="ds-point" className="input flex-1 max-md:basis-full" placeholder="-15.5961, -56.0967" disabled={!canEdit} value={point} onChange={(e) => { setPoint(e.target.value); changed(); }} />
              {canEdit && (
                <button type="button" className="btn-ghost" onClick={here} disabled={locating}>
                  {locating ? 'Buscando...' : 'Usar a localização deste aparelho'}
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              Faça isso de dentro da loja. Ou, no Google Maps, toque e segure em cima da loja e copie os números.
              {p && (
                <>
                  {' '}
                  <a className="text-zinc-900 underline underline-offset-4" href={`https://www.google.com/maps?q=${p.lat},${p.lng}`} target="_blank" rel="noreferrer">Conferir no mapa</a>
                </>
              )}
            </p>
          </div>

          <div className="space-y-2">
            <span className="label">Faixas de distância</span>
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="w-8 text-zinc-500">até</span>
                <input className="input w-20" inputMode="decimal" aria-label={`Distância da faixa ${i + 1} (km)`} disabled={!canEdit} value={r.km}
                  onChange={(e) => { setRows(rows.map((x, j) => (j === i ? { ...x, km: e.target.value } : x))); changed(); }} />
                <span className="text-zinc-500">km, taxa R$</span>
                <input className="input w-24" inputMode="decimal" aria-label={`Taxa da faixa ${i + 1} (R$)`} disabled={!canEdit} value={r.fee}
                  onChange={(e) => { setRows(rows.map((x, j) => (j === i ? { ...x, fee: e.target.value } : x))); changed(); }} />
                {canEdit && rows.length > 1 && (
                  <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => { setRows(rows.filter((_, j) => j !== i)); changed(); }}>
                    Tirar
                  </button>
                )}
              </div>
            ))}
            {canEdit && rows.length < 20 && (
              <button type="button" className="text-sm text-zinc-900 underline underline-offset-4" onClick={() => setRows([...rows, { km: '', fee: '' }])}>
                + Outra faixa
              </button>
            )}
            <p className="text-xs text-zinc-500">
              A distância é em linha reta (raio) da loja até o cliente. Acima da última faixa a loja não entrega e o cliente vê a opção de retirar.
              O cliente toca em &quot;Usar minha localização&quot; no carrinho (ou o atendente digita o endereço no pedido por telefone).
            </p>
          </div>
        </>
      )}

      <ErrorBox message={error} />
      {canEdit && (
        <div className="flex items-center gap-3">
          <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</button>
          {saved && <span className="text-sm text-emerald-700">Salvo.</span>}
        </div>
      )}
    </form>
  );
}
