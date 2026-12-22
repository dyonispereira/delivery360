/**
 * Acompanhamento e carteira dos leads do portal de vendas: o que "Em contato" quer dizer, por quanto tempo o vendedor
 * fica com o lead e para quem ele vai quando o prazo acaba. Regras puras, usadas pela API e pela tela.
 */

export const CONTACT_SITUATIONS = [
  { code: 'TALKING', label: 'Conversando com o decisor', needsDate: false },
  { code: 'NO_ANSWER', label: 'Decisor não responde', needsDate: false },
  { code: 'NO_DECISION_MAKER', label: 'Ainda não falei com o decisor', needsDate: false },
  { code: 'ASKED_TIME', label: 'Decisor pediu tempo para decidir', needsDate: true },
  { code: 'MEETING', label: 'Reunião ou demonstração marcada', needsDate: true },
  { code: 'WAITING_PARTNER', label: 'Aguardando sócio ou outra pessoa', needsDate: false },
] as const;

export type ContactSituation = (typeof CONTACT_SITUATIONS)[number]['code'];
export const CONTACT_SITUATION_CODES = CONTACT_SITUATIONS.map((s) => s.code) as ContactSituation[];

const find = (code?: string | null) => CONTACT_SITUATIONS.find((s) => s.code === code);
export const contactSituationLabel = (code?: string | null) => find(code)?.label ?? 'Sem acompanhamento';
export const situationNeedsDate = (code?: string | null) => !!find(code)?.needsDate;

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** Maior tempo que dá para registrar num acompanhamento. */
export const MAX_WAIT_DAYS = 180;

/** Fim do dia escolhido (AAAA-MM-DD), no horário de Brasília. Data inválida = null. */
export function endOfBrazilDay(day: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = new Date(`${day}T23:59:59-03:00`);
  // 31/02 viraria março: confere se o dia continua o mesmo.
  return !Number.isNaN(at.getTime()) && brazilDayOf(at) === day ? at : null;
}

export const brazilDayOf = (at: Date) => new Date(at.getTime() - 3 * HOUR_MS).toISOString().slice(0, 10);

/** Confere o acompanhamento. Devolve a mensagem de erro ou null. */
export function followUpError(v: { situation: string; until?: string | null }, now = new Date()): string | null {
  if (!CONTACT_SITUATION_CODES.includes(v.situation as ContactSituation)) return 'Escolha a situação do contato.';
  if (!situationNeedsDate(v.situation)) return null;
  const at = v.until ? endOfBrazilDay(v.until) : null;
  if (!at) return v.situation === 'ASKED_TIME' ? 'Informe até quando o decisor pediu para esperar.' : 'Informe o dia da reunião.';
  if (at <= now) return 'Escolha uma data de hoje em diante.';
  if (at.getTime() - now.getTime() > (MAX_WAIT_DAYS + 1) * DAY_MS) return `Escolha uma data em até ${MAX_WAIT_DAYS} dias.`;
  return null;
}

export interface LeadRules {
  /** Horas que o lead "Em contato" fica com o vendedor. Vazio = repasse automático desligado. */
  contactHours: number | null;
  /** Quantos dias, além do prazo, o tempo pedido pelo decisor (ou a reunião marcada) segura o lead. 0 = não segura. */
  waitMaxDays: number;
  /** Leads decididos no período para o vendedor concorrer pela conversão. */
  minDecided: number;
  /** Leads "Em contato" que o vendedor pode ter para receber mais. 0 = sem limite. */
  maxOpen: number;
  /** Quando o repasse foi ligado: o prazo dos leads que já estavam parados conta daqui. */
  since: Date | null;
}

export const DEFAULT_LEAD_RULES: LeadRules = { contactHours: null, waitMaxDays: 7, minDecided: 5, maxOpen: 20, since: null };

/** Janela da conversão: leads criados nos últimos 90 dias. */
export const CONVERSION_DAYS = 90;

