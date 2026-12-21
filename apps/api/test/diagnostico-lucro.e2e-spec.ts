import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');

/** Diagnóstico de lucro grátis no portal de vendas: planilha do iFood → totais → PDF. */
describe('Diagnóstico de lucro (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  let admin: string;
  let seller: string;
  const totals = { orders: 300, days: 30, grossCents: 1_500_000, commissionCents: 180_000, paymentFeeCents: 48_000, storePromoCents: 60_000, monthlyFeeCents: 13_000 };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    admin = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    await http().post('/admin/staff').set('Authorization', `Bearer ${admin}`).send({ name: 'Bia Vendas', email: 'bia@diagnostico.test', password: 'vende-muito-1', staffRole: 'SELLER' });
    seller = (await http().post('/auth/login').send({ email: 'bia@diagnostico.test', password: 'vende-muito-1' })).body.accessToken;
  });

  afterAll(async () => {
    await app.close();
  });

  it('só a equipe usa', async () => {
    await http().post('/sales/diagnostico/calcular').send({ restaurant: 'X', totals }).expect(401);
  });

  it('lê a planilha do iFood em CSV', async () => {
    const csv = 'ID do pedido;Data do pedido;Status;Valor dos itens;Comissão iFood;Taxa de transação\n1;01/12/2026;Concluído;R$ 50,00;-R$ 6,00;-R$ 1,60\n2;02/12/2026;Concluído;R$ 70,00;-R$ 8,40;-R$ 2,24\n';
    const r = (await http().post('/sales/diagnostico/planilha').set('Authorization', `Bearer ${seller}`)
      .send({ fileName: 'pedidos.csv', dataBase64: Buffer.from(csv).toString('base64') }).expect(200)).body;
    expect(r.totals).toMatchObject({ orders: 2, days: 2, grossCents: 12_000, commissionCents: 1440, paymentFeeCents: 384 });
    await http().post('/sales/diagnostico/planilha').set('Authorization', `Bearer ${seller}`)
      .send({ fileName: 'x.csv', dataBase64: Buffer.from('nome;fone\nAna;1').toString('base64') }).expect(400);
  });

  it('calcula e gera o PDF', async () => {
    const d = (await http().post('/sales/diagnostico/calcular').set('Authorization', `Bearer ${seller}`).send({ restaurant: 'Lanche do Zé', totals }).expect(200)).body;
    expect(d).toMatchObject({ ifoodMonthCents: 301_000, extraMonthCents: 62_396 });
    const pdf = await http().post('/sales/diagnostico/pdf').set('Authorization', `Bearer ${seller}`)
      .send({ restaurant: 'Lanche do Zé', totals, migrateBps: 4000 }).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });
});
