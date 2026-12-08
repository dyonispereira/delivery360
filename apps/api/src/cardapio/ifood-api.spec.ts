import { IfoodApiClient, IfoodApiError, ifoodCredentialsFromEnv, polledToHubEvent, type FetchLike } from './ifood-api';
import { ifoodOrderToDto, parseIfoodEvent } from './ifood';

type Call = { url: string; method?: string; headers?: Record<string, string>; body?: string };

/** iFood falso: responde por rota e guarda as chamadas. */
function fakeIfood(routes: Record<string, (c: Call) => { status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fetcher: FetchLike = async (url, init) => {
    const c = { url, ...init };
    calls.push(c);
    const path = url.replace('https://merchant-api.ifood.com.br', '');
    const key = `${init?.method ?? 'GET'} ${path}`;
    const r = routes[key]?.(c) ?? { status: 404, body: { message: 'not found' } };
    const text = r.body === undefined ? '' : JSON.stringify(r.body);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, text: async () => text };
  };
  return { fetcher, calls };
}

const TOKEN = 'POST /authentication/v1.0/oauth/token';
const creds = { clientId: 'id-teste', clientSecret: 'segredo-teste' };

describe('IfoodApiClient', () => {
  it('lê as chaves do ambiente (sem chaves = desligado)', () => {
    expect(ifoodCredentialsFromEnv({})).toBeNull();
    expect(ifoodCredentialsFromEnv({ IFOOD_CLIENT_ID: 'a', IFOOD_CLIENT_SECRET: 'b' })).toEqual({ clientId: 'a', clientSecret: 'b', baseUrl: 'https://merchant-api.ifood.com.br' });
  });

  it('faz login com client_credentials e reaproveita o token até perto de vencer', async () => {
    let now = 0;
    const { fetcher, calls } = fakeIfood({
      [TOKEN]: () => ({ status: 200, body: { accessToken: 'tk', expiresIn: 3600 } }),
      'GET /merchant/v1.0/merchants': () => ({ status: 200, body: [{ id: 'm1', name: 'Loja Teste' }] }),
    });
    const api = new IfoodApiClient(creds, fetcher, () => now);
    expect(await api.merchants()).toEqual([{ id: 'm1', name: 'Loja Teste' }]);
    await api.merchants();
    expect(calls.filter((c) => c.url.endsWith('/oauth/token'))).toHaveLength(1);
    const form = new URLSearchParams(calls[0].body);
    expect(form.get('grantType')).toBe('client_credentials');
    expect(form.get('clientId')).toBe('id-teste');
    expect(calls[1].headers?.Authorization).toBe('Bearer tk');
    now = 3600_000 - 30_000; // falta menos de 1 minuto: renova
    await api.merchants();
    expect(calls.filter((c) => c.url.endsWith('/oauth/token'))).toHaveLength(2);
  });

  it('explica chave errada sem mostrar o segredo', async () => {
    const { fetcher } = fakeIfood({ [TOKEN]: () => ({ status: 401, body: { error: { message: 'invalid' } } }) });
    const err = await new IfoodApiClient(creds, fetcher).accessToken().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IfoodApiError);
    expect((err as Error).message).toContain('recusou as chaves');
    expect((err as Error).message).not.toContain('segredo-teste');
  });

  it('polling: 204 = nada; filtra lojas pelo cabeçalho; confirma recebimento em lote', async () => {
    let empty = true;
    const { fetcher, calls } = fakeIfood({
      [TOKEN]: () => ({ status: 200, body: { accessToken: 'tk', expiresIn: 3600 } }),
      'GET /events/v1.0/events:polling': () => (empty ? { status: 204 } : { status: 200, body: [{ id: 'e1', code: 'PLC', fullCode: 'PLACED', orderId: 'o1', merchantId: 'm1' }] }),
      'POST /events/v1.0/events/acknowledgment': () => ({ status: 202 }),
    });
    const api = new IfoodApiClient(creds, fetcher);
    const m1 = '0b613f68-7448-49b3-8e91-f529fbd89ffc';
    const m2 = '11111111-2222-3333-4444-555555555555';
    expect(await api.poll([m1])).toEqual([]);
    empty = false;
    // Lojas simuladas (código que não é UUID) ficam fora do cabeçalho: o iFood recusaria a busca inteira.
    const events = await api.poll([m1, 'pz-centro-ifood-001', m2, m1]);
    expect(events).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes('polling')).at(-1)?.headers?.['x-polling-merchants']).toBe(`${m1},${m2}`);
    const before = calls.length;
    expect(await api.poll(['pz-centro-ifood-001'])).toEqual([]);
    expect(calls.length).toBe(before);
    await api.acknowledge(['e1']);
    expect(JSON.parse(calls.at(-1)!.body!)).toEqual([{ id: 'e1' }]);
  });

  it('renova o token uma vez quando o iFood devolve 401 numa chamada', async () => {
    let first = true;
    const { fetcher, calls } = fakeIfood({
      [TOKEN]: () => ({ status: 200, body: { accessToken: 'tk', expiresIn: 3600 } }),
      'POST /order/v1.0/orders/o1/confirm': () => {
        if (first) {
          first = false;
          return { status: 401 };
        }
        return { status: 202 };
      },
    });
    await new IfoodApiClient(creds, fetcher).orderAction('o1', 'confirm');
    expect(calls.filter((c) => c.url.endsWith('/oauth/token'))).toHaveLength(2);
  });

  it('evento do polling + pedido da API viram o mesmo formato do webhook do Hub', () => {
    const order = {
      id: 'o1',
      displayId: '1234',
      orderType: 'DELIVERY',
      customer: { name: 'Ana', phone: { number: '0800 123', localizer: '12345678' } },
      delivery: { pickupCode: '4321', deliveryAddress: { streetName: 'Rua A', streetNumber: '10', neighborhood: 'Centro' } },
      items: [{ externalCode: 'P1', name: 'Pizza', quantity: 1, unitPrice: 50, options: [] }],
      total: { subTotal: 50, deliveryFee: 5, benefits: 0, orderAmount: 55 },
      payments: { methods: [{ method: 'CREDIT', type: 'ONLINE', value: 55 }] },
    };
    const ev = parseIfoodEvent(polledToHubEvent({ id: 'e1', code: 'PLC', fullCode: 'PLACED', orderId: 'o1', merchantId: 'm1' }, order));
    expect(ev).toMatchObject({ id: 'e1', fullCode: 'PLACED', orderId: 'o1', merchantId: 'm1' });
    const { dto, amounts } = ifoodOrderToDto(ev.order!);
    expect(dto.items[0].pdvCode).toBe('P1');
    expect(amounts.orderAmountCents).toBe(5500);
    expect(dto.paymentMethod).toBe('APP_ONLINE');
  });
});
