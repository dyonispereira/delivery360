'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatBRL, parseBRL, whatsappAdLink } from '@delivery360/shared';
import { Popup } from '@/components/popup';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { TrafficReportView } from '@/components/traffic-report';
import { api } from '@/lib/api';

type Platform = 'META' | 'GOOGLE' | 'TIKTOK' | 'OTHER';
const PLATFORMS: { key: Platform; label: string; source: string }[] = [
  { key: 'META', label: 'Meta (Instagram/Facebook)', source: 'meta' },
  { key: 'GOOGLE', label: 'Google', source: 'google' },
  { key: 'TIKTOK', label: 'TikTok', source: 'tiktok' },
  { key: 'OTHER', label: 'Outro', source: 'outro' },
];

const PLACEMENTS = [['feed', 'Feed'], ['story', 'Stories'], ['reels', 'Reels']] as const;
type Placement = (typeof PLACEMENTS)[number][0];
type CreativeSource = 'CUSTOM' | 'BANNER' | 'PRODUCT';
type Destination = 'MENU' | 'WHATSAPP';
type Creatives = Partial<Record<Placement, string>>;

interface Metric {
  date: string;
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
  source?: 'MANUAL' | 'META';
}
interface MetaInfo { configured: boolean; adAccountId: string | null; syncedAt: string | null; lastError: string | null }
interface AdCampaign {
  id: string;
  name: string;
  platform: Platform;
  utmCampaign: string;
  couponCode: string | null;
  startsAt: string | null;
  endsAt: string | null;
  notes: string | null;
  active: boolean;
  destination: Destination;
  creativeSource: CreativeSource;
  assetId: string | null;
  creatives: Creatives;
  metaCampaignId: string | null;
  metrics: Metric[];
  totals: Omit<Metric, 'date'>;
}
interface Listing {
  tenant: { id: string; name: string; slug: string | null; whatsappPhone: string | null };
  products: { id: string; name: string; imageUrl: string | null; priceCents: number; promoPriceCents: number | null }[];
  banners: { id: string; title: string; imageUrl: string }[];
  campaigns: AdCampaign[];
  meta: MetaInfo;
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const br = (d: string | null) => (d ? d.split('-').reverse().join('/') : '—');
const EMPTY = { name: '', platform: 'META' as Platform, utmCampaign: '', couponCode: '', startsAt: '', endsAt: '', notes: '', active: true, destination: 'WHATSAPP' as Destination, creativeSource: 'CUSTOM' as CreativeSource, assetId: '', creatives: {} as Creatives, metaCampaignId: '' };

/** Tráfego pago: a equipe cadastra as campanhas de cada loja, lança os números do anúncio e vê o mesmo painel do dono. */
export default function AdminTrafegoPage() {
  const [tenants, setTenants] = useState<{ id: string; name: string }[] | null>(null);
  const [tenantId, setTenantId] = useState('');
  const [tab, setTab] = useState<'campanhas' | 'resultado'>('campanhas');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ id: string; name: string }[]>('/admin/tenants')
      .then((t) => {
        setTenants(t);
        const fromUrl = new URLSearchParams(window.location.search).get('loja');
        setTenantId(fromUrl && t.some((x) => x.id === fromUrl) ? fromUrl : (t[0]?.id ?? ''));
      })
      .catch((e) => setError(e.message));
  }, []);
  const pick = (id: string) => {
    setTenantId(id);
    window.history.replaceState(null, '', `?loja=${id}`);
  };

  if (!tenants) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Tráfego pago</h1>
        <select className="input w-auto" value={tenantId} onChange={(e) => pick(e.target.value)} aria-label="Restaurante">
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <nav className="flex gap-1 rounded-lg bg-zinc-100 p-1">
          {(['campanhas', 'resultado'] as const).map((k) => (
            <button key={k} onClick={() => setTab(k)} className={`rounded-md px-3 py-1.5 text-sm ${tab === k ? 'bg-white font-medium shadow-sm' : 'text-zinc-600'}`}>
              {k === 'campanhas' ? 'Campanhas e números' : 'Resultado (o que o dono vê)'}
            </button>
          ))}
        </nav>
      </div>
      <ErrorBox message={error} />
      {!tenantId ? (
        <p className="text-sm text-zinc-500">Nenhum restaurante na sua carteira.</p>
      ) : tab === 'campanhas' ? (
        <Manage key={tenantId} tenantId={tenantId} />
      ) : (
        <TrafficReportView key={tenantId} path={`/admin/trafego/${tenantId}`} />
      )}
    </div>
  );
}

