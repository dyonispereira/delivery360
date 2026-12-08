import type { IndicadoresService } from '../gestao/indicadores.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StockService } from '../estoque/stock.service';
import { WhatsappDailyReportService } from './whatsapp-daily-report.service';
import { WhatsappError } from './whatsapp.provider';
import type { WhatsappService } from './whatsapp.service';

/** Banco de mentira com o comportamento que importa: chave única por loja e dia. */
function fakeDb() {
  const rows = new Map<string, { status: string; attempts: number; updatedAt: Date; error: string | null }>();
  const k = (accountId: string, date: Date) => `${accountId}|${date.toISOString()}`;
  return {
    rows,
    prisma: {
      whatsappAccount: {
        findUnique: jest.fn(async () => ({
          id: 'acc', status: 'CONNECTED', instanceName: 'd360-lobao',
          tenant: { store: { slug: 'lobao-burger', displayName: 'Lobão Burger' } },
        })),
      },
      store: { findUnique: jest.fn(async () => ({ displayName: 'Lobão Burger' })) },
      product: { findMany: jest.fn(async () => [{ id: 'p1', name: 'X-Lobão' }]) },
      whatsappDailyReport: {
        createMany: jest.fn(async ({ data }) => {
          if (rows.has(k(data.accountId, data.date))) return { count: 0 };
          rows.set(k(data.accountId, data.date), { status: 'PENDING', attempts: 1, updatedAt: new Date(), error: null });
          return { count: 1 };
        }),
        updateMany: jest.fn(async ({ where }) => {
          const r = rows.get(k(where.accountId, where.date));
          if (!r || r.status !== where.status || r.attempts >= where.attempts.lt || r.updatedAt >= where.updatedAt.lt) return { count: 0 };
          Object.assign(r, { status: 'PENDING', attempts: r.attempts + 1, updatedAt: new Date() });
          return { count: 1 };
        }),
        update: jest.fn(async ({ where, data }) => {
          const r = rows.get(k(where.accountId_date.accountId, where.accountId_date.date))!;
          Object.assign(r, data, { updatedAt: new Date() });
          return r;
        }),
        findUnique: jest.fn(async ({ where }) => rows.get(k(where.accountId_date.accountId, where.accountId_date.date)) ?? null),
      },
    },
  };
}

