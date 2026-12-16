import { liveCourierLocation, trackingMap } from './tracking-map';

describe('trackingMap', () => {
  const base = { type: 'DELIVERY', status: 'OUT_FOR_DELIVERY' as const, store: { storeLat: -15.6, storeLng: -56.1 }, destinationLat: -15.65, destinationLng: -56.12 };

  it('mostra loja e casa do cliente na entrega', () => {
    expect(trackingMap(base)).toEqual({ store: { lat: -15.6, lng: -56.1 }, destination: { lat: -15.65, lng: -56.12 } });
  });

  it('não mostra mapa para retirada, mesa ou pedido encerrado', () => {
    expect(trackingMap({ ...base, type: 'PICKUP' })).toBeNull();
    expect(trackingMap({ ...base, type: 'DINE_IN' })).toBeNull();
    expect(trackingMap({ ...base, status: 'COMPLETED' })).toBeNull();
    expect(trackingMap({ ...base, status: 'CANCELLED' })).toBeNull();
    expect(trackingMap({ ...base, status: 'AWAITING_PAYMENT' })).toBeNull();
  });

  it('antes da saída sem nenhum ponto conhecido, não mostra mapa', () => {
    expect(trackingMap({ ...base, status: 'IN_PREPARATION', store: null, destinationLat: null, destinationLng: null })).toBeNull();
  });

  it('a caminho mostra o mapa mesmo sem loja e casa (aguardando o motoboy)', () => {
    expect(trackingMap({ ...base, store: { storeLat: null, storeLng: null }, destinationLat: null, destinationLng: null })).toEqual({ store: null, destination: null });
  });

  it('ignora coordenadas inválidas', () => {
    expect(trackingMap({ ...base, store: { storeLat: 0, storeLng: 0 }, destinationLat: 200, destinationLng: 0 })).toEqual({ store: null, destination: null });
  });
});

describe('liveCourierLocation', () => {
  const now = new Date('2026-12-16T15:00:00Z');
  const courier = { lastLat: -15.62, lastLng: -56.11, lastLocationAt: new Date('2026-12-16T14:59:00Z') };

  it('mostra o motoboy a caminho com sinal recente', () => {
    expect(liveCourierLocation('OUT_FOR_DELIVERY', courier, now)).toEqual({ lat: -15.62, lng: -56.11, at: courier.lastLocationAt });
  });

  it('esconde antes da retirada e com sinal velho', () => {
    expect(liveCourierLocation('READY', courier, now)).toBeNull();
    expect(liveCourierLocation('OUT_FOR_DELIVERY', { ...courier, lastLocationAt: new Date('2026-12-16T14:56:00Z') }, now)).toBeNull();
    expect(liveCourierLocation('OUT_FOR_DELIVERY', null, now)).toBeNull();
  });
});