export interface LeadClock {
  contactSince: Date | string | null;
  contactSituation?: string | null;
  contactUntil?: Date | string | null;
}

/** Até quando o vendedor fica com o lead "Em contato". null = sem prazo (repasse desligado). */
export function leadDeadline(lead: LeadClock, rules: LeadRules): Date | null {
  if (!rules.contactHours || !lead.contactSince) return null;
  const start = Math.max(new Date(lead.contactSince).getTime(), rules.since?.getTime() ?? 0);
  const base = start + rules.contactHours * HOUR_MS;
  if (!lead.contactUntil || !situationNeedsDate(lead.contactSituation)) return new Date(base);
  // O tempo pedido segura o lead até o limite do admin, por mais vezes que seja remarcado.
  const wait = Math.min(new Date(lead.contactUntil).getTime(), base + rules.waitMaxDays * DAY_MS);
  return new Date(Math.max(base, wait));
}

/**
 * Novo início do prazo quando o lead entra em "Em contato" com o mesmo vendedor.
 * Voltar de uma proposta recomeça; marcar perdido e reabrir em seguida não (senão bastaria isso para ganhar tempo).
 */
export function contactStart(lead: { status: string; contactSince: Date | null; updatedAt: Date }, rules: LeadRules, now = new Date()): Date {
  if (!lead.contactSince || lead.status === 'PROPOSAL') return now;
  if (lead.status === 'LOST' && now.getTime() - lead.updatedAt.getTime() > (rules.contactHours ?? 0) * HOUR_MS) return now;
  return lead.contactSince;
}

export interface SellerScore {
  id: string;
  name: string;
  won: number;
  lost: number;
  /** Leads que o vendedor perdeu por prazo no período. */
  expired: number;
  /** Leads "Em contato" com ele agora. */
  open: number;
}

const decided = (s: SellerScore) => s.won + s.lost + s.expired;

/** Conversão em pontos-base: ganhos ÷ (ganhos + perdidos + vencidos). null = nada decidido ainda. */
export const sellerConversionBps = (s: SellerScore) => (decided(s) ? Math.round((s.won * 10_000) / decided(s)) : null);

/** Tem histórico suficiente para a conversão valer? */
export const sellerQualifies = (s: SellerScore, rules: LeadRules) => decided(s) >= Math.max(1, rules.minDecided);

/**
 * Ordem de quem recebe: maior conversão entre os que têm histórico; depois os demais (senão 1 venda em 1 lead = 100%
 * passaria na frente). Empate: mais vendas, depois menos leads na mão.
 */
export function rankSellers(sellers: SellerScore[], rules: LeadRules): SellerScore[] {
  return [...sellers].sort(
    (a, b) =>
      Number(sellerQualifies(b, rules)) - Number(sellerQualifies(a, rules)) ||
      (sellerConversionBps(b) ?? -1) - (sellerConversionBps(a) ?? -1) ||
      b.won - a.won || a.open - b.open || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}

/** Quem recebe o lead vencido. `exclude`: o vendedor atual e quem já deixou este lead vencer. null = ninguém disponível. */
export function pickSeller(sellers: SellerScore[], exclude: ReadonlySet<string>, rules: LeadRules): SellerScore | null {
  return rankSellers(sellers, rules).find((s) => !exclude.has(s.id) && (!rules.maxOpen || s.open < rules.maxOpen)) ?? null;
}

/** DDD + 8 últimos números: o mesmo WhatsApp com ou sem 55 e com ou sem o nono dígito. */
export function samePhoneKey(phone: string): string | null {
  const d = phone.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  return d.length === 10 || d.length === 11 ? d.slice(0, 2) + d.slice(-8) : null;
}

/** "2 dias", "5 h", "menos de 1 h". */
export function durationLabel(ms: number): string {
  const h = Math.floor(Math.abs(ms) / HOUR_MS);
  if (h < 1) return 'menos de 1 h';
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} dias`;
}
