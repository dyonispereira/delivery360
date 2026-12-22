import { createHmac } from 'node:crypto';
import { KEETA_TIMEOUT_MS, KeetaApiClient, keetaSign, keetaSignatureBase } from './keeta-api';
import { keetaEventCode, keetaOrderToDto } from './keeta';
import type { FetchLike } from './ifood-api';

const BRL = (value: number) => ({ value, currency: 'BRL' });

describe('Keeta: tempo limite', () => {
  it('toda chamada leva tempo limite; Keeta parada vira erro claro em vez de travar a busca', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const fetcher: FetchLike = (_url, init) => {
      signals.push(init?.signal);
      // Simula a Keeta sem responder: só termina quando o tempo limite corta.
      return new Promise((_resolve, reject) => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        reject(err);
      });
    };
    const api = new KeetaApiClient({ clientId: 'app', clientSecret: 'sec' }, fetcher);
    await expect(api.poll(['loja-1'])).rejects.toMatchObject({ status: 504, message: expect.stringContaining('não respondeu') });
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(KEETA_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });
});

describe('Keeta: assinatura', () => {
  it('monta o texto como nos exemplos da Keeta', () => {
    expect(keetaSignatureBase('https://api.example.com/v1/users', { sort: 'name', limit: '10', page: '2' })).toBe('https://api.example.com/v1/users&limit=10&page=2&sort=name');
    expect(keetaSignatureBase('https://api.example.com/v1/orders', {}, '{"userId":123,"productId":456,"quantity":2}')).toBe(
      'https://api.example.com/v1/orders&{"userId":123,"productId":456,"quantity":2}',
    );
    expect(keetaSignatureBase('https://api.example.com/v1/users', {}, '{}')).toBe('https://api.example.com/v1/users');
  });

  it('HMAC-SHA256 com o client_secret, em Base64 padrão', () => {
    const expected = createHmac('sha256', 's3gredo').update('https://x/v1/a&k=v').digest('base64');
    expect(keetaSign('s3gredo', 'https://x/v1/a', { k: 'v' })).toBe(expected);
  });

  it('login, polling da nossa loja e "recebido" com id, orderId e eventType', async () => {
    const calls: { url: string; method?: string; headers?: Record<string, string>; body?: string }[] = [];
    const fetcher: FetchLike = async (url, init) => {
      calls.push({ url, ...init });
      const path = url.replace('https://open.mykeeta.com/api/open/opendelivery', '');
      const body = path === '/oauth/token' ? { access_token: 'tk', token_type: 'bearer', expires_in: 3600 } : path.startsWith('/v1/events:polling') ? [{ eventId: 'e1', eventType: 'CREATED', orderId: 'k1' }] : '';
      return { status: path.includes('acknowledgment') ? 202 : 200, ok: true, text: async () => (body === '' ? '' : JSON.stringify(body)) };
    };
    const api = new KeetaApiClient({ clientId: 'app', clientSecret: 'sec' }, fetcher);
    const events = await api.poll(['tenant-uuid']);
    expect(events).toHaveLength(1);
    const token = calls[0];
    expect(JSON.parse(token.body!)).toEqual({ client_id: 'app', client_secret: 'sec', grant_type: 'app_level_token' });
    expect(token.headers?.['X-App-Signature']).toBe(keetaSign('sec', 'https://open.mykeeta.com/api/open/opendelivery/oauth/token', {}, token.body));
    expect(calls[1].headers?.['x-polling-merchants']).toBe('tenant-uuid');
    expect(calls[1].headers?.Authorization).toBe('Bearer tk');
    await api.acknowledge(events);
    expect(JSON.parse(calls.at(-1)!.body!)).toEqual([{ id: 'e1', orderId: 'k1', eventType: 'CREATED' }]);
  });
});

describe('Keeta: pedido Open Delivery', () => {
  it('converte itens, taxa de entrega, desconto e pagamento online', () => {
    const { dto, amounts } = keetaOrderToDto({
      id: 'k1',
      displayId: '1042',
      type: 'DELIVERY',
      customer: { name: 'Ana', phone: { number: 'ENC_#abc#1#' } },
      delivery: { deliveredBy: 'MARKETPLACE', deliveryAddress: { street: 'Rua A', number: '10', district: 'Centro' } },
      items: [{ externalCode: 'P1', name: 'Pizza', quantity: 2, unitPrice: BRL(40), options: [{ externalCode: 'B1', name: 'Borda', quantity: 1, unitPrice: BRL(5) }] }],
      otherFees: [{ type: 'DELIVERY_FEE', price: BRL(6) }],
      discounts: [{ amount: BRL(10), sponsorshipValues: [{ name: 'MARKETPLACE', amount: BRL(7) }, { name: 'MERCHANT', amount: BRL(3) }] }],
      total: { itemsPrice: BRL(90), otherFees: BRL(6), discount: BRL(10), orderAmount: BRL(86) },
      payments: { prepaid: BRL(86), methods: [{ value: BRL(86), type: 'PREPAID', method: 'CREDIT' }] },
    });
    expect(dto).toMatchObject({ channel: 'KEETA', externalId: 'k1', externalCode: '1042', type: 'DELIVERY', deliveryFeeCents: 600, discountCents: 1000, paymentMethod: 'APP_ONLINE' });
    expect(dto.customer.phone).toBe('0800 000 0000'); // telefone cifrado fica de fora
    expect(dto.items[0]).toMatchObject({ pdvCode: 'P1', quantity: 2, unitPriceCents: 4000, options: [{ pdvCode: 'B1', priceCents: 500 }] });
    expect(amounts).toMatchObject({ orderAmountCents: 8600, ifoodDiscountCents: 700, merchantDiscountCents: 300 });
  });

  it('retirada e dinheiro na entrega', () => {
    const { dto } = keetaOrderToDto({
      id: 'k2',
      type: 'TAKEOUT',
      items: [{ name: 'Suco', quantity: 1, unitPrice: BRL(9) }],
      total: { itemsPrice: BRL(9), orderAmount: BRL(9) },
      payments: { methods: [{ value: BRL(9), type: 'PENDING', method: 'CASH', changeFor: BRL(20) }] },
    });
    expect(dto).toMatchObject({ type: 'PICKUP', paymentMethod: 'CASH_ON_DELIVERY', changeForCents: 2000, address: undefined });
  });

  it('códigos de evento do Open Delivery viram os do Hub', () => {
    expect(keetaEventCode('CREATED')).toBe('PLACED');
    expect(keetaEventCode('CANCELLED')).toBe('CANCELLED');
    expect(keetaEventCode('READY_FOR_PICKUP')).toBe('READY_TO_PICKUP');
  });
});
