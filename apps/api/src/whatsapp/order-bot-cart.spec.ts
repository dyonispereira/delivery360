import {
  addBotItem, askedBotProducts, botCartLines, botItemFor, isBareQuantity, isBotDone, isBotNo, isBotYes, looksLikeBotOrder, maskBotNumbers, matchBotProducts, matchBotZones,
  missingBotGroup, parseBotAddress, parseBotName, parseBotOrder, pickBotOptions, readBotAi, removeBotItem, type BotMenuProduct,
} from '@delivery360/shared';

const p = (id: string, name: string, priceCents = 2000, optionGroups: BotMenuProduct['optionGroups'] = []): BotMenuProduct => ({ id, name, priceCents, optionGroups });
const size = { id: 'g1', name: 'Tamanho', minSelect: 1, maxSelect: 1, options: [{ id: 'm', name: 'Média', priceCents: 0 }, { id: 'gr', name: 'Grande (8 fatias)', priceCents: 1000 }] };
const extra = { id: 'g2', name: 'Adicionais', minSelect: 0, maxSelect: 2, options: [{ id: 'bac', name: 'Bacon', priceCents: 400 }, { id: 'che', name: 'Cheddar', priceCents: 300 }] };
const menu = [
  p('xb', 'X-Burger', 2500, [extra]), p('xbd', 'X-Burger Duplo', 3500, [extra]), p('cal', 'Pizza Calabresa', 5000, [size]), p('mus', 'Pizza Mussarela', 4800, [size]),
  p('c350', 'Coca-Cola 350ml', 600), p('c2', 'Coca-Cola 2 Litros', 1400), p('suco', 'Suco de Abacaxi com Hortelã', 900), p('qp', 'Pão com Queijo e Presunto', 1200),
];
const one = (t: string) => parseBotOrder(t, menu).items[0];

