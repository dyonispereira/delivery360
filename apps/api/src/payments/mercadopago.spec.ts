import { createHmac } from 'node:crypto';
import type { FetchLike } from './asaas.client';
import { MercadoPagoClient } from './mercadopago.client';
import { MercadoPagoGateway, mpDate, mpFees } from './mercadopago-gateway';
import { authorizeUrl, CONNECT_LINK_MS, connectState, mercadoPagoApp, readConnectState, validSignature } from './mercadopago-connect';

type Call = { key: string; headers: Record<string, string>; body?: Record<string, unknown> };

/** Mercado Pago de mentira: confere o que mandamos e como lemos as respostas. */
function fakeMp(route: (key: string, body: Record<string, unknown> | undefined, n: number) => [number, unknown]) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const key = `${init.method} ${url.replace('https://api.mercadopago.com', '').replace(/\?.*$/, '')}`;
    calls.push({ key, headers: init.headers, body });
    const [status, json] = route(key, body, calls.length);
    if (status === 0) throw new Error('sem resposta');
    return { ok: status < 300, status, text: async () => JSON.stringify(json) };
  };
  return { calls, client: new MercadoPagoClient('APP_USR-loja', fetchImpl) };
}
const customer = { name: 'Ana Souza', phone: '65999990000', document: '52998224725' };
const pix = { amountCents: 5290, method: 'PIX' as const, description: 'Pedido', customer, platformFeeCents: 153 };
const qr = { id: 77, status: 'pending', point_of_interaction: { transaction_data: { qr_code: '000201mp', qr_code_base64: 'iVBOR' } } };
const card = {
  token: 'tok_1', paymentMethodId: 'master', amountCents: 10000, description: 'Pedido #1', platformFeeCents: 289, remoteIp: '1.1.1.1',
  holder: { name: 'Ana', email: 'ana@exemplo.com', cpfCnpj: '52998224725', postalCode: '78000000', addressNumber: '1', phone: '65999990000', mobilePhone: '65999990000' },
};

