import { inRouteOrder, planRoute } from './route-order';

function stop(number: number, readyMinute: number | null, street: string | null, zone: string | null, addressNumber = '10') {
  return {
    id: String(number),
    number,
    status: readyMinute === null ? 'IN_PREPARATION' : 'READY',
    createdAt: new Date(0),
    statusHistory: readyMinute === null ? [] : [{ status: 'READY', createdAt: new Date(readyMinute * 60_000) }],
    deliveryZoneName: zone,
    addressStreet: street,
    addressNumber,
  };
}

describe('Sequência de entregas', () => {
  it('sai do pedido pronto há mais tempo e agrupa números próximos na mesma rua e no mesmo bairro', () => {
    const orders = [
      stop(1, 2, 'Rua A', 'Outro bairro'),
      stop(2, 3, 'Rúa A', 'Jardím', '44'),
      stop(3, 1, 'Rua A', 'Jardim', '42'),
      stop(4, 2, 'Rua A', 'Jardim', '100'),
      stop(5, null, 'Rua A', 'Jardim', '42'),
    ];
    expect(planRoute(orders).map((order) => order.number)).toEqual([3, 2, 4, 1, 5]);
  });

  it('preserva prioridade quando a diferença de espera passa de dez minutos', () => {
    const orders = [
      stop(1, 1, 'Rua A', 'Jardim'),
      stop(2, 2, null, null),
      stop(3, 13, 'Rua A', 'Jardim'),
    ];
    expect(planRoute(orders).map((order) => order.number)).toEqual([1, 2, 3]);
  });

  it('mantém a sequência do lote e aceita pedidos antigos ou removidos', () => {
    const orders = [stop(1, 0, null, null), stop(2, 0, null, null), stop(3, 0, null, null)];
    expect(inRouteOrder(orders, ['2', 'removido', '3', '1']).map((order) => order.number)).toEqual([2, 3, 1]);
    expect(inRouteOrder(orders, []).map((order) => order.number)).toEqual([1, 2, 3]);
  });
});
