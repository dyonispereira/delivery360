/**
 * Módulos de negócio que podem ser ligados ou desligados por restaurante.
 * O código é a "chave" usada no banco (tabela modules), nos guards da API e no menu da web.
 */
export const MODULE_CODES = ['gestao', 'cardapio', 'pdv', 'salao', 'entregas', 'trafego', 'redes', 'consultoria'] as const;

export type ModuleCode = (typeof MODULE_CODES)[number];

export interface ModuleDefinition {
  code: ModuleCode;
  name: string;
  description: string;
  /** Caminho da área do módulo no sistema do restaurante (web). Vazio nos serviços. */
  path: string;
  /** Serviço feito pela nossa equipe (redes sociais, consultoria): é vendido e cobrado, mas não tem tela no sistema. */
  service: boolean;
}

export const MODULES: Record<ModuleCode, ModuleDefinition> = {
  gestao: {
    code: 'gestao',
    name: 'Gestão',
    description: 'Funcionários, escala e folgas, folha, financeiro, ficha técnica, indicadores e resultado (DRE).',
    path: '/app/gestao',
    service: false,
  },
  cardapio: {
    code: 'cardapio',
    name: 'Cardápio e pedidos',
    description: 'Loja online, QR Code, Pix e cartão, cupons, combos, fidelidade, painel de pedidos, impressão e cozinha.',
    path: '/app/cardapio',
    service: false,
  },
  pdv: {
    code: 'pdv',
    name: 'PDV e NFC-e',
    description: 'Caixa do balcão, cupom não fiscal ou NFC-e, vários pagamentos e totem.',
    path: '/app/pdv',
    service: false,
  },
  salao: {
    code: 'salao',
    name: 'Salão e garçom',
    description: 'Mesas, pedidos do garçom pelo celular e conta dividida.',
    path: '/app/salao',
    service: false,
  },
  entregas: {
    code: 'entregas',
    name: 'Entregas',
    description: 'Motoboys, lotes de entrega e app do entregador.',
    path: '/app/entregas',
    service: false,
  },
  trafego: {
    code: 'trafego',
    name: 'Tráfego',
    description: 'Anúncios feitos pela nossa equipe: campanhas, links UTM, gastos e retorno por pedido.',
    path: '/app/trafego',
    service: false,
  },
  redes: {
    code: 'redes',
    name: 'Redes sociais',
    description: 'Nossa equipe cuida do Instagram e do Facebook: posts, stories, Reels e criativos dos anúncios.',
    path: '',
    service: true,
  },
  consultoria: {
    code: 'consultoria',
    name: 'Consultoria mensal',
    description: 'Uma reunião por mês analisando vendas, custos, DRE e marketing, com plano de ação.',
    path: '',
    service: true,
  },
};

export function isModuleCode(value: string): value is ModuleCode {
  return (MODULE_CODES as readonly string[]).includes(value);
}

/** Módulos com tela no sistema (ficam no menu do restaurante). */
export const SYSTEM_MODULE_CODES = MODULE_CODES.filter((c) => !MODULES[c].service);
