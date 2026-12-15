import { MetaAdsClient, metaErrorMessage, moneyToCents, normalizeAdAccountId, parseInsights, type FetchLike } from './meta-ads';

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });

describe('Meta Ads: regras', () => {
  it('normaliza o número da conta', () => {
    expect(normalizeAdAccountId(' act_1234567890 ')).toBe('act_1234567890');
    expect(normalizeAdAccountId('1234567890')).toBe('act_1234567890');
    expect(normalizeAdAccountId('minha conta')).toBe('');
  });

  it('converte o gasto em centavos', () => {
    expect(moneyToCents('12.34')).toBe(1234);
    expect(moneyToCents('0.005')).toBe(1);
    expect(moneyToCents(undefined)).toBe(0);
  });

  it('lê as linhas diárias e ignora linhas quebradas', () => {
    const rows = parseInsights([
      { campaign_id: '120200', campaign_name: 'Smash', date_start: '2026-12-04', date_stop: '2026-12-04', spend: '25.5', impressions: '1000', reach: '800', clicks: '40' },
      { campaign_name: 'sem id', date_start: '2026-12-04' },
    ]);
    expect(rows).toEqual([{ metaCampaignId: '120200', campaignName: 'Smash', date: '2026-12-04', spendCents: 2550, impressions: 1000, reach: 800, clicks: 40 }]);
  });

  it('explica os erros comuns sem expor o token', () => {
    expect(metaErrorMessage(400, { error: { code: 190 } })).toContain('Token');
    expect(metaErrorMessage(400, { error: { code: 200 } })).toContain('permissão');
    expect(metaErrorMessage(400, { error: { code: 100 } })).toContain('não encontrada');
  });
});

describe('Meta Ads: cliente', () => {
  it('pede insights por campanha e por dia, segue as páginas e manda o token no cabeçalho', async () => {
    const fetchImpl = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(reply(200, { data: [{ campaign_id: '1', date_start: '2026-12-03', spend: '10' }], paging: { next: 'https://graph.facebook.com/next' } }))
      .mockResolvedValueOnce(reply(200, { data: [{ campaign_id: '1', date_start: '2026-12-04', spend: '20' }] }));
    const client = new MetaAdsClient('token-secreto', 'v26.0', fetchImpl);
    const rows = await client.insights('act_99999', '2026-12-03', '2026-12-04');
    expect(rows.map((r) => r.spendCents)).toEqual([1000, 2000]);
    const [url, init] = fetchImpl.mock.calls[0];
    const u = new URL(url);
    expect(u.pathname).toBe('/v26.0/act_99999/insights');
    expect(u.searchParams.get('level')).toBe('campaign');
    expect(u.searchParams.get('time_increment')).toBe('1');
    expect(JSON.parse(u.searchParams.get('time_range')!)).toEqual({ since: '2026-12-03', until: '2026-12-04' });
    expect(url).not.toContain('token-secreto');
    expect(init?.headers?.Authorization).toBe('Bearer token-secreto');
  });

  it('erro da Meta vira mensagem simples', async () => {
    const fetchImpl = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>().mockResolvedValue(reply(400, { error: { code: 190, message: 'expired' } }));
    await expect(new MetaAdsClient('t', 'v26.0', fetchImpl).campaigns('act_99999')).rejects.toMatchObject({ message: expect.stringContaining('Token') });
  });
});
