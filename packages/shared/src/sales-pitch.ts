import type { ModuleCode } from './modules';

/**
 * Argumento de venda: o que o vendedor mostra ao lado do plano escolhido.
 * Texto persuasivo e focado em resultado, mas sem prometer número garantido
 * (faturamento, pedidos ou lucro dependem do restaurante; prometer número vira problema no contrato).
 * O admin pode trocar cada texto em Admin → Vendas; vazio volta para o padrão daqui.
 */
export interface SalesPitch {
  /** Do que se trata, em 2 ou 3 frases. */
  pitch: string;
  /** Resultados esperados, um por item. */
  results: string[];
  /** Pergunta para o vendedor puxar a conversa. */
  hook?: string;
}

export const PLAN_PITCH_DEFAULTS: Record<string, SalesPitch> = {
  'Cardápio Digital Grátis': {
    pitch:
      'Para começar a vender pelo próprio site sem mensalidade. A loja usa o cardápio digital completo e só paga a comissão do que for vendido online. Quando os pedidos crescerem, ela libera o uso sem limite.',
    results: [
      'Começar hoje sem compromisso de mensalidade.',
      'Cardápio com a marca do restaurante, link na bio, WhatsApp e QR Code.',
      'Pagou na entrega, em dinheiro ou maquininha: não tem comissão.',
      'O painel mostra quantos pedidos grátis já foram usados e avisa antes do limite.',
      'Quem já sabe que vai vender mais economiza fechando os doze meses à vista.',
    ],
    hook: 'Quantos pedidos por mês vocês recebem hoje fora dos aplicativos?',
  },
  'Cardápio Digital': {
    pitch:
      'Seu restaurante vendendo pelo próprio site, com a sua marca, sem pagar comissão de aplicativo em cada pedido. O cliente pede pelo celular, paga no Pix ou cartão e o pedido cai direto na cozinha.',
    results: [
      'Mais margem por pedido: o que seria comissão de app fica no seu caixa.',
      'Cliente fiel pedindo direto com você, com cupom e programa de fidelidade.',
      'Menos erro de anotação: o pedido chega escrito, pago e organizado.',
      'Comissão só no que é pago online: pagou na entrega, em dinheiro ou maquininha, não tem comissão.',
      'Seu cardápio aberto 24 horas no link da bio, no WhatsApp e no QR Code da mesa.',
    ],
    hook: 'Quanto do seu faturamento hoje vai embora em comissão de aplicativo?',
  },
  Essencial: {
    pitch:
      'A operação inteira do restaurante num lugar só: cardápio digital, PDV do balcão com NFC-e, salão com garçom no celular e entregas. Tudo conversa entre si, do pedido ao fechamento do caixa.',
    results: [
      'Atendimento mais rápido no balcão, no salão e no delivery.',
      'Caixa que fecha certo, com cada venda registrada e a origem do pedido.',
      'Balcão, salão, totem, dinheiro e maquininha sem comissão: ali você paga só a mensalidade.',
      'Usuários ilimitados: o dono cria o acesso de cada um e escolhe o cargo (gerente, caixa, garçom, cozinha).',
      'Menos papel e menos retrabalho: um sistema em vez de vários.',
      'Entregas organizadas por lote, com o motoboy acompanhando pelo app.',
    ],
    hook: 'Quantos sistemas e cadernos vocês usam hoje para tocar o dia?',
  },
  'Gestão 360': {
    pitch:
      'Tudo do Essencial mais a gestão que mostra se o restaurante está dando lucro de verdade: financeiro, ficha técnica, DRE, indicadores, equipe e folha. Para o dono parar de decidir no escuro.',
    results: [
      'Saber o lucro real do mês, não só o faturamento.',
      'Preço de cada prato calculado pelo custo da ficha técnica.',
      'Ver quais produtos, horários e canais dão mais resultado e agir em cima disso.',
      'Equipe, escala e folha organizadas sem planilha.',
    ],
    hook: 'Você sabe hoje quanto sobra de lucro em cada prato que vende?',
  },
  Crescimento: {
    pitch:
      'O sistema completo e a nossa equipe de tráfego pago trazendo cliente novo para o seu cardápio digital. Criamos e acompanhamos as campanhas, e você vê no painel quantos pedidos vieram de cada anúncio.',
    results: [
      'Mais gente da sua região conhecendo o restaurante.',
      'Pedidos novos chegando direto no seu canal, sem comissão de app.',
      'Clareza do retorno: quanto foi investido e quanto voltou em pedidos.',
      'Campanhas ajustadas pela nossa equipe a partir dos números.',
    ],
    hook: 'Se chegassem mais clientes amanhã, sua operação daria conta?',
  },
  'Marketing 360': {
    pitch:
      'Tudo do Crescimento mais as redes sociais feitas pela nossa equipe: posts, stories, Reels e os criativos dos anúncios. Sua marca presente todo dia, sem o dono precisar parar para postar.',
    results: [
      'Instagram e Facebook ativos, com a cara do restaurante.',
      'Anúncios com criativos feitos para vender, não só para enfeitar.',
      'Mais lembrança de marca: o cliente lembra de você na hora da fome.',
      'Tempo do dono livre para cuidar da operação.',
    ],
    hook: 'Quem cuida hoje das redes do restaurante, e com que frequência?',
  },
  'Resultado 360': {
    pitch:
      'Nosso pacote mais completo: sistema, tráfego, redes sociais e uma reunião de consultoria por mês olhando vendas, custos, DRE e marketing para montar o plano de ação do mês seguinte.',
    results: [
      'Um time olhando os números do restaurante junto com você todo mês.',
      'Plano de ação claro: o que ajustar em preço, cardápio, custo e campanha.',
      'Decisões baseadas em dados, não no achismo.',
      'Marketing e operação andando juntos rumo ao lucro.',
    ],
    hook: 'O que mudaria se você tivesse alguém revisando os números com você todo mês?',
  },
};