describe('Informe diário: um envio por loja e dia', () => {
  const saved = process.env;
  const indicadores = {
    indicators: jest.fn(async () => ({
      sales: { revenueCents: 12345, orders: 3 }, result: { netProfitCents: 2000 },
      abc: { rows: [{ key: 'p1', name: 'X-Lobão', quantity: 3, revenueCents: 12345 }] },
      byDay: [{ day: '2026-12-04', orders: 3, revenueCents: 12345 }],
      byWeekday: [{ label: 'Sexta', avgRevenueCents: 12345, orders: 3, days: 1 }],
      byHour: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: hour === 20 ? 3 : 0, revenueCents: hour === 20 ? 12345 : 0 })),
      byOrigin: [{ origin: 'Cardápio Digital', orders: 3, revenueCents: 12345 }],
    })),
    deliveries: jest.fn(async () => ({ byDay: [{ day: '2026-12-04', deliveries: 2 }] })),
  } as unknown as IndicadoresService;

  beforeEach(() => { process.env = { ...saved, WHATSAPP_DAILY_REPORT_RECIPIENTS: '{"lobao-burger":"65 99999-0000"}' }; });
  afterEach(() => { process.env = saved; });

  function make(sendImage: jest.Mock, alerts: Awaited<ReturnType<StockService['alerts']>> = { items: [], products: [] }) {
    const db = fakeDb();
    const svc = new WhatsappDailyReportService(db.prisma as unknown as PrismaService, { provider: { sendImage } } as unknown as WhatsappService, indicadores, { alerts: async () => alerts } as unknown as StockService);
    return { db, svc };
  }

  it('envia só para o número autorizado e não repete no mesmo dia', async () => {
    const sendImage = jest.fn(async () => undefined);
    const { svc } = make(sendImage);
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toEqual({ status: 'SENT' });
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toMatchObject({ status: 'SENT', reason: expect.any(String) });
    // Resumo + gráficos, uma vez só.
    expect(sendImage).toHaveBeenCalledTimes(2);
    expect(sendImage).toHaveBeenNthCalledWith(1, 'd360-lobao', '5565999990000', expect.any(Buffer), expect.stringContaining('04/12/2026'));
    expect(sendImage).toHaveBeenNthCalledWith(2, 'd360-lobao', '5565999990000', expect.any(Buffer), expect.stringContaining('Gráficos'));
  });

  it('inclui faltas e saldo baixo na legenda enviada ao dono', async () => {
    const sendImage = jest.fn(async () => undefined);
    const { svc } = make(sendImage, {
      items: [{ id: 'leite', name: 'Leite', balance: '-1 L', alert: 'SEM_ESTOQUE' }, { id: 'pao', name: 'Pão', balance: '2 un', alert: 'BAIXO' }],
      products: [{ productId: 'cafe', name: 'Café com leite', active: true, units: 0, limitedBy: 'Leite' }],
    });
    await svc.deliver('t1', '2026-12-04');
    const caption = (sendImage.mock.calls[0] as unknown[])[3];
    expect(caption).toEqual(expect.stringContaining('Produto sem saldo: Café com leite'));
    expect(caption).toEqual(expect.stringContaining('Sem saldo: Leite · -1 L'));
    expect(caption).toEqual(expect.stringContaining('Baixo: Pão · 2 un'));
  });

  it('execuções ao mesmo tempo enviam uma vez só', async () => {
    const sendImage = jest.fn(async () => undefined);
    const { svc } = make(sendImage);
    await Promise.all([svc.deliver('t1', '2026-12-04'), svc.deliver('t1', '2026-12-04'), svc.deliver('t1', '2026-12-04')]);
    expect(sendImage).toHaveBeenCalledTimes(2);
  });

  it('falha confirmada pode tentar de novo depois do intervalo; incerta não repete', async () => {
    const sendImage = jest.fn().mockRejectedValueOnce(new WhatsappError('recusado', 400)).mockResolvedValue(undefined);
    const { svc, db } = make(sendImage);
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toEqual({ status: 'FAILED' });
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toMatchObject({ status: 'FAILED' }); // ainda no intervalo
    [...db.rows.values()][0].updatedAt = new Date(Date.now() - 11 * 60_000);
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toEqual({ status: 'SENT' });
    expect(sendImage).toHaveBeenCalledTimes(3);

    const uncertain = jest.fn().mockRejectedValue(new WhatsappError('sem rede', 503, true));
    const other = make(uncertain);
    await expect(other.svc.deliver('t1', '2026-12-04')).resolves.toEqual({ status: 'UNCERTAIN' });
    [...other.db.rows.values()][0].updatedAt = new Date(0);
    await expect(other.svc.deliver('t1', '2026-12-04')).resolves.toMatchObject({ status: 'UNCERTAIN' });
    expect(uncertain).toHaveBeenCalledTimes(1);
  });

  it('loja sem número autorizado não recebe', async () => {
    process.env.WHATSAPP_DAILY_REPORT_RECIPIENTS = '{"outra-loja":"65999990000"}';
    const sendImage = jest.fn();
    const { svc } = make(sendImage);
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toMatchObject({ status: 'SKIPPED' });
    expect(sendImage).not.toHaveBeenCalled();
  });

  it('reenvio de teste só libera o dia pedido e só envios anteriores ao horário-limite', async () => {
    const { svc, db } = make(jest.fn());
    const deleteMany = jest.fn(async () => ({ count: 1 }));
    (db.prisma.whatsappDailyReport as unknown as { deleteMany: jest.Mock }).deleteMany = deleteMany;
    await expect(svc.allowResend('')).resolves.toBe(0);
    await expect(svc.allowResend('2026-12-04')).resolves.toBe(0);
    await expect(svc.allowResend('2026-12-04@2026-12-05T20:00:00Z')).resolves.toBe(1);
    expect(deleteMany).toHaveBeenCalledWith({ where: expect.objectContaining({
      date: new Date('2026-12-04T00:00:00Z'), createdAt: { lt: new Date('2026-12-05T20:00:00Z') },
    }) });
  });
});
