import { freePlanNotice, type FreePlanStatus } from './free-plan';
import { formatBRL, type OrderStatus, type OrderType } from './orders';

/**
 * App do dono no celular (/dono): regras puras dos alertas do dia.
 * O servidor junta os fatos (OwnerAlertFacts) e aqui eles viram avisos curtos, do mais urgente para o menos.
 */

/** Pedido parado na mesma etapa por mais que isto (minutos) vira alerta. Na cozinha vale o tempo estimado da loja. */
export const OWNER_STUCK_MINUTES = { PAID: 10, READY: 20, OUT_FOR_DELIVERY: 60 } as const;
/** Nota da loja que vira alerta (1 a 5). */
export const OWNER_LOW_RATING = 2;

export type OwnerAlertLevel = 'URGENTE' | 'ATENCAO' | 'INFO';

export interface OwnerAlert {
  key: string;
  level: OwnerAlertLevel;
  title: string;
  text: string;
  /** Tela do painel que resolve. */
  href: string;
}

export interface OwnerOpenOrder {
  number: number;
  status: OrderStatus;
  type: OrderType;
  /** Minutos na etapa atual (agendado: conta só depois da hora de preparar). */
  minutes: number;
}

export interface OwnerAlertFacts {
  /** Tempo estimado da loja (minutos), limite do preparo. */
  prepMinutes: number;
  openOrders: OwnerOpenOrder[];
  /** Pedidos com ocorrência do motoboy ainda não resolvida. */
  deliveryIssues: number[];
  /** Chamadas de motoboy que ninguém aceitou. */
  pendingCalls: number;
  whatsappDown: boolean;
  /** O gateway (Asaas ou Mercado Pago) recusou o acesso à conta da loja. */
  paymentDown?: boolean;
  /** Caixa aberto desde outro dia. */
  staleCash: boolean;
  cancelled: { orders: number; cents: number };
  lowRatings: number[];
  /** Insumos no fim ou abaixo do mínimo. */
  lowStock: string[];
  payables: { overdueCount: number; overdueCents: number; todayCount: number; todayCents: number };
  /** Fatura da Restora360 vencida. */
  platformInvoiceOverdue: boolean;
  /** Plano grátis com limite de pedidos (null = o plano da loja não tem limite). */
  freePlan?: Pick<FreePlanStatus, 'state' | 'blocked' | 'used' | 'limit' | 'remaining'> | null;
  /** Pratos vendidos hoje sem ficha técnica (o lucro fica maior que o real). */
  missingCost: number;
}

const LEVELS: OwnerAlertLevel[] = ['URGENTE', 'ATENCAO', 'INFO'];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "8 min", "1 h 05", "2 dias". */
export function waitLabel(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
  return plural(Math.floor(m / 1440), 'dia', 'dias');
}

/** Pedido parado além do limite da etapa? Mesa não conta em "pronto": quem serve é o garçom. */
export function isStuckOrder(o: OwnerOpenOrder, prepMinutes: number): boolean {
  if (o.status === 'PAID') return o.minutes >= OWNER_STUCK_MINUTES.PAID;
  if (o.status === 'IN_PREPARATION') return o.minutes >= Math.max(20, prepMinutes);
  if (o.status === 'READY') return o.type === 'DELIVERY' && o.minutes >= OWNER_STUCK_MINUTES.READY;
  if (o.status === 'OUT_FOR_DELIVERY') return o.minutes >= OWNER_STUCK_MINUTES.OUT_FOR_DELIVERY;
  return false;
}

/** "#12, #15 e mais 3". */
function listOf(items: string[], max = 3): string {
  const head = items.slice(0, max).join(', ');
  return items.length > max ? `${head} e mais ${items.length - max}` : head;
}
const numbers = (list: number[]) => listOf(list.map((n) => `#${n}`));