export const MODULE_PITCH_DEFAULTS: Record<ModuleCode, SalesPitch> = {
  cardapio: {
    pitch: 'Loja online com a marca do restaurante: Pix e cartão, cupons, combos, fidelidade e pedido direto na cozinha.',
    results: ['Venda sem comissão de app.', 'Cliente voltando com cupom e fidelidade.'],
  },
  pdv: {
    pitch: 'Caixa do balcão com cupom não fiscal ou NFC-e, vários pagamentos e totem de autoatendimento.',
    results: ['Fila andando mais rápido.', 'Caixa fechando certo no fim do dia.', 'Venda do balcão e do totem sem comissão.'],
  },
  salao: {
    pitch: 'Mesas e comandas no celular do garçom, pedido direto na cozinha e conta dividida sem confusão.',
    results: ['Mesa girando mais rápido.', 'Menos erro entre o salão e a cozinha.', 'Venda do salão sem comissão.'],
  },
  entregas: {
    pitch: 'Lotes de entrega, app do entregador e acompanhamento de cada pedido até a porta do cliente.',
    results: ['Entrega organizada e no prazo.', 'Menos ligação de cliente perguntando do pedido.'],
  },
  gestao: {
    pitch: 'Financeiro, ficha técnica, DRE, indicadores, equipe e folha para o dono enxergar o lucro.',
    results: ['Lucro real do mês na tela.', 'Preço certo de cada prato pelo custo.'],
  },
  trafego: {
    pitch: 'Nossa equipe cria e acompanha os anúncios, com links e cupons que mostram quantos pedidos cada campanha trouxe.',
    results: ['Cliente novo chegando no seu canal.', 'Retorno de cada real investido à vista.'],
  },
  redes: {
    pitch: 'Nossa equipe cuida do Instagram e do Facebook: posts, stories, Reels e criativos dos anúncios.',
    results: ['Marca presente todo dia.', 'Dono livre para cuidar da operação.'],
  },
  consultoria: {
    pitch: 'Uma reunião por mês analisando vendas, custos, DRE e marketing, com plano de ação.',
    results: ['Decisão com base nos números.', 'Um plano claro para o mês seguinte.'],
  },
};

/** Texto salvo pelo admin ou, campo a campo, o padrão. */
export function resolvePitch(
  saved: { salesPitch?: string | null; salesResults?: string[] | null; salesHook?: string | null },
  fallback?: SalesPitch,
): SalesPitch & { custom: boolean } {
  const pitch = saved.salesPitch?.trim();
  const results = (saved.salesResults ?? []).map((r) => r.trim()).filter(Boolean);
  const hook = saved.salesHook?.trim();
  return {
    pitch: pitch || fallback?.pitch || '',
    results: results.length ? results : fallback?.results ?? [],
    hook: hook || fallback?.hook,
    custom: !!(pitch || results.length || hook),
  };
}
