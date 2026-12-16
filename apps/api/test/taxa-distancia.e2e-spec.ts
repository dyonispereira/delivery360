import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
delete process.env.DELIVERY_GEOCODING_URL;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');

// Loja em Cuiabá; cliente perto (~1,1 km) e longe (~11 km).
const LOJA = { lat: -15.5961, lng: -56.0967 };
const PERTO = { lat: -15.5861, lng: -56.0967 };
const LONGE = { lat: -15.4961, lng: -56.0967 };

describe('Taxa de entrega por distância (e2e)', () => {
  let app: INestApplication;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  let pizza: string;
  const http = () => request(app.getHttpServer());
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const items = () => [{ productId: pizza, quantity: 1 }];
  const order = (address: Record<string, unknown>) =>
    http()
      .post(`/public/stores/${slug}/orders`)
      .send({
        type: 'DELIVERY',
        customer: { name: 'Bia Costa', phone: '65999990000' },
        address: { street: 'Rua Barão de Melgaço', number: '100', ...address },
        items: items(),
        paymentMethod: 'CASH_ON_DELIVERY',
      });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Pizzaria Raio' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono', email: 'dono@raio.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@raio.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'] });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    pizza = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Calabresa', priceCents: 5000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono liga a taxa por distância: precisa da loja no mapa e de faixas', async () => {
    const semPonto = await owner().put('/cardapio/store').send({ deliveryFeeMode: 'DISTANCE', deliveryDistanceTiers: [{ upToKm: 3, feeCents: 500 }] });
    expect(semPonto.status).toBe(400);
    expect(semPonto.body.message).toContain('onde fica a loja');

    const repetida = await owner().put('/cardapio/store').send({
      deliveryFeeMode: 'DISTANCE', storeLat: LOJA.lat, storeLng: LOJA.lng,
      deliveryDistanceTiers: [{ upToKm: 3, feeCents: 500 }, { upToKm: 3, feeCents: 700 }],
    });
    expect(repetida.status).toBe(400);

    const ok = await owner().put('/cardapio/store').send({
      deliveryFeeMode: 'DISTANCE', storeLat: LOJA.lat, storeLng: LOJA.lng,
      deliveryDistanceTiers: [{ upToKm: 8, feeCents: 900 }, { upToKm: 2, feeCents: 500 }],
    });
    expect(ok.status).toBe(200);
    expect(ok.body.deliveryDistanceTiers).toEqual([{ upToKm: 2, feeCents: 500 }, { upToKm: 8, feeCents: 900 }]);

    const store = (await http().get(`/public/stores/${slug}`)).body.store;
    expect(store.deliveryByDistance).toEqual({ tiers: [{ upToKm: 2, feeCents: 500 }, { upToKm: 8, feeCents: 900 }], maxKm: 8, addressLookup: false });
  });

  it('cliente manda a localização: distância e taxa; longe demais é recusado', async () => {
    const perto = await http().post(`/public/stores/${slug}/delivery-fee`).send(PERTO);
    expect(perto.status).toBe(200);
    expect(perto.body.feeCents).toBe(500);
    expect(perto.body.distanceMeters).toBeGreaterThan(1000);

    const longe = await http().post(`/public/stores/${slug}/delivery-fee`).send(LONGE);
    expect(longe.status).toBe(400);
    expect(longe.body.message).toContain('fora da área de entrega');

    // Sem mapa ligado no servidor, não dá para calcular pelo endereço.
    const endereco = await http().post(`/public/stores/${slug}/delivery-fee`).send({ street: 'Rua X', number: '1' });
    expect(endereco.status).toBe(400);
    expect(endereco.body.message).toContain('Usar minha localização');

    const quote = await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', items: items(), ...PERTO });
    expect(quote.status).toBe(200);
    expect(quote.body.deliveryFeeCents).toBe(500);
    expect(quote.body.zonePending).toBe(false);
    expect(quote.body.distanceMeters).toBeGreaterThan(1000);
  });

  it('pedido com localização: servidor recalcula a taxa e guarda o ponto para o motoboy', async () => {
    const semLocal = await order({ neighborhood: 'Centro' });
    expect(semLocal.status).toBe(400);
    expect(semLocal.body.message).toContain('Usar minha localização');

    const longe = await order({ neighborhood: 'Centro', ...LONGE });
    expect(longe.status).toBe(400);

    const res = await order({ neighborhood: 'Centro Norte', ...PERTO });
    expect(res.status).toBe(201);
    expect(res.body.deliveryFeeCents).toBe(500);
    expect(res.body.totalCents).toBe(5500);

    const detail = (await owner().get('/cardapio/orders/board')).body.find((o: { trackingCode: string }) => o.trackingCode === res.body.trackingCode);
    expect(detail.deliveryZoneName).toBe('Centro Norte');
  });

  it('localização forjada: com o mapa ligado, vale o endereço escrito', async () => {
    await owner().put('/cardapio/store').send({ city: 'Cuiabá' });
    process.env.DELIVERY_GEOCODING_URL = 'https://geocoder.example.test/search';
    // O endereço escrito fica a ~7 km da loja; o cliente manda as coordenadas da própria loja.
    const longe = { lat: '-15.5331', lon: '-56.0967' };
    const mocked = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json([{
      ...longe,
      address: { country_code: 'br', city: 'Cuiabá', 'ISO3166-2-lvl4': 'BR-MT', road: 'Rua Barão de Melgaço', house_number: '100', suburb: 'Centro' },
    }]));
    try {
      const forjado = await order({ neighborhood: 'Centro', ...LOJA });
      expect(forjado.status).toBe(201);
      expect(forjado.body.deliveryFeeCents).toBe(900);

      // CEP errado ou número com letra não escapam da conferência (tenta de novo sem o CEP e só com os números).
      const cepErrado = await order({ neighborhood: 'Centro', postalCode: '78000-000', ...LOJA });
      expect(cepErrado.body.deliveryFeeCents).toBe(900);
      const comLetra = await order({ neighborhood: 'Centro', number: '100A', ...LOJA });
      expect(comLetra.body.deliveryFeeCents).toBe(900);

      // A prévia da taxa com o endereço preenchido mostra o mesmo valor que vai ser cobrado.
      const previa = await http().post(`/public/stores/${slug}/delivery-fee`).send({ ...LOJA, street: 'Rua Barão de Melgaço', number: '100', neighborhood: 'Centro' });
      expect(previa.body.feeCents).toBe(900);

      // Endereço que o mapa não acha: segue a localização, mas a loja é avisada para conferir.
      const naoAchado = await order({ neighborhood: 'Centro', street: 'Rua Que Não Existe', ...LOJA });
      expect(naoAchado.status).toBe(201);
      expect(naoAchado.body.deliveryFeeCents).toBe(500);
      const prisma = app.get(PrismaService);
      const hist = await prisma.orderStatusHistory.findMany({ where: { order: { trackingCode: naoAchado.body.trackingCode } } });
      expect(hist.map((h: { note: string | null }) => h.note).join(' ')).toContain('confira antes de despachar');

      // Localização honesta, perto do endereço escrito (GPS erra uns metros): segue o ponto enviado.
      const honesto = await order({ neighborhood: 'Centro', lat: -15.5335, lng: -56.0967 });
      expect(honesto.status).toBe(201);
      expect(honesto.body.deliveryFeeCents).toBe(900);
      expect(mocked).toHaveBeenCalled();
    } finally {
      mocked.mockRestore();
      delete process.env.DELIVERY_GEOCODING_URL;
    }
  });

  it('só por distância: a lista de bairros não vale', async () => {
    const zone = (await owner().post('/cardapio/zones').send({ name: 'Porto', feeCents: 700 })).body.id;
    expect((await http().get(`/public/stores/${slug}`)).body.zones).toEqual([]);
    const res = await order({ zoneId: zone });
    expect(res.status).toBe(400);
  });

  it('bairro e distância: bairro da lista paga a taxa dele; outro bairro paga pela distância', async () => {
    expect((await owner().put('/cardapio/store').send({ deliveryFeeMode: 'BOTH' })).status).toBe(200);
    const menu = (await http().get(`/public/stores/${slug}`)).body;
    expect(menu.store.deliveryByDistance).not.toBeNull();
    const zone = menu.zones.find((z: { name: string }) => z.name === 'Porto').id;
    const pelaLista = await order({ zoneId: zone, ...LONGE });
    expect(pelaLista.status).toBe(201);
    expect(pelaLista.body.deliveryFeeCents).toBe(700);
    const pelaDistancia = await order({ neighborhood: 'Centro Norte', ...PERTO });
    expect(pelaDistancia.status).toBe(201);
    expect(pelaDistancia.body.deliveryFeeCents).toBe(500);
  });

  it('bairro de outra cidade não aparece nem passa na cidade do endereço', async () => {
    await owner().put('/cardapio/store').send({ city: 'Cuiabá - MT' });
    const sinop = (await owner().post('/cardapio/zones').send({ name: 'Jardim Botânico', city: 'Sinop/MT', feeCents: 400 })).body;
    expect(sinop.city).toBe('Sinop/MT');
    // Mesmo nome em outra cidade pode; a cidade da loja fica vazia (vale a da loja).
    const cuiaba = (await owner().post('/cardapio/zones').send({ name: 'Jardim Botânico', city: 'cuiaba', feeCents: 600 })).body;
    expect(cuiaba.city).toBe('');
    const menu = (await http().get(`/public/stores/${slug}`)).body;
    expect(menu.zones.find((z: { id: string }) => z.id === cuiaba.id).city).toBe('Cuiabá - MT');
    const errado = await order({ zoneId: sinop.id, city: 'Cuiabá - MT' });
    expect(errado.status).toBe(400);
    expect(errado.body.message).toContain('Sinop/MT');
    const certo = await order({ zoneId: sinop.id, city: 'sinop - mt' });
    expect(certo.status).toBe(201);
    expect(certo.body.deliveryFeeCents).toBe(400);
    // Sem cidade digitada, o pedido grava a cidade do bairro.
    const semCidade = await order({ zoneId: sinop.id });
    expect(semCidade.status).toBe(201);
    const prisma = app.get(PrismaService);
    const saved = await prisma.order.findFirst({ where: { tenantId, trackingCode: semCidade.body.trackingCode }, select: { addressCity: true } });
    expect(saved?.addressCity).toBe('Sinop/MT');
  });

  it('voltar para "por bairro" desliga a distância na loja', async () => {
    expect((await owner().put('/cardapio/store').send({ deliveryFeeMode: 'ZONE' })).status).toBe(200);
    expect((await http().get(`/public/stores/${slug}`)).body.store.deliveryByDistance).toBeNull();
    const fee = await http().post(`/public/stores/${slug}/delivery-fee`).send(PERTO);
    expect(fee.status).toBe(400);
  });
});
