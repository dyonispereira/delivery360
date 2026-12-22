import ExcelJS from 'exceljs';
import { diagnose } from '@delivery360/shared';
import { detectColumn, moneyCents, parseCsv, readIfoodSheet } from './ifood-sheet';

describe('Diagnóstico de lucro (regra)', () => {
  const base = { orders: 300, days: 30, grossCents: 1_500_000, commissionCents: 180_000, paymentFeeCents: 48_000, storePromoCents: 60_000, monthlyFeeCents: 13_000 };

  it('mostra quanto o iFood leva e quanto sobra com 30% no canal próprio', () => {
    const d = diagnose(base);
    expect(d.ordersMonth).toBe(300);
    expect(d.ticketCents).toBe(5000);
    expect(d.ifoodMonthCents).toBe(301_000);
    expect(d.ifoodShareBps).toBe(2007);
    // 30% dos custos variáveis (288.000) = 86.400; Restora360 = 99,90 + 2,89% de 70% de 450.000 = 9.990 + 9.104.
    expect(d.migratedOrders).toBe(90);
    expect(d.ifoodSavedCents).toBe(86_400);
    expect(d.restoraCents).toBe(19_094);
    expect(d.extraMonthCents).toBe(67_306);
    expect(d.extraYearCents).toBe(67_306 * 12);
    expect(d.findings.join(' ')).toContain('Promoções pagas pela loja');
  });

  it('leva o período da planilha para 30 dias e nunca dá sobra negativa', () => {
    const week = diagnose({ ...base, days: 15 });
    expect(week.ordersMonth).toBe(600);
    expect(week.grossMonthCents).toBe(3_000_000);
    const small = diagnose({ ...base, orders: 10, grossCents: 30_000, commissionCents: 3_600, paymentFeeCents: 960, storePromoCents: 0 });
    expect(small.extraMonthCents).toBe(0);
    expect(small.findings.at(-1)).toContain('ainda não fecha');
  });
});

describe('Planilha do iFood', () => {
  it('acha as colunas pelo cabeçalho e lê valores em reais', () => {
    expect(detectColumn('Valor dos itens')).toBe('gross');
    expect(detectColumn('COMISSÃO IFOOD')).toBe('commission');
    expect(detectColumn('Taxa de transação')).toBe('paymentFee');
    expect(detectColumn('Promoção custeada pela loja')).toBe('storePromo');
    expect(detectColumn('Data do pedido')).toBe('date');
    expect(detectColumn('Nome do cliente')).toBeNull();
    expect(moneyCents('R$ 1.234,56')).toBe(123_456);
    expect(moneyCents('-12,5')).toBe(1250);
    expect(moneyCents(7.9)).toBe(790);
    expect(parseCsv('a;"b;c"\n1;2\n')).toEqual([['a', 'b;c'], ['1', '2']]);
  });

  it('soma o CSV, pula cancelados e conta os dias', async () => {
    const csv = [
      'Relatório de pedidos',
      'ID do pedido;Data do pedido;Status;Valor dos itens;Comissão iFood;Taxa de transação;Promoção custeada pela loja',
      '1;01/12/2026;Concluído;R$ 50,00;-R$ 6,00;-R$ 1,60;R$ 0,00',
      '2;05/12/2026;CONCLUIDO;R$ 100,00;-R$ 12,00;-R$ 3,20;-R$ 10,00',
      '3;07/12/2026;Cancelado;R$ 80,00;0;0;0',
    ].join('\n');
    const r = await readIfoodSheet(Buffer.from(csv), 'pedidos.csv');
    expect(r.totals).toEqual({ orders: 2, days: 5, grossCents: 15_000, commissionCents: 1800, paymentFeeCents: 480, storePromoCents: 1000 });
    expect(r.cancelled).toBe(1);
    expect(r.columns.gross).toBe('Valor dos itens');
  });

  it('lê o .xlsx do Portal do Parceiro', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Pedidos');
    ws.addRow(['Pedido', 'Data', 'Valor total dos itens', 'Comissão', 'Taxa de pagamento']);
    ws.addRow(['A1', new Date(Date.UTC(2026, 10, 1)), 40, -4.8, -1.28]);
    ws.addRow(['A2', new Date(Date.UTC(2026, 10, 30)), 60, -7.2, -1.92]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const r = await readIfoodSheet(buf, 'relatorio.xlsx');
    expect(r.totals).toEqual({ orders: 2, days: 30, grossCents: 10_000, commissionCents: 1200, paymentFeeCents: 320, storePromoCents: 0 });
  });

  it('avisa quando não acha as colunas', async () => {
    await expect(readIfoodSheet(Buffer.from('nome;telefone\nAna;659999'), 'x.csv')).rejects.toThrow('Não achei');
  });
});
