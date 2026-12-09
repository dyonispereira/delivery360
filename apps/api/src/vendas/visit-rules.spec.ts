import { commercialStatus, phoneKey, visitFormError, VISIT_RESULTS } from '@delivery360/shared';
import { visitNextStep } from './visitas.service';

describe('visitas comerciais', () => {
  it('tem os 15 resultados combinados', () => {
    expect(VISIT_RESULTS).toHaveLength(15);
    expect(VISIT_RESULTS.at(-1)?.label).toBe('Cliente fechou com o Restora360');
  });

  it('retorno agendado exige data e hora', () => {
    expect(visitFormError({ result: 'RETURN_SCHEDULED' })).toMatch(/data e a hora/);
    expect(visitFormError({ result: 'RETURN_SCHEDULED', returnAt: '2026-12-10T14:00:00-03:00' })).toBeNull();
  });

  it('recusa, concorrente e aceite exigem observação', () => {
    expect(visitFormError({ result: 'REFUSED', notes: '' })).toMatch(/motivo/);
    expect(visitFormError({ result: 'COMPETITOR', notes: 'ok' })).toMatch(/motivo/);
    expect(visitFormError({ result: 'ACCEPTED' })).toMatch(/condições/);
    expect(visitFormError({ result: 'ACCEPTED', notes: 'Fechou Gestão 360 anual, implantação dia 15.' })).toBeNull();
    expect(visitFormError({ result: 'FIRST_CONTACT' })).toBeNull();
    expect(visitFormError({ result: 'XYZ' })).toMatch(/resultado/);
  });

  it('situação comercial segue a proposta e a cobrança, não o resultado', () => {
    expect(commercialStatus(null).code).toBe('NONE');
    expect(commercialStatus({ status: 'SENT', charges: [] }).code).toBe('PROPOSAL');
    expect(commercialStatus({ status: 'SIGNED', charges: [] }).code).toBe('SIGNED');
    expect(commercialStatus({ status: 'SIGNED', charges: [{ status: 'PENDING' }] }).label).toBe('Aguardando pagamento');
    expect(commercialStatus({ status: 'SIGNED', charges: [{ status: 'OVERDUE' }] }).code).toBe('OVERDUE');
    expect(commercialStatus({ status: 'PAID', charges: [{ status: 'PAID' }] }).label).toBe('Pago · Ganho');
  });

  it('próximo passo: gerar, continuar, ir para pagamento, acompanhar', () => {
    const d = new Date();
    expect(visitNextStep([]).action).toBe('GENERATE');
    expect(visitNextStep([{ id: 'a', status: 'CANCELLED', createdAt: d, charges: [] }]).action).toBe('GENERATE');
    expect(visitNextStep([{ id: 'a', status: 'SENT', createdAt: d, charges: [] }])).toEqual({ action: 'CONTINUE', proposalId: 'a' });
    expect(visitNextStep([{ id: 'a', status: 'SIGNED', createdAt: d, charges: [] }]).action).toBe('PAY');
    expect(visitNextStep([{ id: 'a', status: 'SIGNED', createdAt: d, charges: [{ status: 'PENDING' }] }]).action).toBe('TRACK');
    expect(visitNextStep([{ id: 'a', status: 'PAID', createdAt: d, charges: [{ status: 'PAID' }] }]).action).toBe('DONE');
  });

  it('compara WhatsApp sem máscara e sem 55', () => {
    expect(phoneKey('+55 (65) 99999-1234')).toBe('65999991234');
    expect(phoneKey('65 99999-1234')).toBe('65999991234');
  });
});
