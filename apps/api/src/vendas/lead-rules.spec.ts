import {
  contactStart, DAY_MS, DEFAULT_LEAD_RULES, durationLabel, endOfBrazilDay, followUpError, HOUR_MS, leadDeadline, pickSeller, rankSellers, samePhoneKey, sellerConversionBps,
  type LeadRules, type SellerScore,
} from '@delivery360/shared';

const now = new Date('2026-12-22T15:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const rules = (r: Partial<LeadRules> = {}): LeadRules => ({ ...DEFAULT_LEAD_RULES, contactHours: 72, since: new Date('2026-01-01T00:00:00Z'), ...r });
const seller = (id: string, won: number, lost: number, extra: Partial<SellerScore> = {}): SellerScore => ({ id, name: id, won, lost, expired: 0, open: 0, ...extra });

describe('acompanhamento do lead', () => {
  it('pediu tempo e reunião exigem uma data de hoje em diante', () => {
    expect(followUpError({ situation: 'NO_ANSWER' }, now)).toBeNull();
    expect(followUpError({ situation: 'XX' }, now)).toMatch(/situação/);
    expect(followUpError({ situation: 'ASKED_TIME' }, now)).toMatch(/até quando/);
    expect(followUpError({ situation: 'MEETING' }, now)).toMatch(/reunião/);
    expect(followUpError({ situation: 'ASKED_TIME', until: '2026-12-21' }, now)).toMatch(/hoje em diante/);
    expect(followUpError({ situation: 'ASKED_TIME', until: '2026-12-22' }, now)).toBeNull();
    expect(followUpError({ situation: 'ASKED_TIME', until: '2027-12-22' }, now)).toMatch(/180 dias/);
  });

  it('o dia termina no horário de Brasília e data que não existe é recusada', () => {
    expect(endOfBrazilDay('2026-12-22')?.toISOString()).toBe('2026-12-23T02:59:59.000Z');
    expect(endOfBrazilDay('2026-02-31')).toBeNull();
  });
});

describe('prazo na carteira', () => {
  const since = ago(24 * HOUR_MS);

  it('desligado não tem prazo; ligado conta da entrada em contato', () => {
    expect(leadDeadline({ contactSince: since }, rules({ contactHours: null }))).toBeNull();
    expect(leadDeadline({ contactSince: since }, rules())).toEqual(new Date(since.getTime() + 72 * HOUR_MS));
  });

  it('lead parado há meses conta do dia em que o repasse foi ligado', () => {
    expect(leadDeadline({ contactSince: ago(90 * DAY_MS) }, rules({ since: now }))).toEqual(new Date(now.getTime() + 72 * HOUR_MS));
  });

  it('o tempo pedido segura até o limite do admin', () => {
    const base = since.getTime() + 72 * HOUR_MS;
    const lead = (days: number, contactSituation = 'ASKED_TIME') => ({ contactSince: since, contactSituation, contactUntil: new Date(base + days * DAY_MS) });
    expect(leadDeadline(lead(3), rules())).toEqual(new Date(base + 3 * DAY_MS));
    expect(leadDeadline(lead(60), rules())).toEqual(new Date(base + 7 * DAY_MS));
    expect(leadDeadline(lead(3), rules({ waitMaxDays: 0 }))).toEqual(new Date(base));
    expect(leadDeadline(lead(-2), rules())).toEqual(new Date(base));
    expect(leadDeadline(lead(3, 'NO_ANSWER'), rules())).toEqual(new Date(base));
  });

  it('perder e reabrir em seguida não recomeça o prazo; voltar da proposta recomeça', () => {
    expect(contactStart({ status: 'NEW', contactSince: null, updatedAt: now }, rules(), now)).toEqual(now);
    expect(contactStart({ status: 'LOST', contactSince: since, updatedAt: ago(HOUR_MS) }, rules(), now)).toEqual(since);
    expect(contactStart({ status: 'LOST', contactSince: since, updatedAt: ago(10 * DAY_MS) }, rules(), now)).toEqual(now);
    expect(contactStart({ status: 'PROPOSAL', contactSince: since, updatedAt: now }, rules(), now)).toEqual(now);
  });
});

describe('quem recebe o lead', () => {
  it('maior conversão primeiro; lead vencido pesa contra', () => {
    expect(sellerConversionBps(seller('a', 5, 5))).toBe(5000);
    expect(sellerConversionBps(seller('a', 5, 0, { expired: 15 }))).toBe(2500);
    expect(sellerConversionBps(seller('a', 0, 0))).toBeNull();
    expect(rankSellers([seller('a', 3, 7), seller('b', 6, 4)], rules()).map((s) => s.id)).toEqual(['b', 'a']);
  });

  it('1 venda em 1 lead não passa na frente de quem tem histórico', () => {
    expect(rankSellers([seller('novo', 1, 0), seller('a', 4, 6)], rules()).map((s) => s.id)).toEqual(['a', 'novo']);
  });

  it('pula o dono atual, quem já deixou vencer e quem está cheio', () => {
    const all = [seller('a', 9, 1), seller('b', 8, 2, { open: 20 }), seller('c', 5, 5)];
    expect(pickSeller(all, new Set(), rules())?.id).toBe('a');
    expect(pickSeller(all, new Set(['a']), rules())?.id).toBe('c');
    expect(pickSeller(all, new Set(['a']), rules({ maxOpen: 0 }))?.id).toBe('b');
    expect(pickSeller(all, new Set(['a', 'c']), rules())).toBeNull();
  });
});

it('mesmo WhatsApp com ou sem 55 e com ou sem o nono dígito', () => {
  expect(samePhoneKey('+55 (65) 99999-1234')).toBe('6599991234');
  expect(samePhoneKey('6599991234')).toBe('6599991234');
  expect(samePhoneKey('66999991234')).not.toBe(samePhoneKey('65999991234'));
  expect(samePhoneKey('99991234')).toBeNull();
});

it('duração por extenso', () => {
  expect([durationLabel(10), durationLabel(5 * HOUR_MS), durationLabel(-3 * DAY_MS)]).toEqual(['menos de 1 h', '5 h', '3 dias']);
});