describe('Robô monta o pedido (regras)', () => {
  it('acha o produto pelo nome, sem confundir nomes parecidos', () => {
    expect(matchBotProducts('x-burger', menu).ids).toEqual(['xb']);
    expect(matchBotProducts('xburger', menu).ids).toEqual(['xb']);
    expect(matchBotProducts('x burger duplo', menu).ids).toEqual(['xbd']);
    expect(matchBotProducts('coca', menu).ids).toEqual(['c350', 'c2']);
    expect(matchBotProducts('pizza calabresa grande', menu)).toEqual({ ids: ['cal'], extras: ['grande'] });
    const sabores = [{ ...p('a', 'Calabresa'), category: 'Pizzas tradicionais' }, { ...p('b', 'Calabresa com Cheddar'), category: 'Pizzas especiais' }, { ...p('c', 'Pizza Grande no Precinho'), category: 'Promoções' }];
    expect(matchBotProducts('pizza de calabresa', sabores).ids).toEqual(['a']);
    expect(matchBotProducts('pizzas', sabores).ids).toEqual(['a', 'b', 'c']);
    expect(parseBotOrder('1 calabresa com cheddar sem cebola', sabores).items).toEqual([{ quantity: 1, productIds: ['b'], extras: [], notes: 'sem cebola' }]);
    expect(askedBotProducts('quanto custa a calabresa?', sabores)).toEqual(['a']);
    expect(askedBotProducts('tem coca?', menu)).toEqual(['c350', 'c2']);
    expect(askedBotProducts('vocês entregam hoje?', menu)).toEqual([]);
    expect(botItemFor({ ...menu[2], optionGroups: [{ ...size, name: 'Borda', options: [{ id: 'cat', name: 'Recheada de catupiry', priceCents: 900 }] }] }, { quantity: 1, productIds: ['cal'], extras: ['borda de catupiry'], notes: null }).notFound).toEqual([]);
    expect(matchBotProducts('sushi', menu).ids).toEqual([]);
  });

  it('entende quantidade, adicional, observação e retirada numa frase só', () => {
    const r = parseBotOrder('Boa noite, quero 2 x-burger com bacon sem cebola e uma coca 2 litros pra retirar por favor', menu);
    expect(r).toEqual({
      items: [
        { quantity: 2, productIds: ['xb'], extras: ['bacon'], notes: 'sem cebola' },
        { quantity: 1, productIds: ['c2'], extras: [], notes: null },
      ],
      missing: [],
      type: 'PICKUP',
    });
    expect(one('2x pizza calabresa')).toMatchObject({ quantity: 2, productIds: ['cal'] });
    expect(one('2 x-burger')).toMatchObject({ quantity: 2, productIds: ['xb'] });
    expect(one('me vê três sucos de abacaxi com hortelã')).toMatchObject({ quantity: 3, productIds: ['suco'] });
    expect(one('um pão com queijo e presunto')).toMatchObject({ productIds: ['qp'] });
    expect(parseBotOrder('quero mais uma coca 2 litros', menu)).toEqual({ items: [{ quantity: 1, productIds: ['c2'], extras: [], notes: null }], missing: [], type: null });
    expect(parseBotOrder('x-burger, sem picles', menu).items).toEqual([{ quantity: 1, productIds: ['xb'], extras: [], notes: 'sem picles' }]);
  });

  it('pergunta não vira pedido', () => {
    for (const t of ['a pizza calabresa vem com cebola?', 'tem coca?', 'qual a taxa pro centro?', 'me manda o cardápio']) expect(parseBotOrder(t, menu).missing.length).toBeGreaterThan(0);
    expect(looksLikeBotOrder('quero 2 pizzas')).toBe(true);
    expect(looksLikeBotOrder('quero fazer um pedido')).toBe(false);
    expect(looksLikeBotOrder('uma pergunta: vocês abrem hoje?')).toBe(false);
  });

  it('adicional que não existe é avisado e o obrigatório é perguntado', () => {
    const r = botItemFor(menu[0], { quantity: 1, productIds: ['xb'], extras: ['bacon', 'abacate'], notes: null });
    expect(r).toEqual({ item: { productId: 'xb', quantity: 1, optionIds: ['bac'], notes: null }, notFound: ['abacate'] });
    const cal = botItemFor(menu[2], { quantity: 1, productIds: ['cal'], extras: [], notes: null }).item;
    expect(missingBotGroup([cal], menu)?.group.name).toBe('Tamanho');
    expect(pickBotOptions('grande', size.options.map((o) => o.name))).toEqual([1]);
    expect(pickBotOptions('2', size.options.map((o) => o.name))).toEqual([1]);
    expect(pickBotOptions('9', size.options.map((o) => o.name))).toBeNull();
    expect(pickBotOptions('1 e 2', ['Bacon', 'Cheddar'], 2)).toEqual([0, 1]);
    expect(missingBotGroup([{ ...cal, optionIds: ['gr'] }], menu)).toBeNull();
  });

  it('soma itens iguais, tira item e mostra o carrinho com preço do cardápio', () => {
    const item = { productId: 'xb', quantity: 1, optionIds: ['bac'], notes: null };
    const items = addBotItem(addBotItem([item], item), { productId: 'c2', quantity: 1, optionIds: [], notes: null });
    expect(botCartLines(items, menu).replace(/\u00a0/g, ' ')).toBe('• 2x X-Burger (Bacon): R$ 58,00\n• 1x Coca-Cola 2 Litros: R$ 14,00');
    expect(removeBotItem('tirar a coca', items, menu)).toMatchObject({ removed: 'Coca-Cola 2 Litros', items: [{ productId: 'xb' }] });
    expect(removeBotItem('quero mais', items, menu)).toBeNull();
  });

  it('lê o endereço', () => {
    expect(parseBotAddress('Rua das Flores, 123, Centro')).toMatchObject({ street: 'Rua das Flores', number: '123', neighborhood: 'Centro' });
    expect(parseBotAddress('Rua 15 de Novembro 300 Centro')).toMatchObject({ street: 'Rua 15 de Novembro', number: '300', neighborhood: 'Centro' });
    expect(parseBotAddress('Av. Brasil 500 apto 12, Jardim Glória, perto do mercado')).toMatchObject({ street: 'Av. Brasil', number: '500', complement: 'apto 12', neighborhood: 'Jardim Glória', reference: 'perto do mercado' });
    expect(parseBotAddress('Rua A 10 apto 3, Irajá')).toMatchObject({ street: 'Rua A', number: '10', complement: 'apto 3', neighborhood: 'Irajá' });
    expect(parseBotAddress('Rua 7')).toMatchObject({ street: 'Rua 7', number: null });
    const zones = [{ id: '1', name: 'Centro' }, { id: '2', name: 'Jardim Glória' }, { id: '3', name: 'Jardim Glória 2' }];
    expect(matchBotZones('Rua A, 10, jd gloria', zones).map((z) => z.id)).toEqual(['2']);
    expect(matchBotZones('jardim gloria 2', zones).map((z) => z.id)).toEqual(['3']);
    expect(matchBotZones('Marte', zones)).toEqual([]);
  });

  it('nome, sim, só isso e números escondidos da IA', () => {
    expect(parseBotName('me chamo Ana Souza')).toBe('Ana Souza');
    expect(parseBotName('123')).toBeNull();
    expect(isBotYes('Sim!')).toBe(true);
    for (const t of ['1', '1 sim', '1 - Confirmar', '1) gerar o pix']) expect(isBotYes(t)).toBe(true);
    for (const t of ['1 x-burger', '2 sim', '1 mudar']) expect(isBotYes(t)).toBe(false);
    expect([isBotNo('2 mudar'), isBotNo('1 mudar'), isBareQuantity('45 B'), isBareQuantity('quero 1 pizza')]).toEqual([true, false, true, false]);
    expect(isBotDone('só isso')).toBe(true);
    expect(maskBotNumbers('meu cpf 529.982.247-25 quero 2 pizzas')).toBe('meu cpf [número] quero 2 pizzas');
  });

  it('da IA só aceita item que existe, nunca preço', () => {
    const r = readBotAi('```json\n{"itens":[{"n":1,"q":2,"extras":["bacon"],"obs":"sem sal","preco":1},{"n":99,"q":1}],"tipo":"entrega","nao_achei":["sushi"],"resposta":""}\n```', menu)!;
    expect(r).toEqual({ items: [{ quantity: 2, productIds: ['xb'], extras: ['bacon'], notes: 'sem sal' }], missing: ['sushi'], type: 'DELIVERY', answer: null });
    expect(readBotAi('{"itens": [', menu)).toBeNull();
    expect(readBotAi('Vem com cebola sim!', menu)).toMatchObject({ items: [], answer: 'Vem com cebola sim!' });
  });
});
