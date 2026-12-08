import type { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { isProduction } from '../src/config/env';

/**
 * Loja fixa de teste "Lobão Burger" (Várzea Grande - MT): hamburgueria com cardápio pronto para testar
 * pedidos, PDV e integrações em produção. Não depende da Fornalha nem do SEED_DEMO: roda em todo deploy,
 * cria uma vez só e depois não mexe em nada (o que for editado no painel fica como está).
 * Desligar: SEED_LOBAO=false. Senha do dono: SEED_LOBAO_PASSWORD (8+ caracteres; sem ela, em produção, a loja não é criada).
 * A cada deploy a senha do dono volta a ser a da variável (trocar a senha = mudar a variável no Render).
 */
export const LOBAO_SLUG = 'lobao-burger';

type Item = { name: string; description: string; price: number; cost: number; code: string };

const ARTESANAIS: Item[] = [
  { name: 'Lobão Clássico', description: 'Pão brioche, blend bovino 150 g, queijo prato, alface, tomate e molho da casa.', price: 2990, cost: 1050, code: 'BG-1' },
  { name: 'Cheddar Bacon', description: 'Pão brioche, blend 150 g, cheddar cremoso, bacon crocante e cebola roxa.', price: 3490, cost: 1350, code: 'BG-2' },
  { name: 'Pantaneiro', description: 'Blend 150 g, queijo coalho grelhado, banana-da-terra frita e molho de pimenta biquinho.', price: 3690, cost: 1400, code: 'BG-3' },
  { name: 'Lobão Duplo', description: 'Dois blends de 150 g, cheddar duplo, bacon e cebola caramelizada. Para quem chega com fome.', price: 4490, cost: 1950, code: 'BG-4' },
  { name: 'Frango Crispy', description: 'Filé de frango empanado crocante, queijo prato, alface e maionese verde.', price: 2990, cost: 1000, code: 'BG-5' },
  { name: 'Veggie', description: 'Hambúrguer de grão-de-bico, queijo, rúcula, tomate e maionese de ervas.', price: 3190, cost: 1100, code: 'BG-6' },
];
const TRADICIONAIS: Item[] = [
  { name: 'X-Burger', description: 'Pão, hambúrguer, queijo e maionese.', price: 1890, cost: 620, code: 'XT-1' },
  { name: 'X-Salada', description: 'Pão, hambúrguer, queijo, alface, tomate e maionese.', price: 2190, cost: 720, code: 'XT-2' },
  { name: 'X-Egg', description: 'Pão, hambúrguer, ovo, queijo, alface, tomate e maionese.', price: 2390, cost: 800, code: 'XT-3' },
  { name: 'X-Tudo', description: 'Pão, 2 hambúrgueres, ovo, bacon, presunto, queijo, salsicha, milho, alface e tomate.', price: 3290, cost: 1250, code: 'XT-4' },
];
const PORCOES: Item[] = [
  { name: 'Batata frita 300 g', description: 'Batata palito sequinha com sal.', price: 1990, cost: 550, code: 'PC-1' },
  { name: 'Batata cheddar e bacon 400 g', description: 'Batata frita coberta com cheddar cremoso e bacon.', price: 2990, cost: 950, code: 'PC-2' },
  { name: 'Onion rings 250 g', description: 'Anéis de cebola empanados, com maionese da casa.', price: 2290, cost: 700, code: 'PC-3' },
];
const BEBIDAS: Item[] = [
  { name: 'Refrigerante lata 350 ml', description: 'Gelado.', price: 650, cost: 280, code: 'BB-1' },
  { name: 'Refrigerante 2 L', description: 'Gelado.', price: 1500, cost: 700, code: 'BB-2' },
  { name: 'Suco natural 500 ml', description: 'Laranja, limão ou maracujá, feito na hora.', price: 1000, cost: 300, code: 'BB-3' },
  { name: 'Água mineral 500 ml', description: 'Sem gás.', price: 400, cost: 120, code: 'BB-4' },
  { name: 'Milk-shake 400 ml', description: 'Chocolate, morango ou ninho.', price: 1890, cost: 600, code: 'BB-5' },
];

/** Bairros de Várzea Grande com taxa de entrega (valores comuns na região). */
const ZONES: [string, number][] = [
  ['Centro', 500],
  ['Cristo Rei', 600],
  ['Jardim Glória', 600],
  ['Água Limpa', 700],
  ['Parque do Lago', 700],
  ['Mapim', 800],
  ['Costa Verde', 800],
];

export async function seedLobaoBurger(prisma: PrismaClient) {
  if (process.env.SEED_LOBAO === 'false') return;
  const email = process.env.SEED_LOBAO_EMAIL ?? 'dono@lobaoburger.local';
  // Loja de teste: o dono escolhe a senha (mínimo 8 caracteres). Fica só na variável, nunca no código.
  const password = process.env.SEED_LOBAO_PASSWORD || (isProduction() ? '' : 'lobao1234');
  if (password.length < 8) {
    console.log('[lobão] Defina SEED_LOBAO_PASSWORD (8+ caracteres) para criar a loja de teste Lobão Burger.');
    return;
  }
  if (await prisma.store.findUnique({ where: { slug: LOBAO_SLUG } })) {
    // Loja já existe: só aplica a senha da variável se ela mudou (troca de senha = mudar a variável e reiniciar).
    const owner = await prisma.user.findUnique({ where: { email } });
    if (owner && !(await bcrypt.compare(password, owner.passwordHash))) {
      await prisma.user.update({ where: { id: owner.id }, data: { passwordHash: await bcrypt.hash(password, 10) } });
      console.log('[lobão] Senha do dono atualizada pela SEED_LOBAO_PASSWORD.');
    }
    return;
  }

  const plan = await prisma.plan.findUniqueOrThrow({ where: { name: 'Gestão 360' }, include: { modules: true } });
  const tenant = await prisma.tenant.create({
    data: {
      name: 'Lobão Burger',
      planId: plan.id,
      modules: { create: plan.modules.map((m) => ({ moduleCode: m.moduleCode, active: true, startsAt: new Date() })) },
    },
  });
  const tenantId = tenant.id;
  const owner = await prisma.user.upsert({
    where: { email },
    update: {},
    create: { name: 'Dono Lobão Burger', email, passwordHash: await bcrypt.hash(password, 10) },
  });
  await prisma.membership.create({ data: { userId: owner.id, tenantId, role: 'OWNER' } });
  await prisma.store.create({
    data: {
      tenantId,
      slug: LOBAO_SLUG,
      displayName: 'Lobão Burger',
      description: 'Hambúrguer artesanal e lanches na chapa em Várzea Grande. Loja de teste do Restora360.',
      logoUrl: '/vitrine/lobao/logo.webp',
      city: 'Várzea Grande - MT',
      storeLat: -15.6467,
      storeLng: -56.1325,
      isOpen: true,
      minOrderCents: 2000,
      estimatedMinutes: 45,
      paymentMethods: ['PIX', 'CREDIT_CARD', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY'],
    },
  });
  await prisma.deliveryZone.createMany({ data: ZONES.map(([name, feeCents]) => ({ tenantId, name, feeCents })) });
  await prisma.financeSettings.create({
    data: { tenantId, salesTaxBps: 600, pixFeeBps: 99, creditFeeBps: 399, cardOnDeliveryFeeBps: 239, targetMarginBps: 2200 },
  });

  // ---------- Cardápio ----------
  const cat = async (name: string, position: number) => (await prisma.menuCategory.create({ data: { tenantId, name, position } })).id;
  const catArt = await cat('🍔 Hambúrgueres artesanais', 0);
  const catTrad = await cat('🥪 Lanches tradicionais', 1);
  const catCombo = await cat('🎉 Combos', 2);
  const catPorcao = await cat('🍟 Porções', 3);
  const catBebida = await cat('🥤 Bebidas', 4);

  const ponto = (productId: string) =>
    prisma.optionGroup.create({
      data: {
        tenantId, productId, name: 'Ponto da carne', minSelect: 1, maxSelect: 1, position: 0,
        options: { create: ['Ao ponto', 'Bem passado', 'Mal passado'].map((name, i) => ({ tenantId, name, priceCents: 0, position: i })) },
      },
    });
  const adicionais = (productId: string) =>
    prisma.optionGroup.create({
      data: {
        tenantId, productId, name: 'Adicionais', minSelect: 0, maxSelect: 5, position: 1,
        options: { create: [
          { tenantId, name: 'Bacon', priceCents: 500, costCents: 200, position: 0 },
          { tenantId, name: 'Cheddar', priceCents: 400, costCents: 150, position: 1 },
          { tenantId, name: 'Ovo', priceCents: 300, costCents: 80, position: 2 },
          { tenantId, name: 'Cebola caramelizada', priceCents: 400, costCents: 90, position: 3 },
          { tenantId, name: 'Catupiry', priceCents: 400, costCents: 160, position: 4 },
          { tenantId, name: 'Blend extra 150 g', priceCents: 1000, costCents: 550, position: 5 },
        ] },
      },
    });

  const ids: Record<string, string> = {};
  const add = async (categoryId: string, it: Item, position: number, packaging = 0) => {
    const p = await prisma.product.create({
      data: {
        tenantId, categoryId, name: it.name, description: it.description, priceCents: it.price, position, pdvCode: it.code,
        costItems: packaging
          ? [{ name: 'Ingredientes', kind: 'INGREDIENT', costCents: it.cost - packaging }, { name: 'Embalagem', kind: 'PACKAGING', costCents: packaging }]
          : [{ name: it.name, kind: 'INGREDIENT', costCents: it.cost }],
      },
    });
    ids[it.name] = p.id;
    return p.id;
  };
  for (const [i, it] of ARTESANAIS.entries()) {
    const id = await add(catArt, it, i, 120);
    if (it.name !== 'Frango Crispy' && it.name !== 'Veggie') await ponto(id);
    await adicionais(id);
  }
  for (const [i, it] of TRADICIONAIS.entries()) await adicionais(await add(catTrad, it, i, 100));
  for (const [i, it] of PORCOES.entries()) await add(catPorcao, it, i, 100);
  for (const [i, it] of BEBIDAS.entries()) await add(catBebida, it, i);

  // Combos: cada passo escolhe um produto do cardápio (baixa o estoque e a ficha técnica do item escolhido).
  const step = (productId: string, name: string, position: number, names: string[]) =>
    prisma.optionGroup.create({
      data: {
        tenantId, productId, name, minSelect: 1, maxSelect: 1, position,
        options: { create: names.map((n, i) => ({ tenantId, name: n, priceCents: 0, position: i, linkedProductId: ids[n] })) },
      },
    });
  const burgers = ARTESANAIS.map((b) => b.name);
  const combo = async (name: string, description: string, priceCents: number, position: number, code: string) =>
    (await prisma.product.create({ data: { tenantId, categoryId: catCombo, name, description, priceCents, position, isCombo: true, pdvCode: code, costItems: [] } })).id;

  const solo = await combo('Combo Lobão', '1 hambúrguer artesanal + batata frita 300 g + refrigerante lata.', 4790, 0, 'CB-1');
  await step(solo, 'Hambúrguer', 0, burgers);
  await step(solo, 'Porção', 1, ['Batata frita 300 g']);
  await step(solo, 'Bebida', 2, ['Refrigerante lata 350 ml']);

  const casal = await combo('Combo Casal', '2 hambúrgueres artesanais + batata cheddar e bacon + refrigerante 2 L.', 9490, 1, 'CB-2');
  await step(casal, '1º hambúrguer', 0, burgers);
  await step(casal, '2º hambúrguer', 1, burgers);
  await step(casal, 'Porção', 2, ['Batata cheddar e bacon 400 g']);
  await step(casal, 'Bebida', 3, ['Refrigerante 2 L']);

  await prisma.coupon.create({
    data: { tenantId, code: 'LOBAO10', description: '10% no primeiro pedido pelo site', type: 'PERCENT', value: 1000, maxDiscountCents: 1500, firstOrderOnly: true, public: true },
  });
  console.log(`Loja de teste criada: /loja/${LOBAO_SLUG} (dono: ${email})`);
}