export function ownerAlerts(f: OwnerAlertFacts): OwnerAlert[] {
  const out: OwnerAlert[] = [];
  const stuck = f.openOrders.filter((o) => isStuckOrder(o, f.prepMinutes)).sort((a, b) => b.minutes - a.minutes);
  const limit = f.freePlan ? freePlanNotice(f.freePlan) : null;
  if (limit) out.push({ key: 'plano-gratis', level: f.freePlan!.state === 'LIMIT' ? 'URGENTE' : 'ATENCAO', ...limit, href: '/app/faturas' });
  const stage = (key: string, status: OrderStatus, level: OwnerAlertLevel, title: (n: number) => string) => {
    const list = stuck.filter((o) => o.status === status);
    if (!list.length) return;
    out.push({ key, level, title: title(list.length), text: list.length === 1 ? `#${list[0].number} está assim há ${waitLabel(list[0].minutes)}.` : `${numbers(list.map((o) => o.number))}. O mais antigo está assim há ${waitLabel(list[0].minutes)}.`, href: '/app/pedidos' });
  };
  stage('parado-novo', 'PAID', 'URGENTE', (n) => `${plural(n, 'pedido novo', 'pedidos novos')} sem ninguém aceitar`);
  stage('parado-pronto', 'READY', 'URGENTE', (n) => `${plural(n, 'pedido pronto esperando', 'pedidos prontos esperando')} motoboy`);
  if (f.deliveryIssues.length) {
    out.push({ key: 'ocorrencia', level: 'URGENTE', title: `${plural(f.deliveryIssues.length, 'entrega', 'entregas')} com problema`, text: `Motoboy não conseguiu entregar: ${numbers(f.deliveryIssues)}.`, href: '/app/entregas' });
  }
  if (f.pendingCalls) {
    out.push({ key: 'chamada', level: 'URGENTE', title: 'Nenhum motoboy aceitou a corrida', text: `${plural(f.pendingCalls, 'chamada parada', 'chamadas paradas')}. Reenvie ou aumente o valor.`, href: '/app/motoboy' });
  }
  if (f.paymentDown) {
    out.push({ key: 'pagamento', level: 'URGENTE', title: 'Pix e cartão do site parados', text: 'A conta de pagamento não aceita mais o acesso. Conecte de novo.', href: '/app/cardapio?aba=loja' });
  }
  if (f.whatsappDown) {
    out.push({ key: 'whatsapp', level: 'URGENTE', title: 'WhatsApp da loja desconectado', text: 'Os clientes não recebem os avisos do pedido. Leia o QR Code de novo.', href: '/app/cardapio?aba=loja' });
  }
  stage('parado-preparo', 'IN_PREPARATION', 'ATENCAO', (n) => `${plural(n, 'pedido atrasado', 'pedidos atrasados')} na cozinha`);
  stage('parado-rua', 'OUT_FOR_DELIVERY', 'ATENCAO', (n) => `${plural(n, 'entrega demorando', 'entregas demorando')} na rua`);
  if (f.payables.overdueCount) {
    out.push({ key: 'contas-vencidas', level: 'ATENCAO', title: `${plural(f.payables.overdueCount, 'conta vencida', 'contas vencidas')}`, text: `Total de ${formatBRL(f.payables.overdueCents)} a pagar.`, href: '/app/gestao?aba=pagar' });
  }
  if (f.payables.todayCount) {
    out.push({ key: 'contas-hoje', level: 'ATENCAO', title: `${plural(f.payables.todayCount, 'conta vence', 'contas vencem')} hoje`, text: `Total de ${formatBRL(f.payables.todayCents)}.`, href: '/app/gestao?aba=pagar' });
  }
  if (f.platformInvoiceOverdue) {
    out.push({ key: 'fatura', level: 'ATENCAO', title: 'Fatura da Restora360 em atraso', text: 'Pague para a loja online não ser pausada.', href: '/app/faturas' });
  }
  if (f.lowStock.length) {
    out.push({ key: 'estoque', level: 'ATENCAO', title: `${plural(f.lowStock.length, 'insumo acabando', 'insumos acabando')}`, text: `${listOf(f.lowStock)}.`, href: '/app/cardapio?aba=estoque' });
  }
  if (f.lowRatings.length) {
    out.push({ key: 'avaliacao', level: 'ATENCAO', title: `${plural(f.lowRatings.length, 'avaliação ruim', 'avaliações ruins')} hoje`, text: `Pedido ${numbers(f.lowRatings)}. Vale chamar o cliente.`, href: '/app/pedidos' });
  }
  if (f.staleCash) {
    out.push({ key: 'caixa', level: 'ATENCAO', title: 'Caixa aberto desde outro dia', text: 'As vendas do PDV ficam travadas até fechar esse caixa e abrir o de hoje.', href: '/app/pdv' });
  }
  if (f.cancelled.orders) {
    out.push({ key: 'cancelados', level: 'INFO', title: `${plural(f.cancelled.orders, 'pedido cancelado', 'pedidos cancelados')} hoje`, text: `${formatBRL(f.cancelled.cents)} que deixaram de entrar.`, href: '/app/pedidos' });
  }
  if (f.missingCost) {
    out.push({ key: 'sem-ficha', level: 'INFO', title: `${plural(f.missingCost, 'prato vendido', 'pratos vendidos')} sem ficha técnica`, text: 'O lucro de hoje aparece maior que o real. Cadastre o custo.', href: '/app/cardapio' });
  }
  return out.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
}

/** Variação contra a base (pontos-base); null sem base para comparar. */
export const changeBps = (now: number, before: number): number | null => (before > 0 ? Math.round(((now - before) * 10_000) / before) : null);

export interface OwnerSummary {
  store: { name: string; hasMenu: boolean; hasGestao: boolean };
  /** Dia de Brasília (AAAA-MM-DD). */
  today: string;
  sales: {
    orders: number;
    cents: number;
    ticketCents: number;
    /** Mesmo dia da semana passada, até esta hora. */
    lastWeekCents: number;
    changeBps: number | null;
  };
  /** Lucro dos pratos dos pedidos concluídos hoje. null = sem o módulo Gestão. */
  profit: { cents: number; revenueCents: number; marginPct: number | null; orders: number; yesterdayCents: number } | null;
  /** Últimos 7 dias, hoje por último. */
  week: { day: string; orders: number; cents: number }[];
  channels: { label: string; orders: number; cents: number }[];
  topProducts: { name: string; quantity: number; cents: number }[];
  openOrders: { id: string; number: number; customerName: string; status: OrderStatus; type: OrderType; origin: string; totalCents: number; minutes: number; stuck: boolean; scheduledFor: string | null }[];
  alerts: OwnerAlert[];
}
