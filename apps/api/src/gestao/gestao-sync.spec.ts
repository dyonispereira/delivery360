import { Logger } from '@nestjs/common';
import { GestaoSyncService } from './gestao-sync.service';

type Ev = { id: string; tenantId: string; type: string; payload: object; createdAt: Date; processedAt: Date | null; attempts?: number; lastError?: string | null };

/** Banco de mentira só com o que o processPending usa (eventos e transação). */
function fakePrisma(events: Ev[]) {
  const db = {
    domainEvent: {
      findMany: async ({ where }: { where: { tenantId?: string | { notIn: string[] } } }) =>
        events
          .filter((e) => !e.processedAt)
          .filter((e) =>
            typeof where.tenantId === 'string' ? e.tenantId === where.tenantId : where.tenantId ? !where.tenantId.notIn.includes(e.tenantId) : true,
          )
          .slice(0, 100),
      update: async ({ where, data }: { where: { id: string }; data: { attempts: { increment: number }; lastError: string } }) => {
        const e = events.find((x) => x.id === where.id)!;
        e.attempts = (e.attempts ?? 0) + data.attempts.increment;
        e.lastError = data.lastError;
        return e;
      },
      updateMany: async ({ where, data }: { where: { id: string }; data: { processedAt: Date } }) => {
        const e = events.find((x) => x.id === where.id && !x.processedAt);
        if (!e) return { count: 0 };
        e.processedAt = data.processedAt;
        return { count: 1 };
      },
    },
    // Transação de mentira: se der erro, desfaz a marcação de processado.
    $transaction: async (fn: (tx: unknown) => Promise<void>) => {
      const before = events.map((e) => e.processedAt);
      try {
        await fn(db);
      } catch (err) {
        events.forEach((e, i) => (e.processedAt = before[i]));
        throw err;
      }
    },
  };
  return db;
}

const ev = (id: string, tenantId: string, type: string): Ev => ({ id, tenantId, type, payload: {}, createdAt: new Date(), processedAt: null });

describe('GestaoSyncService.processPending', () => {
  beforeAll(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));

  it('um evento com erro não para o financeiro dos outros restaurantes', async () => {
    const events = [ev('1', 'A', 'ruim'), ev('2', 'A', 'bom'), ev('3', 'B', 'bom'), ev('4', 'B', 'bom')];
    const sync = new GestaoSyncService(fakePrisma(events) as never, {} as never);
    const handled: string[] = [];
    (sync as unknown as { handle: (tx: unknown, e: Ev) => Promise<void> }).handle = async (_tx, e) => {
      if (e.type === 'ruim') throw new Error('quebrou');
      handled.push(e.id);
    };

    expect(await sync.processPending()).toBe(2);
    // O restaurante B foi processado; o A espera (o evento 2 vem depois do que deu erro).
    expect(handled).toEqual(['3', '4']);
    expect(events.map((e) => !!e.processedAt)).toEqual([false, false, true, true]);
    // O erro fica guardado no evento para o aviso do admin; tentar de novo soma as tentativas.
    expect(events[0]).toMatchObject({ attempts: 1, lastError: 'quebrou' });
    await sync.processPending();
    expect(events[0].attempts).toBe(2);
    expect(events[1].attempts).toBeUndefined();
  });

  it('por restaurante: para no erro sem jogar exceção para a tela', async () => {
    const events = [ev('1', 'A', 'bom'), ev('2', 'A', 'ruim'), ev('3', 'A', 'bom')];
    const sync = new GestaoSyncService(fakePrisma(events) as never, {} as never);
    (sync as unknown as { handle: (tx: unknown, e: Ev) => Promise<void> }).handle = async (_tx, e) => {
      if (e.type === 'ruim') throw new Error('quebrou');
    };
    await expect(sync.processPending('A')).resolves.toBe(1);
    expect(events.map((e) => !!e.processedAt)).toEqual([true, false, false]);
  });
});
