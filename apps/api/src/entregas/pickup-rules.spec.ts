import { pickupCheck } from './pickup-rules';

const base = { status: 'READY' as const, batchId: 'b1', pickedUpAt: null, pickedUpCourierId: null };

describe('pickupCheck (retirada do motoboy)', () => {
  it('libera pedido pronto no lote do motoboy', () => {
    expect(pickupCheck(base, 'c1', ['b1'])).toBe('OK');
  });
  it('não libera antes de a cozinha marcar pronto', () => {
    expect(pickupCheck({ ...base, status: 'IN_PREPARATION' }, 'c1', ['b1'])).toBe('NOT_READY');
    expect(pickupCheck({ ...base, status: 'PAID' }, 'c1', ['b1'])).toBe('NOT_READY');
  });
  it('recusa pedido de outro motoboy ou tirado do lote', () => {
    expect(pickupCheck(base, 'c1', ['b2'])).toBe('GONE');
    expect(pickupCheck({ ...base, batchId: null }, 'c1', ['b1'])).toBe('GONE');
    expect(pickupCheck(null, 'c1', ['b1'])).toBe('GONE');
  });
  it('avisa pedido cancelado', () => {
    expect(pickupCheck({ ...base, status: 'CANCELLED' }, 'c1', ['b1'])).toBe('CANCELLED');
  });
  it('repetir o toque devolve o já registrado', () => {
    const out = { ...base, status: 'OUT_FOR_DELIVERY' as const, pickedUpAt: new Date(), pickedUpCourierId: 'c1' };
    expect(pickupCheck(out, 'c1', ['b1'])).toBe('ALREADY');
    expect(pickupCheck({ ...out, status: 'COMPLETED' }, 'c1', [])).toBe('ALREADY');
    expect(pickupCheck({ ...out, pickedUpCourierId: 'c2' }, 'c1', ['b1'])).toBe('GONE');
  });
});
