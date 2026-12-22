import { canMovePoint, pointMessage, readPointOrder } from './point-rules';

const order = (status: string, payment: object = {}, extra: object = {}) => ({ id: 'ORD1', status, transactions: { payments: [payment] }, ...extra });

describe('maquininha Point', () => {
  it('traduz a situação e a forma usada na máquina', () => {
    expect(readPointOrder(order('created'))).toMatchObject({ status: 'PENDING', kind: null });
    expect(readPointOrder(order('at_terminal', {}, { status_detail: 'at_terminal' }))).toMatchObject({ status: 'PENDING', detail: 'at_terminal' });
    expect(readPointOrder(order('processed', { payment_method: { id: 'visa', type: 'credit_card', installments: 3 } }))).toMatchObject({ status: 'PAID', kind: 'CREDIT', cardBrand: 'visa', installments: 3 });
    expect(readPointOrder(order('processed', { payment_method: { type: 'qr' } })).kind).toBe('PIX');
    expect(readPointOrder(order('failed', { status_detail: 'insufficient_amount' }))).toMatchObject({ status: 'FAILED', detail: 'insufficient_amount' });
    expect(readPointOrder(order('expired'))).toMatchObject({ status: 'CANCELLED', detail: 'expired' });
    expect(readPointOrder(order('situacao_nova')).status).toBe('PENDING');
  });

  it('pago não volta atrás por aviso atrasado, e cancelada que foi paga vale como paga', () => {
    expect(canMovePoint('PAID', 'PENDING')).toBe(false);
    expect(canMovePoint('PAID', 'CANCELLED')).toBe(false);
    expect(canMovePoint('PAID', 'REFUNDED')).toBe(true);
    expect(canMovePoint('REFUNDED', 'PAID')).toBe(false);
    expect(canMovePoint('CANCELLED', 'PENDING')).toBe(false);
    expect(canMovePoint('CANCELLED', 'PAID')).toBe(true);
  });

  it('explica a recusa em português simples', () => {
    expect(pointMessage('FAILED', 'insufficient_amount')).toContain('sem limite');
    expect(pointMessage('FAILED', 'codigo_novo')).toContain('recusado');
    expect(pointMessage('CANCELLED', 'expired')).toContain('tempo');
  });
});
