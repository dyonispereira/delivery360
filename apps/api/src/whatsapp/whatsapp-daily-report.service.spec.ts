import type { IndicadoresService } from '../gestao/indicadores.service';
import type { PrismaService } from '../prisma/prisma.service';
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
    })),
  } as unknown as IndicadoresService;

  beforeEach(() => { process.env = { ...saved, WHATSAPP_DAILY_REPORT_RECIPIENTS: '{"lobao-burger":"65 99999-0000"}' }; });
  afterEach(() => { process.env = saved; });

  function make(sendImage: jest.Mock) {
    const db = fakeDb();
    const svc = new WhatsappDailyReportService(db.prisma as unknown as PrismaService, { provider: { sendImage } } as unknown as WhatsappService, indicadores);
    return { db, svc };
  }

  it('envia só para o número autorizado e não repete no mesmo dia', async () => {
    const sendImage = jest.fn(async () => undefined);
    const { svc } = make(sendImage);
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toEqual({ status: 'SENT' });
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toMatchObject({ status: 'SENT', reason: expect.any(String) });
    expect(sendImage).toHaveBeenCalledTimes(1);
    expect(sendImage).toHaveBeenCalledWith('d360-lobao', '5565999990000', expect.any(Buffer), expect.stringContaining('04/12/2026'));
  });

  it('execuções ao mesmo tempo enviam uma vez só', async () => {
    const sendImage = jest.fn(async () => undefined);
    const { svc } = make(sendImage);
    await Promise.all([svc.deliver('t1', '2026-12-04'), svc.deliver('t1', '2026-12-04'), svc.deliver('t1', '2026-12-04')]);
    expect(sendImage).toHaveBeenCalledTimes(1);
  });

  it('falha confirmada pode tentar de novo depois do intervalo; incerta não repete', async () => {
    const sendImage = jest.fn().mockRejectedValueOnce(new WhatsappError('recusado', 400)).mockResolvedValue(undefined);
    const { svc, db } = make(sendImage);
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toEqual({ status: 'FAILED' });
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toMatchObject({ status: 'FAILED' }); // ainda no intervalo
    [...db.rows.values()][0].updatedAt = new Date(Date.now() - 11 * 60_000);
    await expect(svc.deliver('t1', '2026-12-04')).resolves.toEqual({ status: 'SENT' });
    expect(sendImage).toHaveBeenCalledTimes(2);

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
});
