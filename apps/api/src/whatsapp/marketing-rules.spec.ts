import {
  birthdayToday,
  dedupeKey,
  inAudience,
  nextGapMs,
  optOutToken,
  readOptOutToken,
  renderMessage,
  validBirthday,
  winbackDue,
  withinSendingHours,
  withOptOut,
} from './marketing-rules';

const DAY = 86_400_000;
const now = new Date('2026-11-30T15:00:00Z'); // 12h em Brasília

describe('WhatsApp marketing: regras', () => {
  it('monta a mensagem com o primeiro nome, a loja, o link e o cupom', () => {
    const t = renderMessage('Oi, {nome}! A {loja} tem o cupom {cupom}: {link}', { nome: 'ANA maria', loja: 'Fornalha', link: 'https://x/loja/f', cupom: 'VOLTA10' });
    expect(t).toBe('Oi, Ana! A Fornalha tem o cupom VOLTA10: https://x/loja/f');
    expect(renderMessage('Oi {nome}\n\n\n\nfim {cupom}', { nome: '', loja: 'L', link: null, cupom: null })).toBe('Oi\n\nfim');
  });

  it('põe o link para sair da lista', () => {
    expect(withOptOut('Oi', 'https://x/sair/abc')).toBe('Oi\n\nNão quer mais receber? https://x/sair/abc');
    expect(withOptOut('Oi', null)).toBe('Oi');
  });

  it('separa o público por último pedido e ignora contato frio', () => {
    const recente = { lastOrderAt: new Date(now.getTime() - 5 * DAY), orders: 3 };
    const sumido = { lastOrderAt: new Date(now.getTime() - 60 * DAY), orders: 1 };
    const frio = { lastOrderAt: new Date(now.getTime() - 400 * DAY), orders: 9 };
    expect(inAudience(recente, 'ACTIVE', 30, now)).toBe(true);
    expect(inAudience(sumido, 'ACTIVE', 30, now)).toBe(false);
    expect(inAudience(sumido, 'INACTIVE', 30, now)).toBe(true);
    expect(inAudience(recente, 'INACTIVE', 30, now)).toBe(false);
    expect(inAudience(frio, 'ALL', 30, now)).toBe(false);
    expect(inAudience({ lastOrderAt: null, orders: 0 }, 'ALL', 30, now)).toBe(false);
  });

  it('cliente sumido: só entre N e N+30 dias', () => {
    expect(winbackDue(new Date(now.getTime() - 29 * DAY), 30, now)).toBe(false);
    expect(winbackDue(new Date(now.getTime() - 31 * DAY), 30, now)).toBe(true);
    expect(winbackDue(new Date(now.getTime() - 61 * DAY), 30, now)).toBe(false);
  });

  it('aniversário no dia de Brasília, com 29/02 em ano comum', () => {
    expect(birthdayToday(30, 11, now)).toBe(true);
    expect(birthdayToday(30, 11, new Date('2026-12-01T02:00:00Z'))).toBe(true); // 23h do dia 30 em Brasília
    expect(birthdayToday(1, 12, now)).toBe(false);
    expect(birthdayToday(29, 2, new Date('2027-02-28T15:00:00Z'))).toBe(true);
    expect(birthdayToday(29, 2, new Date('2028-02-28T15:00:00Z'))).toBe(false);
    expect(validBirthday(31, 4)).toBe(false);
    expect(validBirthday(29, 2)).toBe(true);
  });

  it('só envia das 9h às 21h de Brasília, devagar', () => {
    expect(withinSendingHours(now)).toBe(true);
    expect(withinSendingHours(new Date('2026-11-30T11:59:00Z'))).toBe(false); // 8h59
    expect(withinSendingHours(new Date('2026-12-01T00:00:00Z'))).toBe(false); // 21h
    expect(nextGapMs(() => 0)).toBe(20_000);
    expect(nextGapMs(() => 1)).toBe(40_000);
  });

  it('link de sair é assinado', () => {
    const id = '7a0e0000-0000-4000-8000-000000000001';
    const t = optOutToken(id, 'segredo');
    expect(readOptOutToken(t, 'segredo')).toBe(id);
    expect(readOptOutToken(t, 'outro')).toBeNull();
    expect(readOptOutToken(`${id}.xxx`, 'segredo')).toBeNull();
    expect(readOptOutToken('lixo', 'segredo')).toBeNull();
  });

  it('chaves não repetem a mesma mensagem', () => {
    expect(dedupeKey.winback('c', 'o1')).not.toBe(dedupeKey.winback('c', 'o2'));
    expect(dedupeKey.birthday('c', 2026)).toBe('aniversario:c:2026');
  });
});

describe('público com cadastro pelo convite', () => {
  const now = new Date('2026-12-09T15:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
  it('quem autorizou e ainda não pediu entra só em "todos"', () => {
    const c = { lastOrderAt: null, orders: 0, consentAt: daysAgo(10) };
    expect(inAudience(c, 'ALL', 30, now)).toBe(true);
    expect(inAudience(c, 'ACTIVE', 30, now)).toBe(false);
    expect(inAudience(c, 'INACTIVE', 30, now)).toBe(false);
    expect(inAudience({ ...c, consentAt: daysAgo(400) }, 'ALL', 30, now)).toBe(false);
    expect(inAudience({ lastOrderAt: null, orders: 0 }, 'ALL', 30, now)).toBe(false);
  });

  it('29/02 comemora em 28/02 em ano sem 29 e em 29/02 no bissexto', () => {
    expect(birthdayToday(29, 2, new Date('2027-02-28T15:00:00Z'))).toBe(true);
    expect(birthdayToday(29, 2, new Date('2027-03-01T15:00:00Z'))).toBe(false);
    expect(birthdayToday(29, 2, new Date('2028-02-28T15:00:00Z'))).toBe(false);
    expect(birthdayToday(29, 2, new Date('2028-02-29T15:00:00Z'))).toBe(true);
  });
});
