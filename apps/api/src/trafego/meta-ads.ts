/**
 * Conta de anúncios da Meta (Marketing API): lista as campanhas e puxa os números por dia.
 * O token é de um "usuário do sistema" do Business Manager da GestorPec com permissão ads_read
 * (META_ADS_ACCESS_TOKEN). Cada restaurante dá acesso à conta de anúncios dele para esse Business Manager.
 */

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export const META_API_VERSION_DEFAULT = 'v26.0';

/** Um dia de uma campanha, já em centavos. */
export interface MetaDayRow {
  metaCampaignId: string;
  campaignName: string;
  date: string;
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
}

export class MetaAdsError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

/** "act_123", "123" ou com espaços → "act_123". Vazio se não for número. */
export function normalizeAdAccountId(raw: string) {
  const digits = raw.trim().replace(/^act_/i, '');
  return /^\d{5,25}$/.test(digits) ? `act_${digits}` : '';
}

/** "12.34" (moeda da conta) → 1234 centavos. */
export function moneyToCents(value: unknown) {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

const int = (v: unknown) => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

/** Linhas do /insights (level=campaign, time_increment=1) → dias por campanha. */
export function parseInsights(data: unknown): MetaDayRow[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((r: Record<string, unknown>) => {
    const id = typeof r.campaign_id === 'string' ? r.campaign_id : '';
    const date = typeof r.date_start === 'string' ? r.date_start : '';
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    return [{
      metaCampaignId: id,
      campaignName: typeof r.campaign_name === 'string' ? r.campaign_name : '',
      date,
      spendCents: moneyToCents(r.spend),
      impressions: int(r.impressions),
      reach: int(r.reach),
      clicks: int(r.clicks),
    }];
  });
}

/** Mensagem simples para o painel a partir do erro da Meta (sem expor token). */
export function metaErrorMessage(status: number, body: unknown) {
  const err = (body as { error?: { code?: number; message?: string } } | null)?.error;
  if (err?.code === 190 || status === 401) return 'Token da Meta inválido ou vencido. Gere um novo no Business Manager.';
  if (err?.code === 200 || err?.code === 10 || status === 403) return 'Sem permissão nesta conta de anúncios. Peça ao restaurante para dar acesso ao Business Manager da GestorPec.';
  if (err?.code === 100) return 'Conta de anúncios não encontrada. Confira o número (act_...).';
  if (err?.code === 17 || err?.code === 4 || err?.code === 80004 || status === 429) return 'Limite de consultas da Meta atingido. Tente de novo mais tarde.';
  return 'A Meta não respondeu como esperado. Tente de novo mais tarde.';
}

export class MetaAdsClient {
  private readonly base: string;

  constructor(
    private readonly token: string,
    version = META_API_VERSION_DEFAULT,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {
    this.base = `https://graph.facebook.com/${version}`;
  }

  private async get(url: string): Promise<{ data?: unknown; paging?: { next?: string } }> {
    let res;
    try {
      res = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new MetaAdsError('Não foi possível falar com a Meta agora. Tente de novo em instantes.', 503);
    }
    const text = await res.text();
    let json: unknown = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (!res.ok) throw new MetaAdsError(metaErrorMessage(res.status, json), res.status);
    return json as { data?: unknown; paging?: { next?: string } };
  }

  /** Segue as páginas (limite de segurança de 20). */
  private async all(first: string) {
    const out: unknown[] = [];
    let url: string | undefined = first;
    for (let i = 0; url && i < 20; i++) {
      const page = await this.get(url);
      if (Array.isArray(page.data)) out.push(...page.data);
      url = page.paging?.next;
    }
    return out;
  }

  async campaigns(adAccountId: string) {
    const q = new URLSearchParams({ fields: 'id,name,effective_status', limit: '200' });
    const rows = await this.all(`${this.base}/${adAccountId}/campaigns?${q}`);
    return (rows as Record<string, unknown>[]).flatMap((r) =>
      typeof r.id === 'string' ? [{ id: r.id, name: String(r.name ?? ''), status: String(r.effective_status ?? '') }] : []);
  }

  async insights(adAccountId: string, since: string, until: string) {
    const q = new URLSearchParams({
      level: 'campaign',
      fields: 'campaign_id,campaign_name,spend,impressions,reach,clicks',
      time_increment: '1',
      time_range: JSON.stringify({ since, until }),
      limit: '500',
    });
    return parseInsights(await this.all(`${this.base}/${adAccountId}/insights?${q}`));
  }
}
