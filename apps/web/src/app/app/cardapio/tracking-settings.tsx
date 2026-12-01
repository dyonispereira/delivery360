'use client';

import { useEffect, useState } from 'react';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

interface Tracking {
  metaPixelId: string | null;
  gaMeasurementId: string | null;
}

/** Meta Pixel e Google Analytics da loja online: medem visitas, carrinho e pedidos para os anúncios. */
export function TrackingSettings({ canEdit }: { canEdit: boolean }) {
  const [pixel, setPixel] = useState('');
  const [ga, setGa] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const fill = (t: Tracking) => {
    setPixel(t.metaPixelId ?? '');
    setGa(t.gaMeasurementId ?? '');
    setLoaded(true);
  };
  useEffect(() => {
    api<Tracking>('/cardapio/store', { tenant: true }).then(fill).catch((e) => setError(e.message));
  }, []);
  if (!loaded) return error ? <ErrorBox message={error} /> : <Spinner />;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const body = { metaPixelId: pixel.replace(/\D/g, ''), gaMeasurementId: ga.trim().toUpperCase() };
      fill(await api<Tracking>('/cardapio/store', { method: 'PUT', tenant: true, body }));
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="card space-y-4">
      <div>
        <h2 className="font-semibold">Meta Pixel e Google Analytics</h2>
        <p className="text-sm text-zinc-500">
          Mede quem visitou a loja, pôs no carrinho e fez o pedido. Serve para os anúncios no Instagram, Facebook e Google acharem mais clientes
          parecidos. Deixe vazio para desligar.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="tr-pixel">ID do Meta Pixel</label>
          <input id="tr-pixel" className="input" inputMode="numeric" placeholder="123456789012345" disabled={!canEdit} value={pixel}
            onChange={(e) => { setPixel(e.target.value); setSaved(false); }} />
          <p className="mt-1 text-xs text-zinc-500">No Gerenciador de Eventos do Meta: Fontes de dados &gt; seu pixel &gt; número da identificação.</p>
        </div>
        <div>
          <label className="label" htmlFor="tr-ga">ID do Google Analytics 4</label>
          <input id="tr-ga" className="input" placeholder="G-AB12CD34EF" disabled={!canEdit} value={ga}
            onChange={(e) => { setGa(e.target.value); setSaved(false); }} />
          <p className="mt-1 text-xs text-zinc-500">No Google Analytics: Administrador &gt; Fluxos de dados &gt; ID da métrica (começa com G-).</p>
        </div>
      </div>
      <p className="text-xs text-zinc-500">Eventos enviados: visita, produto visto, item no carrinho, carrinho aberto e pedido feito (com o valor).</p>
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
