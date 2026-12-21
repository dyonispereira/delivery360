import { botFactsText, botIntent, botReply, pickSuggestion, suggestionUrl, type BotFacts } from '@delivery360/shared';

const facts: BotFacts = {
  store: 'Fornalha',
  menuUrl: 'https://app.example/loja/fornalha?utm_source=whatsapp&utm_campaign=robo',
  open: true,
  hoursNote: 'fecha às 23:00',
  acceptsDelivery: true,
  acceptsPickup: true,
  estimatedMinutes: 40,
  minOrderCents: 3000,
  payments: ['PIX', 'Dinheiro na entrega'],
  address: null,
  suggestion: { id: 'p1', name: 'Pizza Calabresa', priceCents: 5990 },
  highlights: [{ name: 'Pizza Calabresa', priceCents: 5990 }],
};

describe('Robô de pedidos (regras)', () => {
  it('entende as mensagens comuns', () => {
    expect(botIntent('Boa noite!')).toBe('saudacao');
    expect(botIntent('me manda o cardápio')).toBe('cardapio');
    expect(botIntent('vcs abrem que horas?')).toBe('horario');
    expect(botIntent('qual a taxa de entrega pro centro?')).toBe('entrega');
    expect(botIntent('aceita pix?')).toBe('pagamento');
    expect(botIntent('quero fazer um pedido')).toBe('pedido');
    expect(botIntent('quero falar com um atendente')).toBe('humano');
    expect(botIntent('obrigado')).toBe('obrigado');
    expect(botIntent('a pizza de calabresa vem com cebola?')).toBeNull();
  });

  it('respostas prontas levam o link do cardápio e a sugestão com o prato aberto', () => {
    const hi = botReply(facts, 'saudacao');
    expect(hi).toContain('*Fornalha*');
    expect(hi).toContain(facts.menuUrl);
    expect(hi).toContain('produto=p1');
    expect(suggestionUrl(facts.menuUrl, facts.suggestion!)).toBe('https://app.example/loja/fornalha?utm_source=whatsapp&utm_campaign=robo&produto=p1');
    expect(botReply(facts, 'entrega')).toContain('Pedido mínimo');
    expect(botReply({ ...facts, open: false, hoursNote: 'abre hoje às 18:00' }, 'horario')).toContain('fechados (abre hoje às 18:00)');
    expect(botReply(facts, 'pagamento')).toContain('PIX, Dinheiro na entrega');
    expect(botReply(facts, 'humano')).toContain('avisei a equipe');
  });

  it('sugere o prato que deixa mais dinheiro, só com ficha e margem de 40%+', () => {
    expect(
      pickSuggestion([
        { id: 'a', name: 'Sem ficha', priceCents: 9000, costCents: 0 },
        { id: 'b', name: 'Margem baixa', priceCents: 8000, costCents: 6000 },
        { id: 'c', name: 'Pizza', priceCents: 6000, costCents: 2000 },
        { id: 'd', name: 'Refri', priceCents: 1000, costCents: 300 },
      ]),
    ).toEqual({ id: 'c', name: 'Pizza', priceCents: 6000 });
    expect(pickSuggestion([{ id: 'a', name: 'X', priceCents: 1000, costCents: 0 }])).toBeNull();
  });

  it('a IA recebe só dados da loja, curtos', () => {
    const t = botFactsText(facts);
    expect(t.length).toBeLessThan(900);
    expect(t).toContain('Link do cardápio');
  });
});