function Manage({ tenantId }: { tenantId: string }) {
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AdCampaign | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Listing>(`/admin/trafego/${tenantId}/campanhas`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [tenantId]);
  useEffect(load, [load]);

  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const link = (c: AdCampaign) => {
    if (c.destination === 'WHATSAPP') {
      return data.tenant.slug ? whatsappAdLink(data.tenant.whatsappPhone, c.utmCampaign) : '';
    }
    const source = PLATFORMS.find((p) => p.key === c.platform)!.source;
    return data.tenant.slug ? `${origin}/loja/${data.tenant.slug}?utm_source=${source}&utm_campaign=${c.utmCampaign}` : '';
  };

  return (
    <div className="space-y-4">
      <ErrorBox message={error} />
      <MetaAccount tenantId={tenantId} meta={data.meta} onChange={load} />
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" onClick={() => setEditing('new')}>Nova campanha</button>
      </div>
      {editing && (
        <CampaignForm
          key={editing === 'new' ? 'new' : editing.id}
          tenantId={tenantId}
          assets={data}
          campaign={editing === 'new' ? null : editing}
          onDone={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {data.campaigns.length === 0 ? (
        <div className="card text-sm text-zinc-600">Nenhuma campanha ainda. Crie uma, copie o link e use no anúncio.</div>
      ) : (
        <div className="space-y-3">
          {data.campaigns.map((c) => (
            <div key={c.id} className="card space-y-3">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1 max-md:basis-full">
                  <p className="font-semibold">
                    {c.name} {!c.active && <Badge>pausada</Badge>} {c.metaCampaignId && <Badge>números da Meta</Badge>}
                  </p>
                  <p className="text-xs text-zinc-500">
                    {PLATFORMS.find((p) => p.key === c.platform)!.label} · código <b>{c.utmCampaign}</b>
                    {c.couponCode ? ` · cupom ${c.couponCode}` : ''}
                    {c.startsAt || c.endsAt ? ` · ${br(c.startsAt)} a ${br(c.endsAt)}` : ''}
                  </p>
                </div>
                <div className="text-sm md:text-right">
                  <p className="font-semibold">{formatBRL(c.totals.spendCents)} investidos</p>
                  <p className="text-xs text-zinc-500">
                    {c.totals.clicks.toLocaleString('pt-BR')} cliques · {c.totals.reach.toLocaleString('pt-BR')} alcance
                  </p>
                </div>
              </div>
              <p className="text-xs font-medium text-zinc-600">
                {c.destination === 'WHATSAPP' ? 'WhatsApp → bot → cardápio' : 'Cardápio direto'}
              </p>
              {link(c) ? <CopyLink url={link(c)} /> : c.destination === 'WHATSAPP' && (
                <p className="text-sm text-amber-800">Conecte o WhatsApp do restaurante e configure o cardápio para gerar o link do anúncio.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost text-sm" onClick={() => setOpenId(openId === c.id ? null : c.id)}>
                  {openId === c.id ? 'Fechar números' : `Lançar números (${c.metrics.length} dia(s))`}
                </button>
                <button className="btn-ghost text-sm" onClick={() => setEditing(c)}>Editar</button>
              </div>
              {openId === c.id && <Metrics campaign={c} onChange={load} />}
            </div>
          ))}
        </div>
      )}
      <ImportCsv tenantId={tenantId} onDone={load} />
    </div>
  );
}

/** Conta de anúncios da Meta da loja: liga e puxa os números (investimento, impressões, alcance e cliques). */
function MetaAccount({ tenantId, meta, onChange }: { tenantId: string; meta: MetaInfo; onChange: () => void }) {
  const [account, setAccount] = useState(meta.adAccountId ?? '');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(meta.lastError);
  const run = async (fn: () => Promise<void>) => {
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const save = () => run(async () => {
    await api(`/admin/trafego/${tenantId}/meta`, { method: 'PUT', body: { adAccountId: account } });
    setMsg(account.trim() ? 'Conta salva. Agora ligue cada campanha à campanha da Meta em "Editar".' : 'Conta desligada.');
    onChange();
  });
  const sync = () => run(async () => {
    const r = await api<{ days: number; unmatched: string[] }>(`/admin/trafego/${tenantId}/meta/sincronizar`, { method: 'POST', body: {} });
    setMsg(`${r.days} dia(s) atualizados com os números da Meta.${r.unmatched.length ? ` Sem ligação no painel: ${r.unmatched.join(', ')}.` : ''}`);
    onChange();
  });
  return (
    <div className="card space-y-2">
      <h3 className="font-semibold">Conta de anúncios da Meta</h3>
      {!meta.configured ? (
        <p className="text-sm text-amber-800">A conexão com a Meta ainda não foi configurada no servidor (token do Business Manager). Enquanto isso, lance os números à mão ou por planilha.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input className="input w-64" value={account} onChange={(e) => setAccount(e.target.value)} placeholder="act_1234567890" aria-label="Conta de anúncios" />
            <button className="btn-ghost text-sm" onClick={save} disabled={saving}>Salvar conta</button>
            {meta.adAccountId && <button className="btn-primary text-sm" onClick={sync} disabled={saving}>{saving ? 'Buscando…' : 'Sincronizar agora'}</button>}
          </div>
          <p className="text-xs text-zinc-500">
            Os números das campanhas ligadas chegam sozinhos a cada 3 horas (últimos 7 dias) e substituem o lançado à mão no mesmo dia.
            {meta.syncedAt ? ` Última busca: ${new Date(meta.syncedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.` : ''}
          </p>
        </>
      )}
      {msg && <p className="text-sm text-emerald-700">{msg}</p>}
      <ErrorBox message={error} />
    </div>
  );
}

function CopyLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs">
      <span className="min-w-0 flex-1 truncate font-mono text-zinc-600">{url}</span>
      <button
        className="shrink-0 font-medium text-[var(--brand)]"
        onClick={() => {
          navigator.clipboard?.writeText(url).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? 'Copiado!' : 'Copiar link do anúncio'}
      </button>
    </div>
  );
}

function CampaignForm({ tenantId, assets, campaign, onDone }: { tenantId: string; assets: Listing; campaign: AdCampaign | null; onDone: () => void }) {
  const [f, setF] = useState(
    campaign
      ? { name: campaign.name, platform: campaign.platform, utmCampaign: campaign.utmCampaign, couponCode: campaign.couponCode ?? '', startsAt: campaign.startsAt ?? '', endsAt: campaign.endsAt ?? '', notes: campaign.notes ?? '', active: campaign.active, destination: campaign.destination, creativeSource: campaign.creativeSource, assetId: campaign.assetId ?? '', creatives: campaign.creatives, metaCampaignId: campaign.metaCampaignId ?? '' }
      : EMPTY,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const metaReady = assets.meta.configured && !!assets.meta.adAccountId && f.platform === 'META';
  const [metaList, setMetaList] = useState<{ id: string; name: string; status: string }[] | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  useEffect(() => {
    if (!metaReady || metaList) return;
    api<{ id: string; name: string; status: string }[]>(`/admin/trafego/${tenantId}/meta/campanhas`).then(setMetaList).catch((e) => setMetaError(e.message));
  }, [metaReady, metaList, tenantId]);

  const options = f.creativeSource === 'PRODUCT' ? assets.products.map((p) => ({ ...p, label: p.name })) :
    f.creativeSource === 'BANNER' ? assets.banners.map((b) => ({ ...b, label: b.title })) : [];
  const selected = options.find((asset) => asset.id === f.assetId);

  const save = async () => {
    setSaving(true);
    setError(null);
    const creatives = Object.fromEntries(Object.entries(f.creatives).flatMap(([placement, url]) => url?.trim() ? [[placement, url.trim()]] : []));
    const body = { ...f, creatives, assetId: f.assetId || null, metaCampaignId: f.platform === 'META' ? f.metaCampaignId || null : null, couponCode: f.couponCode || null, startsAt: f.startsAt || null, endsAt: f.endsAt || null, notes: f.notes || null, utmCampaign: f.utmCampaign || f.name };
    try {
      if (campaign) await api(`/admin/trafego/campanhas/${campaign.id}`, { method: 'PUT', body });
      else await api(`/admin/trafego/${tenantId}/campanhas`, { method: 'POST', body });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!campaign || !confirm(`Apagar a campanha "${campaign.name}" e os números lançados?`)) return;
    setSaving(true);
    try {
      await api(`/admin/trafego/campanhas/${campaign.id}`, { method: 'DELETE' });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };

  return (
    <Popup title={campaign ? 'Editar campanha' : 'Nova campanha'} subtitle={campaign?.name} onClose={onDone}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="label">Nome</span>
          <input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="Pizza de sexta" />
        </label>
        <label className="space-y-1">
          <span className="label">Onde roda</span>
          <select className="input" value={f.platform} onChange={(e) => set('platform', e.target.value as Platform)}>
            {PLATFORMS.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {metaReady && (
          <label className="space-y-1 sm:col-span-2">
            <span className="label">Campanha no Gerenciador de Anúncios (puxa os números sozinho)</span>
            <select className="input" value={f.metaCampaignId} onChange={(e) => set('metaCampaignId', e.target.value)}>
              <option value="">Não ligar (lançar à mão)</option>
              {f.metaCampaignId && !metaList?.some((m) => m.id === f.metaCampaignId) && <option value={f.metaCampaignId}>Campanha {f.metaCampaignId}</option>}
              {metaList?.map((m) => <option key={m.id} value={m.id}>{m.name}{m.status && m.status !== 'ACTIVE' ? ` (${m.status.toLowerCase()})` : ''}</option>)}
            </select>
            {metaError && <span className="text-xs text-red-700">{metaError}</span>}
          </label>
        )}
        <label className="space-y-1">
          <span className="label">Código do link</span>
          <input className="input" value={f.utmCampaign} onChange={(e) => set('utmCampaign', e.target.value)} placeholder="pizza-sexta (vazio = usa o nome)" />
        </label>
        <label className="space-y-1">
          <span className="label">Destino do anúncio</span>
          <select className="input" value={f.destination} onChange={(e) => set('destination', e.target.value as Destination)}>
            <option value="WHATSAPP">WhatsApp → bot → cardápio</option>
            {campaign?.destination === 'MENU' && <option value="MENU">Cardápio direto</option>}
          </select>
        </label>
        <label className="space-y-1">
          <span className="label">Origem do criativo</span>
          <select className="input" value={f.creativeSource} onChange={(e) => setF({ ...f, creativeSource: e.target.value as CreativeSource, assetId: '' })}>
            <option value="CUSTOM">Campanha avulsa</option>
            <option value="BANNER">Banner do cardápio</option>
            <option value="PRODUCT">Produto do cardápio</option>
          </select>
        </label>
        {f.creativeSource !== 'CUSTOM' && (
          <label className="space-y-1">
            <span className="label">{f.creativeSource === 'BANNER' ? 'Banner' : 'Produto'}</span>
            <select className="input" value={f.assetId} onChange={(e) => set('assetId', e.target.value)}>
              <option value="">Selecione</option>
              {f.assetId && !selected && <option value={f.assetId}>Criativo indisponível no catálogo</option>}
              {options.map((asset) => <option key={asset.id} value={asset.id}>{asset.label}{'priceCents' in asset ? ` · ${formatBRL(asset.priceCents)}${asset.promoPriceCents !== null ? ` · preço promocional cadastrado ${formatBRL(asset.promoPriceCents)}` : ''}` : ''}</option>)}
            </select>
            {selected?.imageUrl && <a className="text-xs text-[var(--brand)]" href={selected.imageUrl} target="_blank" rel="noreferrer">Abrir mídia do catálogo</a>}
          </label>
        )}
        <fieldset className="grid gap-3 rounded-xl border border-zinc-200 p-3 sm:col-span-2 sm:grid-cols-3">
          <legend className="px-1 text-sm font-medium">Criativos por posicionamento</legend>
          {PLACEMENTS.map(([key, label]) => (
            <label key={key} className="space-y-1">
              <span className="label">{label}</span>
              <input className="input" type="url" value={f.creatives[key] ?? ''} onChange={(e) => set('creatives', { ...f.creatives, [key]: e.target.value })} placeholder="https://…" />
            </label>
          ))}
        </fieldset>
        <label className="space-y-1">
          <span className="label">Cupom do anúncio (opcional)</span>
          <input className="input uppercase" value={f.couponCode} onChange={(e) => set('couponCode', e.target.value)} placeholder="SEXTOU" />
        </label>
        <label className="space-y-1">
          <span className="label">Começa em</span>
          <input type="date" className="input" value={f.startsAt} onChange={(e) => set('startsAt', e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="label">Termina em</span>
          <input type="date" className="input" value={f.endsAt} onChange={(e) => set('endsAt', e.target.value)} />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className="label">Observações (só a equipe vê)</span>
          <input className="input" value={f.notes} onChange={(e) => set('notes', e.target.value)} />
        </label>
      </div>
      <p className="text-xs text-zinc-500">Os links dos criativos podem apontar para a imagem ou o vídeo de cada posicionamento. O cupom precisa existir nos cupons da loja. Pedido com ele, dentro das datas, conta para esta campanha mesmo sem o link.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Campanha ativa
      </label>
      <div className="popup-foot">
        <ErrorBox message={error} />
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" onClick={save} disabled={saving || f.name.trim().length < 2 || (f.creativeSource !== 'CUSTOM' && !f.assetId)}>
            {saving ? 'Salvando...' : 'Salvar'}
          </button>
          <button className="btn-ghost" onClick={onDone} disabled={saving}>Cancelar</button>
          {campaign && (
            <button className="btn-ghost ml-auto text-red-600" onClick={remove} disabled={saving}>Apagar</button>
          )}
        </div>
      </div>
    </Popup>
  );
}

function Metrics({ campaign, onChange }: { campaign: AdCampaign; onChange: () => void }) {
  const [row, setRow] = useState({ date: today(), spend: '', impressions: '', reach: '', clicks: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const int = (s: string) => Number(s.replace(/\D/g, '') || 0);

  const save = async () => {
    const spendCents = parseBRL(row.spend || '0');
    if (spendCents === null || spendCents < 0) return setError('Investimento inválido.');
    setSaving(true);
    setError(null);
    try {
      await api(`/admin/trafego/campanhas/${campaign.id}/metricas`, {
        method: 'PUT',
        body: { rows: [{ date: row.date, spendCents, impressions: int(row.impressions), reach: int(row.reach), clicks: int(row.clicks) }] },
      });
      setRow({ date: row.date, spend: '', impressions: '', reach: '', clicks: '' });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (date: string) => {
    setSaving(true);
    try {
      await api(`/admin/trafego/campanhas/${campaign.id}/metricas/${date}`, { method: 'DELETE' });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-zinc-100 pt-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
        <label className="col-span-2 space-y-1 sm:col-span-1">
          <span className="label">Dia</span>
          <input type="date" className="input" value={row.date} onChange={(e) => setRow({ ...row, date: e.target.value })} />
        </label>
        <label className="space-y-1">
          <span className="label">Investido (R$)</span>
          <input className="input" inputMode="decimal" value={row.spend} onChange={(e) => setRow({ ...row, spend: e.target.value })} placeholder="50,00" />
        </label>
        <label className="space-y-1">
          <span className="label">Exibições</span>
          <input className="input" inputMode="numeric" value={row.impressions} onChange={(e) => setRow({ ...row, impressions: e.target.value })} />
        </label>
        <label className="space-y-1">
          <span className="label">Alcance</span>
          <input className="input" inputMode="numeric" value={row.reach} onChange={(e) => setRow({ ...row, reach: e.target.value })} />
        </label>
        <label className="space-y-1">
          <span className="label">Cliques</span>
          <input className="input" inputMode="numeric" value={row.clicks} onChange={(e) => setRow({ ...row, clicks: e.target.value })} />
        </label>
        <div className="flex items-end">
          <button className="btn-primary w-full" onClick={save} disabled={saving || !row.date}>
            {saving ? 'Salvando...' : 'Salvar dia'}
          </button>
        </div>
      </div>
      <p className="text-xs text-zinc-500">Lançar o mesmo dia de novo substitui os números daquele dia. Pode lançar o total da semana no primeiro dia dela.</p>
      <ErrorBox message={error} />
      {campaign.metrics.length > 0 && (
        <div className="max-h-64 overflow-auto">
          <CardTable className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="py-1 font-normal">Dia</th>
                <th className="py-1 text-right font-normal">Investido</th>
                <th className="py-1 text-right font-normal">Exibições</th>
                <th className="py-1 text-right font-normal">Alcance</th>
                <th className="py-1 text-right font-normal">Cliques</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {campaign.metrics.map((m) => (
                <tr key={m.date} className="border-t border-zinc-100">
                  <td className="py-1">{br(m.date)}{m.source === 'META' && <span className="ml-1 text-xs text-zinc-500">(Meta)</span>}</td>
                  <td className="py-1 text-right">{formatBRL(m.spendCents)}</td>
                  <td className="py-1 text-right">{m.impressions.toLocaleString('pt-BR')}</td>
                  <td className="py-1 text-right">{m.reach.toLocaleString('pt-BR')}</td>
                  <td className="py-1 text-right">{m.clicks.toLocaleString('pt-BR')}</td>
                  <td className="py-1 text-right">
                    <button className="text-xs text-red-600" onClick={() => remove(m.date)} disabled={saving}>apagar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </CardTable>
        </div>
      )}
    </div>
  );
}

function ImportCsv({ tenantId, onDone }: { tenantId: string; onDone: () => void }) {
  const [csv, setCsv] = useState('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ imported: number; errors: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      const r = await api<{ imported: number; errors: string[] }>(`/admin/trafego/${tenantId}/importar`, { method: 'POST', body: { csv } });
      setResult(r);
      if (r.imported) {
        setCsv('');
        onDone();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card space-y-3">
      <h3 className="font-semibold">Importar planilha</h3>
      <p className="text-sm text-zinc-600">
        Exporte o relatório do gerenciador de anúncios por dia e monte as colunas <b>data; campanha; investimento; impressoes; alcance; cliques</b>. Na coluna campanha,
        use o código do link. Pode ter várias campanhas na mesma planilha.
      </p>
      <input
        type="file"
        accept=".csv,text/csv,text/plain"
        className="text-sm"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) setCsv(await file.text());
        }}
      />
      <textarea className="input h-32 font-mono text-xs" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'data;campanha;investimento;impressoes;alcance;cliques\n25/11/2026;pizza-sexta;45,90;3200;2100;96'} />
      <ErrorBox message={error} />
      {result && result.errors.length > 0 && (
        <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
          <p className="font-medium">Nada foi importado. Corrija e envie de novo:</p>
          <ul className="list-disc pl-5">
            {result.errors.slice(0, 15).map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {result && result.imported > 0 && <p className="text-sm text-emerald-700">{result.imported} linha(s) importada(s).</p>}
      <button className="btn-primary" onClick={send} disabled={saving || csv.trim().length < 5}>
        {saving ? 'Importando...' : 'Importar'}
      </button>
    </div>
  );
}
