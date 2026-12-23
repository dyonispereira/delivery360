import {
  ALL_SECTIONS, INTENT_SECTIONS, PROFIT_DAY, PROFIT_MENU, isMenuRequest, parseMenuChoice, profitBlockDue, profitCard, profitIntent, profitMenuText,
  type ProfitFacts, type ProfitIntent,
} from '@delivery360/shared';
import { profitCardJpg, profitCardSvg, profitMenuJpg, squareLogo } from './profit-card-image';
import { isPublicAddress, storeLogoBytes } from './store-logo';

const empty: ProfitFacts = { store: 'Fornalha', period: { from: '2026-12-01', to: '2026-12-23', label: 'este mês' }, orders: 0, revenueCents: 0, profitCents: 0, marginPct: null, channels: [], products: [], missingCost: 0 };
const INTENTS = ['resumo', 'canais', 'produtos', 'piores', ...Object.keys(INTENT_SECTIONS)] as Exclude<ProfitIntent, 'ajuda'>[];
const plain = (s: string) => s.replace(/\u00a0/g, ' ');

describe('Menu do gerente de lucro (regras)', () => {
  it('toda opção do menu tem resposta pronta, sem gastar IA', () => {
    expect(PROFIT_MENU.map((o) => profitIntent(o.question))).toEqual([
      'resumo', 'resumo', 'canais', 'produtos', 'piores', 'analise', 'porDia', 'movimento', 'horarios', 'estoque', 'contas', 'dre', 'clientes', 'entregas', 'semFicha',
    ]);
    expect(profitMenuText('Fornalha')).toContain('*15* Sem ficha');
  });

  it.each([
    ['1', [1], []], ['1, 3 e 5', [1, 3, 5], []], ['opção 2', [2], []], ['2️⃣', [2], []], ['1 3 1', [1, 3], []], ['10.', [10], []], ['4 e 99', [4], [99]],
  ])('entende a escolha "%s"', (text, options, invalid) => {
    expect(parseMenuChoice(text)).toEqual({ options, invalid });
  });

  it.each(['lucro de ontem', 'vendas em 13/12', '7 dias', 'oi', '65999990000', 'pedido 12', ''])('"%s" não é escolha do menu', (text) => {
    expect(parseMenuChoice(text)).toBeNull();
  });

  it('envios do dia: cada opção uma vez, entre 7h e 17h, sem horário de almoço', () => {
    expect(PROFIT_DAY.flatMap((b) => b.items).sort((a, b) => a - b)).toEqual(PROFIT_MENU.map((_, i) => i + 1));
    const at = (h: number, m = 0) => profitBlockDue(h * 60 + m)?.time ?? null;
    expect([at(6, 59), at(7), at(7, 59), at(8), at(9), at(10, 30), at(11, 30), at(13), at(14, 30), at(16, 30), at(17), at(17, 1)])
      .toEqual([null, '07:00', '07:00', null, '09:00', '10:30', null, null, '14:30', '16:30', '16:30', null]);
  });

  it('pedido do menu', () => {
    expect([' Menu ', '0', 'opções'].every(isMenuRequest)).toBe(true);
    expect(isMenuRequest('cardápio')).toBe(false);
  });
});

describe('Menu do gerente de lucro (imagens)', () => {
  it('todo assunto vira cartão, mesmo com a loja vazia', () => {
    for (const intent of INTENTS) {
      const card = profitCard(empty, intent);
      expect([intent, !!card.title, !!card.hero.value]).toEqual([intent, true, true]);
      expect(profitCardSvg(card, { logo: null, at: '' })).not.toMatch(/NaN|undefined|Infinity/);
    }
    expect(ALL_SECTIONS.length).toBeGreaterThan(0);
  });

  it('usa os mesmos números da resposta, com a barra proporcional', () => {
    const f: ProfitFacts = {
      ...empty, period: { from: '2026-12-22', to: '2026-12-22', label: 'ontem' }, orders: 4, revenueCents: 20000, profitCents: 9000, marginPct: 45, missingCost: 1,
      channels: [{ label: 'iFood', orders: 4, revenueCents: 20000, resultCents: 9000 }],
      products: [
        { name: 'Pizza 🍕 <Calabresa>', quantity: 3, revenueCents: 15000, costCents: 6000, profitCents: 8000, resultPct: 53.3 },
        { name: 'Refrigerante', quantity: 1, revenueCents: 5000, costCents: 1000, profitCents: 2000, resultPct: 40 },
      ],
    };
    const card = profitCard(f, 'resumo');
    expect(card).toMatchObject({ title: 'Lucro de ontem', period: 'Ontem · 22/12' });
    expect(plain(card.hero.value)).toBe('R$ 90,00');
    expect(card.sections[0].rows.map((r) => r.share)).toEqual([1, 0.25]);
    // Nome com emoji e sinal de menor não quebra o desenho.
    expect(profitCardSvg(card, { logo: null, at: '' })).toContain('>Pizza &lt;Calabresa&gt;<');
  });

  it('gera JPG com a logo e aceita logo com problema', async () => {
    const isJpg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8;
    const logo = await squareLogo((await storeLogoBytes({} as never, '/vitrine/fornalha/logo.png'))!);
    expect(logo).not.toBeNull();
    expect(isJpg(await profitCardJpg(profitCard(empty, 'resumo'), { logo, at: '' }))).toBe(true);
    expect(isJpg(await profitMenuJpg({ store: 'Fornalha', day: 'quarta, 23/12', greeting: 'Bom dia', yesterday: null }, { logo: null, at: '' }))).toBe(true);
    expect(await squareLogo(Buffer.from('não é imagem'))).toBeNull();
  });

  it('logo: não lê arquivo fora do site nem endereço interno', async () => {
    for (const url of [null, '/../../../api/package.json', 'http://exemplo.com/logo.png', 'https://127.0.0.1/logo.png', 'https://localhost/logo.png']) {
      expect(await storeLogoBytes({} as never, url)).toBeNull();
    }
    expect(['10.0.0.5', '127.0.0.1', '169.254.169.254', '192.168.0.1', '172.20.0.1', '::1'].some(isPublicAddress)).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
  });
});
