import { brasiliaIso, FocusError, FocusNfceProvider, focusBaseUrl, focusBody, mapFocus } from './focus-nfe';

type Call = { url: string; init: RequestInit };

function fakeFetch(...answers: { status: number; body: unknown }[]) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const a = answers.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const req = {
  ref: 'abc-H1-7',
  environment: 'HOMOLOGACAO' as const,
  uf: 'MT',
  cnpj: '11222333000181',
  series: 1,
  number: 7,
  issuedAt: new Date('2026-12-02T15:00:00Z'),
  cscId: '1',
  csc: '',
  body: { cnpj_emitente: '11222333000181', items: [{ numero_item: 1, unidade_comercial: 'UN', quantidade_comercial: 2, valor_unitario_comercial: 7 }] },
};

describe('Focus NFe', () => {
  it('endereço por ambiente, com troca por variável', () => {
    expect(focusBaseUrl('HOMOLOGACAO', {})).toBe('https://homologacao.focusnfe.com.br');
    expect(focusBaseUrl('PRODUCAO', {})).toBe('https://api.focusnfe.com.br');
    expect(focusBaseUrl('HOMOLOGACAO', { FOCUS_NFE_URL_HOMOLOG: 'http://127.0.0.1:9999/' })).toBe('http://127.0.0.1:9999');
  });

  it('data no fuso de Brasília e campos tributáveis iguais aos comerciais', () => {
    expect(brasiliaIso(new Date('2026-12-02T15:04:05Z'))).toBe('2026-12-02T12:04:05-03:00');
    const b = focusBody(req.body, req.issuedAt);
    expect(b).toMatchObject({ consumidor_final: 1, finalidade_emissao: 1, data_emissao: '2026-12-02T12:00:00-03:00' });
    expect(b.items[0]).toMatchObject({ unidade_tributavel: 'UN', quantidade_tributavel: 2, valor_unitario_tributavel: 7 });
  });

  it('emite: token no Basic, ref na URL e nota autorizada com chave, QR Code e DANFC-e', async () => {
    const { f, calls } = fakeFetch({
      status: 201,
      body: { status: 'autorizado', status_sefaz: '100', mensagem_sefaz: 'Autorizado o uso da NF-e', chave_nfe: 'NFe51261211222333000181650010000000071000000070', protocolo: '151260000000001', qrcode_url: 'https://sefaz/qr?p=1', url_consulta_nf: 'https://sefaz/consulta', caminho_danfe: '/arquivos/danfe.html' },
    });
    const p = new FocusNfceProvider({ token: 'tok123', environment: 'HOMOLOGACAO', baseUrl: 'https://h.focus', fetch: f });
    const r = await p.emit(req);
    expect(calls[0].url).toBe('https://h.focus/v2/nfce?ref=abc-H1-7');
    expect(calls[0].init.method).toBe('POST');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('tok123:').toString('base64')}`);
    expect(r).toMatchObject({ status: 'AUTHORIZED', accessKey: '51261211222333000181650010000000071000000070', protocol: '151260000000001', qrCodeUrl: 'https://sefaz/qr?p=1', danfeUrl: 'https://h.focus/arquivos/danfe.html', message: '100 - Autorizado o uso da NF-e' });
  });

  it('recusada pela SEFAZ e erro de validação viram "recusada" com o motivo', async () => {
    expect(mapFocus({ status: 'erro_autorizacao', status_sefaz: '778', mensagem_sefaz: 'NCM inexistente' }, '')).toEqual({ status: 'REJECTED', message: '778 - NCM inexistente' });
    const { f } = fakeFetch({ status: 422, body: { codigo: 'requisicao_invalida', mensagem: 'Parâmetro inválido', erros: [{ mensagem: 'CNPJ do emitente não autorizado' }] } });
    const r = await new FocusNfceProvider({ token: 't', environment: 'HOMOLOGACAO', baseUrl: 'x', fetch: f }).emit(req);
    expect(r).toEqual({ status: 'REJECTED', message: 'Focus NFe: CNPJ do emitente não autorizado' });
  });

  it('referência já usada: consulta e devolve a nota que já existe', async () => {
    const { f, calls } = fakeFetch({ status: 422, body: { codigo: 'already_processed', mensagem: 'Nota já processada' } }, { status: 200, body: { status: 'autorizado', chave_nfe: 'NFe123' } });
    const r = await new FocusNfceProvider({ token: 't', environment: 'HOMOLOGACAO', baseUrl: 'x', fetch: f }).emit(req);
    expect(calls[1]).toMatchObject({ url: 'x/v2/nfce/abc-H1-7', init: { method: 'GET' } });
    expect(r).toMatchObject({ status: 'AUTHORIZED', accessKey: '123' });
  });

  it('token recusado ou Focus fora do ar: exceção (a nota fica processando)', async () => {
    await expect(new FocusNfceProvider({ token: 't', environment: 'HOMOLOGACAO', baseUrl: 'x', fetch: fakeFetch({ status: 403, body: { codigo: 'permissao_negada' } }).f }).emit(req)).rejects.toBeInstanceOf(FocusError);
    await expect(new FocusNfceProvider({ token: 't', environment: 'HOMOLOGACAO', baseUrl: 'x', fetch: fakeFetch({ status: 502, body: {} }).f }).emit(req)).rejects.toThrow(/fora do ar/);
  });

  it('consulta: 404 = a Focus não conhece a nota', async () => {
    expect(await new FocusNfceProvider({ token: 't', environment: 'HOMOLOGACAO', baseUrl: 'x', fetch: fakeFetch({ status: 404, body: { codigo: 'nao_encontrado' } }).f }).consult('r')).toBeNull();
  });

  it('cancela com a justificativa', async () => {
    const { f, calls } = fakeFetch({ status: 200, body: { status: 'cancelado', status_sefaz: '135', mensagem_sefaz: 'Evento registrado', protocolo: 'P1' } }, { status: 200, body: { status: 'erro_cancelamento', mensagem_sefaz: 'Prazo de cancelamento superior' } });
    const p = new FocusNfceProvider({ token: 't', environment: 'HOMOLOGACAO', baseUrl: 'x', fetch: f });
    expect(await p.cancel({ ref: 'r', accessKey: 'k', reason: 'Cliente desistiu da compra' })).toEqual({ ok: true, protocol: 'P1', message: '135 - Evento registrado' });
    expect(calls[0]).toMatchObject({ url: 'x/v2/nfce/r', init: { method: 'DELETE', body: JSON.stringify({ justificativa: 'Cliente desistiu da compra' }) } });
    expect(await p.cancel({ ref: 'r', accessKey: 'k', reason: 'Cliente desistiu da compra' })).toEqual({ ok: false, message: 'Focus NFe: Prazo de cancelamento superior' });
  });
});