describe('Mercado Pago', () => {
  it('Pix: valor em reais, comissão no application_fee e QR Code de volta', async () => {
    const mp = fakeMp(() => [201, qr]);
    const r = await new MercadoPagoGateway(mp.client, 'https://api.exemplo/aviso').createCharge(pix);
    expect(r).toMatchObject({ externalId: '77', pixCopyPaste: '000201mp', pixQrImage: 'iVBOR', platformFeeCents: 153 });
    expect(mp.calls[0].headers).toMatchObject({ authorization: 'Bearer APP_USR-loja', 'x-idempotency-key': expect.any(String) });
    expect(mp.calls[0].body).toMatchObject({ transaction_amount: 52.9, application_fee: 1.53, payment_method_id: 'pix', notification_url: 'https://api.exemplo/aviso' });
    // O e-mail mandado é nosso, sem dado do cliente.
    expect((mp.calls[0].body!.payer as { email: string }).email).toMatch(/^pedido-[\w-]+@restora360\.com\.br$/);
  });

  it('comissão recusada: a venda sai sem ela e a equipe fica sabendo', async () => {
    const mp = fakeMp((_k, body) => (body?.application_fee ? [400, { message: 'Invalid application_fee' }] : [201, qr]));
    const onError = jest.fn();
    expect(await new MercadoPagoGateway(mp.client, null, onError).createCharge(pix)).toMatchObject({ platformFeeCents: 0 });
    expect(onError).toHaveBeenCalledWith('Invalid application_fee');
    expect(mp.calls).toHaveLength(2);
    expect(mp.calls[0].headers['x-idempotency-key']).not.toBe(mp.calls[1].headers['x-idempotency-key']);
  });

  it('erro que não é da comissão não tenta de novo', async () => {
    const mp = fakeMp(() => [400, { message: 'Collector user without key enabled for QR render' }]);
    await expect(new MercadoPagoGateway(mp.client, null).createCharge({ ...pix, platformFeeCents: 0 })).rejects.toMatchObject({ status: 400 });
    expect(mp.calls).toHaveLength(1);
  });

  it('taxas: separa a do Mercado Pago da comissão; sem detalhe, não inventa', () => {
    const fee_details = [{ type: 'mercadopago_fee', amount: 4.98, fee_payer: 'collector' }, { type: 'application_fee', amount: 2.89, fee_payer: 'collector' }];
    expect(mpFees({ id: 1, status: 'approved', fee_details })).toEqual({ feeCents: 498, platformFeeCents: 289 });
    expect(mpFees({ id: 1, status: 'approved', fee_details: [fee_details[0]] })).toEqual({ feeCents: 498, platformFeeCents: 0 });
    expect(mpFees({ id: 1, status: 'approved' })).toEqual({});
  });

  it('cartão: sem resposta repete com a mesma chave (não cobra duas vezes)', async () => {
    let posts = 0;
    const mp = fakeMp((key) => {
      if (key.startsWith('GET')) return [200, { results: [] }];
      return ++posts === 1 ? [0, null] : [201, { id: 9, status: 'approved', fee_details: [{ type: 'application_fee', amount: 2.89 }] }];
    });
    const r = await new MercadoPagoGateway(mp.client, null).payCard('mpcard_a', card);
    expect(r).toMatchObject({ outcome: 'paid', platformFeeCents: 289 });
    const [a, b] = mp.calls.filter((c) => c.key === 'POST /v1/payments');
    expect(a.headers['x-idempotency-key']).toBe(b.headers['x-idempotency-key']);
    expect(a.body).toMatchObject({ transaction_amount: 100, installments: 1, external_reference: 'mpcard_a', token: 'tok_1' });
  });

  it('cartão: já aprovado não cobra de novo; recusado explica o motivo', async () => {
    const paid = fakeMp(() => [200, { results: [{ id: 8, status: 'approved' }] }]);
    expect(await new MercadoPagoGateway(paid.client, null).payCard('mpcard_b', card)).toMatchObject({ outcome: 'paid' });
    expect(paid.calls.every((c) => c.key.startsWith('GET'))).toBe(true);

    const refused = fakeMp((k) => (k.startsWith('GET') ? [200, { results: [] }] : [201, { id: 8, status: 'rejected', status_detail: 'cc_rejected_insufficient_amount' }]));
    await expect(new MercadoPagoGateway(refused.client, null).payCard('mpcard_c', card)).rejects.toThrow('sem limite');
  });

  it('data no fuso de Brasília', () => {
    expect(mpDate(new Date('2026-12-22T02:00:00.000Z'))).toBe('2026-12-21T23:00:00.000-03:00');
  });
});

describe('Conexão com o Mercado Pago', () => {
  beforeAll(() => {
    process.env.PAYMENTS_SECRET ??= 'segredo-de-teste';
  });

  it('o estado do link é assinado e vence', () => {
    const s = connectState('loja', 'dono', 'nova', 1000);
    expect(readConnectState(s, 2000)).toEqual({ tenantId: 'loja', userId: 'dono', version: 'nova' });
    expect(readConnectState(s, 1000 + CONNECT_LINK_MS)).toBeNull();
    const other = connectState('outra', 'dono', 'nova', 1000);
    expect(readConnectState(`${other.split('.')[0]}.${s.split('.')[1]}`, 2000)).toBeNull();
    expect(readConnectState(undefined)).toBeNull();
    expect(new URL(authorizeUrl('123', s, 'https://x/volta')).searchParams.get('state')).toBe(s);
  });

  it('só fica disponível com as duas chaves da aplicação', () => {
    expect(mercadoPagoApp({ MERCADOPAGO_CLIENT_ID: '1' })).toBeNull();
    expect(mercadoPagoApp({ MERCADOPAGO_CLIENT_ID: '1', MERCADOPAGO_CLIENT_SECRET: 's' })).toEqual({ clientId: '1', clientSecret: 's', publicKey: null, test: false });
  });

  it('assinatura do aviso', () => {
    const v1 = createHmac('sha256', 'k').update('id:77;request-id:r1;ts:1700;').digest('hex');
    expect(validSignature('k', `ts=1700,v1=${v1}`, 'r1', '77')).toBe(true);
    expect(validSignature('k', `ts=1700,v1=${v1}`, 'r1', '78')).toBe(false);
    expect(validSignature('k', undefined, 'r1', '77')).toBe(false);
  });
});
