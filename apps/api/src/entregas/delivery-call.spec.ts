import { callPhase, CALL_NEAR_MS, CALL_PENDING_MS, gpsDeliveryOrder, nextCallCourier, splitBonus } from '@delivery360/shared';

const now = new Date('2026-12-17T20:00:00Z');
const store = { lat: -15.6, lng: -56.1 };
const c = (id: string, lat: number, extra: Partial<{ available: boolean; busy: boolean; locationAt: Date; push: boolean }> = {}) => ({
  id, active: true, available: true, busy: false, lat, lng: -56.1, locationAt: now, ...extra,
});

describe('chamada de motoboy (itens 05/06)', () => {
  it('fases pelo tempo desde o pedido da chamada', () => {
    expect(callPhase(0)).toBe('NEAR');
    expect(callPhase(CALL_NEAR_MS)).toBe('WIDE');
    expect(callPhase(CALL_PENDING_MS)).toBe('PENDING');
  });

  it('oferece do mais perto para o mais longe, sem repetir quem já recebeu', () => {
    const couriers = [c('longe', -15.546), c('perto', -15.591), c('medio', -15.582)];
    expect(nextCallCourier({ ageMs: 0, now, store, couriers, tried: [] })?.courierId).toBe('perto');
    expect(nextCallCourier({ ageMs: 0, now, store, couriers, tried: ['perto'] })?.courierId).toBe('medio');
    // Sem ninguém de perto sobrando, já chama o de longe.
    expect(nextCallCourier({ ageMs: 0, now, store, couriers, tried: ['perto', 'medio'] })?.courierId).toBe('longe');
    expect(nextCallCourier({ ageMs: CALL_PENDING_MS, now, store, couriers, tried: [] })).toBeNull();
  });

  it('só recebe quem está disponível, livre e com localização recente', () => {
    const old = new Date(now.getTime() - 10 * 60_000);
    const couriers = [c('off', -15.591, { available: false }), c('ocupado', -15.592, { busy: true }), c('velho', -15.593, { locationAt: old }), c('ok', -15.58)];
    expect(nextCallCourier({ ageMs: 0, now, store, couriers, tried: [] })?.courierId).toBe('ok');
  });

  it('app fechado com avisos ligados: só depois de quem está no mapa, do visto há menos tempo, até 4 h', () => {
    const ago = (min: number) => new Date(now.getTime() - min * 60_000);
    const couriers = [
      c('sem-aviso', -15.591, { locationAt: ago(10) }),
      c('ha-1h', -15.591, { locationAt: ago(60), push: true }),
      c('ha-10min', -15.591, { locationAt: ago(10), push: true }),
      c('ontem', -15.591, { locationAt: ago(5 * 60), push: true }),
      c('ocupado', -15.591, { locationAt: ago(10), push: true, busy: true }),
      c('desligou', -15.591, { locationAt: ago(10), push: true, available: false }),
      c('no-mapa', -15.5),
    ];
    const next = (tried: string[]) => nextCallCourier({ ageMs: 0, now, store, couriers, tried });
    expect(next([])).toMatchObject({ courierId: 'no-mapa', closedApp: false });
    expect(next(['no-mapa'])).toEqual({ courierId: 'ha-10min', distanceM: null, closedApp: true });
    expect(next(['no-mapa', 'ha-10min'])?.courierId).toBe('ha-1h');
    expect(next(['no-mapa', 'ha-10min', 'ha-1h'])).toBeNull();
  });

  it('divide o acréscimo entre os pedidos sem perder centavos', () => {
    expect(splitBonus(1000, 3)).toEqual([334, 333, 333]);
    expect(splitBonus(0, 2)).toEqual([0, 0]);
  });
});

describe('ordem de entrega pelo GPS (item 07)', () => {
  it('vai sempre para o mais perto de onde está', () => {
    const orders = [
      { id: 'c', lat: -15.55, lng: -56.1 },
      { id: 'a', lat: -15.595, lng: -56.1 },
      { id: 'b', lat: -15.57, lng: -56.1 },
      { id: 'sem', lat: null, lng: null },
    ];
    expect(gpsDeliveryOrder(store, orders).map((o) => o.id)).toEqual(['a', 'b', 'c', 'sem']);
  });
});
